"""Offline checks for the build hooks and the deployed unit-test layout."""
import hashlib
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
RECIPE = (ROOT / "Dockerfile").read_text().replace("\\\n", " ")


class PluginImage(unittest.TestCase):
    def stage_assets(self, root):
        stage, = [line for line in RECIPE.splitlines() if 'source=webui/plugins,' in line]
        command = stage.split(',ro', 1)[1].replace('/tmp/plugins', shlex.quote(str(root/'source')))
        command = command.replace('/tmp/plugin-assets', shlex.quote(str(root/'plugins')))
        subprocess.run(['sh', '-c', command], cwd=root, check=True, timeout=5)

    def test_only_asset_changes_reach_build_hooks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root/'source'
            source.mkdir()
            self.stage_assets(root)
            self.assertFalse(list((root/'plugins').iterdir()))
            for plugin in ('a', 'two words'):
                folder = source/plugin/'assets'/'nested'
                folder.mkdir(parents=True)
                (folder/'data').write_text(plugin)

            def snapshot():
                shutil.rmtree(root/'plugins')
                self.stage_assets(root)
                return {str(path.relative_to(root/'plugins')): path.read_text()
                        for path in (root/'plugins').rglob('*') if path.is_file()}

            first = snapshot()
            self.assertEqual(first, {f'{p}/assets/nested/data': p for p in ('a', 'two words')})
            (source/'a'/'plugin.js').write_text('unrelated')
            self.assertEqual(snapshot(), first)
            (source/'a'/'assets'/'nested'/'data').write_text('updated')
            self.assertEqual(snapshot(), dict(first, **{'a/assets/nested/data': 'updated'}))

    def test_hooks(self):
        mount = "--mount=type=bind,from=plugin-inputs,source=/tmp/plugin-assets,target=/tmp/cage-plugins,ro"
        for hook in ("install", "verify"):
            line, = [line for line in RECIPE.splitlines() if f'/{hook}.sh' in line]
            self.assertIn(mount, line)
            if hook == "verify":
                self.assertIn("--network=none", line)
            command = line.split(mount, 1)[1].replace("/tmp/cage-plugins", "./plugins")
            command = command.replace("/var/cache/", "./")
            for count in (0, 1, 3):
                for fail in range(-1, count):
                    with self.subTest(hook=hook, count=count, fail=fail), tempfile.TemporaryDirectory() as tmp:
                        root = Path(tmp)
                        (root / "source/other/assets").mkdir(parents=True)
                        for i in range(count):
                            folder = root / "source" / str(i) / "assets"
                            folder.mkdir(parents=True)
                            (folder / f"{hook}.sh").write_text(
                                f'test "$1" = "./plugins/{i}/assets" || exit 2\n'
                                f'echo {i} >> calls\nexit {17 if i == fail else 0}\n')
                        self.stage_assets(root)
                        result = subprocess.run(["sh", "-c", command], cwd=root, timeout=5)
                        self.assertEqual(result.returncode, 17 if fail >= 0 else 0)
                        log = root / "calls"
                        self.assertEqual(log.read_text().splitlines() if log.exists() else [],
                                         list(map(str, range(count if fail < 0 else fail + 1))))
                        self.assertTrue((root / "source/other/assets").is_dir())

    def test_unit_fixture_imports(self):
        # Deployed tests are mounted at /app/tests, outside the source checkout.
        self.assertIn("COPY docs/cage-plugins/v1/ /docs/cage-plugins/v1/", RECIPE)
        rules = (ROOT / ".dockerignore").read_text().splitlines()
        for test in (ROOT / "webui/tests").glob("*.test.*"):
            for path in re.findall(r"""['"]\.\./\.\./(docs/cage-plugins/v1/[^'"]+)['"]""", test.read_text()):
                self.assertTrue((ROOT / path).is_file(), path)
                self.assertIn("!" + path, rules)

    def test_each_vendor_archive_is_required_and_executable(self):
        stage, = [line for line in RECIPE.splitlines() if 'source=vendor/' in line]
        self.assertNotIn('COPY vendor/', RECIPE)
        version, = re.findall(r'^ARG CODEX_VERSION=(.*)$', RECIPE, re.M)
        names = ('codex', 'codex-code-mode-host', 'codex-exec-server')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            command = stage.rsplit(',ro', 1)[1].replace('/tmp/', shlex.quote(tmp)+'/')
            for name in names:
                binary = root/(name+'-x86_64-unknown-linux-musl')
                binary.write_text(f'#!/bin/sh\necho {name} {version}\n')
                binary.chmod(0o600)
                with tarfile.open(root/(name+'.tar.gz'), 'w:gz') as archive:
                    archive.add(binary, arcname=binary.name)
            for broken in (None, *names):
                with self.subTest(broken=broken):
                    if broken:
                        path = root/(broken+'.tar.gz')
                        original = path.read_bytes()
                        path.write_bytes(b'broken')
                    result = subprocess.run(['sh', '-c', command], cwd=root, capture_output=True,
                                            env=dict(os.environ, CODEX_VERSION=version), timeout=5)
                    if broken:
                        self.assertNotEqual(result.returncode, 0)
                        path.write_bytes(original)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        for name in names:
                            self.assertEqual(subprocess.check_output([root/'bin'/name]).decode().strip(),
                                             f'{name} {version}')
                    shutil.rmtree(root/'bin')

    def test_offline_wheels_and_repair(self):
        # Tiny synthetic wheel. Only pip download can reach the fixture source.
        # No real index, system packages, plugin code or model downloads.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root/'source'
            source.mkdir()
            wheel = source/'demo-1.0-py3-none-any.whl'
            with zipfile.ZipFile(wheel, 'w') as archive:
                archive.writestr('demo.py', 'value = 42')
                archive.writestr('demo-1.0.dist-info/METADATA', 'Metadata-Version: 2.1\nName: demo\nVersion: 1.0\n')
                archive.writestr('demo-1.0.dist-info/WHEEL', 'Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
                archive.writestr('demo-1.0.dist-info/RECORD', '')
            digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
            (source/'memory-requirements.txt').write_text(f'demo==1.0 --hash=sha256:{digest}\n')
            (source/'memory-encoder.py').write_text('fixture')
            retry = root/'cage-retry'
            retry.write_text('''#!/bin/sh
set -eu
if [ "$1" = download ]; then printf model > "$2"; exit 0; fi
echo fetch >> calls
PIP_FIND_LINKS="$PWD/source" exec "$@"
''')
            retry.chmod(0o755)
            script = (ROOT/'webui/plugins/memory/assets/install.sh').read_text()
            script = script.replace('/opt/cage-memory', './image').replace('/usr/bin/python3', shlex.quote(sys.executable))
            env = dict(PATH=tmp+':'+os.environ['PATH'], HOME=tmp, PIP_CACHE_DIR=tmp+'/cache',
                       PIP_NO_INDEX='1', PIP_CONFIG_FILE=os.devnull)
            for state, requests in [('cold', 1), ('warm', 1), ('damaged', 2), ('warm', 2)]:
                with self.subTest(state=state):
                    if state == 'damaged':
                        cached, = (root/'cache').rglob(wheel.name)
                        cached.write_bytes(b'corrupt')
                    result = subprocess.run(['sh', '-c', script, 'install.sh', 'source'], cwd=root,
                                            env=env, capture_output=True, timeout=30)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual((root/'calls').read_text().splitlines(), ['fetch']*requests)
                    self.assertEqual((root/'image/lib/demo.py').read_text(), 'value = 42')
                    for name in ('model_quantized.onnx', 'tokenizer.json'):
                        self.assertEqual((root/'image'/name).stat().st_mode & 0o777, 0o644)
                    shutil.rmtree(root/'image')
