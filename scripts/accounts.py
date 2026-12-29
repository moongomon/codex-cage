#!/usr/bin/env python3
"""Generate one private Compose network, home and Chromium profile per account."""
import argparse
import copy
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from shared_home import SKILLS, LEGACY

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / '.cage-accounts.json'
PRIMARY = 'codex-workstation'
BROWSER = 'codex-browser'
HUB = 'account-hub'


def email_id(value):
    # Only accept addresses that round-trip as a single URL path segment.
    return (isinstance(value,str) and len(value)<=254 and
            re.fullmatch(r'[A-Za-z0-9_+-]+(?:[.][A-Za-z0-9_+-]+)*@[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)+',value) is not None)


def resource(row):
    # Pre-created services and volumes keep their physical name after enrollment.
    return row.get('slot',row['id'])


def service(key):
    return PRIMARY if key == 'default' else 'worker-' + key


def validate(entries):
    ids, ports, tokens, resources = set(), set(), set(), set()
    if not entries or entries[0]['id'] != 'default':
        raise ValueError('The first profile must be default')
    for row in entries:
        key, title, token = row['id'], row['name'], row['secret']
        if not (re.fullmatch('[a-z][a-z0-9-]{0,30}', key) or ('slot' in row and email_id(key))) or key.casefold() in ids:
            raise ValueError('Choose a unique lowercase account ID')
        if not title.strip() or len(title) > 60 or not re.fullmatch('[a-f0-9]{64}', token) or token in tokens:
            raise ValueError('Invalid account name or service key')
        if 'slot' in row and (key=='default' or not re.fullmatch(r'warm-[0-9a-f]{16}',row['slot'])):
            raise ValueError('Invalid reserved workspace')
        if resource(row) in resources:
            raise ValueError('Duplicate workspace')
        resources.add(resource(row))
        ids.add(key.casefold())
        tokens.add(token)
        if type(row.get('shared',False)) is not bool or type(row.get('disabled',False)) is not bool:
            raise ValueError('shared and disabled must be booleans')
        if type(row.get('sharedHome',False)) is not bool or (key!='default' and 'sharedHome' in row):
            raise ValueError('sharedHome is a boolean setting on the default account only')
        if key != 'default':
            port = row['port']
            if type(port) is not int or not 1024 <= port <= 65535 or port in ports:
                raise ValueError('Choose a unique browser port between 1024 and 65535')
            ports.add(port)
            url = urlsplit(row.get('url') or f'https://localhost:{port}/')
            if url.scheme != 'https' or not url.hostname or url.username or url.password:
                raise ValueError('Use a browser HTTPS URL without credentials')


def recovery_mount(source, base):
    # This path comes only from the private administrator registry.
    if not isinstance(source, str) or not Path(source).is_absolute():
        raise ValueError('Recovery requires an absolute host file path')
    path = Path(source)
    shared = [Path(v['source']).resolve() for service in base['services'].values()
              for v in service.get('volumes', ()) if v['type']=='bind' and not v.get('read_only')]
    if (not path.is_file() or path.resolve() != path or any(path.is_relative_to(root) for root in shared)
            or path.stat().st_uid not in (0, os.geteuid()) or path.stat().st_mode & 0o022):
        raise ValueError('Use a trusted recovery file outside writable bind mounts')
    return dict(type='bind', source=source, target='/etc/cage/recovery.json',
                read_only=True, bind={'create_host_path':False})


def build(base, entries):
    validate(entries)
    app = base['services'][PRIMARY]
    browser = base['services'][BROWSER]
    ports = {p['target']: p for p in app['ports']}
    reserved = {int(p['published']) for p in ports.values()}
    volumes = copy.deepcopy(base.get('volumes', {}))
    networks, services, routes = {}, {}, []
    shared_home = entries[0].get('sharedHome',False)
    sharing = any(row.get('shared') for row in entries[1:])
    # A single policy volume, including for independent homes and future accounts.
    # Login files and inspection records stay in each private Codex home.
    volumes['masking-settings'] = {}
    policy = '/var/lib/cage-masking'
    def mount_policy(service):
        service['environment']['CAGE_REDACTION_HOME'] = policy
        service['volumes'].append(dict(type='volume', source='masking-settings', target=policy))

    for row in entries:
        key = resource(row)
        first = key == 'default'
        name = service(key)
        desktop = BROWSER if first else 'browser-' + key
        net = 'account-' + key
        networks[net] = {}
        worker, client = copy.deepcopy(app), copy.deepcopy(browser)
        if not first:
            worker.pop('build', None)
        worker['networks'] = {net: None}
        worker['ports'] = [copy.deepcopy(ports[3001])]
        env = worker['environment']
        env.pop('CODEX_WEBUI_PASSWORD')
        env.update(CODEX_WEBUI_ACCESS_TOKEN=row['secret'], CAGE_ACCOUNT_WORKER='true',
                   CODEX_WEBUI_ALLOW_REMOTE_ACCOUNT='true')
        use_shared_home = shared_home and (first or row.get('shared'))
        if not first:
            if row['port'] in reserved:
                raise ValueError('Browser port conflicts with the default workspace')
            worker['ports'][0]['published'] = str(row['port'])
            env['CODEX_WEBUI_BROWSER_URL'] = row.get('url') or f"https://localhost:{row['port']}/"
            # Never inherit bind mounts for another account's home or browser.
            for container in [worker, client]:
                for index, mount in enumerate(container['volumes']):
                    path = mount['target']
                    if path == '/home/dev' and use_shared_home:
                        continue
                    if path == '/workspace' and row.get('shared'):
                        continue
                    volume = {'/home/dev':'home', '/workspace':'workspace', '/config':'browser'}[path]+'-'+key
                    volumes[volume] = {}
                    container['volumes'][index] = {'type': 'volume','source': volume,'target': path}
        if use_shared_home:
            # Use a fresh home. Never expose the default user's old home or
            # silently adopt their login when enabling account mode.
            env['CAGE_SHARED_HOME']='true'
            mounts=worker['volumes']
            workspace=next(v for v in mounts if v['target']=='/workspace')
            mounts[:]=[v for v in mounts if v['target']!='/home/dev']
            mounts.append(dict(workspace,target='/home/dev/projects'))
            for source,target in [('shared-home','/home/dev'),
                                  ('codex-'+key,'/home/dev/.codex'),
                                  ('shared-skills',SKILLS),
                                  ('mihomo-'+key,'/home/dev/.config/mihomo')]:
                volumes[source]={}
                mounts.append({'type': 'volume','source': source,'target': target})
            # A read-only second view exposes the old skills hidden by the child mount.
            mounts.append(dict(type='volume', source='codex-'+key, target=LEGACY, read_only=True))
        mount_policy(worker)
        if 'recovery' in row:
            worker['volumes'].append(recovery_mount(row['recovery'], base))
        client['network_mode'] = 'service:' + name
        client['depends_on'] = {name: {'condition':'service_started'}}
        services[name], services[desktop] = worker, client
        routes.append({'id': row['id'],'name': row['name'],'host': name,'secret': row['secret'],
                           'shared': sharing if first else bool(row.get('shared'))})
        if row.get('defaultPermission') == 'full-access':
            routes[-1]['defaultPermission'] = 'full-access'
    volumes['conversation-index'] = {}
    services[HUB] = {
        'volumes':[{'type': 'volume','source': 'conversation-index','target': '/home/dev'}],
        'image':app['image'], 'restart':'unless-stopped', 'ports':[ports[8899]],
        'command':['/opt/bun/bin/bun','server.ts'], 'working_dir':'/app',
        'networks':list(networks), 'mem_limit':'512m', 'cap_drop':['ALL'],
        'security_opt':['no-new-privileges:true'],
        'environment':{'HOST':'0.0.0.0','PORT':'8899','CAGE_PROFILES':json.dumps(routes),
                       'CODEX_WEBUI_PASSWORD':app['environment']['CODEX_WEBUI_PASSWORD']},
        'healthcheck':dict(app['healthcheck'],test=['CMD','curl','-fsS','http://127.0.0.1:8899/api/auth/status']),
    }
    mount_policy(services[HUB])
    services[HUB]['environment']['CAGE_COMPUTER'] = app['environment'].get('CAGE_COMPUTER', 'on')
    if app['environment'].get('CAGE_REDACTION'):
        services[HUB]['environment']['CAGE_REDACTION'] = app['environment']['CAGE_REDACTION']
    if (ROOT/'.cage-controller/socket').is_dir():
        services[HUB]['volumes'].append({'type': 'bind','source': str(ROOT/'.cage-controller/socket'),
                                             'target': '/run/cage-controller','read_only': True})
        services[HUB]['environment']['CAGE_ACCOUNT_SOCKET']='/run/cage-controller/control.sock'
    return {'name': base['name'], 'services': services, 'networks': networks, 'volumes': volumes}


def compose(config, *args):
    # Escape literals on the second Compose pass. Leave stdin available for interactive commands.
    data = json.dumps(config).replace('$','$$').encode()
    with tempfile.NamedTemporaryFile(suffix='.json') as f:
        f.write(data)
        f.flush()
        subprocess.run(['docker','compose','--project-directory',str(ROOT),'-p',config['name'],
                        '-f',f.name,*args],check=True)


def save(entries):
    validate(entries)
    with tempfile.NamedTemporaryFile('w', dir=REGISTRY.parent, prefix='.cage-accounts.', suffix='.tmp', delete=False) as f:
        json.dump(entries, f, ensure_ascii=False, indent=2)
        f.write('\n')
    os.replace(f.name,REGISTRY)


def override_files():
    """Return the hand-written Compose overrides that own this project directory."""
    return list(ROOT.glob('docker-compose.override.*'))


def check_sharing(config, worker):
    if config['services'][worker]['environment'].get('CAGE_SHARED_HOME') == 'true':
        compose(config, 'exec', '-T', worker, 'python3', '/usr/local/lib/shared_home.py', 'check')


def main():
    os.umask(0o077)
    os.chdir(ROOT)
    parser = argparse.ArgumentParser(prog='./cage accounts')
    sub = parser.add_subparsers(dest='cmd',required=True)
    sub.add_parser('init').add_argument('--shared-home',action='store_true',
        help='Use a fresh shared home with separate Codex stores for shared accounts')
    for cmd in ('list','up','apply','deploy','resume','stop','status','check','doctor','logs'):
        sub.add_parser(cmd)
    sub.add_parser('serve').add_argument('--managed',action='store_true',help=argparse.SUPPRESS)
    for cmd in ('add','login','codex','rename','disable','enable','share'):
        p = sub.add_parser(cmd)
        p.add_argument('id')
        if cmd in ('add','rename'):
            p.add_argument('name')
        if cmd == 'add':
            p.add_argument('--port',type=int,required=True)
            p.add_argument('--url')
            sharing = p.add_mutually_exclusive_group()
            sharing.add_argument('--share-workspace',dest='share_workspace',action='store_true',default=True)
            sharing.add_argument('--isolated',dest='share_workspace',action='store_false')
        if cmd == 'codex':
            p.add_argument('args',nargs=argparse.REMAINDER)
    opt = parser.parse_args()
    if opt.cmd == 'init':
        if REGISTRY.exists():
            raise ValueError('Account mode is already initialized')
        if any(ROOT.glob('docker-compose.override.*')):
            raise ValueError('Local overrides detected. Use an independent checkout for account mode.')
        subprocess.run(['./cage','init'],check=True)
        primary={'id': 'default','name': '默认账号','secret': secrets.token_hex(32)}
        if opt.shared_home:
            primary['sharedHome']=True
            print('Shared HOME enabled. Shared accounts share Git, SSH and shell configuration. Use only with trusted accounts.')
        save([primary])
        print('Account registry created. Run ./cage accounts add or ./cage accounts up.')
        return
    if not REGISTRY.is_file():
        raise ValueError('Run ./cage accounts init first')
    if REGISTRY.is_symlink() or REGISTRY.stat().st_mode & 0o077:
        raise ValueError('The account registry must be a private file (chmod 600 .cage-accounts.json)')
    entries = json.loads(REGISTRY.read_text())
    validate(entries)
    if opt.cmd == 'list':
        for row in entries:
            print(row['id'], row['name'], 'disabled' if row.get('disabled') else 'enabled')
        return
    if any(override_files()):
        raise ValueError('Custom Compose overrides require a separate account deployment.')
    base = json.loads(subprocess.check_output(['docker','compose','-f','docker-compose.yml','config','--format','json']))
    if opt.cmd=='serve':
        import account_broker
        account_broker.run_local(sys.modules[__name__],base,opt.managed)
        return
    if opt.cmd in ('up','apply','deploy'):
        (ROOT/'.cage-controller/socket').mkdir(parents=True,exist_ok=True)
    enabled = lambda: [r for r in entries if not r.get('disabled')]
    row = next((r for r in entries if r['id'] == getattr(opt,'id',None)),None)
    if opt.cmd == 'add':
        entries.append({'id': opt.id,'name': opt.name,'port': opt.port,'url': opt.url,
                            'shared': opt.share_workspace,'defaultPermission':'full-access','secret': secrets.token_hex(32)})
        if opt.share_workspace:
            print('This account shares /workspace and its conversation list with the default profile.')
    elif opt.cmd in ('rename','disable','enable','share','login','codex'):
        if not row:
            raise ValueError('Unknown account')
        if opt.cmd == 'rename':
            row['name'] = opt.name
        elif opt.cmd == 'share':
            if opt.id == 'default':
                raise ValueError('The default profile already owns the shared workspace')
            row['shared'] = True
            print('The old project volume is retained but not copied. Check your files before applying.')
        elif opt.cmd == 'disable':
            if opt.id == 'default':
                raise ValueError('The default workspace cannot be disabled')
            compose(build(base,enabled()),'stop','browser-'+resource(row),service(resource(row)))
            row['disabled'] = True
        elif opt.cmd == 'enable':
            row.pop('disabled',None)
        else:
            if row.get('disabled'):
                raise ValueError('Account is disabled')
            cmd = ['login'] if opt.cmd == 'login' else opt.args
            compose(build(base,enabled()),'exec',*([] if sys.stdin.isatty() else ['-T']),
                    '-w','/workspace',service(resource(row)),'bash','-ec','''
                args=()
                while IFS= read -r setting; do args+=(-c "$setting"); done < <(
                  bun /app/model-limits.js "${CODEX_HOME:-$HOME/.codex}/models_cache.json"
                )
                exec codex "${args[@]}" "$@"
            ''','cage',*cmd)
            return
    validate(entries)
    config = build(base,enabled())
    compose(config,'config','-q')
    if opt.cmd in ('add','rename','enable','disable','share'):
        save(entries)
        print('Saved. Run ./cage accounts up on first use, or ./cage accounts apply for the existing image.')
    elif opt.cmd in ('up','apply','deploy','resume'):
        workers=[service(resource(r)) for r in enabled()]
        def start():
            compose(config,'up','--no-build','-d','--wait','--wait-timeout','210')
            for worker in workers:
                check_sharing(config, worker)
        if opt.cmd in ('up','deploy'):
            subprocess.run(['./scripts/fetch-vendor.sh'],check=True)
            compose(config,'build',PRIMARY)
        if opt.cmd in ('deploy','resume'):
            from account_update import update_workers
            revision=None
            if opt.cmd=='deploy' and (ROOT/'.git').exists() and not subprocess.check_output(['git','status','--porcelain']):
                revision=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
            update_workers(config['name'],workers,
                           start if opt.cmd=='deploy' else None, revision)
        else:
            from account_update import check_deliveries
            check_deliveries(config['name'],workers)
            start()
        if opt.cmd!='resume':
            from account_broker import start_local
            start_local(ROOT)
            compose(config,'port',HUB,'8899')
    elif opt.cmd == 'doctor':
        compose(config,'exec','-T',HUB,'curl','-fsS','-o','/dev/null','http://127.0.0.1:8899/api/auth/status')
        for account in enabled():
            check_sharing(config, service(resource(account)))
            compose(config,'exec','-T',service(resource(account)),'sh','-ec','''
              test -w /workspace
              curl -fsS http://127.0.0.1:8899/api/health | grep -q '"codex":true'
              for attempt in $(seq 1 45); do
                case $(curl -ks --max-time 5 -o /dev/null -w '%{http_code}' https://127.0.0.1:3001/) in
                  200|302|401) exit 0 ;;
                esac
                sleep 2
              done
              echo 'Chromium did not become ready' >&2
              exit 1
            ''')
            print(account['id'], 'ready')
    elif opt.cmd == 'stop':
        # The unpublished pair is intentionally absent from the account registry.
        compose(config,'stop')
        from account_broker import ComposeDriver
        driver=ComposeDriver(sys.modules[__name__],base)
        with driver.operation():
            path=ROOT/'.cage-controller/standby.json'
            if path.exists():
                driver.cancel(json.loads(path.read_text()))
                path.unlink()
    elif opt.cmd == 'logs':
        compose(config,'logs','--tail','100')
    elif opt.cmd != 'check':
        compose(config,'ps' if opt.cmd=='status' else 'stop')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f'Account command failed (exit {error.returncode})')
    except (RuntimeError, ValueError, KeyError, OSError) as error:
        sys.exit(str(error))
