"""Install workstation storage guidance in the effective Codex user instructions."""
import fcntl
import os
from pathlib import Path
import stat
import tempfile

BEGIN = '<!-- cage:storage -->'
END = '<!-- /cage:storage -->'
TEMPLATE = Path(__file__).with_name('storage-guidance.md')
APP = Path('/app') if TEMPLATE.parent == Path('/usr/local/lib') else TEMPLATE.parent.parent / 'webui'
PLUGINS = sorted((APP / 'plugins').glob('*/guidance.md'))
GUIDANCE = BEGIN + '\n' + '\n\n'.join(
    path.read_text(encoding='utf-8').rstrip() for path in [TEMPLATE, *PLUGINS]
) + '\n' + END


def render(original):
    if BEGIN not in original and END not in original:
        return GUIDANCE + ('\n\n' if original else '\n') + original
    if original.count(BEGIN) != 1 or original.count(END) != 1 or original.index(END) < original.index(BEGIN):
        raise ValueError('Ambiguous storage guidance markers')
    return original[:original.index(BEGIN)] + GUIDANCE + original[original.index(END) + len(END):]


def install(home):
    # Serialize simultaneous starts without creating a permanent lock file.
    directory = os.open(home, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        for name in ('AGENTS.override.md', 'AGENTS.md'):
            path = home / name
            if path.is_symlink():
                raise ValueError('Cannot replace linked instructions')
            if path.exists():
                info = path.stat()
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise ValueError('Expected standalone instructions')
                data = path.read_bytes()
                if name == 'AGENTS.override.md' and not data.strip():
                    continue
                mode = stat.S_IMODE(info.st_mode) & 0o777
                break
        else:
            data, mode = b'', 0o600
        new = render(data.decode()).encode()
        if data == new:
            return False
        with tempfile.NamedTemporaryFile(dir=home, delete=False) as temp:
            try:
                temp.write(new)
                temp.flush()
                os.fchmod(temp.fileno(), mode)
                os.fsync(temp.fileno())
                os.replace(temp.name, path)
                os.fsync(directory)
            finally:
                Path(temp.name).unlink(missing_ok=True)
        return True
    finally:
        os.close(directory)


if __name__ == '__main__':
    print('Storage guidance updated' if install(Path(os.environ.get('CODEX_HOME') or Path.home()/'.codex')) else 'Storage guidance current')
