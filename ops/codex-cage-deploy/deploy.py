#!/usr/bin/python3
"""Host-owned updater for one Forgejo main branch. Do not run inside the workstation."""
from continuation import Handoff, webui
from delivery_check import warn_deliveries
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(os.environ.get('DEPLOY_ROOT', os.getcwd()))
STATE = Path('/var/lib/codex-cage-deploy')
SOURCE = os.environ.get('DEPLOY_SOURCE')
APP, BROWSER = 'codex-workstation', 'codex-browser'
APP_TAG = os.environ.get('CAGE_IMAGE', 'local/codex-cage:latest')
BROWSER_TAG = 'lscr.io/linuxserver/chromium:latest'
STAGE_TAG = 'local/codex-cage:pending'
BACKUP_TAG = 'local/codex-cage:previous'
BROWSER_BACKUP = 'local/codex-cage-browser:previous'
PENDING = STATE / 'pending.json'
LAST = STATE / 'previous.json'
BLOCKED = STATE / 'failed-commit'
PAUSE = STATE / 'paused'
REF = 'refs/remotes/origin/main'
SHA = re.compile('[0-9a-f]{40}')
PROBE = """
set -eu
export HOST=127.0.0.1 PORT=8899 HOME=/tmp/smoke CODEX_HOME=/tmp/smoke/.codex CODEX_WEBUI_CWD=/tmp
mkdir -p "$CODEX_HOME"
test -x /usr/local/bin/codex-code-mode-host
test -x /usr/local/bin/codex-exec-server
/opt/bun/bin/bun server.ts >/tmp/probe.log 2>&1 &
for i in $(seq 1 40); do
  if curl -fs --max-time 2 http://127.0.0.1:8899/api/health | grep -q '"codex":true' &&
     curl -fs --max-time 2 -o /dev/null http://127.0.0.1:8899/; then exit 0; fi
  sleep 1
done
exit 1
"""


def log(*args):
    print(*args, flush=True)


def need(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*cmd, timeout=60, env=None, cwd=None, stream=False):
    result = subprocess.run(cmd, env=env, cwd=cwd or ROOT, timeout=timeout, check=True,
                            stdout=None if stream else subprocess.PIPE)
    return (result.stdout or b'').decode().strip()


def git(*args, **kw):
    return run('git', *args, **kw)


def write(path, data):
    tmp = path.with_suffix('.tmp')
    with tmp.open('w') as f:
        f.write(json.dumps(data) + '\n')
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def network_routes():
    proxy = os.getenv('DEPLOY_PROXY', '')
    routes = [('host proxy', proxy, 60)] if proxy else []
    return (routes + [('direct', '', 120)]) * 3


def route_env(env, proxy):
    result = {k:v for k,v in env.items() if k.lower() not in
              ('http_proxy','https_proxy','all_proxy','no_proxy')}
    if proxy:
        result.update(HTTPS_PROXY=proxy, HTTP_PROXY=proxy, https_proxy=proxy, http_proxy=proxy)
    else:
        result.update(NO_PROXY='*', no_proxy='*')
    return result


def build_options():
    # Docker's predefined proxy args are excluded from image history.
    proxy = os.getenv('DEPLOY_BUILD_PROXY', '')
    if not proxy:
        return []
    return ['--add-host','host.docker.internal:host-gateway',
            '--build-arg','HTTPS_PROXY='+proxy,'--build-arg','HTTP_PROXY='+proxy]


def fetch_once(proxy, seconds, env):
    return subprocess.run([
        'timeout','--kill-after=5s',str(seconds)+'s',
        'git','-c','http.version=HTTP/1.1','-c','credential.helper=',
        '-c','credential.username='+os.environ['DEPLOY_USER'],'-c','http.followRedirects=false',
        '-c','http.proxy='+proxy,'-c','http.lowSpeedLimit=1','-c','http.lowSpeedTime=20',
        'fetch','--quiet','--no-tags','--no-recurse-submodules',SOURCE,
        'refs/heads/main:'+REF],cwd=ROOT,env=env,stderr=subprocess.PIPE)


def fetch():
    env = dict(os.environ, LC_ALL='C', GIT_TERMINAL_PROMPT='0',
               GIT_ASKPASS=str(Path(__file__).resolve().with_name('askpass')))
    routes = network_routes()
    for index, (route, proxy, seconds) in enumerate(routes):
        started = time.monotonic()
        result = fetch_once(proxy, seconds, route_env(env,proxy))
        elapsed = round(time.monotonic()-started, 1)
        if result.returncode == 0:
            log('Fetched main via', route, 'in', elapsed, 'seconds')
            return git('rev-parse', REF)
        detail = result.stderr.decode(errors='replace')
        transient = result.returncode in (124,137) or re.search(
            r'could not resolve|failed to connect|connection (?:reset|refused|timed out)|'
            r'timeout|timed out|operation too slow|empty reply|early EOF|'
            r'TLS connection was non-properly terminated|recv failure|'
            r'(?:error: |HTTP |response )(?:408|429|50[0234])\b|curl (?:5|6|7|18|28|35|52|55|56|92)\b',
            detail, re.I)
        log('Git fetch via',route,'failed after',elapsed,'seconds, exit',result.returncode)
        if not transient or index == len(routes)-1:
            sys.stderr.write(detail)
            raise RuntimeError('Git fetch failed; refusing to use a cached ref')
        if routes[index+1][0] == routes[0][0]:
            time.sleep(2)


def verified(path, expected):
    if not path.is_file():
        return False
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest() == expected


def download_vendor(url, target, expected):
    routes = network_routes()
    for index,(route,proxy,_) in enumerate(routes):
        if index and route == routes[0][0]:
            time.sleep(2)
        log('Downloading',target.name,'via',route)
        try:
            run('curl','-q','-fsSL','--proto','=https','--proto-redir','=https',
                '--connect-timeout','12','--max-time','100','--speed-limit','1024',
                '--speed-time','25','-o',target,url,env=route_env(os.environ,proxy),timeout=110)
            if verified(target,expected):
                return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        target.unlink(missing_ok=True)
    raise RuntimeError('Vendor download or checksum failed: '+target.name)


def compose(*args, path=ROOT, timeout=60):
    override = ROOT / 'docker-compose.override.yml'
    files = ['-f', override] if override.is_file() else []
    return run('docker', 'compose', '--project-directory', ROOT, '--env-file', ROOT / '.env',
               '--project-name', APP, '-f', path / 'docker-compose.yml', *files, *args, timeout=timeout)


def config(path):
    # Resolve bind sources against the real deployment directory, even in staging.
    doc = json.loads(compose('config', '--format', 'json', path=path))
    services = doc['services']
    need(set(services) == {APP, BROWSER}, 'Unexpected service set')
    for name, tag in [(APP, APP_TAG), (BROWSER, BROWSER_TAG)]:
        service = services[name]
        need(service['container_name'] == name and service['image'] == tag, 'Unexpected service image/name')
        for volume in service['volumes']:
            need(volume['type'] == 'bind' and Path(volume['source']).exists(), 'Missing bind mount')
    need(services[BROWSER]['network_mode'] == 'service:' + APP, 'Browser network changed')
    return doc


def image(name):
    return run('docker', 'inspect', '-f', '{{.Image}}', name)


def image_commit(tag):
    # 镜像自己记着来源 commit。本地 HEAD 与远端一致时，仅凭这个标签判断要不要重建，
    # 因为 operator 可能先在宿主机提交过，此时 commit 相同但镜像从未为它构建。
    try:
        value = run('docker', 'image', 'inspect', '-f', '{{index .Config.Labels "cage.commit"}}', tag, timeout=20)
    except subprocess.CalledProcessError as error:
        log('Cannot read image source commit:', error)
        return ''
    return value if SHA.fullmatch(value) else ''


def stale_image(target):
    """从镜像记录的提交到目标提交之间，是否存在需要重建才能生效的文件。"""
    released = image_commit(APP_TAG)
    if released == target:
        return False
    if not released:
        # 没有来源标签时无法证明镜像就是这一版，只能重建一次。
        return True
    try:
        changed = git('diff','--name-only','--no-renames','-z',released,target).strip('\0').split('\0')
    except subprocess.CalledProcessError:
        # 标签指向的提交已不在仓库里，只能重建。
        return True
    return any(map(runtime, changed))


def info(name):
    return json.loads(run('docker', 'inspect', '-f',
                          '[{{json .Id}},{{json .State.Status}},{{json .HostConfig.NetworkMode}},'
                          '{{.RestartCount}},{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}]', name))


def healthy(expected, browser):
    a, b = info(APP), info(BROWSER)
    if (a[1] != 'running' or a[4] != 'healthy' or b[1] != 'running'
            or b[2] != 'container:' + a[0] or image(APP) != expected or image(BROWSER) != browser):
        return False
    status = run('docker', 'exec', APP, 'curl', '-fsS', '--max-time', '5',
                 'http://127.0.0.1:8899/api/health', timeout=10)
    if json.loads(status).get('codex') is not True:
        return False
    for url, accepted in [(os.getenv('DEPLOY_WEB_URL','http://127.0.0.1:8899/'), {'200','302','301','401'}),
                          (os.getenv('DEPLOY_BROWSER_URL','https://127.0.0.1:3001/'), {'200','401','302'})]:
        if run('curl', '-ksS', '--noproxy', '*', '-o', '/dev/null', '--max-time', '5',
               '-w', '%{http_code}', url, timeout=10) not in accepted:
            return False
    return (a[0], a[3], b[0], b[3])


def wait_ready(app, browser):
    end = time.monotonic() + 210
    previous = None
    while time.monotonic() < end:
        try:
            current = healthy(app, browser)
            if current and current == previous:
                return
            previous = current
        except (subprocess.SubprocessError, ValueError):
            previous = None
        time.sleep(10)
    raise RuntimeError('Health checks timed out')


def vendor(stage):
    # Parse the three checksums as data. Never run a fetched shell script as root.
    recipe = (stage / 'Dockerfile').read_text()
    version = re.search(r'^ARG CODEX_VERSION=([0-9]+\.[0-9]+\.[0-9]+)$', recipe, re.M)[1]
    manifest = (stage / 'scripts/fetch-vendor.sh').read_text().replace('${VERSION}', version)
    sums = dict(re.findall(r'\["([^"]+)"\]="([0-9a-f]{64})"', manifest))
    (stage / 'vendor').mkdir(exist_ok=True)
    active = set()
    for binary in ['codex', 'codex-code-mode-host', 'codex-exec-server']:
        archive = binary + '-x86_64-unknown-linux-musl.tar.gz'
        name = archive.replace('codex-', 'codex-' + version + '-', 1) if binary == 'codex' else archive
        cached = ROOT / 'vendor' / name
        target = stage / 'vendor' / name
        expected = sums[name]
        archive_cache = cached.parent / '.sha256' / expected
        active.add(expected)
        archive_cache.parent.mkdir(exist_ok=True)
        if verified(archive_cache, expected):
            shutil.copyfile(archive_cache, target)
        elif verified(cached, expected):
            shutil.copyfile(cached, target)
        else:
            url = 'https://github.com/openai/codex/releases/download/rust-v' + version + '/' + archive
            download_vendor(url,target,expected)
        target.chmod(0o644)
        need(verified(target, expected), 'Vendor changed: '+name)
        for dest in (archive_cache, cached):
            if verified(dest, expected):
                continue
            with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
                try:
                    shutil.copyfile(target, tmp.name)
                    need(verified(Path(tmp.name), expected), 'Invalid cache copy')
                    os.replace(tmp.name, dest)
                finally:
                    Path(tmp.name).unlink(missing_ok=True)
    trim_vendor_cache(archive_cache.parent, active)


def trim_vendor_cache(directory, active, limit=1024**3):
    # Only manage hash objects. Never remove operators' named archives or images.
    entries = []
    for path in directory.iterdir():
        if re.fullmatch('[0-9a-f]{64}', path.name) and not path.is_symlink() and path.is_file():
            if path.name in active:
                path.touch()
            entries.append((path.stat().st_mtime_ns, path, path.stat().st_size))
    total = sum(size for _, _, size in entries)
    for _, path, size in sorted(entries):
        if total <= limit:
            break
        if path.name not in active:
            path.unlink(missing_ok=True)
            total -= size


def probe(candidate):
    log('Isolated WebUI/Codex startup test')
    run('docker', 'run', '--rm', '--network=none', '--memory=1g', '--cpus=1',
        '--pids-limit=256', '--cap-drop=ALL', '--security-opt=no-new-privileges',
        '--entrypoint', '/bin/sh', '-w', '/app', candidate, '-ec', PROBE, timeout=145)


def unit_tests(candidate, stage):
    # Docker bind mounts point to staged tests only. No production directory or account.
    tests = stage / 'webui/tests'
    need(tests.is_dir() and not tests.is_symlink() and tests.resolve() == tests, 'Unexpected test path')
    log('Running isolated WebUI unit tests')
    run('docker', 'run', '--rm', '--network=none', '--memory=1400m', '--cpus=1.5',
        '--pids-limit=256', '--cap-drop=ALL', '--security-opt=no-new-privileges',
        '--entrypoint', '/bin/sh', '-w', '/app', '-v', str(tests) + ':/app/tests:ro',
        candidate, '-ec', 'export HOME=/tmp/tests; mkdir -p "$HOME"; '
        'timeout 900 /opt/bun/bin/bun run test:unit >/tmp/tests.log 2>&1 || '
        '{ tail -20 /tmp/tests.log; exit 1; }; tail -5 /tmp/tests.log', timeout=960, stream=True)


def ci_ready(target):
    """Optional public GitHub mirror. Never hand a private checkout or token to CI."""
    repo = os.getenv('DEPLOY_CHECKS_REPO', '')
    if not repo:
        return True
    need(re.fullmatch(r'[\w.-]+/[\w.-]+', repo) and SHA.fullmatch(target), 'Invalid checks configuration')
    url = (f'https://api.github.com/repos/{repo}/actions/workflows/checks.yml/runs'
           f'?head_sha={target}&event=push&branch=main&per_page=1')
    for _, proxy, _ in network_routes()[:2]:
        try:
            raw = run('curl', '-qfsS', '--max-time', '12', '--proto', '=https', url,
                      timeout=15, env=route_env(os.environ, proxy))
            result = json.loads(raw)['workflow_runs'][0]
            return all(result.get(k) == v for k, v in {
                'head_sha': target, 'event': 'push', 'head_branch': 'main',
                'status': 'completed', 'conclusion': 'success'}.items())
        except (subprocess.SubprocessError, OSError, ValueError, IndexError, KeyError, TypeError, AttributeError):
            continue
    return False


def candidate_key(target, stage):
    # Unknown or missing local bases still go through Docker's normal resolver.
    bases = re.findall(r'^FROM\s+(\S+)', (stage / 'Dockerfile').read_text(), re.M | re.I)
    try:
        base = run('docker','image','inspect','-f','{{.Id}}',bases[0])
        engine = run('docker','version','--format','{{.Server.Version}}/{{.Server.Os}}/{{.Server.Arch}}')
    except (IndexError, subprocess.CalledProcessError):
        return None
    if not re.fullmatch('sha256:[0-9a-f]{64}', base) or not engine:
        return None
    inputs = [target, base, engine, hashlib.sha256(Path(__file__).read_bytes()).hexdigest()]
    return hashlib.sha256(json.dumps(inputs).encode()).hexdigest()


def prepare_image(target, stage):
    # One host-owned, bounded receipt. A moving tag alone is never evidence of a pass.
    path = STATE / 'candidate.json'
    key = candidate_key(target, stage)
    candidate = None
    tested = False
    if key:
        try:
            saved = json.loads(path.read_text())
            image_id = saved['image']
            phase = saved['phase']
            if (saved['key'] == key and phase in ('built', 'tested')
                    and saved['digest'] == hashlib.sha256((key + image_id + phase).encode()).hexdigest()
                    and re.fullmatch('sha256:[0-9a-f]{64}', image_id)
                    and run('docker','image','inspect','-f','{{.Id}}',STAGE_TAG) == image_id
                    and image_commit(image_id) == target):
                candidate = image_id
                tested = phase == 'tested'
                log('Reusing candidate image', target)
        except (OSError, ValueError, TypeError, KeyError, subprocess.CalledProcessError):
            pass

    def record(phase):
        if key:
            digest = hashlib.sha256((key + candidate + phase).encode()).hexdigest()
            write(path, dict(key=key, image=candidate, phase=phase, digest=digest))

    if not candidate:
        path.unlink(missing_ok=True)
        vendor(stage)
        log('Building', target)
        run('docker','build',*build_options(),'--pull=false','--label','cage.commit='+target,
            '--tag',STAGE_TAG,'.',cwd=stage,timeout=1500,stream=True)
        candidate = run('docker','image','inspect','-f','{{.Id}}',STAGE_TAG)
        need(re.fullmatch('sha256:[0-9a-f]{64}', candidate) and image_commit(candidate) == target,
             'Candidate image label does not match target')
        record('built')
    if tested:
        log('Reusing isolated unit test success', target)
    else:
        unit_tests(candidate,stage)
        record('tested')
    probe(candidate)
    return candidate


def build(target):
    with tempfile.TemporaryDirectory(dir=STATE) as folder:
        stage = Path(folder)
        with tempfile.TemporaryFile() as blob:
            subprocess.run(['git','archive',target], cwd=ROOT, stdout=blob, check=True, timeout=60)
            blob.seek(0)
            subprocess.run(['tar','-xf','-','-C',stage], stdin=blob, timeout=60, check=True)
        before, after = config(ROOT), config(stage)
        # Only this two-container topology can be recovered automatically.
        for name in [APP, BROWSER]:
            for field in ['volumes','privileged','devices','cap_add','security_opt','network_mode',
                          'pid','ports','networks','build','entrypoint','command']:
                need(before['services'][name].get(field) == after['services'][name].get(field),
                     f'Host layout changed: {name}.{field}. Review on host before migration.')
        return prepare_image(target, stage)


def clean():
    need(not git('status','--porcelain','--untracked-files=all'), 'Local deployment files changed')
    for item in ['.env']:
        need((ROOT / item).is_file() and (ROOT / item).stat().st_size, 'Missing ' + item)
    need((ROOT / 'vendor').is_dir(), 'No vendor cache')


def recreate(app, browser):
    run('docker','image','tag',app,APP_TAG)
    need(run('docker','image','inspect','-f','{{.Id}}',BROWSER_TAG) == browser,
         'Chromium image tag changed')
    compose('up','-d','--no-build','--pull','never','--force-recreate',APP,BROWSER,timeout=240)
    wait_ready(app,browser)


def move_main(start, end):
    need(git('rev-parse','HEAD') == end, 'Unexpected deployment HEAD')
    if git('rev-parse','refs/heads/main') != end:
        git('update-ref','refs/heads/main',end,start)
    git('switch','--quiet','main')


def handoff():
    return Handoff(STATE, lambda method, **params: webui(APP,method,**params),write,log)


def recover(record):
    old, new = record['old'], record['new']
    log('Recovering last running release',old)
    clean()
    need(git('rev-parse','HEAD') in [old,new], 'Unexpected local commit')
    if git('rev-parse','HEAD') != old:
        git('switch','--quiet','--detach',old)
    move_main(new,old)
    app, browser = record['app'],record['browser']
    run('docker','image','tag',browser,BROWSER_TAG)
    warn_deliveries([APP])
    recreate(app,browser)
    BLOCKED.write_text(new)
    PENDING.unlink(missing_ok=True)
    handoff().finish()
    log('Restored',old,'and blocked deployment of',new)


def runtime(path):
    if path.startswith(('fonts/', 'docs/cage-plugins/v1/', 'webui/plugins/')):
        return True
    if path in ('scripts/storage_guidance.py', 'scripts/storage-guidance.md',
                'scripts/recovery.py', 'scripts/recovery.supervisord.conf'):
        return True
    if path in ['scripts/start.sh','scripts/network-retry.sh','scripts/fetch-vendor.sh','Dockerfile','.dockerignore','docker-compose.yml']:
        return True
    if path.startswith('proxy/'):
        return path.endswith('.conf')
    if path.startswith('webui/'):
        return not path.startswith(('webui/docs/','webui/tests/','webui/.github/')) and not path.endswith('.md')
    return False


def sync(mode):
    if PENDING.exists():
        if mode == '--check':
            raise RuntimeError('Unfinished deployment, recovery needed')
        recover(json.loads(PENDING.read_text()))
        return
    clean()
    need(git('branch','--show-current') == 'main', 'Expected main')
    old = git('rev-parse','HEAD')
    if mode == '--rollback':
        record = json.loads(LAST.read_text())
        need(old == record['new'], 'Previous release no longer matches HEAD')
        write(PENDING,record)
        recover(record)
        return
    if PAUSE.exists() and mode == '--sync':
        log('Deployment paused')
        return
    if mode == '--sync' and handoff().path.exists():
        handoff().finish()
        if handoff().path.exists():
            return
    target = fetch()
    need(SHA.fullmatch(target), 'Bad deployment ref')
    log('main:',target,'host:',old)
    app, browser = image(APP),image(BROWSER)
    if mode == '--sync' and target == old and not stale_image(target):
        return
    git('merge-base','--is-ancestor',old,target)
    need(not git('ls-tree','-r','--name-only',target,'--','.env','docker-compose.override.yml','proxy/clash-meta.yaml','vendor/'),
         'Refusing to replace private local files')
    need(healthy(app,browser), 'Existing services not healthy; refusing to replace')
    need(run('docker','image','inspect','-f','{{.Id}}',BROWSER_TAG) == browser,
         'Browser tag differs from running image')
    if mode == '--check':
        build(target)
        warn_deliveries([APP])
        log('Preflight passed; no checkout or restart')
        return
    if BLOCKED.exists() and BLOCKED.read_text().strip() == target:
        log('Previously failed release remains blocked',target)
        return
    paths = git('diff','--name-only','--no-renames','-z',old,target).strip('\0').split('\0')
    stale = stale_image(target)
    if not any(map(runtime,paths)) and not stale:
        if not ci_ready(target):
            log('Sync deferred: waiting for successful main checks', target)
            return
        git('merge','--ff-only','--no-edit',target)
        if LAST.exists():
            prev = json.loads(LAST.read_text())
            if prev['new'] == old:
                write(LAST,dict(prev,new=target))
        log('Files updated; no runtime changes, no restart')
        return
    if not any(map(runtime,paths)):
        log('Rebuilding', target, 'because the running image predates it')
    # Avoid rebuilding a consistently failing commit every two minutes.
    failed_build = STATE / 'preflight-failure'
    if (failed_build.exists() and failed_build.read_text() == target and
            time.time() - failed_build.stat().st_mtime < 1800):
        log('Preflight failed earlier, retry in 30 minutes or on next commit')
        return
    try:
        candidate = build(target)
    except Exception:
        failed_build.write_text(target)
        raise
    failed_build.unlink(missing_ok=True)
    if not ci_ready(target):
        log('Deployment deferred: waiting for successful main checks', target)
        return
    clean()
    need(git('rev-parse','HEAD') == old and git('branch','--show-current') == 'main','Checkout changed')
    need(healthy(app,browser), 'Live stack changed while building')
    if PAUSE.exists() or fetch() != target:
        log('Paused or superseded; skipping switch')
        return
    run('docker','image','tag',app,BACKUP_TAG)
    run('docker','image','tag',browser,BROWSER_BACKUP)
    if not handoff().prepare():
        handoff().finish()
        return
    warn_deliveries([APP])
    record = dict(old=old,new=target,app=app,browser=browser)
    write(PENDING,record)
    try:
        log('Switching both services to',target)
        git('switch','--quiet','--detach',target)
        recreate(candidate,browser)
        move_main(old,target)
        write(LAST,record)
        PENDING.unlink()
    except Exception:
        recover(record)
        raise
    log('Deployment healthy:',target)
    handoff().finish()


def main():
    os.umask(0o077)
    mode = sys.argv[1] if len(sys.argv) == 2 else '--sync' if len(sys.argv)==1 else ''
    need(mode in ('--sync','--check','--rollback'), 'Use --check, --sync or --rollback')
    need(SOURCE and ROOT.is_absolute(),'Set DEPLOY_SOURCE and DEPLOY_ROOT')
    need(socket.gethostname().split('.')[0]==os.environ['DEPLOY_HOST'],'Wrong host')
    need(git('rev-parse','--show-toplevel')==str(ROOT) and git('remote','get-url','origin')==SOURCE,
         'Wrong repository')
    with (STATE / 'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        sync(mode)


if __name__ == '__main__':
    main()
