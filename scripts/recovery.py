"""Run the optional, administrator-mounted setup and foreground service."""

import json
import os
import signal
import stat
import subprocess
import sys
from pathlib import Path

CONFIG = '/etc/cage/recovery.json'
ROOTS = (Path('/workspace'), Path('/home/dev'))
ENV = {
    'HOME': '/home/dev',
    'USER': 'dev',
    'LOGNAME': 'dev',
    'LANG': 'en_US.UTF-8',
    'PATH': '/usr/local/bin:/usr/bin:/bin:/opt/bun/bin',
}
SETUP_SECONDS = 600


def load():
    try:
        fd = os.open(CONFIG, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, 'rb') as stream:
        mode = os.fstat(fd).st_mode
        if not stat.S_ISREG(mode) or mode & 0o022 or not os.fstatvfs(fd).f_flag & os.ST_RDONLY:
            raise ValueError('expected a read-only file mount')
        config = json.load(stream)
    if not isinstance(config, dict) or not isinstance(config.get('directory'), str):
        raise TypeError('expected a directory')
    commands = config.keys() - {'directory'}
    if not commands or not commands <= {'setup', 'service'}:
        raise ValueError('expected setup or service')
    for key in commands:
        args = config[key]
        if (
            not isinstance(args, list)
            or not args
            or not all(isinstance(arg, str) and '\x00' not in arg for arg in args)
            or not args[0].strip()
        ):
            raise ValueError('expected a command array')
    return config


def main():
    phase = 'configuration'
    try:
        config = load()
        if config is None:
            return 0
        if os.geteuid() == 0:
            raise PermissionError('refusing root')
        if not Path(config['directory']).is_absolute():
            raise ValueError('expected an absolute path')
        os.chdir(config['directory'])
        directory = Path.cwd()
        if not any(directory.is_relative_to(root) for root in ROOTS):
            raise ValueError('expected a persistent project directory')
        if 'setup' in config:
            phase = 'setup'
            print('cage-recovery: starting setup', flush=True)
            result = subprocess.run(config['setup'], env=ENV, timeout=SETUP_SECONDS, check=False)
            if result.returncode:
                print(f'cage-recovery: setup exited with {result.returncode}', file=sys.stderr)
                return 1
            print('cage-recovery: setup complete', flush=True)
        if 'service' in config:
            phase = 'service'
            print('cage-recovery: starting service', flush=True)
            os.execvpe(config['service'][0], config['service'], ENV)
        return 0
    except subprocess.TimeoutExpired:
        print('cage-recovery: setup timed out', file=sys.stderr, flush=True)
        # Supervisor starts us in a dedicated group. Kill leftover installers too.
        if os.getpgrp() == os.getpid():
            os.killpg(os.getpid(), signal.SIGKILL)
        return 1
    except (OSError, TypeError, ValueError, RecursionError) as error:
        print(f'cage-recovery: {phase} failed ({type(error).__name__})', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
