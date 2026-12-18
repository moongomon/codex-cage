"""Local receipts for repeated offline test commands in a trusted checkout."""
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import time


def cacheable(cmd):
    return (cmd[:3] == ("python3", "-m", "unittest") or cmd[:2] == ("bun", "test")
            or cmd == ("bun", "tests/memory-quality.mjs"))


def snapshot(root):
    """Hash source, fixtures and installed dependencies. Do not store paths or environment values."""
    digest = hashlib.sha256()
    def add(value):
        digest.update(os.fsencode(value) + b"\0")

    def include(path):
        add(path)
        if path.is_symlink():
            add(os.readlink(path))
        stat = path.stat()
        add(str(stat.st_mode))
        if path.is_file():
            with path.open("rb") as f:
                digest.update(hashlib.file_digest(f, "sha256").digest())

    add(platform.platform())
    add(json.dumps(sorted(os.environ.items())))
    names = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=root)
    for name in sorted(names.split(b"\0")):
        if name:
            include(root / os.fsdecode(name))
    modules = root / "webui/node_modules"
    for path in sorted(modules.rglob("*")):
        include(path)
    for name in ("python3", "bun", "git", "codex", "node", "bash"):
        executable = shutil.which(name)
        if executable:
            include(Path(executable))
    return digest.hexdigest()


class Receipts:
    def __init__(self, root):
        self.root = root
        git = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=root)
        self.directory = Path(os.fsdecode(git).strip()) / "cage-test-results"
        self.directory.mkdir(mode=0o700, exist_ok=True)
        self.inputs = snapshot(root)

    def path(self, cwd, cmd):
        name = hashlib.sha256(json.dumps([str(cwd), cmd]).encode()).hexdigest()
        return self.directory / name

    def hit(self, path):
        try:
            age = time.time() - path.stat().st_mtime
            return 0 <= age < 86400 and path.read_text() == self.inputs
        except (OSError, ValueError):
            return False

    def save(self, paths):
        if not paths or snapshot(self.root) != self.inputs:
            return
        for path in paths:
            with tempfile.NamedTemporaryFile("w", dir=self.directory, delete=False) as f:
                f.write(self.inputs)
            os.replace(f.name, path)
        for old in self.directory.iterdir():
            if old.is_file() and time.time() - old.stat().st_mtime > 86400:
                old.unlink(missing_ok=True)
