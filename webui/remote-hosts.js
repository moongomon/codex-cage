import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {profileRoute,readProfiles} from './account-hub.js';

// The web client can select a configured ID, never a destination or SSH option.
export class RemoteHosts {
  constructor(file,launch=spawn){
    this.launch=launch;
    this.tunnels=new Map();
    this.hosts=new Map();
    if(!existsSync(file))return;
    const rows=JSON.parse(readFileSync(file,'utf8'));
    const ports=new Set();
    for(const {id,name,ssh,localPort,port=8899,url,secret,mode='cage',account} of rows){
      if(!['ssh','cage'].includes(mode)||(mode==='cage'&&(typeof secret!=='string'||!secret||/[\r\n]/.test(secret)))||
        (account!==undefined&&(mode!=='cage'||!(/^[a-z][a-z0-9-]{0,30}$/).test(account))))throw Error('Invalid remote project mode');
      if(this.hosts.has(id))throw Error('Duplicate remote project ID');
      let host='127.0.0.1',listener=localPort;
      if(url!==undefined){
        const parsed=new URL(url);
        if(mode!=='cage'||ssh||parsed.protocol!=='https:'||parsed.pathname!=='/'||
          parsed.username||parsed.password||parsed.search||parsed.hash)throw Error('Expected HTTPS origin');
        host=parsed.hostname;
        listener=Number(parsed.port||443);
      }else{
        if(typeof ssh!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(ssh)||
          !Number.isInteger(port)||port<1||port>65535||!Number.isInteger(localPort)||localPort<1024||
          ports.has(localPort))throw Error('Invalid remote project host');
        ports.add(localPort);
      }
      const profile=readProfiles(JSON.stringify([{id,name,host,port:listener,secret:randomBytes(32).toString('hex')}])).get(id);
      if(mode==='cage')profile.secret=secret;
      this.hosts.set(id,{...profile,ssh,mode,account,tls:Boolean(url),remotePort:port});
    }
  }
  list(){return [...this.hosts.values()].map(({id,name,tls})=>({id,name,transport:tls?'HTTPS':'SSH'}))}
  async route(url,socket=false){
    const target=new URL(url);
    target.pathname=target.pathname.replace(/^\/_remote\//,'/_profiles/');
    const route=profileRoute(this.hosts,target,socket);
    if(!route)return;
    if(route.profile.account)route.path='/_profiles/'+route.profile.account+route.path;
    if(!route.profile.tls)await this.connect(route.profile);
    return route;
  }
  connect(profile){
    const {id,ssh,port,remotePort}=profile;
    if(this.tunnels.has(id))return this.tunnels.get(id).ready;
    const managed=profile.mode==='ssh';
    const command=managed
      ? 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"; cd "$HOME/.local/share/codex-cage/current" && '+
        'read -r CODEX_WEBUI_ACCESS_TOKEN && export CODEX_WEBUI_ACCESS_TOKEN && '+
        'export HOST=127.0.0.1 PORT='+remotePort+' CODEX_WEBUI_CWD="$HOME" CAGE_REMOTE_CHILD=1; '+
        'test "$CAGE_REMOTE_CHILD" = 1 && exec bun server.ts'
      : 'printf "cage-ready\\n"; cat >/dev/null';
    const child=this.launch('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
      '-o','ConnectTimeout=8','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=20',
      '-o','ServerAliveCountMax=2','-L',`127.0.0.1:${port}:127.0.0.1:${remotePort}`,
      ssh,command],{stdio:['pipe','pipe','ignore']});
    const entry={child};
    this.tunnels.set(id,entry);
    entry.ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{child.kill();stop()},12000);
      const stop=()=>{
        clearTimeout(timer);
        if(this.tunnels.get(id)===entry)this.tunnels.delete(id);
        reject(Error('远程工作站连接失败，请检查 SSH 配置和远端服务。'));
      };
      child.once('exit',stop);child.once('error',stop);
      if(managed){
        child.stdin.on('error',stop);
        child.stdin.write(profile.secret+'\n');
      }
      let data='';
      child.stdout.on('data',chunk=>{
        data=(data+chunk).slice(-4096);
        if(data.includes(managed?'Codex WebUI listening on http://127.0.0.1:'+remotePort:'cage-ready\n')){clearTimeout(timer);resolve()}
      });
    });
    return entry.ready;
  }
  close(){for(const {child} of this.tunnels.values())child.kill();this.tunnels.clear()}
}
