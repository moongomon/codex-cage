"""Checks for CI planning, isolated retries and cache invalidation."""
import itertools
import json
import os
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

import ci_groups as ci
import related_tests as selector


def checks(commands):
    """Count individual tests independent of grouping and build prerequisites."""
    for cmd in commands:
        if cmd[:2] == ("bun", "test"):
            yield from cmd[2:]
        elif cmd[:2] != ("bun", "build"):
            yield cmd


class Groups(unittest.TestCase):
    def assert_partition(self, paths, scopes):
        baseline = selector.plan(paths, scopes, ci=True)
        groups = ci.partition(baseline)
        self.assertEqual(len(groups), len({group["name"] for group in groups}))
        expected = Counter(checks(cmd for _, cmd in baseline))
        actual = Counter()
        for group in groups:
            commands = group["commands"]
            self.assertTrue(commands)
            browser = any(cmd[-1].endswith(".e2e.mjs") for cmd in commands)
            self.assertEqual(browser, group["browser"])
            self.assertEqual(any(cmd[0] == "bun" for cmd in commands), group["bun"])
            if browser:
                self.assertEqual(commands[0], ("bun", "build", "public/app.js",
                                                "--target=browser", "--outfile=public/app.bundle.js"))
                self.assertTrue(all(cmd[-1].endswith(".e2e.mjs") for cmd in commands[1:]))
            else:
                self.assertFalse(any(cmd[:2] == ("bun", "build") for cmd in commands))
            actual.update(checks(commands))
        self.assertEqual(actual, expected)
        self.assertEqual(set(actual.values()), {1} if actual else set())
        return groups

    def test_main_and_related_coverage(self):
        full = self.assert_partition(*selector.all_offline_inputs())
        self.assertGreaterEqual(sum(group["browser"] for group in full), 3)
        self.assertFalse(any("integration.test" in str(group) for group in full))
        self.assertEqual(self.assert_partition(["README.md"], []), [])
        for path in ("scripts/ci_groups.py", ".github/workflows/checks.yml",
                     "scripts/related_tests.py", "scripts/test_ci_groups.py"):
            groups = self.assert_partition([path], [])
            self.assertEqual(len(groups), 1)
            self.assertFalse(groups[0]["bun"])
            self.assertIn("test_ci_groups.py", str(groups))
        for path in ("webui/tests/fixture-outcomes.mjs", "webui/tests/enroll.e2e.mjs",
                     "scripts/account_broker.py", "docs/cage-plugins/v1/verify.mjs"):
            self.assert_partition([path], [])

    def test_all_scope_pairs_preserve_coverage_with_overlap(self):
        for a, b in itertools.combinations_with_replacement(selector.UNITS, 2):
            with self.subTest(scopes=(a, b)):
                groups = self.assert_partition([], [a, b, a])
                self.assertEqual(groups, ci.partition(selector.plan([], [b, a], ci=True)))

    def test_event_rules(self):
        for event, ref, base in itertools.product(
            ["push", "pull_request"], ["refs/heads/main", "refs/heads/topic"],
            ["", "0" * 40, "a" * 40]
        ):
            with self.subTest(event=event, ref=ref, base=base), \
                 patch.object(selector, "changes", return_value=(["README.md"], [])) as diff:
                groups = ci.select(event, ref, base)
                if event == "push" and ref == "refs/heads/main":
                    diff.assert_not_called()
                    self.assertEqual(groups, ci.partition(selector.plan(*selector.all_offline_inputs(), ci=True)))
                else:
                    diff.assert_called_once_with(base if base.startswith("a") else "new-branch")
                    self.assertEqual(groups, [])
        with patch.object(selector, "changes", return_value=(["unknown.sh"], [])):
            with self.assertRaises(ValueError):
                ci.select("pull_request", "refs/pull/1/merge", "b" * 40)

    def test_retry_only_failed_group_across_runner_restarts(self):
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder, "attempts")
            code = ("from pathlib import Path; import sys; "
                    "p = Path(sys.argv[1]); p.open('a').write(sys.argv[2]); "
                    "sys.exit(7 if sys.argv[2]=='B' and p.read_text().count('B') < 3 else 0)")
            def attempt(name):
                payload = [["python3", "-c", code, str(log), name]]
                return subprocess.run([sys.executable, str(Path(ci.__file__)), "run"],
                                      env={**os.environ, "COMMANDS": json.dumps(payload)},
                                      capture_output=True).returncode
            self.assertEqual([attempt(group) for group in "BACBB"], [7, 0, 0, 7, 0])
            self.assertEqual(log.read_text(), "BACBB")
            self.assertNotEqual(subprocess.run(
                [sys.executable, str(Path(ci.__file__)), "run"],
                env={**os.environ, "COMMANDS": "[]"}, capture_output=True).returncode, 0)
            self.assertEqual(log.read_text(), "BACBB")

    def test_frozen_matrix_and_dependency_versions(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder, "out")
            env = dict(os.environ, GITHUB_OUTPUT=str(output),
                       GITHUB_EVENT_NAME="push", GITHUB_REF="refs/heads/main")
            subprocess.run([sys.executable, str(Path(ci.__file__)), "plan"],
                           env=env, check=True, capture_output=True)
            values = dict(line.split("=", 1) for line in output.read_text().splitlines())
            self.assertEqual((values["selected"], values["bun"]), ("true", "true"))
            groups = json.loads(values["matrix"])["include"]
            self.assertEqual(sum(group["cli"] for group in groups), 1)
            for group in groups:
                commands = json.loads(group["commands"])
                needs_server = any("server.ts" in (selector.WEB / cmd[-1]).read_text()
                                   for cmd in commands if cmd[-1].endswith(".e2e.mjs"))
                self.assertEqual(group["cli"], needs_server)
            root = Path(folder)
            with patch.object(selector, "ROOT", root), patch.object(selector, "WEB", root):
                for cli, browser in itertools.product(["0.1.0", "2.3.4"], ["1.0.0", "1.0.1"]):
                    (root / "Dockerfile").write_text(f"ARG CODEX_VERSION={cli}\n")
                    (root / "bun.lock").write_text(f'"playwright-core@{browser}"')
                    self.assertEqual(ci.versions(), (cli, browser))
                (root / "Dockerfile").write_text("ARG CODEX_VERSION=latest")
                with self.assertRaises(ValueError):
                    ci.versions()
