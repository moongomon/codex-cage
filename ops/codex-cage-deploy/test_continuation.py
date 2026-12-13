import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy as d
from continuation import Handoff, PROMPT


class Session:
    def __init__(self):
        self.thread = dict(id='demo', originator='codex-webui', source='vscode',
                           cwd='/project', status=dict(type='active', activeFlags=[]))
        self.turn = dict(id='original', status='inProgress')
        self.queued = []
        self.scheduled = []
        self.interrupts = []
        self.starts = []

    def rpc(self, method, **p):
        if method == 'thread/list':
            return dict(data=[self.thread])
        if method == 'host/schedules':
            return dict(jobs=self.scheduled)
        if method == 'host/queue':
            return dict(items=self.queued)
        if method == 'thread/read':
            return dict(thread=self.thread)
        if method == 'thread/turns/list':
            return dict(data=[self.turn])
        if method == 'thread/resume':
            if self.thread['status']['type'] == 'notLoaded':
                self.thread['status']['type'] = 'idle'
            return dict(thread=self.thread, cwd=self.thread['cwd'], model='demo-model',
                        reasoningEffort='high', collaborationMode={'mode':'plan'},
                        sandbox={'type':'readOnly'}, approvalPolicy='on-request')
        if method == 'turn/interrupt':
            self.interrupts.append(p)
            self.turn['status'] = 'interrupted'
            self.thread['status']['type'] = 'idle'
            return {}
        if method == 'turn/start':
            self.starts.append(p)
            return dict(turn=dict(id='resumed'))
        raise AssertionError(method)


class Recovery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)
        self.session = Session()
        self.h = self.new()

    def new(self):
        return Handoff(self.state,self.session.rpc,d.write,lambda *args:None)

    def test_restart_once_same_thread_and_policy(self):
        self.assertTrue(self.h.prepare())
        self.assertEqual(self.session.interrupts,[dict(threadId='demo',turnId='original')])
        self.session.thread['status']['type']='notLoaded'
        self.new().finish()
        self.new().finish()
        self.assertEqual(len(self.session.starts),1)
        params=self.session.starts[0]
        self.assertEqual(params['threadId'],'demo')
        self.assertEqual(params['model'],'demo-model')
        self.assertEqual(params['sandboxPolicy'],dict(type='readOnly'))
        self.assertEqual(params['approvalPolicy'],'on-request')
        self.assertEqual(params['collaborationMode']['mode'],'plan')
        self.assertEqual(params['input'][0]['text'],PROMPT)
        self.assertFalse(self.h.path.exists())

    def test_never_revive_historical_or_external_tasks(self):
        for override in [dict(originator='other'),dict(parentThreadId='parent'),dict(ephemeral=True),
                         dict(status={'type':'idle'}),dict(status={'type':'notLoaded'})]:
            with patch.dict(self.session.thread,override):
                self.assertTrue(self.h.prepare())
                self.h.finish()
        self.assertFalse(self.session.interrupts)
        self.assertFalse(self.session.starts)

    def test_defer_for_interactions_schedules_and_queue(self):
        for flag in ['waitingOnApproval','waitingOnUserInput']:
            self.session.thread['status']['activeFlags']=[flag]
            self.assertFalse(self.h.prepare())
        self.session.thread['status']['activeFlags']=[]
        self.session.queued=[{}]
        self.assertFalse(self.h.prepare())
        self.session.queued=[]
        self.session.scheduled=[dict(runs=[dict(threadId='demo')])]
        self.assertFalse(self.h.prepare())
        self.assertFalse(self.session.interrupts)

    def test_skip_finished_failed_new_or_manually_restarted_turn(self):
        self.assertTrue(self.h.prepare())
        data=json.loads(self.h.path.read_text())
        for override in [dict(status='completed'),dict(status='failed'),dict(id='new')]:
            d.write(self.h.path,data)
            with patch.dict(self.session.turn,override):
                self.h.finish()
        d.write(self.h.path,data)
        self.session.thread['status']['type']='active'
        self.h.finish()
        self.assertFalse(self.session.starts)

    def test_expired(self):
        self.assertTrue(self.h.prepare())
        with patch('continuation.time.time',return_value=10**11):
            self.h.finish()
        self.assertFalse(self.session.starts)
        self.assertFalse(self.h.path.exists())

    def test_retry_reads_but_not_uncertain_delivery(self):
        self.assertTrue(self.h.prepare())
        with patch.object(self.h,'rpc',side_effect=TimeoutError):
            self.h.finish()
        self.assertTrue(self.h.path.exists())
        def rpc(method,**params):
            result=self.session.rpc(method,**params)
            if method=='turn/start':
                raise TimeoutError()
            return result
        self.h.rpc=rpc
        self.h.finish()
        self.new().finish()
        self.assertEqual(len(self.session.starts),1)
