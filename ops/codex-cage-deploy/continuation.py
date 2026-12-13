"""Continue only WebUI turns interrupted by this host's deployment."""
import json
import subprocess
import time
import uuid

PROMPT = ('工作站自动部署中断了上一轮任务。请在当前会话中继续用户尚未完成的请求。'
          '先核对工作区和已有结果，避免重复执行已完成的操作。'
          '如果任务已完成，只需汇报结果。仍需用户确认的操作请继续等待确认。')


def webui(app, method, **params):
    # Use the running WebUI's own app-server, never a second CLI writer.
    payload = json.dumps(dict(id=1, method=method, params=params)).encode()
    result = subprocess.run(
        ['docker', 'exec', '-i', app, 'curl', '--noproxy', '*', '-fsS',
         '--max-time', '35', '-H', 'Content-Type: application/json',
         '--data-binary', '@-', 'http://127.0.0.1:8899/api/rpc'],
        input=payload, stdout=subprocess.PIPE, check=True, timeout=40)
    response = json.loads(result.stdout)
    if response.get('type') != 'rpc/result':
        raise RuntimeError('WebUI request failed: ' + method)
    return response['result']


class Handoff:
    def __init__(self, state, rpc, write, log):
        self.path = state / 'continuations.json'
        self.rpc, self.write, self.log = rpc, write, log

    def latest(self, thread):
        turns = self.rpc('thread/turns/list', threadId=thread, limit=1,
                         sortDirection='desc', itemsView='notLoaded')['data']
        return turns[0] if turns else {}

    def pending(self, thread):
        return bool(self.rpc('host/queue', action='list', threadId=thread)['items'])

    @staticmethod
    def owned(t):
        return (t.get('originator') == 'codex-webui' and not t.get('ephemeral')
                and not t.get('parentThreadId') and not t.get('attachedToThreadId')
                and t.get('source') in ('vscode', 'appServer'))

    def candidates(self):
        scheduled = {run['threadId'] for job in self.rpc('host/schedules', action='list')['jobs']
                     for run in job['runs'] if run.get('threadId')}
        cursor, seen, active = None, set(), []
        while True:
            page = self.rpc('thread/list', limit=100, cursor=cursor, archived=False)
            for t in page['data']:
                tid = t['id']
                if tid in seen or not self.owned(t):
                    continue
                seen.add(tid)
                status = t['status']
                if status['type'] != 'active':
                    continue
                if tid in scheduled or status.get('activeFlags') or self.pending(tid):
                    return None
                latest = self.latest(tid)
                if latest.get('status') != 'inProgress':
                    return None
                # On a loaded thread resume returns its effective settings without sending input.
                info = self.rpc('thread/resume', threadId=tid, excludeTurns=True)
                policy = dict(model=info['model'], effort=info.get('reasoningEffort'),
                              approvalPolicy=info['approvalPolicy'], sandboxPolicy=info['sandbox'])
                if info.get('approvalsReviewer'):
                    policy['approvalsReviewer'] = info['approvalsReviewer']
                if info.get('serviceTier'):
                    policy['serviceTier'] = info['serviceTier']
                mode = (info.get('collaborationMode') or {}).get('mode')
                if mode:
                    policy['collaborationMode'] = dict(mode=mode, settings=dict(
                        model=info['model'], reasoning_effort=policy['effort'],
                        developer_instructions=None))
                active.append(dict(threadId=tid, turnId=latest['id'], policy=policy,
                                   cwd=info['cwd'], clientId=str(uuid.uuid4())))
            cursor = page.get('nextCursor')
            if not cursor:
                return active

    def prepare(self):
        """Called under the updater lock, after build and final remote checks."""
        if self.path.exists():
            return False
        tickets = []
        try:
            candidates = self.candidates()
            if candidates is None:
                self.log('Deployment deferred: pending interaction, queue or scheduled task')
                return False
            # Verify durable storage is writable before stopping any work.
            if candidates:
                self.write(self.path, dict(created=time.time(), tickets=[]))
            for entry in candidates:
                tid = entry['threadId']
                current = self.rpc('thread/read', threadId=tid, includeTurns=False)['thread']
                if current['status']['type'] != 'active':
                    continue
                if current['status'].get('activeFlags') or self.pending(tid):
                    return False
                turn = self.latest(tid)
                if turn.get('id') != entry['turnId'] or turn.get('status') != 'inProgress':
                    return False
                # Target one turn explicitly. An old interrupted log alone is never a ticket.
                self.rpc('turn/interrupt', threadId=tid, turnId=entry['turnId'])
                tickets.append(entry)
                self.write(self.path, dict(created=time.time(), tickets=tickets))
                self.log('Paused WebUI turn for deployment', entry['turnId'])
                # Allow the app-server to persist the terminal event before Docker stops it.
                for _ in range(12):
                    last = self.latest(tid)
                    if last.get('id') != entry['turnId'] or last.get('status') != 'inProgress':
                        break
                    time.sleep(.25)
                else:
                    return False
            return True
        except Exception as exc:
            self.log('WebUI handoff failed; deferring switch', type(exc).__name__)
            return False

    def ready(self, entry):
        tid = entry['threadId']
        thread = self.rpc('thread/read', threadId=tid, includeTurns=False)['thread']
        if (thread.get('id') != tid or not self.owned(thread) or thread['status']['type'] not in ('idle','notLoaded')
                or thread['cwd'] != entry['cwd'] or self.pending(tid)):
            return False
        turn = self.latest(tid)
        if turn.get('id') != entry['turnId'] or turn.get('status') != 'interrupted':
            return False
        resumed = self.rpc('thread/resume', threadId=tid, excludeTurns=True)
        if (resumed['thread']['id'] != tid or resumed['thread']['status']['type'] != 'idle'
                or resumed['cwd'] != entry['cwd']):
            return False
        turn = self.latest(tid)
        return turn.get('id') == entry['turnId'] and turn.get('status') == 'interrupted'

    def finish(self):
        """Consume each ticket before starting. Never retry an ambiguous turn/start."""
        if not self.path.exists():
            return
        record = json.loads(self.path.read_text())
        if not 0 <= time.time()-record['created'] < 1800:
            self.log('Discarding expired deployment tickets')
            self.path.unlink()
            return
        for entry in record['tickets'][:]:
            try:
                ready = self.ready(entry)
            except Exception as exc:
                self.log('Rechecking deployment ticket next poll',entry['turnId'],type(exc).__name__)
                continue
            record['tickets'].remove(entry)
            self.write(self.path,record)
            if not ready:
                self.log('Skipping changed WebUI turn',entry['turnId'])
                continue
            try:
                result = self.rpc('turn/start',threadId=entry['threadId'],
                                  clientUserMessageId=entry['clientId'],
                                  input=[dict(type='text',text=PROMPT)],**entry['policy'])
                self.log('Continued WebUI turn',entry['turnId'],'as',result['turn']['id'])
            except Exception as exc:
                self.log('Continuation unconfirmed; no automatic replay',entry['turnId'],type(exc).__name__)
        if not record['tickets']:
            self.path.unlink()
