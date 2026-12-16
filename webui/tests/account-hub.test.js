import {test,expect} from 'bun:test';
import {workerRpc,sharedRpcLimit,effectiveDate,readProfiles,publicProfiles,profileRoute} from '../account-hub.js';
import fc from 'fast-check';
import {threadWriter,threadAddress,accountPath,preferenceKey,sharedDirectory} from '../public/account-routing.js';
import {usageText} from '../public/account-switcher.js';
const profiles=readProfiles(JSON.stringify(['personal','work'].map((id,i)=>({
  id, name:id, host:'worker-'+id, secret:String(i).repeat(64)
}))));
test('gateway lists labels but no upstream addresses or keys',()=>{
  expect(publicProfiles(profiles)).toEqual([
    {id:'personal',name:'personal',shared:false},{id:'work',name:'work',shared:false}
  ]);
  expect(()=>readProfiles(JSON.stringify([...profiles.values(),profiles.get('personal')]))).toThrow(/Invalid account profile/);
});
test('scope HTTP, SSE and terminal destinations to registered profiles',()=>{
  const route=(path,ws=false)=>profileRoute(profiles,new URL(path,'http://test'),ws);
  expect(route('/_profiles/work/api/events').profile.host).toBe('worker-work');
  expect(route('/_profiles/personal/api/files/download?path=a').path).toBe('/api/files/download?path=a');
  expect(route('/_profiles/work/terminal?cwd=%2Fwork',true).path).toBe('/terminal?cwd=%2Fwork');
  expect(route('/_profiles/personal/ws',true).profile.id).toBe('personal');
  for(const path of ['/api/config','/_profiles/other/api/config','/_profiles/work/api/auth/login',
    '/_profiles/work/http://example.com','/_profiles/work/terminal','/_profiles/work/api/%2f','/_profiles/work/api/../../api/config']){
    expect(route(path)).toBeUndefined();
  }
  expect(route('/_profiles/work/api/rpc',true)).toBeUndefined();
});
test('individual threads, permissions and files, shared model and reasoning preferences',()=>{
  for(const key of ['codex-webui-active-thread','codex-webui-project','cage-pins','codex-webui-permission-mode']){
    expect(preferenceKey(key,'personal')).not.toBe(preferenceKey(key,'work'));
    expect(preferenceKey(key)).toBe(key);
  }
  for(const key of ['codex-webui-model','codex-webui-effort:test']){
    expect(preferenceKey(key,'personal')).toBe(preferenceKey(key,'work'));
  }
  expect(accountPath('/api/images/local','personal')).toBe('/_profiles/personal/api/images/local');
  expect(accountPath('/api/config')).toBe('/api/config');
});
test('new home and workspace tasks keep their shared view immediately',()=>{
  for(const path of ['/home/dev','/home/dev/projects/demo','/workspace'])expect(sharedDirectory(path)).toBe(true);
  for(const path of ['/home/device','/workspace/../private',null])expect(sharedDirectory(path)).toBe(false);
});
test('display only quota reported by the account',()=>{
  expect(usageText(undefined)).toBe('');
  expect(usageText({rateLimits:{primary:{windowDurationMins:300,usedPercent:27}}})).toContain('73%');
});

test('policy reminders use published dates, never guess when a page is missing',()=>{
  expect(effectiveDate('<p>Effective: <b>January 1, 2026</b></p>')).toBe('January 1, 2026');
  expect(effectiveDate('<script>Effective: June 1, 2025</script>')).toBeNull();
});

test('new profiles load over the private controller socket without leaking connection keys',async()=>{
  const {createRegistry}=await import('../provision.js');
  const {browserAddress}=await import('../public/account-routing.js');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(tmpdir()+'/cage-profiles-');
  const path=dir+'/socket';
  const registry=new Map(profiles);
  let pending=true;
  const service=Bun.serve({unix:path,fetch(req){
    if(new URL(req.url).pathname==='/routes'){
      return Response.json(pending?[]:[{id:'third',name:'Third',host:'worker-third',browserPort:3003,secret:'b'.repeat(64)}]);
    }
    return Response.json({job:{phase:pending?'waiting':'done'}});
  }});
  try{
    const manager=createRegistry(registry,path);
    await manager.refresh();
    expect(registry.has('third')).toBe(false);
    pending=false;
    let status;
    await manager.handle({method:'GET'},{
      setHeader(){},writeHead(code){status=code},end(text){expect(text).not.toContain('secret')},
    });
    expect(status).toBe(200);
    expect(publicProfiles(registry).at(-1)).toEqual({id:'third',name:'Third',shared:false,browserPort:3003});
    expect(browserAddress('https://browser.example.org',3003,'127.0.0.1')).toBe('https://127.0.0.1:3003/');
    expect(browserAddress('https://browser.example.org',3003,'ui.example.org')).toBe('https://browser.example.org');
  }finally{await service.stop(true);rmSync(dir,{recursive:true,force:true})}
});

test('account selection persists across new tabs without an old tab reload resetting it',async()=>{
  const {JSDOM}=await import('jsdom');
  const built=await Bun.build({entrypoints:[import.meta.dir+'/../public/auth-bootstrap.js'],
    target:'browser',format:'iife',external:['/app.bundle.js']});
  const script=(await built.outputs[0].text()).replace(/import\(["']\/app.bundle.js["']\)/,'Promise.resolve()');
  async function load(query,nav,last,tab){
    const {window:w}=new JSDOM('<section id="passwordGate" hidden></section><div id="app"></div>',{url:'http://localhost/'+query,runScripts:'outside-only'});
    try{
      w.performance.getEntriesByType=()=>[{type:nav}];
      if(last)w.localStorage.setItem('cage:last',last);
      if(tab)w.sessionStorage.setItem('cage:tab',tab);
      w.fetch=async url=>Response.json(url==='/api/profiles'?[{id:'a'},{id:'b'}]:{authenticated:true,multiAccount:true});
      w.eval(script);
      for(let i=0;i<100&&w.document.querySelector('#app').inert;i++)await Bun.sleep(5);
      expect(w.document.querySelector('#app').inert).toBe(false);
      return [w.__cageAccounts.current.id,w.localStorage.getItem('cage:last')];
    }finally{w.close();}
  }
  expect(await load('?account=b','navigate','a','a')).toEqual(['b','b']);
  expect(await load('?account=a','reload','b','a')).toEqual(['a','b']);
  expect(await load('','navigate','b')).toEqual(['b','b']);
});

test('a complete controller snapshot retires stale startup routes, even after later additions',async()=>{
  const {createRegistry}=await import('../provision.js');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(tmpdir()+'/cage-snapshot-');
  const primary={...profiles.get('personal'),id:'default'};
  const work=profiles.get('work');
  const startup=JSON.stringify([primary,work]);
  let rows=[{...primary,name:'Updated'}];
  const service=Bun.serve({unix:dir+'/socket',fetch:()=>Response.json(rows)});
  try{
    for(let restart=0;restart<2;restart++){
      const registry=readProfiles(startup);
      const manager=createRegistry(registry,dir+'/socket');
      await manager.refresh();
      expect([...registry.keys()]).toEqual(['default']);
      expect(registry.get('default').name).toBe('Updated');
      expect(profileRoute(registry,new URL('http://test/_profiles/work/ws'),true)).toBeUndefined();
      const snapshot=rows;
      rows=[{...work,id:'third'}];
      await manager.refresh();
      expect([...registry.keys()]).toEqual(['default','third']);
      rows=[primary,primary];
      await expect(manager.refresh()).rejects.toThrow(/Invalid account profile/);
      expect([...registry.keys()]).toEqual(['default','third']);
      rows=[primary,work];
      await manager.refresh();
      expect(registry.has('work')).toBe(true);
      const active=registry.get('work'),current=registry.get('default');
      await manager.refresh();
      expect(registry.get('work')).toBe(active);
      expect(registry.get('default')).toBe(current);
      rows=[primary,{...work,shared:!work.shared}];
      await manager.refresh();
      expect(registry.get('work')).not.toBe(active);
      rows=snapshot;
    }
  }finally{await service.stop(true);rmSync(dir,{recursive:true,force:true})}
});

test('only handoff RPCs reserve space for re-escaped history',async()=>{
  const value=JSON.stringify([{role:'user',text:'"'.repeat(89000)}]);
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    const body=await req.text();
    return Response.json({type:'rpc/result',result:{
      bytes:Buffer.byteLength(body),flag:req.headers.get('x-cage-history'),
      equal:JSON.parse(body).params.additionalContext.sharedConversation.value===value
    }});
  }});
  const worker={host:'127.0.0.1',port:server.port,secret:'fixture'};
  try{
    const result=await workerRpc(worker,'turn/start',{additionalContext:{sharedConversation:{value}}});
    expect(result).toMatchObject({equal:true,flag:'1'});
    expect(result.bytes).toBeGreaterThan(256000);
    expect(result.bytes).toBeLessThanOrEqual(sharedRpcLimit);
    await expect(workerRpc(worker,'turn/start',{input:value})).rejects.toThrow('请求过大');
  }finally{server.stop(true)}
});

import {RemoteHosts} from '../remote-hosts.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
test('registered SSH projects share one tunnel and never expose internal destinations',async()=>{
  const root=mkdtempSync(join(tmpdir(),'remote-fixture-'));
  try{
    const file=join(root,'remotes.json');
    const host={id:'lab',name:'Lab',ssh:'lab-alias',port:9111,localPort:19091,secret:'b'.repeat(64)};
    writeFileSync(file,JSON.stringify([host]));
    const children=[];
    const remote=new RemoteHosts(file,(cmd,args)=>{
      expect(cmd).toBe('ssh');
      expect(args).toContain('127.0.0.1:19091:127.0.0.1:9111');
      expect(args).toContain('StrictHostKeyChecking=yes');
      const child=new EventEmitter();
      child.stdout=new EventEmitter();children.push(child);
      child.kill=()=>child.emit('exit',0);
      return child;
    });
    expect(remote.list()).toEqual([{id:'lab',name:'Lab',transport:'SSH'}]);
    const url=s=>new URL('http://fixture/_remote/'+s);
    expect(await remote.route(url('other/api/config'))).toBeUndefined();
    expect(await remote.route(url('lab/api/auth/status'))).toBeUndefined();
    expect(children.length).toBe(0);
    const a=remote.route(url('lab/api/folders?path=~')),b=remote.route(url('lab/ws'),true);
    expect(children.length).toBe(1);
    children[0].stdout.emit('data','cage-ready\n');
    expect((await a).path).toBe('/api/folders?path=~');
    expect((await b).path).toBe('/ws');
    remote.close();
    const offline=remote.route(url('lab/api/config'));
    children[1].emit('exit',1);
    await expect(offline).rejects.toThrow('连接失败');
    writeFileSync(file,JSON.stringify([{...host,ssh:'-invalid'}]));
    expect(()=>new RemoteHosts(file)).toThrow(/Invalid remote project host/);
  }finally{rmSync(root,{recursive:true})}
});

test('existing HTTPS workstations can target one named account without an SSH tunnel',async()=>{
  const root=mkdtempSync(join(tmpdir(),'remote-fixture-'));
  try{
    const file=join(root,'remotes.json');
    const host={id:'desk',name:'Desk',account:'work',url:'https://desk.example.org:9443',secret:'fixture'};
    writeFileSync(file,JSON.stringify([host]));
    const hosts=new RemoteHosts(file,()=>{throw Error('unexpected tunnel')});
    expect(hosts.list()).toEqual([{id:'desk',name:'Desk',transport:'HTTPS'}]);
    const route=await hosts.route(new URL('http://local/_remote/desk/terminal?cwd=/workspace'),true);
    expect(route.path).toBe('/_profiles/work/terminal?cwd=/workspace');
    expect(route.profile).toMatchObject({tls:true,port:9443,host:'desk.example.org'});
    writeFileSync(file,JSON.stringify([{...host,url:'http://desk.example.org'}]));
    expect(()=>new RemoteHosts(file)).toThrow(/Expected HTTPS origin/);
  }finally{rmSync(root,{recursive:true})}
});

import {forwardSocket} from '../account-hub.js';
test('MCP subscriptions stay on their own worker socket through the account gateway',async()=>{
  let seq=0;
  const server=Bun.serve({hostname:'127.0.0.1',port:0,
    fetch(req,s){if(!s.upgrade(req,{data:{id:++seq}}))return new Response('upgrade',{status:400})},
    websocket:{message(ws,raw){ws.send(JSON.stringify({id:JSON.parse(raw).id,worker:ws.data.id}))}}
  });
  const profile={host:'127.0.0.1',port:server.port,secret:'test'};
  const clients=[];
  const create=()=>{
    const client=Object.assign(new EventEmitter(),{readyState:1,send(data){this.emit('reply',JSON.parse(String(data)))}});
    clients.push(client);
    forwardSocket(client,{profile,path:'/ws'},{dispatch:async(_,m)=>({id:m.id,ordinary:true})});
    return (id,action)=>new Promise(resolve=>{
      client.once('reply',resolve);
      client.emit('message',JSON.stringify({type:'rpc',id,method:'host/mcp',params:{action}}),false);
    });
  };
  try{
    const a=create(),b=create();
    const [one,two]=await Promise.all([a(1,'subscribe'),b(2,'subscribe')]);
    expect(one.id).toBe(1);expect(two.id).toBe(2);
    expect(one.worker).not.toBe(two.worker);
    expect((await a(3,'unsubscribe')).worker).toBe(one.worker);
    expect((await b(4,'list')).ordinary).toBeTrue();
  }finally{
    for(const c of clients){c.readyState=3;c.emit('close')}
    server.stop(true);
  }
},15000);

test('thread URL matrix preserves the viewing account, keeps a stable root and drops stale owner hints',()=>{
  const base='https://example.test/settings/general?account=work&thread=old&threadOwner=old&keep=1#section';
  for(const shared of [true,false])for(const owner of [undefined,'work','other']){
    for(const thread of [null,{id:'leaf',cageOwner:owner},{id:'leaf',cageRoot:'root',cageOwner:owner}]){
      const account={id:'work',shared};
      const url=threadAddress(base,thread,account);
      expect(url.pathname+url.hash).toBe('/settings/general#section');
      expect(url.searchParams.get('keep')).toBe('1');
      expect(url.searchParams.get('account')).toBe('work');
      expect(url.searchParams.get('thread')).toBe(thread?.cageRoot||thread?.id||null);
      expect(url.searchParams.get('threadOwner')).toBe(thread&&shared&&owner==='other'?'other':null);
      expect(threadAddress(url.href,thread,account).href).toBe(url.href);
    }
  }
});
test('generated navigation never lets an ID modify other URL fields',()=>{
  fc.assert(fc.property(fc.array(fc.option(fc.string({minLength:1,maxLength:256})),{maxLength:24}),steps=>{
    let url=new URL('https://example.test/?remote=lab#part');
    for(const id of steps){
      url=threadAddress(url.href,id?{id}:null);
      expect(url.searchParams.get('thread')).toBe(id);
      expect(url.searchParams.get('remote')).toBe('lab');
      expect(url.searchParams.has('account')).toBe(false);
      expect(url.hash).toBe('#part');
    }
  }),{seed:9127,numRuns:100});
});

test('sidebar writer follows confirmed work independently of the viewer and profile order',()=>{
  const profiles=Array.from({length:12},(_,i)=>({id:'p'+i,name:'账号 '+i}));
  expect(threadWriter({},null)).toBeNull();
  for(const current of profiles){
    const directory={current,profiles:[...profiles].reverse()};
    expect(threadWriter({},directory)).toBe(current.name);
    expect(threadWriter({cageOwner:'offline'},directory)).toBe('offline');
    for(const owner of profiles){
      const row={cageOwner:owner.id};
      expect(threadWriter(row,directory)).toBe(owner.name);
      for(const previous of profiles)
        expect(threadWriter({...row,cageLastWriter:previous.id},directory)).toBe(previous.name);
    }
  }
});

test('email profile IDs round trip through query, HTTP and socket routes',()=>{
  fc.assert(fc.property(fc.integer({min:1,max:9999}),n=>{
    const id=n+'.User+tag@example.test';
    const registry=readProfiles(JSON.stringify([{id,name:'Work',host:'worker-slot',secret:'a'.repeat(64)}]));
    const url=new URL('http://fixture/');
    url.searchParams.set('account',id);
    expect(new URL(url.href).searchParams.get('account')).toBe(id);
    for(const path of ['/api/rpc','/ws','/terminal']){
      const route=profileRoute(registry,new URL(accountPath(path,id),url),path!=='/api/rpc');
      expect(route.profile.id).toBe(id);
      expect(route.path).toBe(path);
    }
  }));
  for(const id of ['a/b@example.test','a?b@example.test','a%2fb@example.test','a@b@c.test','x'.repeat(255)+'@example.test']){
    expect(()=>readProfiles(JSON.stringify([{id,name:'Work',host:'worker-slot',secret:'b'.repeat(64)}]))).toThrow(/Invalid account profile/);
  }
});
