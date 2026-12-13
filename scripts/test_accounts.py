import json
import os
import subprocess
import unittest
from unittest.mock import patch
import tempfile
from pathlib import Path
import accounts
from accounts import build, validate, ROOT

class Accounts(unittest.TestCase):
    def setUp(self):
        self.base=json.loads(subprocess.check_output(['docker','compose','-f','docker-compose.yml','config','--format','json'],
            cwd=ROOT, env={'PATH':os.environ['PATH'],'WEBUI_PASSWORD':'hub-pass','BROWSER_PASSWORD':'desktop-pass',
                           'CAGE_HOME':'/fixture/user','CAGE_WORKSPACE':'/fixture/project','CAGE_BROWSER':'/fixture/chromium'}))
        self.rows=[dict(id='default',name='Default',secret='a'*64),dict(id='work',name='Work',secret='b'*64,port=4002)]

    def test_isolated_workers(self):
        doc=build(self.base,self.rows)
        s=doc['services']
        self.assertEqual(len(s),5)
        self.assertEqual(s['account-hub']['ports'][0]['target'],8899)
        self.assertEqual([v['source'] for v in s['account-hub']['volumes']],['conversation-index'])
        a,b=s['codex-workstation'],s['worker-work']
        self.assertEqual(a['volumes'][0]['source'],'/fixture/user')
        self.assertNotIn('/fixture/',json.dumps(b))
        self.assertNotIn('/fixture/',json.dumps(s['browser-work']))
        self.assertEqual(s['browser-work']['network_mode'],'service:worker-work')
        self.assertFalse(set(a['networks']) & set(b['networks']))
        for worker in [a,b]:
            self.assertNotIn('hub-pass',json.dumps(worker))
            self.assertEqual([p['target'] for p in worker['ports']],[3001])
        self.assertNotIn('a'*64,json.dumps(b))
        self.assertNotIn('b'*64,json.dumps(a))

    def test_shared_project_only(self):
        self.rows[1]['shared']=True
        s=build(self.base,self.rows)['services']
        self.assertEqual(s['worker-work']['volumes'][1],s['codex-workstation']['volumes'][1])
        self.assertNotEqual(s['worker-work']['volumes'][0],s['codex-workstation']['volumes'][0])
        self.assertNotEqual(s['browser-work']['volumes'],s['codex-browser']['volumes'])

    def test_new_profile_defaults_and_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            registry=Path(tmp)/'registry'
            registry.write_text(json.dumps(self.rows[:1]))
            registry.chmod(0o600)
            with patch.object(accounts,'REGISTRY',registry), patch.object(accounts,'compose'), \
                    patch.object(accounts.subprocess,'check_output',return_value=json.dumps(self.base)):
                for key, flags in [('shared',[]), ('solo',['--isolated'])]:
                    with patch('sys.argv',['accounts','add',key,key,'--port',str(4400+len(flags)),*flags]):
                        accounts.main()
                entries=json.loads(registry.read_text())
                self.assertTrue(entries[1]['shared'])
                self.assertFalse(entries[2]['shared'])
                with patch('sys.argv',['accounts','share','solo']):
                    accounts.main()
                updated=json.loads(registry.read_text())
                self.assertTrue(updated[2]['shared'])
                self.assertEqual(updated[2]['secret'],entries[2]['secret'])

    def test_duplicate_and_untrusted_settings(self):
        for bad in [{'id':'default'},{'id':'../work'},{'secret':'a'*64},{'port':3001},
                    {'port':8899},{'url':'http://example.org'},{'url':'https://user:password@example.org'}]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):
                build(self.base,[self.rows[0],dict(self.rows[1],**bad)])

if __name__=='__main__':
    unittest.main()
