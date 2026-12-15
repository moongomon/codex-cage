import hashlib
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import deploy as d


class NetworkDeployment(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, DEPLOY_PROXY='http://fixture:7890',
            DEPLOY_BUILD_PROXY='http://host.docker.internal:7890', NO_PROXY='*', ALL_PROXY='unexpected'))
        self.enterContext(patch.object(d.time,'sleep'))

    def test_retry_and_stop(self):
        error = subprocess.CompletedProcess([],128,stderr=b'curl 56 Recv failure')
        for attempts in [[error]*6,[subprocess.CompletedProcess([],128,stderr=b'Authentication failed')]]:
            with patch.object(d,'fetch_once',side_effect=attempts) as fetch,patch.object(d,'git') as git:
                with self.assertRaises(RuntimeError):
                    d.fetch()
                self.assertEqual([c.args[0] for c in fetch.call_args_list],(['http://fixture:7890','']*3)[:len(attempts)])
                git.assert_not_called()

    def test_install_uses_bridge_address_and_verified_download(self):
        self.assertIn('HTTPS_PROXY=http://host.docker.internal:7890',d.build_options())
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'archive'
            seen=[]
            def download(*cmd,env,timeout):
                self.assertNotIn('ALL_PROXY',env)
                seen.append(env.get('HTTPS_PROXY'))
                if len(seen)==1:
                    raise subprocess.TimeoutExpired(cmd,timeout)
                path.write_bytes(b'bad' if len(seen)==2 else b'good')
            with patch.object(d,'run',side_effect=download):
                d.download_vendor('https://fixture/archive',path,hashlib.sha256(b'good').hexdigest())
            self.assertEqual(seen,['http://fixture:7890',None,'http://fixture:7890'])
            self.assertEqual(path.read_bytes(),b'good')

    def test_preflight_timeout_margin(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(d,'run') as run:
            stage=Path(folder).resolve()
            (stage/'webui/tests').mkdir(parents=True)
            for failure in [None,subprocess.TimeoutExpired('docker',960)]:
                run.side_effect=failure
                if failure:
                    with self.assertRaises(subprocess.TimeoutExpired):
                        d.unit_tests('fixture',stage)
                else:
                    d.unit_tests('fixture',stage)
                inner=int(run.call_args.args[-1].split('timeout ')[1].split()[0])
                self.assertGreaterEqual(run.call_args.kwargs['timeout'],inner+60)
