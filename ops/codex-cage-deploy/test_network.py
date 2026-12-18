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

    def test_vendor_rotation_corruption_and_interruption(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(d, 'ROOT', Path(folder)):
            (d.ROOT/'vendor').mkdir()
            def install(version):
                with tempfile.TemporaryDirectory(dir=folder) as directory:
                    stage = Path(directory)
                    (stage/'scripts').mkdir()
                    (stage/'Dockerfile').write_text(f'ARG CODEX_VERSION={version}')
                    names = [f'codex-{version}', 'codex-code-mode-host', 'codex-exec-server']
                    files = {name+'-x86_64-unknown-linux-musl.tar.gz': (version+name).encode() for name in names}
                    (stage/'scripts/fetch-vendor.sh').write_text('\n'.join(
                        f'["{name}"]="{hashlib.sha256(value).hexdigest()}"' for name, value in files.items()))
                    def download(url, target, expected):
                        target.write_bytes(files[target.name])
                    with patch.object(d, 'download_vendor', side_effect=download) as get:
                        d.vendor(stage)
                        self.assertEqual({p.name:p.read_bytes() for p in (stage/'vendor').iterdir()}, files)
                        return get.call_count

            self.assertEqual(install('1.0.0'), 3)
            self.assertEqual(install('2.0.0'), 3)
            self.assertEqual(install('1.0.0'), 0)
            for path in (d.ROOT/'vendor/.sha256').iterdir():
                path.write_bytes(b'bad')
            self.assertEqual(install('1.0.0'), 0)
            with patch.object(d.os, 'replace', side_effect=OSError('disk')):
                with self.assertRaises(OSError):
                    install('3.0.0')
            self.assertEqual(install('1.0.0'), 0)
            self.assertEqual(install('3.0.0'), 3)

    def test_cache_budget_keeps_active_and_unrelated_files(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            files = [directory/(c*64) for c in 'abcd'] + [directory/'README']
            for index, path in enumerate(files):
                path.write_bytes(b'abc')
                os.utime(path, (index, index))
            for limit, wanted in [(9, [0, 2, 3, 4]), (1, [0, 4])]:
                d.trim_vendor_cache(directory, {files[0].name}, limit)
                self.assertEqual(set(directory.iterdir()), {files[i] for i in wanted})
