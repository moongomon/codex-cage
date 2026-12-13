"""Provision an account via a private Unix socket. Only the gateway mounts it."""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import socket
import socketserver
import stat
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlsplit

ID = re.compile(r'[a-z][a-z0-9-]{0,30}')
TTL = 15 * 60


def available(port):
    try:
        with socket.socket() as s:
            s.bind(('0.0.0.0', port))
            return True
    except OSError:
        return False


def choose_port(port, used, limits, free=available):
    low, high = limits
    if port is not None:
        if type(port) is not int or not low <= port <= high:
            raise ValueError(f'端口范围为 {low}–{high}')
        if port in used or not free(port):
            raise ValueError('端口已被占用，请留空自动分配。')
        return port
    start = max([low - 1, *(p for p in used if low <= p <= high)]) + 1
    for candidate in [*range(start, high + 1), *range(low, start)]:
        if candidate not in used and free(candidate):
            return candidate
    raise ValueError('没有可用的浏览器端口。')


def allocate(data, existing, limits, free=available):
    if not isinstance(data,dict) or set(data)-{'id','name','shared','port'}:
        raise ValueError('账号参数无效。')
    name = data.get('name')
    if not isinstance(name,str) or not name.strip() or len(name)>60 or not name.isprintable():
        raise ValueError('请输入 1–60 个字符的账号名称。')
    if any(e['name'].casefold()==name.strip().casefold() for e in existing):
        raise ValueError('账号名称已存在。')
    key = data.get('id')
    if key is None or key=='':key='user-'+secrets.token_hex(4)
    if not isinstance(key,str) or not ID.fullmatch(key):
        raise ValueError('标识须以小写字母开头，只能含小写字母、数字和连字符，最多 31 位。')
    if any(key==e['id'] for e in existing):
        raise ValueError('账号标识已存在。')
    shared = data.get('shared',True)
    if type(shared) is not bool:
        raise ValueError('共享选项无效。')
    port = choose_port(data.get('port'), {e['port'] for e in existing}, limits, free)
    return dict(id=key,name=name.strip(),port=port,shared=shared,secret=secrets.token_hex(32))


def local_api(container, path, post=False):
    cmd = ['docker','exec',container,'curl','--noproxy','*','-fsS','--max-time','35']
    if post:
        cmd.extend(['-X','POST'])
    # Only a fixed loopback endpoint inside this newly provisioned worker.
    return json.loads(subprocess.check_output([*cmd,'http://127.0.0.1:8899/api/'+path],
                      stderr=subprocess.DEVNULL,timeout=40))


class Broker:
    def __init__(self, driver, state, limits, maximum=8, clock=time.time):
        self.driver,self.state,self.limits,self.maximum,self.clock=driver,Path(state),limits,maximum,clock
        self.lock=threading.Lock()
        self.job=json.loads(self.state.read_text()) if self.state.exists() else None
        self.url=None
        self.error=None

    def persist(self):
        tmp=self.state.with_suffix('.tmp')
        tmp.write_text(json.dumps(self.job))
        os.replace(tmp,self.state)

    def action(self, action, data):
        with self.lock:
            if action=='start':
                if self.job and self.job['phase'] not in ('done','cancelled'):
                    raise ValueError('已有待处理的账号，请先完成或取消。')
                rows=self.driver.entries()
                if len(rows)>=self.maximum:
                    raise ValueError('已达到工作站数量上限。')
                entry=allocate(data,rows,self.limits)
                self.job=dict(jobId=secrets.token_hex(16),entry=entry,phase='creating',expires=self.clock()+TTL)
            else:
                job=self.job
                if not job or job['jobId']!=data.get('jobId') or job['phase'] in ('done','cancelled','publishing'):
                    raise ValueError('操作已结束或状态已变化。')
                if action=='cancel':
                    job['phase']='cancelling'
                elif action=='retry' and job['phase'] in ('waiting','failed'):
                    job.update(phase='creating',expires=self.clock()+TTL)
                else:
                    raise ValueError('操作无效。')
            self.url=None
            self.error=None
            self.persist()

    def status(self):
        with self.lock:
            used={e['port'] for e in self.driver.entries()}
            job=self.job
            status=None
            if job:
                entry=job['entry']
                if job['phase'] not in ('cancelled','done'):
                    used.add(entry['port'])
                status=dict(jobId=job['jobId'],phase=job['phase'],expires=job['expires'],
                            **{k:entry[k] for k in ('id','name','shared','port')})
                if job['phase']=='waiting' and self.url:
                    status.update(url=self.url,browser=self.driver.browser(entry))
                if self.error:
                    status['error']=self.error
            try:
                suggestion=choose_port(None,used,self.limits)
            except ValueError:
                suggestion=None
            return dict(job=status,nextPort=suggestion,limits=self.limits)

    def step(self):
        with self.lock:
            job=self.job
            if not job or job['phase'] in ('done','cancelled'):
                return
            entry=job['entry']
            phase=job['phase']
            if self.clock()>=job['expires'] and phase!='publishing':
                phase=job['phase']='cancelling'
            if phase=='failed':
                return
        try:
            # Only one background thread calls step. The web handler stays responsive.
            with self.driver.operation():
                if phase=='creating':
                    self.driver.create(entry)
                    with self.lock:
                        if job['phase']=='cancelling':return
                if phase=='cancelling':
                    self.driver.cancel(entry)
                    result='cancelled'
                elif phase=='publishing' or self.driver.signed_in(entry):
                    with self.lock:
                        if job['phase']=='cancelling':
                            return
                        job['phase']='publishing'
                        self.persist()
                        self.url=None
                    self.driver.publish(entry)
                    result='done'
                else:
                    if not self.url:
                        url=self.driver.login(entry)
                        if not isinstance(url,str) or urlsplit(url).scheme!='https' or urlsplit(url).hostname!='auth.openai.com':
                            raise ValueError('Missing HTTPS URL')
                        self.url=url
                    result='waiting'
            with self.lock:
                if job['phase']=='cancelling' and result!='cancelled':
                    return
                self.error=None
                if result!=job['phase']:
                    job['phase']=result
                    self.persist()
                if result!='waiting':
                    self.url=None
        except BlockingIOError:
            return
        except Exception as error:
            with self.lock:
                print('Account operation:',phase,type(error).__name__,flush=True)
                if job['phase'] in ('cancelling','publishing'):
                    self.error='正在重试，请稍候。'
                else:
                    self.error='工作站启动或授权失败，请重试或取消。'
                    job['phase']='failed'
                self.url=None
                self.persist()


def serve(broker, endpoint, private_dir=False, alive=None):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def do_GET(self):
            try:
                if self.path=='/routes':
                    self.reply(200,broker.driver.routes())
                elif self.path=='/status':
                    self.reply(200,broker.status())
                else:self.reply(404,{})
            except Exception:self.reply(503,{'error':'工作站服务暂时不可用。'})
        def do_POST(self):
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=2048 or self.path not in ['/start','/retry','/cancel']:
                    raise ValueError('请求无效。')
                body=json.loads(self.rfile.read(size))
                if not isinstance(body,dict):raise ValueError('请求无效。')
                broker.action(self.path[1:],body)
                self.reply(200,broker.status())
            except ValueError as exc:self.reply(400,{'error':str(exc)})
            except Exception:self.reply(503,{'error':'无法保存请求。'})
        def reply(self,code,data):
            raw=json.dumps(data).encode()
            self.send_response(code)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    def loop():
        while True:
            try:broker.step()
            except Exception as e:print('Account broker:',type(e).__name__,flush=True)
            time.sleep(3)

    if endpoint.exists():
        if not stat.S_ISSOCK(endpoint.lstat().st_mode):raise RuntimeError('Invalid socket path')
        endpoint.unlink()
    with socketserver.UnixStreamServer(str(endpoint),Handler) as server:
        if os.geteuid()==0:
            os.chown(endpoint,1001,1001)
        os.chmod(endpoint,0o666 if private_dir else 0o600)
        threading.Thread(target=loop,daemon=True).start()
        if not alive:
            server.serve_forever()
            return
        server.timeout=5
        last=time.monotonic()
        try:
            while True:
                server.handle_request()
                if time.monotonic()-last>20:
                    if not alive():break
                    last=time.monotonic()
        finally:
            endpoint.unlink(missing_ok=True)


class ComposeDriver:
    """Use only the existing Compose templates and the operator's selected project."""
    def __init__(self, accounts, base):
        self.a=accounts
        self.base=base
        self.project=base['name']
        self.first=int(next(p['published'] for p in base['services'][accounts.PRIMARY]['ports'] if p['target']==3001))

    def registry(self):
        data=json.loads(self.a.REGISTRY.read_text())
        self.a.validate(data)
        return data

    def entries(self):
        return [dict(e,port=e.get('port',self.first)) for e in self.registry()]

    def routes(self):
        config=self.a.build(self.base,[e for e in self.registry() if not e.get('disabled')])
        return json.loads(config['services'][self.a.HUB]['environment']['CAGE_PROFILES'])

    @contextlib.contextmanager
    def operation(self):
        with (self.a.REGISTRY.parent/'.cage-controller/operation.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            yield

    def config(self,entry):
        rows=[e for e in self.registry() if not e.get('disabled')]
        if not any(r['id']==entry['id'] for r in rows):
            rows.append(entry)
        return self.a.build(self.base,rows)

    def container(self,service):
        ids=subprocess.check_output(['docker','ps','-q','--filter','label=com.docker.compose.project='+self.project,
            '--filter','label=com.docker.compose.service='+service],text=True).split()
        if len(ids)!=1:
            raise RuntimeError('Worker unavailable')
        return ids[0]

    def create(self,entry):
        key=entry['id']
        if any(r['id']==key and r['secret']!=entry['secret'] for r in self.registry()):
            raise ValueError('Conflicting account')
        doc=self.config(entry)
        self.a.compose(doc,'up','--no-build','--pull','never','--no-deps','-d','--wait',
                       '--wait-timeout','180',self.a.service(key),'browser-'+key)
        worker=self.container(self.a.service(key))
        for _ in range(45):
            if subprocess.run(['docker','exec',worker,'curl','-ks','--max-time','3','-o','/dev/null',
                               'https://127.0.0.1:3001/']).returncode==0:
                return
            time.sleep(2)
        raise RuntimeError('Browser not ready')

    def browser(self,entry):
        return f"https://localhost:{entry['port']}/"

    def signed_in(self,entry):
        return local_api(self.container(self.a.service(entry['id'])),'profile/signed-in')['ready'] is True

    def login(self,entry):
        return local_api(self.container(self.a.service(entry['id'])),'profile/login',True)['url']

    def cancel(self,entry):
        if any(e['id']==entry['id'] for e in self.registry()):return
        key=entry['id']
        self.a.compose(self.config(entry),'rm','--stop','--force',self.a.service(key),'browser-'+key)

    def publish(self,entry):
        rows=self.registry()
        existing=next((r for r in rows if r['id']==entry['id']),None)
        if existing and existing['secret']!=entry['secret']: raise RuntimeError('Account ID conflict')
        hub=self.container(self.a.HUB)
        network=self.project+'_account-'+entry['id']
        nets=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .NetworkSettings.Networks}}',hub]))
        if network not in nets:
            subprocess.run(['docker','network','connect','--alias',self.a.HUB,network,hub],check=True)
        if not existing:self.a.save([*rows,entry])


def run_local(accounts,base,managed=False):
    directory=accounts.REGISTRY.parent/'.cage-controller'
    directory.mkdir(mode=0o700,exist_ok=True)
    public=directory/'socket'
    public.mkdir(exist_ok=True)
    # Only this subdirectory is mounted into the hub. Its parent stays owner-only.
    directory.chmod(0o700)
    public.chmod(0o755)
    with (directory/'controller.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        driver=ComposeDriver(accounts,base)
        low=min(driver.first+1,65535)
        def alive():
            try:
                driver.container(accounts.HUB)
                return True
            except (RuntimeError,subprocess.SubprocessError):
                return False
        serve(Broker(driver,directory/'job.json',(low,min(65535,low+99))),public/'control.sock',
              private_dir=True,alive=alive if managed else None)


def start_local(root):
    """Start the controller only while account mode is running."""
    import sys
    directory=root/'.cage-controller'
    with (directory/'controller.lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return
    with (directory/'controller.log').open('ab') as log:
        proc=subprocess.Popen([sys.executable,str(root/'scripts/accounts.py'),'serve','--managed'],
            cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True)
    for _ in range(40):
        if proc.poll() is not None:break
        try:
            with socket.socket(socket.AF_UNIX) as s:
                s.connect(str(directory/'socket/control.sock'))
                return
        except OSError:time.sleep(.2)
    raise RuntimeError('Account controller not ready. Check .cage-controller/controller.log')
