"""Shared-home layout. Run as the workstation user, never as host root."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import tempfile
import uuid
from contextlib import contextmanager

SKILLS = '/home/dev/.codex/skills'
LEGACY = '/run/cage-original'
LINKS = ('AGENTS.md', 'generated_images')
MARK = '.cage-volume-id'
STATE = '.cage-before-sharing'


def directory(path):
    if path.is_symlink():
        raise ValueError('Unexpected link: ' + path.name)
    path.mkdir(mode=0o700, exist_ok=True)
    return path


@contextmanager
def locked(home):
    folder = directory(home/'.cage-shared')
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield folder
    finally:
        os.close(fd)


def atomic(path, text):
    if path.is_symlink():
        raise ValueError('Unexpected link: ' + path.name)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(text.encode())
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def signature(root):
    import stat
    digest = hashlib.sha256()
    for p in [root, *sorted(root.rglob('*'))]:
        mode = p.lstat().st_mode
        if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
            raise ValueError('Special file in migration source')
        digest.update(os.fsencode(p.relative_to(root)) + b'\0' + str(mode).encode() + b'\0')
        if stat.S_ISREG(mode):
            with p.open('rb') as f:
                digest.update(hashlib.file_digest(f, 'sha256').digest())
    return digest.digest()


def migrate(source, dest, *, skills=False):
    if source.is_symlink():
        raise ValueError('Unexpected source link')
    if not source.exists():
        return
    for item in sorted(source.iterdir()):
        if skills and (item.name.startswith('.') or not (item/'SKILL.md').is_file()):
            continue
        target = dest/item.name
        before = signature(item)
        if target.is_symlink():
            raise ValueError('Unexpected destination link')
        if target.exists():
            if before != signature(target):
                raise ValueError('Shared content conflict: ' + item.name)
            continue
        with tempfile.TemporaryDirectory(dir=dest, prefix='.import-') as stage:
            draft = Path(stage)/'item'
            if item.is_dir():
                shutil.copytree(item, draft, symlinks=True)
            else:
                shutil.copy2(item, draft, follow_symlinks=False)
            if signature(draft) != before or signature(item) != before:
                raise ValueError('Source changed during migration')
            if target.exists() or target.is_symlink():
                raise ValueError('Concurrent creation')
            draft.rename(target)


def instructions(source, shared):
    from storage_guidance import BEGIN, END, render
    if shared.is_symlink() or (source is not None and source.is_symlink()):
        raise ValueError('Unexpected instruction link')
    text = render(shared.read_text() if shared.exists() else '')
    if source is not None and source.exists():
        old = render(source.read_text())
        custom = (old.split(BEGIN)[0] + old.split(END)[1]).strip()
        if custom and ('\n\n' + custom + '\n\n') not in ('\n\n' + text.strip() + '\n\n'):
            text = text.rstrip() + '\n\n' + custom + '\n'
    if not shared.exists() or text != shared.read_text():
        atomic(shared, text)


def volume(shared, skills):
    a, b = shared/MARK, skills/MARK
    if a.is_symlink() or b.is_symlink():
        raise ValueError('Invalid volume marker')
    if not a.exists():
        if b.exists():
            raise ValueError('Skills already belong to another home')
        atomic(a, uuid.uuid4().hex)
    if not b.exists() and not (shared/'.paired').exists():
        atomic(b, a.read_text())
    if not b.exists() or a.read_text() != b.read_text():
        raise ValueError('Wrong shared skills volume')
    if not (shared/'.paired').exists():
        atomic(shared/'.paired', '1')


def check_override(private):
    override = private/'AGENTS.override.md'
    if override.is_symlink() or (override.exists() and override.read_text().strip()):
        raise ValueError('Private AGENTS.override.md would shadow shared instructions')


def setup(home, legacy):
    private = home/'.codex'
    check_override(private)
    with locked(home) as shared:
        skills = private/'skills'
        if skills.is_symlink() or not skills.is_dir():
            raise ValueError('Missing skill mount')
        volume(shared, skills)
        backup = directory(private/STATE)
        done = backup/'.skills-imported'
        if done.is_symlink():
            raise ValueError('Invalid import receipt')
        if not done.exists():
            if not legacy.is_dir() or legacy.is_symlink():
                raise ValueError('Missing original volume')
            migrate(legacy/'skills', skills, skills=True)
            atomic(done, (shared/MARK).read_text())
        directory(shared/'generated_images')
        for name in LINKS:
            path, original, dest = private/name, backup/name, shared/name
            if path.is_symlink():
                if path.readlink() != dest:
                    raise ValueError('Unrecognized private link')
                if name == 'AGENTS.md':
                    instructions(None, dest)
                continue
            if original.is_symlink() or (original.exists() and path.exists()):
                raise ValueError('Both backup and new data exist: ' + name)
            source = original if original.exists() else path
            if name == 'AGENTS.md':
                instructions(source, dest)
            else:
                migrate(source, dest)
            if path.exists():
                path.rename(original)
            try:
                path.symlink_to(dest)
            except OSError:
                if original.exists() and not os.path.lexists(path):
                    original.rename(path)
                raise
        check(home)


def rollback(home):
    private = home/'.codex'
    with locked(home) as shared:
        if (private/STATE).is_symlink():
            raise ValueError('Invalid backup')
        (private/STATE/'.skills-imported').unlink(missing_ok=True)
        for name in reversed(LINKS):
            path, original = private/name, private/STATE/name
            if path.is_symlink() and path.readlink() == shared/name:
                path.unlink()
            if original.exists():
                if os.path.lexists(path):
                    raise ValueError('Refusing to overwrite local edits')
                original.rename(path)


def check(home):
    shared, private = home/'.cage-shared', home/'.codex'
    check_override(private)
    receipt = private/STATE/'.skills-imported'
    if (private/STATE).is_symlink() or receipt.is_symlink() or not receipt.is_file():
        raise ValueError('Missing import receipt')
    skills = private/'skills'
    if shared.is_symlink() or skills.is_symlink() or not (shared/'.paired').is_file():
        raise ValueError('Incomplete shared home')
    for root in (skills, shared):
        if (root/MARK).is_symlink() or not os.access(root, os.W_OK):
            raise ValueError('Invalid shared directory')
    if not (shared/MARK).read_text() or not receipt.read_text() == (shared/MARK).read_text() == (skills/MARK).read_text():
        raise ValueError('Skills volume mismatch')
    for name in LINKS:
        dest = shared/name
        if ((private/name).readlink() != dest or dest.is_symlink() or
                not (dest.is_file() if name == 'AGENTS.md' else dest.is_dir()) or
                not os.access(dest, os.W_OK)):
            raise ValueError('Invalid shared path: ' + name)


def mounts(home):
    mounted = {line.split()[4]: line.split()[5].split(',') for line in Path('/proc/self/mountinfo').read_text().splitlines()}
    if not {str(home), str(home/'.codex'), SKILLS, LEGACY} <= mounted.keys():
        raise ValueError('Required shared-home mounts are missing')
    if 'ro' not in mounted[LEGACY] or not Path(LEGACY).samefile(home/'.codex'):
        raise ValueError('Original mount must be a read-only alias of this account')
    if 'rw' not in mounted[SKILLS]:
        raise ValueError('Skills must be writable')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('setup','check','rollback'))
    action = parser.parse_args().action
    home = Path.home()
    if action == 'rollback':
        rollback(home)
    else:
        mounts(home)
        if action == 'setup':
            setup(home, Path(LEGACY))
        else:
            check(home)
