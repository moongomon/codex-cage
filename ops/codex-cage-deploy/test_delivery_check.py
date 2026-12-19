"""Offline preflight tests. Never inspect a live workstation."""
from contextlib import redirect_stdout
import io
import itertools
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import delivery_check as check

ROOT = Path(__file__).resolve().parents[2]


class TemporaryDeliveries(unittest.TestCase):
    def setUp(self):
        # TMPDIR can point inside a persistent mount that the probe must skip.
        tmp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.roots = [self.base / name for name in ('data', 'tmp', 'var')]

    def probe(self, *, setup=''):
        result = subprocess.run(
            [sys.executable, '-ISB', '-c', setup + check.PROBE, *self.roots],
            capture_output=True, timeout=3)
        self.assertEqual((result.stdout, result.stderr), (b'', b''))
        return result.returncode

    def test_missing_empty_links_pipes_and_other_mounts(self):
        self.assertEqual(self.probe(), 0)
        data, tmp, var = self.roots
        elsewhere = self.base/'elsewhere'
        elsewhere.mkdir()
        (elsewhere/'private.pdf').write_text('private')
        data.mkdir()
        (data/'nested').symlink_to(elsewhere)
        (data/'file').symlink_to(elsewhere/'private.pdf')
        os.mkfifo(data/'pipe.pdf')
        tmp.mkdir()
        (tmp/'ordinary.log').touch()
        self.assertEqual(self.probe(), 0)
        # Simulate a bind mount using a mountinfo record, then a volatile tmpfs.
        mounted = var/'saved files'
        mounted.mkdir(parents=True)
        (mounted/'delivery.pdf').touch()
        for path, kind, expected in [(var, 'ext4', 0), (mounted, 'ext4', 0), (mounted, 'tmpfs', 10)]:
            encoded = str(path).replace(' ', r'\040')
            line = f'40 30 0:43 / {encoded} rw - {kind} fixture rw\n'.encode()
            setup = f'import io\nopen = lambda *args: io.BytesIO({line!r})\n'
            self.assertEqual(self.probe(setup=setup), expected)
        self.assertEqual((elsewhere/'private.pdf').read_text(), 'private')

    def test_root_format_and_age_matrix(self):
        # Each root, extension class and age, including the exact cutoff.
        now = 2_000_000_000
        for root, suffix, age in itertools.product(
                self.roots, ['.PDF', '.xlsx', '.201', ''], [-1, 604800, 604801]):
            with self.subTest(root=root, suffix=suffix, age=age):
                folder = root/'nested'
                folder.mkdir(exist_ok=True, parents=True)
                path = folder/('sample' + suffix)
                path.write_bytes(b'private')
                os.utime(path, (now-age, now-age))
                risk = root == self.roots[0] or (suffix in {'.PDF', '.xlsx'} and age <= 604800)
                self.assertEqual(self.probe(setup=f'import time\ntime.time=lambda:{now}\n'), 10 if risk else 0)
                self.assertEqual(path.stat().st_mtime, now-age)
                self.assertEqual(path.read_bytes(), b'private')
                path.unlink()

    def test_generated_file_names_and_repeated_checks(self):
        rng = random.Random(20261219)
        data = self.roots[0]
        data.mkdir()
        for size in (1, 8, 60, 255):
            # Newline, dash and shell characters up to the filename limit.
            name = ''.join(rng.choice('\n\t -$&A') for _ in range(size))
            with self.subTest(seed=20261219, size=size, name=name):
                path = data/name
                payload = rng.randbytes(size - 1)
                path.write_bytes(payload)
                self.assertEqual([self.probe(), self.probe()], [10, 10])
                self.assertEqual(list(data.iterdir()), [path])
                self.assertEqual(path.read_bytes(), payload)
                path.unlink()
                self.assertEqual(self.probe(), 0)

    def test_directory_replaced_during_scan(self):
        data = self.roots[0]
        nested = data/'child'
        nested.mkdir(parents=True)
        (self.base/'private.pdf').touch()
        # Substitute a symlink between readdir and open. No access through it.
        setup = '''
import os
real_open=os.open
def swap(name, *args, **kwargs):
    if name == 'child':
        os.rmdir(name, dir_fd=kwargs['dir_fd'])
        os.symlink('../..', name, dir_fd=kwargs['dir_fd'])
    return real_open(name, *args, **kwargs)
os.open=swap
'''
        self.assertEqual(self.probe(setup=setup), 1)
        self.assertTrue(nested.is_symlink())
        nested.unlink()
        self.assertEqual(self.probe(), 0)
        nested.mkdir()
        (nested/'next').touch()
        self.assertEqual(self.probe(), 10)

    def test_worker_faults_recovery_and_total_budget(self):
        # A known risk takes precedence. An unavailable worker can never
        # suppress a later warning. Each invocation starts with fresh state.
        outcomes = (0, 10, 124, FileNotFoundError('private'), subprocess.TimeoutExpired('private', 4))
        def reply(outcome):
            return outcome if isinstance(outcome, Exception) else subprocess.CompletedProcess([], outcome)
        for pair in itertools.product(outcomes, repeat=2):
            with self.subTest(pair=pair), redirect_stdout(io.StringIO()) as log, \
                    patch.object(check.subprocess, 'run', side_effect=map(reply, pair)):
                check.warn_deliveries(['private-a', 'private-b'])
                expected = check.RISK if 10 in pair else check.UNKNOWN if any(pair) else ''
                self.assertEqual(log.getvalue().strip(), expected)
        with redirect_stdout(io.StringIO()) as log, patch.object(check.time, 'monotonic',
                side_effect=[10, 10, 14, 15]), patch.object(check.subprocess, 'run',
                return_value=reply(0)) as docker:
            check.warn_deliveries(['private'] * 500)
            self.assertEqual(log.getvalue().strip(), check.UNKNOWN)
            self.assertEqual([call.kwargs['timeout'] for call in docker.call_args_list], [4, 1])

    def test_actual_update_with_fake_docker(self):
        # The launcher must continue even after a stuck probe, preserve a
        # subsequent Compose failure, and run a new probe on the next update.
        def script(name, body):
            path = self.base/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('#!/bin/bash\nset -eu\n' + body)
            path.chmod(0o755)
        shutil.copy(ROOT/'cage', self.base/'cage')
        helper = self.base/'ops/codex-cage-deploy/delivery_check.py'
        helper.parent.mkdir(parents=True)
        shutil.copy(check.__file__, helper)
        (self.base/'.env').write_text('keep')
        script('git', 'exit 0')
        script('scripts/network-retry.sh', 'exit 0')
        script('scripts/fetch-vendor.sh', 'exit 0')
        script('docker', '''
case "$1 $2" in
  "compose ps") echo "$ID" ;;
  "exec "*)
    echo 'private name' >&2
    echo 'private output'
    echo check >>events
    shift 2
    if [[ $MODE == hang ]]; then exec sleep 15; fi
    if [[ $MODE == failed ]]; then exit 1; fi
    exec "${@:1:$#-3}" "$PWD/data" "$PWD/tmp" "$PWD/var" ;;
  "compose up") echo up >>events; echo switching; exit "$STATUS" ;;
esac''')
        self.roots[0].mkdir()
        report = self.roots[0]/'private.pdf'
        report.write_text('keep')
        expected = []
        for worker, mode, status, warning in [
                ('', 'none', 0, ''), ('-private', 'none', 0, check.UNKNOWN),
                ('a'*12, 'hang', 0, check.UNKNOWN), ('b'*12, 'failed', 17, check.UNKNOWN),
                ('c'*64, 'normal', 0, check.RISK)]:
            with self.subTest(mode=mode):
                env = dict(PATH=f'{self.base}:'+os.environ['PATH'], MODE=mode, STATUS=str(status), ID=worker)
                before = time.monotonic()
                result = subprocess.run(['./cage', 'update'], cwd=self.base, env=env,
                                        text=True, capture_output=True, timeout=8)
                self.assertLess(time.monotonic()-before, 7)
                self.assertEqual(result.returncode, status, result.stderr)
                self.assertEqual(result.stderr, '')
                self.assertEqual(result.stdout.splitlines(), ([warning] if warning else []) + ['switching'])
                if mode != 'none':
                    expected.append('check')
                expected.append('up')
                self.assertEqual((self.base/'events').read_text().splitlines(), expected)
                self.assertEqual(report.read_text(), 'keep')
                self.assertEqual((self.base/'.env').read_text(), 'keep')
