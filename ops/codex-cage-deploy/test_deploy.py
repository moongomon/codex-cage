"""Actual git transitions in temporary fixtures. No live Docker or network."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy as d
from test_continuation import Session


class Deployment(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        root = base / 'work'
        root.mkdir()
        state = base / 'state'
        state.mkdir()
        self.stack = []
        self.enterContext(patch.dict(os.environ, HOME=str(base)))
        self.enterContext(patch.multiple(d,ROOT=root,STATE=state,LAST=state/'last',
            PAUSE=state/'pause',BLOCKED=state/'blocked',PENDING=state/'pending'))
        self.session = self.enterContext(patch.object(d,"webui",return_value={"jobs":[],"data":[]}))
        self.real_run = d.run
        self.enterContext(patch.object(d,'run',side_effect=self.command))
        self.enterContext(patch.object(d,'healthy',return_value=True))
        self.enterContext(patch.object(d,'image',side_effect=lambda name:name+'-id'))
        self.image_source = {}
        self.enterContext(patch.object(d,'image_commit',side_effect=lambda tag:self.image_source.get(tag,'')))
        def build(target):
            self.image_source[d.APP_TAG]=target
            return 'new-id'
        self.build = self.enterContext(patch.object(d,'build',side_effect=build))
        self.enterContext(patch.object(d,'fetch',side_effect=lambda:self.target))
        self.switch = self.enterContext(patch.object(d,'recreate',side_effect=self.recreate))
        (root / '.env').write_text('fixture')
        (root / 'vendor').mkdir()
        (root / 'proxy').mkdir()
        (root / 'proxy/clash-meta.yaml').write_text('fixture')
        (root / '.gitignore').write_text('.env\nproxy/clash-meta.yaml\nvendor/\n')
        d.git('init','-q','-b','main')
        self.old = self.commit('README.md','base')
        d.git('switch','-qc','candidate')
        self.docs = self.commit('README.md','notes')
        self.target = self.commit('Dockerfile','test')
        d.git('switch','-q','main')

    def commit(self,path,value):
        (d.ROOT/path).write_text(value)
        d.git('add','-A')
        d.git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm',value)
        return d.git('rev-parse','HEAD')

    def command(self,*args,**kw):
        if args[0]=='git':
            return self.real_run(*args,**kw)
        self.assertEqual(args[0],'docker')
        return d.BROWSER+'-id'

    def recreate(self,image,browser):
        self.stack.append(image)

    def test_docs_and_repeat(self):
        self.target=self.docs
        self.image_source[d.APP_TAG]=self.docs
        d.sync('--sync')
        d.sync('--sync')
        self.assertEqual(d.git('rev-parse','main'),self.docs)
        self.build.assert_not_called()
        self.switch.assert_not_called()

    def test_stale_image_rebuilds_when_runtime_files_changed(self):
        # 宿主机上先提交再等自动部署时，远端与本地 HEAD 相同，但镜像还停在更早的提交。
        d.git('merge','--quiet','--ff-only','candidate')
        self.assertEqual(d.git('rev-parse','HEAD'),self.target)
        d.sync('--sync')
        self.build.assert_called_once()
        d.sync('--sync')
        self.build.assert_called_once()

    def test_stale_image_with_only_docs_changed_merges(self):
        self.target=self.docs
        self.image_source[d.APP_TAG]=self.old
        d.sync('--sync')
        self.build.assert_not_called()
        self.assertEqual(d.git('rev-parse','main'),self.docs)

    def test_failed_build(self):
        self.build.side_effect=RuntimeError('build')
        with self.assertRaisesRegex(RuntimeError,'build'):
            d.sync('--sync')
        self.assertEqual(d.git('rev-parse','main'),self.old)
        self.switch.assert_not_called()

    def test_failed_cutover(self):
        self.switch.side_effect=[RuntimeError('failed readiness'),None]
        with self.assertRaisesRegex(RuntimeError,'failed readiness'):
            d.sync('--sync')
        self.assertEqual(self.switch.call_args.args,(d.APP+'-id',d.BROWSER+'-id'))
        self.assertEqual(d.git('rev-parse','HEAD'),self.old)
        self.assertEqual(d.git('branch','--show-current'),'main')
        self.assertEqual(d.BLOCKED.read_text(),self.target)
        d.sync('--sync')
        self.assertEqual(self.switch.call_count,2)

    def test_recovery_after_interruption(self):
        self.switch.side_effect=KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            d.sync('--sync')
        self.assertTrue(d.PENDING.exists())
        self.switch.side_effect=self.recreate
        d.sync('--sync')
        self.assertEqual(d.git('rev-parse','main'),self.old)
        self.assertFalse(d.PENDING.exists())
        self.assertEqual(self.stack,[d.APP+'-id'])

    def test_success_then_rollback(self):
        d.sync('--sync')
        self.assertEqual(d.git('rev-parse','main'),self.target)
        self.assertEqual(json.loads(d.LAST.read_text())['old'],self.old)
        d.sync('--rollback')
        self.assertEqual(self.stack,['new-id',d.APP+'-id'])
        self.assertEqual((d.ROOT/'.env').read_text(),'fixture')
        self.assertEqual((d.ROOT/'proxy/clash-meta.yaml').read_text(),'fixture')
        self.assertEqual(d.git('rev-parse','HEAD'),self.old)

    def test_deploy_continues_only_after_healthy_switch(self):
        session=Session()
        self.session.side_effect=lambda app,method,**kwargs:session.rpc(method,**kwargs)
        def switch(image,browser):
            self.assertEqual(len(session.interrupts),1)
            self.assertFalse(session.starts)
        self.switch.side_effect=switch
        d.sync('--sync')
        d.sync('--sync')
        self.assertEqual(len(session.starts),1)
        self.assertNotIn('tickets',json.loads(d.LAST.read_text()))

    def test_failed_release_continues_on_recovered_image(self):
        session=Session()
        self.session.side_effect=lambda app,method,**kwargs:session.rpc(method,**kwargs)
        self.switch.side_effect=[RuntimeError('bad image'),None]
        with self.assertRaisesRegex(RuntimeError,'bad image'):
            d.sync('--sync')
        self.assertEqual(len(session.starts),1)
        self.assertEqual(d.git('rev-parse','main'),self.old)

    def test_queue_defers_cutover_without_moving_main(self):
        session=Session()
        session.queued=[{}]
        self.session.side_effect=lambda app,method,**kwargs:session.rpc(method,**kwargs)
        d.sync('--sync')
        self.switch.assert_not_called()
        self.assertFalse(d.PENDING.exists())
        self.assertFalse(session.interrupts)
        self.assertEqual(d.git('rev-parse','main'),self.old)

    def test_dirty_checkout(self):
        (d.ROOT/'README.md').write_text('local')
        with self.assertRaisesRegex(RuntimeError,'Local deployment'):
            d.sync('--sync')
        self.switch.assert_not_called()


if __name__=='__main__':
    unittest.main()
