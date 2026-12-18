from concurrent.futures import ThreadPoolExecutor
import itertools
import random
import select
import signal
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

    def test_download_precedence_and_recovery(self):
        cache = self.root/'cache'
        cache.mkdir()
        self.env['CAGE_DOWNLOAD_CACHE'] = str(cache)
        self.mock('curl', '''
echo called >> calls
while [[ $1 != -o ]]; do shift; done
printf "%s" "$PAYLOAD" > "$2"''')
        digest = hashlib.sha256(b'good').hexdigest()
        args = ('download', self.dest, digest, 'https://fixture/archive')
        cached = cache/digest
        calls = self.root/'calls'
        other = cache/'unrelated'
        other.write_bytes(b'keep')

        def content(path):
            return path.read_bytes() if path.exists() else None

        # Destination wins over cache, cache wins over network. Exercise every
        # combination, including both local copies corrupt and a bad response.
        states = (None, b'bad', b'good')
        for dest, saved, response in itertools.product(states, states, states[1:]):
            with self.subTest(dest=dest, saved=saved, response=response):
                for path, data in ((self.dest, dest), (cached, saved)):
                    path.unlink(missing_ok=True)
                    if data is not None:
                        path.write_bytes(data)
                calls.write_text('')
                self.env['PAYLOAD'] = response.decode()
                result = self.execute(*args)
                fetch = b'good' not in (dest, saved)
                failed = fetch and response != b'good'
                self.assertEqual(result.returncode != 0, failed, result.stderr)
                self.assertEqual(content(self.dest), dest if failed else b'good')
                self.assertEqual(content(cached), saved if failed else b'good')
                self.assertEqual(len(calls.read_text().splitlines()), 6 if failed else int(fetch))
                self.assertEqual(other.read_bytes(), b'keep')
                self.assertFalse(list(self.root.rglob('*.part.*')))
                if failed:
                    self.env['PAYLOAD'] = 'good'
                    self.assertEqual(self.execute(*args).returncode, 0)
                    self.assertEqual(cached.read_bytes(), self.dest.read_bytes())
                    self.assertEqual(self.dest.read_bytes(), b'good')

    def test_cache_reuse_concurrent_builds_and_changed_hash(self):
        self.env['CAGE_DOWNLOAD_CACHE'] = str(self.root/'shared cache')
        self.mock('curl', '''
echo called >> calls
while [[ $1 != -o ]]; do shift; done
cat payload > "$2"''')
        rng = random.Random(20261218)
        for size in (0, 1, 63, 4096, 65537):
            with self.subTest(size=size):
                data = rng.randbytes(size)
                (self.root/'payload').write_bytes(data)
                digest = hashlib.sha256(data).hexdigest()
                def download(i):
                    return self.execute('download', self.root/f'file {i}', digest, f'https://fixture/{i}')
                calls = self.root/'calls'
                calls.write_text('')
                with ThreadPoolExecutor(4) as pool:
                    results = list(pool.map(download, range(4)))
                for i, result in enumerate(results):
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual((self.root/f'file {i}').read_bytes(), data)
                (self.root/'file 0').write_bytes(b'modified')
                (self.root/'payload').unlink()
                self.assertEqual(download(0).returncode, 0)
                self.assertEqual((self.root/'file 0').read_bytes(), data)
                self.assertEqual(calls.read_text().splitlines(), ['called'])

    def test_cache_publication_before_destination_write_failure(self):
        self.env['CAGE_DOWNLOAD_CACHE'] = str(self.root/'cache')
        args = ('download', self.dest, hashlib.sha256(b'verified').hexdigest(), 'https://fixture/file')
        self.dest.write_bytes(b'old')
        self.mock('cp', 'printf partial > "${!#}"; exit 1')
        for _ in range(2):
            self.assertNotEqual(self.execute(*args).returncode, 0)
            self.assertEqual(self.dest.read_bytes(), b'old')
            self.assertFalse(list(self.root.rglob('*.part.*')))
        (self.root/'cp').unlink()
        self.assertEqual(self.execute(*args).returncode, 0)
        self.assertEqual(self.dest.read_bytes(), b'verified')
        self.assertEqual(len((self.root/'routes').read_text().splitlines()), 4)

    def test_cache_key_cannot_escape_cache(self):
        self.env['CAGE_DOWNLOAD_CACHE'] = str(self.root/'cache')
        for key in ('', '../archive', 'a'*63, '0'*65, 'x'*64):
            self.assertNotEqual(self.execute('download', self.dest, key, 'https://fixture/file').returncode, 0)
        self.assertFalse((self.root/'routes').exists())
        self.assertFalse(self.dest.exists())

    def test_killed_download_and_interrupted_recovery(self):
        cache = self.root/'cache'
        self.env['CAGE_DOWNLOAD_CACHE'] = str(cache)
        args = ('download', self.dest, hashlib.sha256(b'good').hexdigest(), 'https://fixture/file')
        self.dest.write_bytes(b'old')
        self.mock('curl', '''
while [[ $1 != -o ]]; do shift; done
printf partial > "$2"
echo pending >&"$READY"
exec /bin/sleep 15''')
        for _ in range(2):
            reader, writer = os.pipe()
            with os.fdopen(reader, 'rb') as ready, os.fdopen(writer, 'wb'), subprocess.Popen(
                    [SCRIPT, *args], cwd=self.root, env=dict(self.env, READY=str(writer)), pass_fds=(writer,),
                    start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
                try:
                    self.assertTrue(select.select([ready], [], [], 5)[0])
                    self.assertEqual(ready.readline(), b'pending\n')
                finally:
                    os.killpg(process.pid, signal.SIGKILL)
            self.assertEqual(self.dest.read_bytes(), b'old')
            self.assertFalse((cache/args[2]).exists())
            self.assertEqual(len(list(cache.glob('*.part.*'))), 1)
        self.mock('curl', 'while [[ $1 != -o ]]; do shift; done; printf good > "$2"')
        self.assertEqual(self.execute(*args).returncode, 0)
        self.assertEqual(self.dest.read_bytes(), b'good')
        self.assertEqual((cache/args[2]).read_bytes(), b'good')
        self.assertFalse(list(cache.glob('*.part.*')))
