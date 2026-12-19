import itertools
import random
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from storage_guidance import BEGIN, END, GUIDANCE, install, render


class StorageGuidance(unittest.TestCase):
    def test_paths_and_rebuild(self):
        for path in ('sandbox:/home/dev/Tasks/', '仅临时处理时不归档', '/home/dev/Tasks/', '/workspace', '/tmp', '/var/tmp', '/mnt/data'):
            self.assertIn(path, GUIDANCE)
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self.assertTrue(install(home))
            file = home / 'AGENTS.md'
            self.assertEqual(file.read_text(), GUIDANCE + '\n')
            inode = file.stat().st_ino
            self.assertFalse(install(home))
            self.assertEqual(file.stat().st_ino, inode)

    def test_scoped_memory_commands(self):
        for scope in ("project", "session"):
            self.assertIn("/remember " + scope + " ", GUIDANCE)
        for prefix in ("项目记住：", "会话记住："):
            self.assertNotIn(prefix, GUIDANCE)

    def test_priority_matrix(self):
        # Only a nonempty override wins. A file cannot be missing and nonempty.
        for base, override in itertools.product((None, '', '  ', 'custom\r\n', BEGIN+'old'+END), repeat=2):
            with self.subTest(base=base, override=override), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                choice = int(bool(override and override.strip()))
                files = [home/'AGENTS.md', home/'AGENTS.override.md']
                for path, text in zip(files, (base, override)):
                    if text is not None:
                        path.write_bytes(text.encode())
                install(home)
                for i, (path, old) in enumerate(zip(files, (base, override))):
                    data = path.read_bytes().decode() if path.exists() else None
                    if i != choice:
                        self.assertEqual(data, old)
                    else:
                        self.assertEqual(data.count(GUIDANCE), 1)
                        self.assertNotIn('old', data)
                        if old and BEGIN not in old:
                            self.assertTrue(data.endswith(old))

    def test_generated_user_text_and_upgrades(self):
        rng = random.Random(719)
        for size in [0, 1, 65536, *range(2, 100)]:
            text = ''.join(rng.choices('文件xZ  \r\n#🧪', k=size))
            with self.subTest(seed=719, size=size):
                updated = render(text)
                self.assertTrue(updated.endswith(text))
                self.assertEqual(render(updated), updated)
                self.assertEqual(render(text+BEGIN+'old'+END+text), text+GUIDANCE+text)

    def test_fault_and_competing_restarts(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = home/'AGENTS.md'
            path.write_text('custom')
            with patch('storage_guidance.os.replace', side_effect=OSError('disk full')):
                self.assertRaises(OSError, install, home)
            self.assertEqual(path.read_text(), 'custom')
            self.assertEqual(list(home.iterdir()), [path])
            with ThreadPoolExecutor(max_workers=6) as pool:
                self.assertEqual(sum(pool.map(install, [home]*24)), 1)
            self.assertEqual(path.read_text(), GUIDANCE+'\n\ncustom')

    def test_invalid_or_linked_instructions_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = home/'AGENTS.md'
            for text in (BEGIN, END, END+BEGIN, GUIDANCE*2):
                path.write_text(text)
                self.assertRaises(ValueError, install, home)
                self.assertEqual(path.read_text(), text)
            (home/'AGENTS.override.md').symlink_to(path)
            self.assertRaises(ValueError, install, home)
            self.assertEqual(path.read_text(), GUIDANCE*2)
