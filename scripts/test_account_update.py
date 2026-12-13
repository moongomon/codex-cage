from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import os
from account_update import update_workers


class MultiAccountRecovery(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.dict(os.environ,XDG_STATE_HOME=tmp.name))
        self.state=Path(tmp.name)
        self.handoff=self.enterContext(patch('account_update.Handoff'))
        self.container=self.enterContext(patch('account_update.container',side_effect=lambda project,service:service))
        self.rpc=self.enterContext(patch('account_update.webui'))
        self.helpers=[]
        def make(directory, call, write, log):
            from unittest.mock import Mock
            h=Mock(path=directory/'continuations.json')
            h.rpc=call
            self.helpers.append(h)
            return h
        self.handoff.side_effect=make

    def test_rechecks_container_and_scopes_records_per_worker(self):
        def replace():
            self.assertTrue(all(h.prepare.called for h in self.helpers))
            self.container.side_effect=lambda project,service:'new-'+service
        update_workers('test',['a','b'],replace)
        for key,h in zip(('a','b'),self.helpers):
            self.assertEqual(h.path.parent,self.state/'codex-cage'/'test'/key)
            h.finish.assert_called_once()
            h.rpc('thread/read',threadId='t')
            self.rpc.assert_called_with('new-'+key,'thread/read',threadId='t')

    def test_partial_pause_recovers_and_never_switches(self):
        def prepare(directory, call, write, log):
            from unittest.mock import Mock
            h=Mock(path=directory/'continuations.json')
            h.prepare.return_value=directory.name=='a'
            self.helpers.append(h)
            return h
        self.handoff.side_effect=prepare
        with self.assertRaisesRegex(RuntimeError,'deferred'):
            update_workers('test',['a','b'],lambda:self.fail('unexpected switch'))
        for h in self.helpers:
            h.finish.assert_called_once()

    def test_same_revision_does_not_interrupt_again(self):
        switched=[]
        update_workers('test',['one'],lambda:switched.append(True),'rev1')
        update_workers('test',['one'],lambda:switched.append(True),'rev1')
        self.assertEqual(switched,[True])
        self.helpers[-1].prepare.assert_not_called()
