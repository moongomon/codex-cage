import itertools
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import receipts
import related_tests as selector


class Results(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)

    def test_inputs_and_expiration(self):
        src = self.root / "test"
        src.write_text("a")
        with patch.object(receipts.shutil, "which", return_value=None):
            cache = receipts.Receipts(self.root)
            path = cache.path(self.root, ("bun", "test", "a"))
            self.assertFalse(cache.hit(path))
            cache.save([path])
            self.assertTrue(receipts.Receipts(self.root).hit(path))
            self.assertFalse(cache.hit(cache.path(self.root, ("bun", "test", "b"))))
            for value in ("", "A", "a "):
                src.write_text(value)
                self.assertFalse(receipts.Receipts(self.root).hit(path))
            src.write_text("a")
            with patch.dict(os.environ, TEST_CHANGE="fixture"):
                self.assertFalse(receipts.Receipts(self.root).hit(path))
            os.utime(path, (1, 1))
            self.assertFalse(cache.hit(path))
            path.write_bytes(b"\xff")
            self.assertFalse(cache.hit(path))
            src.unlink()
            cache.save([path])
            self.assertEqual(path.read_bytes(), b"\xff")

    def test_all_two_step_retries(self):
        cmd = ("bun", "test", "fixture")
        with patch.object(selector, "ROOT", self.root), patch.object(receipts, "snapshot", return_value="fixed"):
            path = receipts.Receipts(self.root).path(self.root, cmd)
            for first, second in itertools.product(("pass", "fail", "interrupt", "fresh", "ci"), repeat=2):
                path.unlink(missing_ok=True)
                valid = False
                for action in (first, second):
                    forced = action in ("ci", "fresh")
                    run = forced or not valid
                    error = {"fail": subprocess.CalledProcessError(1, cmd),
                             "interrupt": KeyboardInterrupt()}.get(action)
                    real = subprocess.run
                    def execute(args, **kw):
                        if args != cmd:
                            return real(args, **kw)
                        calls.append(args)
                        if error:
                            raise error
                    calls = []
                    with patch.object(subprocess, "run", side_effect=execute):
                        try:
                            selector.run_commands([(self.root, cmd)], local=action != "ci", fresh=action == "fresh")
                        except (KeyboardInterrupt, subprocess.CalledProcessError) as caught:
                            self.assertIs(caught, error)
                    self.assertEqual(len(calls), int(run))
                    if run and action != "ci":
                        valid = error is None
                    self.assertEqual(path.exists(), valid)

    def test_excludes_setup_and_browser_and_cli(self):
        for cmd in (("docker", "compose"), ("bun", "build"), ("bun", "install"),
                    ("bun", "tests/ui-pages.e2e.mjs"), ("bun", "run", "check")):
            self.assertFalse(receipts.cacheable(cmd))
