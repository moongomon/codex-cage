import {parseBridgeMessage} from './plugin-wire.js';
import {historyLimit} from './history-tools.js';
import { request } from 'node:http';
import { request as secureRequest } from 'node:https';
import { WebSocket } from 'ws';

export function validAccountId(id){
  return typeof id==='string'&&id.length<=254&&(/^[a-z][a-z0-9-]{0,30}$/.test(id)||
    /^[A-Za-z0-9_+-]+(?:[.][A-Za-z0-9_+-]+)*@[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)+$/.test(id));
}

// Only the gateway receives this operator-provided list. Never take a destination
// or an internal service password from the browser.
export function readProfiles(raw) {
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || !entries.length) throw Error('Missing account profiles');
  const profiles = new Map();
  for (const {id, name, host, port = 8899, secret, shared = false, browserPort, defaultPermission} of entries) {
    if (!validAccountId(id) || profiles.has(id)
        || typeof name !== 'string' || !name.trim() || name.length > 60
        || typeof host !== 'string' || !/^[a-z0-9.-]+$/.test(host)
        || !Number.isInteger(port) || port < 1 || port > 65535
        || typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) {
      throw Error('Invalid account profile');
    }
    const extra=Number.isInteger(browserPort)&&browserPort>=1024&&browserPort<=65535?{browserPort}:{};
    if(defaultPermission==='full-access')extra.defaultPermission=defaultPermission;
    profiles.set(id, {id,name,host,port,secret,shared:shared === true,...extra});
  }
  return profiles;
}

export function publicProfiles(profiles) {
  return [...profiles.values()].map(({id,name,shared,browserPort,defaultPermission}) => ({
    id,name,shared,...(browserPort?{browserPort}:{}),...(defaultPermission==='full-access'?{defaultPermission}:{})
  }));
}

export function profileRoute(profiles, url, socket = false) {
  const match = /^\/_profiles\/([A-Za-z0-9_+@.-]{1,254})(\/.*)$/.exec(url.pathname);
  if (!match) return;
  const profile = profiles.get(match[1]);
  const path = match[2];
  if (!profile || (socket ? !['/ws','/terminal'].includes(path)
    : !/^\/api\/(?!auth(?:\/|$))[a-zA-Z0-9_/-]+$/.test(path))) return;
  return {profile, path:path+url.search};
}

function internalHeaders(profile) {
  return {authorization:'Bearer '+profile.secret, 'x-forwarded-for':'gateway'};
}

export function forwardHttp(req, res, {profile,path}) {
  const headers = internalHeaders(profile);
  for (const field of ['content-type','content-length','accept']) {
    if (req.headers[field]) headers[field] = req.headers[field];
  }
  const upstream = (profile.tls?secureRequest:request)({hostname:profile.host, port:profile.port, path, method:req.method, headers}, source => {
    const out = {'cache-control':'no-store','x-content-type-options':'nosniff'};
    for (const field of ['content-type','content-length','content-disposition','x-cage-file-error','x-accel-buffering','cross-origin-resource-policy']) {
      if (source.headers[field]) out[field]=source.headers[field];
    }
    res.writeHead(source.statusCode,out);
    if (path.startsWith('/api/events')) res.flushHeaders();
    source.on('error', () => res.destroy());
    res.on('close', () => source.destroy());
    source.pipe(res);
  });
  upstream.on('error', () => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify({error:'账号工作站暂时不可用'}));
  });
  upstream.setTimeout(path.endsWith('/api/folders')&&req.method==='POST'?320000:90000, () => upstream.destroy(Error('Worker timeout')));
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

// An already serialized history can double in size inside the RPC envelope.
export const sharedRpcLimit=256000+2*historyLimit;
export async function workerRpc(profile, method, params, signal) {
  const body=JSON.stringify({id:1,method,params});
  const shared=method==='thread/start'&&params?.cageComputerTransfer||method==='host/thread/extract'&&params?.prior||method==='turn/start'&&params?.additionalContext?.sharedConversation||method==='host/edit'&&params?.editBinding;
  const headers={...internalHeaders(profile),'content-type':'application/json'};
  if(shared)headers['x-cage-history']='1';
  if(Buffer.byteLength(body)>(shared?sharedRpcLimit:256000))throw Object.assign(Error('请求过大，请缩短内容或使用手动交接。'),{rejected:true});
  const response=await fetch('http://'+profile.host+':'+profile.port+'/api/rpc',{
    method:'POST',headers,
    body,redirect:'error',signal:signal||AbortSignal.timeout(35000),
  });
  if(!response.ok)throw Error('工作站不可用，请检查连接。');
  const reply=await response.json();
  if(reply.type==='rpc/error'){
    const error=Object.assign(Error(reply.error),{code:reply.code});
    error.rejected=!/timed out|exited|shutting down|disconnect/i.test(reply.error);
    throw error;
  }
  if(reply.type!=='rpc/result')throw Error('工作站响应异常');
  return reply.result;
}

export function forwardSocket(client, {profile,path}, conversations) {
  const target = new WebSocket((profile.tls?'wss://':'ws://')+profile.host+':'+profile.port+path, {
    headers:internalHeaders(profile), handshakeTimeout:10000,
  });
  const waiting = [];
  let bytes = 0;
  function close() {
    for (const socket of [client,target]) {
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.close();
    }
  }
  for (const socket of [target, client]) {
    socket.on('error', close);
    socket.on('close', close);
  }
  client.on('message', (data,binary) => {
    if(conversations && path.split('?')[0]==='/ws'){
      let message;
      try { message=parseBridgeMessage(data.toString()); } catch { return close(); }
      // An event stream belongs to the worker WebSocket, never to an HTTP request.
      const stream=['host/voice','host/files','host/migration','host/remote'].includes(message?.method)||message?.method==='host/mcp'&&['subscribe','unsubscribe'].includes(message.params?.action);
      if(message?.type==='rpc'&&!stream){
        void conversations.dispatch(profile,message,params=>{
          if(client.readyState===WebSocket.OPEN)client.send(JSON.stringify({
            type:'codex/notification',payload:{method:message.params?.listKey?'cage/list/partial':'cage/search/partial',params}
          }));
        }).then(reply=>{
          if(client.readyState===WebSocket.OPEN)client.send(JSON.stringify(reply));
        });
        return;
      }
    }
    if (target.readyState === WebSocket.OPEN) target.send(data,{binary});
    else if (target.readyState === WebSocket.CONNECTING && (bytes+=data.length) <= 1024*1024) waiting.push([data,binary]);
    else close();
  });
  target.on('open', () => {
    for (const [data,binary] of waiting) target.send(data,{binary});
    waiting.length=0;
  });
  target.on('message', (data,binary) => {
    if (client.readyState===WebSocket.OPEN) client.send(data,{binary});
  });
}

// These are public documents. Never send a workspace cookie, prompt or account ID.
export const policyPages = [
  {name:'使用条款',url:'https://openai.com/policies/terms-of-use/'},
  {name:'使用政策',url:'https://openai.com/policies/usage-policies/'},
];

export function effectiveDate(html) {
  const text = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<[^>]+>/g,' ').replace(/&nbsp;|\s+/g,' ');
  return text.match(/\b(?:effective(?: date)?|last updated)\s*:?\s*([A-Z][a-z]+\s+\d{1,2},?\s+\d{4})/i)?.[1] || null;
}

let cacheUntil = 0, cached;
export function policyDates() {
  if (!cached || Date.now() >= cacheUntil) {
    cacheUntil = Date.now() + 24*60*60*1000;
    cached = Promise.all(policyPages.map(async page=>{
      try {
        const response=await fetch(page.url,{redirect:'error',headers:{'Accept-Language':'en'},signal:AbortSignal.timeout(8000)});
        if (response.ok) return {...page,date:effectiveDate(await response.text())};
      } catch { /* Report an unavailable check without affecting account access. */ }
      return {...page,date:null};
    }));
  }
  return cached;
}

// Both endpoints are resolved from the gateway's configured worker profiles.
export async function copyHistoryUpload(from,to,path,signal){
  const endpoint=p=>'http://'+p.host+':'+p.port+'/api/files/';
  const response=await fetch(endpoint(from)+'download?'+new URLSearchParams({path}),{
    headers:internalHeaders(from),redirect:'error',signal
  });
  const size=Number(response.headers.get('content-length')??-1);
  if(!response.ok||!Number.isSafeInteger(size)||size<0||size>25*1024*1024){
    await response.body?.cancel();
    throw Error('附件不可用或超过 25 MB');
  }
  const body=await response.arrayBuffer();
  if(body.byteLength!==size)throw Error('附件不完整');
  const upload=await fetch(endpoint(to)+'upload?'+new URLSearchParams({name:path.split('/').at(-1)}),{
    method:'POST',headers:{...internalHeaders(to),'content-type':'application/octet-stream'},
    body,redirect:'error',signal
  });
  if(!upload.ok)throw Error('上传失败');
  return (await upload.json()).path;
}
