import itertools
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import shared_home as sh


class SharedHome(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)

    def fixture(self, name):
        home = self.root/str(name)
        private = home/'.codex'
        legacy = home/'original'
        (private/'skills').mkdir(parents=True)
        (legacy/'skills').mkdir(parents=True)
        (private/'auth.json').write_text('private')
        return home, private, legacy

    def test_rule_matrix(self):
        for i, (kind, existing, override) in enumerate(itertools.product(
                ('skills','generated_images'), ('missing','equal','different','link'), (False,True))):
            with self.subTest(kind=kind, existing=existing, override=override):
                home, private, legacy = self.fixture(i)
                source = (legacy if kind=='skills' else private)/kind/'数据'
                source.mkdir(parents=True)
                (source/'SKILL.md').write_text('sample')
                (source/'extra').write_text('old')
                target = (private if kind=='skills' else home/'.cage-shared')/kind/source.name
                target.parent.mkdir(parents=True, exist_ok=True)
                if existing=='link':
                    target.symlink_to(source)
                elif existing!='missing':
                    sh.shutil.copytree(source, target)
                    if existing=='different':
                        (target/'extra').write_text('new')
                if override:
                    (private/'AGENTS.override.md').write_text('private rule')
                if override or existing in ('link','different'):
                    with self.assertRaises(ValueError):
                        sh.setup(home, legacy)
                    if existing=='different':
                        self.assertEqual((target/'extra').read_text(), 'new')
                    with self.assertRaises((ValueError,OSError)):
                        sh.check(home)
                else:
                    sh.setup(home, legacy)
                    sh.check(home)
                    self.assertEqual((target/'extra').read_text(),'old')
                self.assertEqual((source/'extra').read_text(),'old')
                self.assertEqual((private/'auth.json').read_text(),'private')
                self.assertFalse((home/'.cage-shared/auth.json').exists())

    def test_restart_and_rollback_sequences(self):
        for i, actions in enumerate(itertools.product(('setup','rollback','check'), repeat=3)):
            home, private, legacy = self.fixture(i)
            (private/'AGENTS.md').write_text('keep me')
            (private/'generated_images').mkdir()
            (private/'generated_images/image.png').write_bytes(b'art')
            shared = False
            for action in actions:
                if action=='setup':
                    sh.setup(home, legacy)
                    shared = True
                elif action=='rollback':
                    sh.rollback(home)
                    shared = False
                elif shared:
                    sh.check(home)
                else:
                    with self.assertRaises((ValueError,OSError)):
                        sh.check(home)
                self.assertEqual((private/'AGENTS.md').is_symlink(),shared)
                self.assertEqual((private/'AGENTS.md').read_text().count('keep me'),1)
                self.assertEqual((private/'generated_images/image.png').read_bytes(),b'art')

    def test_faults_and_recovery(self):
        for i, op in enumerate(('replace','rename','symlink_to')):
            home, private, legacy = self.fixture(i)
            (private/'AGENTS.md').write_text('old')
            for _ in range(2):
                with patch.object(os if op=='replace' else Path, op, side_effect=OSError('disk error')):
                    with self.assertRaises(OSError):
                        sh.setup(home, legacy)
            sh.setup(home, legacy)
            sh.check(home)
            (private/'skills'/sh.MARK).write_text('swapped')
            with self.assertRaises(ValueError):
                sh.setup(home, legacy)
            sh.rollback(home)
            self.assertEqual((private/'AGENTS.md').read_text(), 'old')

    def test_deleted_skill_and_rejoin(self):
        home, private, legacy = self.fixture('repeat')
        for name in ('.system','custom'):
            (legacy/'skills'/name).mkdir()
            (legacy/'skills'/name/'SKILL.md').write_text('test')
        sh.setup(home, legacy)
        self.assertFalse((private/'skills/.system').exists())
        sh.shutil.rmtree(private/'skills/custom')
        sh.setup(home, legacy)
        self.assertFalse((private/'skills/custom').exists())
        sh.rollback(home)
        (legacy/'skills/custom').rename(legacy/'skills/new')
        (private/'AGENTS.md').write_text('keep data')
        (home/'.cage-shared/AGENTS.md').write_text('Always keep data')
        sh.setup(home, legacy)
        self.assertTrue((private/'skills/new/SKILL.md').is_file())
        self.assertIn('\nkeep data\n',(private/'AGENTS.md').read_text())

    def test_generated_names(self):
        home, private, legacy = self.fixture('batch')
        for i in range(64):
            name = '图-' + ('a' * (i*3)) + str(i)
            d = private/'generated_images'/name
            d.mkdir(parents=True)
            (d/'file.png').write_bytes(bytes([i])*i)
        expected = {p.name:sh.signature(p) for p in (private/'generated_images').iterdir()}
        for _ in range(3):
            sh.setup(home, legacy)
            images = home/'.cage-shared/generated_images'
            self.assertEqual(images.stat().st_mode & 0o777, 0o700)
            self.assertEqual({p.name:sh.signature(p) for p in images.iterdir()}, expected)

    def test_mount_identity_and_access_rules(self):
        home, private, legacy = self.fixture('mounts')
        for alias, readonly, writable, complete in itertools.product((False, True), repeat=4):
            with self.subTest(alias=alias, readonly=readonly, writable=writable, complete=complete):
                original = str(private if alias else legacy)
                # Use an equivalent path to represent another mount of the same inode.
                if alias:
                    original = str(home) + '/./.codex'
                entries = [(str(home),'rw'), (str(private),'rw'),
                           (original,'ro' if readonly else 'rw')]
                if complete:
                    entries.append((sh.SKILLS,'rw' if writable else 'ro'))
                info = ''.join(f'1 2 3 / {path} {mode},nodev - ext4 dev rw\n' for path,mode in entries)
                with patch.object(sh,'LEGACY',original), patch.object(Path,'read_text',return_value=info):
                    if alias and readonly and writable and complete:
                        sh.mounts(home)
                    else:
                        with self.assertRaises(ValueError):
                            sh.mounts(home)
