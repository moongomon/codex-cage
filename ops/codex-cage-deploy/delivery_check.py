"""Advisory check for temporary deliverables in the old workstation."""
import re
import subprocess
import time

# The old image may predate this check. Run a self-contained, unprivileged
# probe there. Only an exit status crosses the boundary, never a file list.
ROOTS = ('/mnt/data', '/tmp', '/var/tmp')
PROBE = r'''
import os, re, sys, time

formats = tuple('.' + ext for ext in (
    'pdf doc docx ppt pptx xls xlsx odt ods odp csv tsv md txt html '
    'png jpg jpeg webp gif svg mp3 wav mp4 mov webm zip tar gz tgz 7z rar'
).split())
recent = time.time() - 7 * 86400
incomplete = False
# Bind mounts can have the same device ID as the parent. Ignore separately
# mounted storage, but still flag tmpfs, which also disappears on a restart.
with open('/proc/self/mountinfo', 'rb') as info:
    mounts = {re.sub(rb'\\([0-7]{3})', lambda m: bytes([int(m[1], 8)]), line.split()[4])
              for line in info if b' - tmpfs ' not in line}
mounts.discard(b'/')

def scan(parent, name, path, all_files):
    global incomplete
    try:
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            with os.scandir(fd) as entries:
                for entry in entries:
                    child = path + b'/' + os.fsencode(entry.name)
                    if child in mounts:
                        continue
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            scan(fd, entry.name, child, all_files)
                        elif entry.is_file(follow_symlinks=False):
                            if all_files or (entry.name.lower().endswith(formats)
                                    and entry.stat(follow_symlinks=False).st_mtime >= recent):
                                sys.exit(10)
                    except FileNotFoundError:
                        continue
        finally:
            os.close(fd)
    except FileNotFoundError:
        pass
    except OSError:
        incomplete = True

for index, root in enumerate(sys.argv[1:]):
    path = os.fsencode(root)
    if not os.path.islink(path) and not any(path == m or path.startswith(m + b'/') for m in mounts):
        scan(None, root, path, index == 0)
sys.exit(1 if incomplete else 0)
'''

RISK = ('Warning: temporary deliverables detected. Recreating the workstation may lose files. '
        'Keep a copy in /home/dev/Tasks/ or /workspace. '
        '警告：发现疑似临时交付文件，重建工作站可能丢失文件。请在挂载目录中保留副本。')
UNKNOWN = ('Warning: temporary file check incomplete. Recreating the workstation may lose files. '
           '警告：临时文件检查未完成，重建工作站可能丢失文件。')


def warn_deliveries(workers=None):
    """Share one deadline across accounts. With no IDs, resolve the local Compose service."""
    deadline = time.monotonic() + 5
    incomplete = False
    if workers is None:
        try:
            result = subprocess.run(
                ['docker', 'compose', 'ps', '--all', '-q', 'codex-workstation'],
                timeout=2, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            workers = result.stdout.split()
            if any(not re.fullmatch(rb'[0-9a-f]{12,64}', worker) for worker in workers):
                print(UNKNOWN, flush=True)
                return
        except (OSError, subprocess.SubprocessError):
            print(UNKNOWN, flush=True)
            return
    for worker in workers:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            incomplete = True
            break
        try:
            result = subprocess.run(
                ['docker', 'exec', worker, 'timeout', '-k', '1', '2', 'python3', '-ISB',
                 '-c', PROBE, *ROOTS],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=min(4, remaining))
            if result.returncode == 10:
                print(RISK, flush=True)
                return
            incomplete |= result.returncode != 0
        except (OSError, subprocess.SubprocessError):
            incomplete = True
    if incomplete:
        print(UNKNOWN, flush=True)


if __name__ == '__main__':
    warn_deliveries()
