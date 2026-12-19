"""Acceptance criteria for administrator-enabled workspace recovery.

An unconfigured boot must leave projects alone. Only trusted configuration may
select work. A boot runs repeatable dependency setup before starting a foreground
service. Failed or interrupted setup must leave the service stopped and a later
boot can recover. A service crash must not start concurrent copies or leave a
restart loop at shutdown. Neither step may inherit privileged execution or
controller secrets. Unrelated projects and normal workstation access survive
absent, malformed or failing configuration.
"""

import configparser
import itertools
import json
import os
import random
import shlex
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONF = ROOT / 'scripts/recovery.supervisord.conf'
SCRIPT = ROOT / 'scripts/recovery.py'
# Exercise the image command with an isolated filesystem. Only the mount flag,
# fixture paths, clock budget and simulated root rejection differ from runtime.
HARNESS = """
import os, sys, types
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent))
import recovery
recovery.CONFIG = 'controller.json'
recovery.ROOTS = (Path.cwd()/'projects',)
recovery.SETUP_SECONDS = float(sys.argv[2])
if sys.argv[3] != 'writable':
    os.fstatvfs = lambda fd: types.SimpleNamespace(f_flag=os.ST_RDONLY)
if sys.argv[3] == 'root':
    os.geteuid = lambda: 0
sys.exit(recovery.main())
"""
PROBE = """
import json, os, sys
from pathlib import Path
assert os.getuid() != 0
assert 'NoNewPrivs:\\t1' in Path('/proc/self/status').read_text()
assert 'CODEX_WEBUI_PASSWORD' not in os.environ
assert 'CODEX_WEBUI_ACCESS_TOKEN' not in os.environ
with open('events','a') as events:
    print(json.dumps(sys.argv[1:]),file=events)
"""


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.project = self.base / 'projects' / 'project with spaces'
        self.project.mkdir(parents=True)
        self.other = self.project.parent / 'unrelated'
        self.other.write_text('untouched')
        self.config = self.base / 'controller.json'
        self.events = self.project / 'events'
        self.setup = ['python3', '-c', PROBE, 'setup']
        self.service = ['python3', '-c', PROBE, 'service']
        parser = configparser.ConfigParser()
        parser.read(CONF)
        self.program = parser['program:cage-recovery']
        self.command = shlex.split(self.program['command'])[:-1] + ['-c', HARNESS, str(SCRIPT)]

    def tearDown(self):
        self.assertEqual(self.other.read_text(), 'untouched')

    def write(self, **options):
        self.config.write_text(json.dumps({'directory': str(self.project)} | options))
        self.config.chmod(0o644)

    def boot(self, mode='readonly', seconds=5):
        return subprocess.Popen(
            [*self.command, str(seconds), mode],
            cwd=self.base,
            env={'CODEX_WEBUI_PASSWORD': 'fixture', 'CODEX_WEBUI_ACCESS_TOKEN': 'fixture'},
            start_new_session=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )

    def finish(self, success, **options):
        with self.boot(**options) as child:
            log = child.communicate(timeout=8)[0]
            self.assertEqual(child.returncode == 0, success, log)
            self.assertNotIn(b'fixture', log)

    def records(self):
        return (
            [json.loads(line) for line in self.events.read_text().splitlines()]
            if self.events.exists()
            else []
        )

    def test_image_and_shutdown_rules(self):
        recipe = (ROOT / 'Dockerfile').read_text()
        allowed = (ROOT / '.dockerignore').read_text().splitlines()
        self.assertIn('COPY scripts/recovery.py /usr/local/lib/', recipe)
        self.assertIn(
            'COPY scripts/recovery.supervisord.conf /etc/supervisor/conf.d/cage-recovery.conf', recipe
        )
        for path in (CONF, SCRIPT):
            self.assertIn('!' + str(path.relative_to(ROOT)), allowed)
        self.assertEqual(self.program['user'], 'dev')
        self.assertEqual(shlex.split(self.program['command'])[-1], '/usr/local/lib/recovery.py')
        for k in ('autostart', 'stopasgroup', 'killasgroup'):
            self.assertTrue(self.program.getboolean(k))
        self.assertFalse(self.program.getboolean('autorestart'))
        self.assertEqual(self.program.getint('startretries'), 0)

    def test_absent_or_untrusted_cannot_run(self):
        self.write(setup=self.setup, service=self.service)
        self.finish(False, mode='writable')
        self.finish(False, mode='root')
        self.config.chmod(0o666)
        self.finish(False)
        self.config.chmod(0o644)
        decoy = self.project / 'recovery.json'
        self.config.rename(decoy)
        self.finish(True)
        self.config.symlink_to(decoy)
        self.finish(False)
        self.config.unlink()
        os.mkfifo(self.config)
        self.finish(False)
        self.assertFalse(self.events.exists())

    def test_rules_validate_all_commands_before_any_execution(self):
        # Validation precedes setup. Absent, invalid and valid are disjoint.
        for setup, service in itertools.product((None, [], self.setup), (None, 'invalid', self.service)):
            with self.subTest(setup=bool(setup), service=bool(service)):
                self.events.unlink(missing_ok=True)
                self.write(**{k: v for k, v in [('setup', setup), ('service', service)] if v is not None})
                valid = setup != [] and service != 'invalid' and (setup or service)
                self.finish(bool(valid))
                self.assertEqual(self.records(), [v[-1:] for v in (setup, service) if v] if valid else [])
        link = self.project / 'escape'
        link.symlink_to(self.base)
        for bad in [
            {'service': ['']},
            {'service': ['bad\0']},
            {'service': ['node', False]},
            {'directory': str(link)},
            {'directory': 'projects'},
            {'typo': True},
        ]:
            self.write(setup=self.setup, **bad)
            self.finish(False)
        self.config.write_text('{"invalid"')
        self.finish(False)
        self.assertEqual(self.records(), [['setup'], ['service']])

    def test_generated_arguments_are_literal(self):
        rng = random.Random(832)
        args = ['', '$(touch injected)', '; touch injected', 'a' * 16384]
        args += [''.join(rng.choices(' a;#\n\\$\'"/中文', k=n)) for n in range(100)]
        self.write(setup=self.setup + args, service=self.service + args)
        self.finish(True)
        self.assertEqual(self.records(), [['setup', *args], ['service', *args]])
        self.assertFalse((self.project / 'injected').exists())

    def test_failures_and_rebuild_pairs(self):
        # Each boot is independent. All adjacent pairs must preserve prior data
        # and follow the current setup result, including two failed boots.
        expected = []
        for pair in itertools.product(('fail', 'ok'), repeat=2):
            for action in pair:
                setup = self.setup.copy()
                if action == 'fail':
                    setup[2] += '\nsys.exit(13)'
                self.write(setup=setup, service=self.service)
                self.finish(action == 'ok')
                expected.append(['setup'])
                if action == 'ok':
                    expected.append(['service'])
                self.assertEqual(self.records(), expected)

    def test_timeout_shutdown_and_rebuild(self):
        slow = self.setup.copy()
        slow[2] += '\nimport time; time.sleep(30)'
        self.write(setup=slow, service=self.service)
        self.finish(False, seconds=0.5)
        self.assertEqual(self.records(), [['setup']])
        self.write(setup=self.setup, service=['python3', '-c', slow[2], 'service'])
        with self.boot() as child:
            try:
                deadline = time.monotonic() + 5
                while len(self.records()) < 3 and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertEqual(self.records(), [['setup'], ['setup'], ['service']])
                self.assertIsNone(child.poll())
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                child.communicate(timeout=3)
            self.assertEqual(child.returncode, -signal.SIGTERM)
        self.write(setup=self.setup, service=self.service)
        self.finish(True)
        self.assertEqual(self.records(), [['setup'], ['setup'], ['service'], ['setup'], ['service']])
