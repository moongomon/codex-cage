"""Provision an account via a private Unix socket. Only the gateway mounts it."""
import contextlib
import copy
import fcntl
import json
import os
import re
import secrets
import socket
import socketserver
import stat
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit

import card_login
from accounts import email_id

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
    return dict(id=key,name=name.strip(),port=port,shared=shared,defaultPermission='full-access',secret=secrets.token_hex(32))


def local_api(container, path, post=False):
    cmd = ['docker','exec',container,'curl','--noproxy','*','-fsS','--max-time','35']
    if post:
        cmd.extend(['-X','POST'])
    # Only a fixed loopback endpoint inside this newly provisioned worker.
    return json.loads(subprocess.check_output([*cmd,'http://127.0.0.1:8899/api/'+path],
                      stderr=subprocess.DEVNULL,timeout=40))


class Broker:
    def __init__(self, driver, state, limits, *, clock=time.time):
        self.driver,self.state,self.limits,self.clock=driver,Path(state),limits,clock
        self.lock=threading.Lock()
        self.job=json.loads(self.state.read_text()) if self.state.exists() else None
        self.url=None
        self.error=None
        self.operation_pending=False
        self.card_signing=None
        self.wake=threading.Event()
        self.standby_path=self.state.with_name('standby.json')
        self.standby=json.loads(self.standby_path.read_text()) if self.standby_path.exists() else None
        # A crash after committing a claim must never return that slot to the pool.
        if self.standby and self.job and (self.job['entry']['secret']==self.standby['secret']
                                          or self.job.get('retire')==self.standby):
            self.clear_standby()
        self.ready=False
        self.preparing=False
        self.check_at=0

    def clear_standby(self):
        self.standby_path.unlink(missing_ok=True)
        self.standby=None
        self.ready=False
        self.preparing=False
        self.check_at=0

    def maintain(self):
        if not hasattr(self.driver,'prepare') or self.clock()<self.check_at:
            return
        try:
            with self.driver.operation():
                with self.lock:
                    if self.job and self.job['phase'] not in ('cancelled','done'):
                        return
                    rows=self.driver.entries()
                    slot=self.standby
                    if slot and any(e.get('secret')==slot['secret'] for e in rows):
                        self.clear_standby()
                        slot=None
                    if not slot:
                        key='warm-'+secrets.token_hex(8)
                        slot=allocate(dict(id=key,name=key),rows,self.limits)
                        slot['slot']=key
                        tmp=self.standby_path.with_suffix('.tmp')
                        tmp.write_text(json.dumps(slot))
                        os.replace(tmp,self.standby_path)
                        self.standby=slot
                    discard=any(e['port']==slot['port'] for e in rows)
                    if discard:self.ready=False
                    self.preparing=not discard
                if discard:
                    self.driver.cancel(slot)
                    with self.lock:self.clear_standby()
                    return
                # Docker startup runs outside the HTTP lock. No login or route until claimed.
                if not self.ready or not self.driver.healthy(slot):
                    with self.lock:self.ready=False
                    self.driver.prepare(slot)
                if self.driver.signed_in(slot):
                    with self.lock:
                        if self.standby is not slot:return
                        self.preparing=False
                        self.ready=False
                    self.driver.cancel(slot)
                    with self.lock:self.clear_standby()
                    return
                with self.lock:
                    if self.standby is slot:
                        self.ready=True
                        self.check_at=self.clock()+60
        except BlockingIOError:
            return
        except Exception as error:
            print('Standby:',type(error).__name__,flush=True)
            with self.lock:
                self.ready=False
                self.check_at=self.clock()+60
        finally:
            with self.lock:self.preparing=False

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
                if not isinstance(data,dict):
                    raise ValueError('账号参数无效。')
                slot=self.standby
                match=bool(slot and (self.ready or self.preparing) and data.get('shared',True) is True
                           and data.get('port') in (None,slot['port']))
                retire=slot and not match and data.get('port')==slot['port']
                if match:
                    data=dict(data,port=slot['port'])
                def free(port):
                    if slot and port==slot['port']:
                        return match or retire
                    return available(port)
                entry=allocate(data,rows,self.limits,free)
                if match:
                    entry.update(secret=slot['secret'],slot=slot['slot'])
                self.job=dict(jobId=secrets.token_hex(16),entry=entry,phase='creating',expires=self.clock()+TTL)
                if not data.get('id'):
                    self.job['autoId']=True
                    entry.setdefault('slot','warm-'+secrets.token_hex(8))
                if match:
                    self.job['reserved']=True
                    self.job['preparing']=not self.ready
                if retire:self.job['retire']=slot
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
            self.operation_pending=False
            self.persist()
            if action=='start' and (match or retire):
                self.clear_standby()
            self.wake.set()

    def card_login(self,body):
        """Sign the waiting account in from its card, without a human browser hop."""
        if not hasattr(self.driver,'card_login'):raise ValueError('当前控制器不支持卡密登录。')
        card=card_login.parse_card(body.get('card'))
        with self.lock:
            job=self.job
            if not job or job['phase'] not in ('creating','waiting'):raise ValueError('没有等待授权的账号。')
            if job['jobId']!=body.get('jobId'):raise ValueError('添加任务已变化，请重新打开面板。')
            if self.card_signing:raise ValueError('正在用卡密登录，请稍候。')
            entry=copy.deepcopy(job['entry'])
            self.card_signing='pending'
        def run():
            try:
                with self.driver.operation():
                    with self.lock:
                        if self.job is job and job['phase'] in ('creating','waiting'):self.card_signing='signing'
                    self.driver.card_login(entry,card)
            except (RuntimeError,ValueError,OSError,subprocess.SubprocessError) as error:
                print('Card login:',str(error),flush=True)
                with self.lock:self.error=f'卡密登录失败：{error}'
            finally:
                with self.lock:self.card_signing=None
                self.wake.set()
        threading.Thread(target=run,daemon=True).start()
        return self.status()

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
                if job.get('autoId') and job['phase'] in ('creating','waiting','failed'):status['autoId']=True
                if self.operation_pending:status['operationPending']=True
                if self.card_signing:status['cardSigning']=self.card_signing
                if job.get('reserved') and not job.get('preparing'):status['reserved']=True
                if job['phase']=='waiting' and self.url:
                    status.update(url=self.url,browser=self.driver.browser(entry))
                if self.error:
                    status['error']=self.error
            slot=self.standby
            ready=bool(slot and self.ready and slot['port'] not in used)
            if slot:used.add(slot['port'])
            try:
                suggestion=slot['port'] if ready or self.preparing else choose_port(None,used,self.limits)
            except ValueError:
                suggestion=None
            return dict(job=status,nextPort=suggestion,limits=self.limits,standbyReady=ready)

    def step(self):
        with self.lock:
            idle=not self.job or self.job['phase'] in ('done','cancelled')
        if idle:
            return self.maintain()
        self.process()

    def process(self):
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
        acquired=False
        try:
            # Only one background thread calls step. The web handler stays responsive.
            with self.driver.operation():
                acquired=True
                with self.lock:
                    self.operation_pending=False
                    if self.job is not job or job['phase']!=phase:
                        return
                if job.get('retire'):
                    self.driver.cancel(job['retire'])
                    with self.lock:
                        del job['retire']
                        self.persist()
                if phase=='creating':
                    if job.get('reserved'):
                        if not self.driver.healthy(entry):
                            self.driver.prepare(entry)
                        if self.driver.signed_in(entry):
                            raise RuntimeError('Standby already authorized')
                        self.driver.claim(entry)
                        with self.lock:
                            job['reserved']=False
                            self.persist()
                    else:
                        self.driver.create(entry)
                    with self.lock:
                        if job['phase']=='cancelling':return
                if phase=='cancelling':
                    self.driver.cancel(entry)
                    result='cancelled'
                elif phase=='publishing' or (identity:=self.driver.signed_in(entry)):
                    email=None
                    if phase!='publishing' and job.get('autoId') and email_id(identity):
                        if not any(row['id'].casefold()==identity.casefold() for row in self.driver.entries()):
                            email=identity
                    with self.lock:
                        if job['phase']=='cancelling':
                            return
                        if email:entry['id']=email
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
                    self.check_at=0
                    self.wake.set()
        except BlockingIOError:
            # The lock owner may be an update or another controller operation.
            # Don't mislabel nonblocking I/O inside an acquired operation.
            with self.lock:
                if not acquired and self.job is job and job['phase']==phase:
                    self.operation_pending=True
            return
        except Exception as error:
            with self.lock:
                self.operation_pending=False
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
                if not 0<size<=2048 or self.path not in ['/start','/retry','/cancel','/login-card']:
                    raise ValueError('请求无效。')
                body=json.loads(self.rfile.read(size))
                if not isinstance(body,dict):raise ValueError('请求无效。')
                result=broker.card_login(body) if self.path=='/login-card' else broker.action(self.path[1:],body)
                self.reply(200,result or broker.status())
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
            broker.wake.wait(3)
            broker.wake.clear()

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
        directory=self.a.REGISTRY.parent/'.cage-controller'
        directory.mkdir(mode=0o700,exist_ok=True)
        with (directory/'operation.lock').open('a') as lock:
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
        key=self.a.resource(entry)
        if any((self.a.resource(r)==key or r['id']==entry['id']) and r['secret']!=entry['secret']
               for r in self.registry()):
            raise ValueError('Conflicting account')
        doc=self.config(entry)
        self.a.compose(doc,'up','--no-build','--pull','never','--no-deps','-d','--wait',
                       '--wait-timeout','180',self.a.service(key),'browser-'+key)
        self.a.check_sharing(doc,self.a.service(key))
        worker=self.container(self.a.service(key))
        for _ in range(45):
            if subprocess.run(['docker','exec',worker,'curl','-ks','--max-time','3','-o','/dev/null',
                               'https://127.0.0.1:3001/']).returncode==0:
                return
            time.sleep(2)
        raise RuntimeError('Browser not ready')

    def prepare(self,entry):
        self.create(entry)
        if not self.healthy(entry):raise RuntimeError('Worker not ready')

    def healthy(self,entry):
        key=self.a.resource(entry)
        try:
            worker=self.container(self.a.service(key))
            self.container('browser-'+key)
            self.a.check_sharing(self.config(entry),self.a.service(key))
            image=self.base['services'][self.a.PRIMARY]['image']
            def inspect(kind,name,field):
                return subprocess.check_output(['docker',kind,'inspect','-f',field,name],text=True,timeout=10).strip()
            return (inspect('container',worker,'{{.Image}}')==inspect('image',image,'{{.Id}}')
                    and local_api(worker,'health').get('codex') is True
                    and subprocess.run(['docker','exec',worker,'curl','-ks','--max-time','3',
                                        '-o','/dev/null','https://127.0.0.1:3001/']).returncode==0)
        except (RuntimeError,subprocess.SubprocessError):
            return False

    def claim(self,entry):
        # Logical ID and display name only affect the hub route, not the pair.
        pass

    def browser(self,entry):
        return f"https://localhost:{entry['port']}/"

    def signed_in(self,entry):
        data=local_api(self.container(self.a.service(self.a.resource(entry))),'profile/signed-in')
        if data.get('ready') is not True:return False
        return data.get('email') or True

    def login(self,entry):
        return local_api(self.container(self.a.service(self.a.resource(entry))),'profile/login',True)['url']

    def card_login(self,entry,card):
        """Sign the workstation in by driving its own network namespace."""
        worker=self.container(self.a.service(self.a.resource(entry)))
        url=local_api(worker,'profile/login',True)['url']
        os.environ['CAGE_CARD_URL']=url
        try:
            card_login.sign_in(worker,card)
        finally:
            os.environ.pop('CAGE_CARD_URL',None)

    def cancel(self,entry):
        if any(self.a.resource(e)==self.a.resource(entry) for e in self.registry()):return
        key=self.a.resource(entry)
        self.a.compose(self.config(entry),'rm','--stop','--force',self.a.service(key),'browser-'+key)

    def publish(self,entry):
        rows=self.registry()
        existing=next((r for r in rows if r['id']==entry['id']),None)
        if existing and existing['secret']!=entry['secret']: raise RuntimeError('Account ID conflict')
        hub=self.container(self.a.HUB)
        network=self.project+'_account-'+self.a.resource(entry)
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
