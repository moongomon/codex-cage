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
        self.check=self.enterContext(patch('account_update.warn_deliveries'))
        self.handoff=self.enterContext(patch('account_update.Handoff'))
        self.container=self.enterContext(patch('account_update.container',side_effect=lambda project,service,**kw:service))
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
            self.container.side_effect=lambda project,service,**kw:'new-'+service
        update_workers('test',['a','b'],replace)
        for key,h in zip(('a','b'),self.helpers):
            self.assertEqual(h.path.parent,self.state/'codex-cage'/'test'/key)
            h.finish.assert_called_once()
            h.rpc('thread/read',threadId='t')
            self.rpc.assert_called_with('new-'+key,'thread/read',threadId='t')

    def test_checks_existing_workers_only_before_replacement(self):
        events=[]
        self.container.side_effect=lambda project,service,**kw: None if service=='absent' or (service=='offline' and not kw.get('include_stopped')) else 'old-'+service
        self.check.side_effect=lambda workers: events.append(('check',workers))
        workers=['a','offline','b','absent']
        for mode in (None, 'first', 'first', None, 'second'):
            replace=(lambda: events.append(('switch',mode))) if mode else None
            update_workers('test',workers,replace,mode)
        self.assertEqual(events, [('check',['old-a','old-offline','old-b']), ('switch','first'),
                                  ('check',['old-a','old-offline','old-b']), ('switch','second')])
        self.assertEqual((self.state/'codex-cage/test/deployed-revision').read_text(), 'second\n')

    def test_incomplete_probe_does_not_block_or_repeat_replacement(self):
        from delivery_check import UNKNOWN
        for fault in (TimeoutError(), ValueError(), OSError()):
            self.container.side_effect=['live',fault]
            switched=[]
            with patch('builtins.print') as output:
                update_workers('test',['one'],lambda:switched.append(True))
                output.assert_called_once_with(UNKNOWN,flush=True)
            self.assertEqual(switched,[True])
            self.check.assert_not_called()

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
        self.check.assert_not_called()
        for h in self.helpers:
            h.finish.assert_called_once()

    def test_same_revision_does_not_interrupt_again(self):
        switched=[]
        update_workers('test',['one'],lambda:switched.append(True),'rev1')
        update_workers('test',['one'],lambda:switched.append(True),'rev1')
        self.assertEqual(switched,[True])
        self.helpers[-1].prepare.assert_not_called()
