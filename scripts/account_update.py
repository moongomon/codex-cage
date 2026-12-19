"""Coordinate account-scoped continuation records across a Compose update."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'ops/codex-cage-deploy'))
from continuation import Handoff, webui
from delivery_check import UNKNOWN, warn_deliveries


def save(path, data):
    tmp = path.with_suffix('.tmp')
    with tmp.open('w') as handle:
        json.dump(data, handle)
        handle.flush()
        os.fsync(handle.fileno())
    tmp.replace(path)


def container(project, service, *, include_stopped=False, timeout=None):
    ids = subprocess.check_output([
        'docker','ps','-q',*(['--all'] if include_stopped else []),'--filter',f'label=com.docker.compose.project={project}',
        '--filter',f'label=com.docker.compose.service={service}',
        '--filter','label=com.docker.compose.oneoff=False'
    ], text=True, timeout=timeout).split()
    if len(ids)>1:
        raise ValueError('Expected one container per account service')
    return ids[0] if ids else None


def check_deliveries(project, workers):
    # Resolve stopped containers too. A failed exec must yield an incomplete
    # check warning, even when there are no live sessions to hand off.
    deadline=time.monotonic()+2
    try:
        ids=[]
        for name in workers:
            remaining=deadline-time.monotonic()
            if remaining<=0:
                raise TimeoutError
            worker=container(project,name,include_stopped=True,timeout=remaining)
            if worker:
                ids.append(worker)
    except (OSError, ValueError, subprocess.SubprocessError):
        print(UNKNOWN, flush=True)
        return
    warn_deliveries(ids)


def update_workers(project, workers, replace, revision=None):
    # Never share tickets between installations, even when account labels match.
    base = Path(os.environ.get('XDG_STATE_HOME') or Path.home()/'.local/state')/'codex-cage'/project
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (base/'deployment.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        helpers=[]
        for service in workers:
            directory=base/service
            directory.mkdir(exist_ok=True,mode=0o700)
            def rpc(method, _name=service, **params):
                worker=container(project,_name)
                if not worker:
                    raise RuntimeError('Account is offline')
                return webui(worker,method,**params)
            helpers.append((service,Handoff(directory,rpc,save,print)))

        # A previous failed upgrade may still have a recoverable interruption.
        for name, helper in helpers:
            if helper.path.exists() and container(project,name):
                helper.finish()
            if helper.path.exists():
                raise RuntimeError('Pending recovery for '+name+'; check the worker first')
        if replace is None:
            return
        marker=base/'deployed-revision'
        if revision and marker.exists() and marker.read_text().strip()==revision:
            print('Already deployed',revision)
            return
        running=[h for name,h in helpers if container(project,name)]
        if any(h.candidates() is None for h in running):
            raise RuntimeError('Update deferred: pending approvals, queued messages or scheduled tasks')
        try:
            for helper in running:
                if not helper.prepare():
                    raise RuntimeError('Account state changed, update deferred')
            check_deliveries(project,[name for name,_ in helpers])
            replace()
            if revision:
                marker.write_text(revision+'\n')
        finally:
            # Resolve service IDs again: Compose replaces containers during a rollout.
            for helper in running:
                helper.finish()
        if any(h.path.exists() for h in running):
            raise RuntimeError('Recovery pending. Run ./cage accounts resume after the workers are ready.')
