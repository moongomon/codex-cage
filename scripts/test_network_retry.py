import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('network-retry.sh')


class NetworkRetry(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.env = dict(PATH=str(self.root)+':'+os.environ['PATH'], CAGE_PROXY='http://proxy:7890',
                        NO_PROXY='*', all_proxy='wrong', npm_config_proxy='wrong')
        self.mock('sleep', 'exit 0')
        self.mock('curl', """
while [[ $1 != -o ]]; do shift; done
echo "${https_proxy:-direct}" >> routes
printf partial > "$2"
case $(wc -l <routes) in
  1) exit 56 ;;
  2) exit 0 ;;
  3) exit 28 ;;
  *) printf verified > "$2" ;;
esac
""")
        self.dest = self.root/'archive'

    def mock(self, name, body):
        f = self.root/name
        f.write_text('#!/bin/bash\nset -eu\n'+body+'\n')
        f.chmod(0o755)

    def execute(self, *args):
        return subprocess.run([SCRIPT,*args],cwd=self.root,env=self.env,capture_output=True,timeout=10)

    def test_reset_then_truncation_then_timeout_and_success(self):
        args = ('download',self.dest,hashlib.sha256(b'verified').hexdigest(),'https://fixture/file')
        self.dest.write_bytes(b'old')
        for _ in range(2):
            result = self.execute(*args)
            self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.dest.read_bytes(),b'verified')
        self.assertEqual((self.root/'routes').read_text().splitlines(),['http://proxy:7890','direct']*2)
        self.assertFalse(list(self.root.glob('*.part.*')))

    def test_both_routes_fail_without_replacing_cache(self):
        self.dest.write_bytes(b'old')
        result = self.execute('download',self.dest,'0'*64,'https://fixture/file')
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(self.dest.read_bytes(),b'old')
        self.assertEqual(len((self.root/'routes').read_text().splitlines()),6)
        self.assertFalse(list(self.root.glob('*.part.*')))

    def test_install_and_git_clear_inherited_settings(self):
        for name in ['bun','npm','git']:
            self.mock(name, '''[[ -z ${all_proxy:-} && -z ${npm_config_proxy:-} ]] || exit 2
echo "${HTTPS_PROXY:-direct}|${NO_PROXY:-}" >> routes
exit 1''')
            self.assertNotEqual(self.execute(name,'install').returncode,0)
            self.assertEqual((self.root/'routes').read_text().splitlines(),['http://proxy:7890|','direct|*']*3)
            (self.root/'routes').unlink()
        del self.env['CAGE_PROXY'],self.env['all_proxy']
        self.assertNotEqual(self.execute('bun','install').returncode,0)
        self.assertEqual((self.root/'routes').read_text().splitlines(),['direct|*']*3)
