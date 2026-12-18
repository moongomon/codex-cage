"""Offline checks for the build hooks and the deployed unit-test layout."""
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
RECIPE = (ROOT / "Dockerfile").read_text().replace("\\\n", " ")


class PluginImage(unittest.TestCase):
    def test_hooks(self):
        mount = "--mount=type=bind,source=webui/plugins,target=/tmp/cage-plugins,ro"
        for hook in ("install", "verify"):
            line, = [line for line in RECIPE.splitlines() if f'/{hook}.sh' in line]
            self.assertIn(mount, line)
            if hook == "verify":
                self.assertIn("--network=none", line)
            command = line.split(mount, 1)[1].replace("/tmp/cage-plugins", "./plugins")
            for count in (0, 1, 3):
                for fail in range(-1, count):
                    with self.subTest(hook=hook, count=count, fail=fail), tempfile.TemporaryDirectory() as tmp:
                        root = Path(tmp)
                        (root / "plugins/other/assets").mkdir(parents=True)
                        for i in range(count):
                            folder = root / "plugins" / str(i) / "assets"
                            folder.mkdir(parents=True)
                            (folder / f"{hook}.sh").write_text(
                                f'test "$1" = "./plugins/{i}/assets" || exit 2\n'
                                f'echo {i} >> calls\nexit {17 if i == fail else 0}\n')
                        result = subprocess.run(["bash", "-o", "pipefail", "-c", command], cwd=root, timeout=5)
                        self.assertEqual(result.returncode, 17 if fail >= 0 else 0)
                        log = root / "calls"
                        self.assertEqual(log.read_text().splitlines() if log.exists() else [],
                                         list(map(str, range(count if fail < 0 else fail + 1))))
                        self.assertTrue((root / "plugins/other/assets").is_dir())

    def test_unit_fixture_imports(self):
        # Deployed tests are mounted at /app/tests, outside the source checkout.
        self.assertIn("COPY docs/cage-plugins/v1/ /docs/cage-plugins/v1/", RECIPE)
        rules = (ROOT / ".dockerignore").read_text().splitlines()
        for test in (ROOT / "webui/tests").glob("*.test.*"):
            for path in re.findall(r"""['"]\.\./\.\./(docs/cage-plugins/v1/[^'"]+)['"]""", test.read_text()):
                self.assertTrue((ROOT / path).is_file(), path)
                self.assertIn("!" + path, rules)
