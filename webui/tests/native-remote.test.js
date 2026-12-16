import {test,expect} from 'bun:test';
import {temporary} from './resilience/support.js';
import {writeFileSync,chmodSync} from 'node:fs';
import {NativeRemote,executionTargets} from '../native-remote.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';

test('executor addresses, credentials and directory are exclusively chosen on the server',()=>temporary(async dir=>{
  const file=dir+'/env.json',target={id:'one',cwd:'/work',url:'wss://example.invalid',token:'private'};
  writeFileSync(file,JSON.stringify([target]),{mode:0o600});
  const calls=[],client={readyState:1};
  let status='unknown',turn='other';
  const api=new NativeRemote(async(m,p)=>{
    calls.push([m,p]);
    if(m==='environment/status')return {status};
    if(m==='thread/turns/list')return {data:[{id:turn,status:'inProgress'}]};
  },file);
  const change=action=>api.change(client,{action,threadId:'test',environmentId:'one',turnId:'t',confirmed:true,url:'ws://invalid',cwd:'/wrong'});
  expect(await change('targets')).toEqual({rows:[{id:'one',cwd:'/work'}],invalid:false});
  await change('connect');
  expect(calls.at(-1)[1].execServerUrl).toBe('wss://example.invalid/');
  status='ready';
  await expect(change('attach')).rejects.toThrow(/远程操作未完成/);
  turn='t';await change('attach');
  expect(calls.at(-1)).toEqual(['thread/environment/attach',{threadId:'test',turnId:'t',environmentId:'one',cwd:'/work'}]);
  chmodSync(file,0o644);expect(()=>executionTargets(file)).toThrow(/执行环境文件权限无效/);
  chmodSync(file,0o600);
  for(const url of ['ws://example.invalid/','wss://user:pass@example.invalid','wss://example.invalid/?secret','https://example.invalid']){
    writeFileSync(file,JSON.stringify([{...target,url}]));expect(()=>executionTargets(file)).toThrow(/执行环境配置无效/);
  }
}));
test('pairing and grants stay in their window and revoke is single use',async()=>{
  let env='a';
  const call=async(m,p)=>{
    if(m.endsWith('status/read'))return {status:'connected',environmentId:env,installationId:'secret'};
    if(m.endsWith('pairing/start'))return {manualPairingCode:'123',pairingCode:'private',environmentId:env,expiresAt:Date.now()+5000};
    if(m.endsWith('pairing/status'))return {claimed:p.manualPairingCode==='123'};
    if(m.endsWith('client/list'))return {data:[{clientId:'hidden',displayName:'Device'}]};
    if(m.endsWith('client/revoke'))expect(p.clientId).toBe('hidden');
    return {};
  };
  const api=new NativeRemote(call),a={readyState:1},b={readyState:1};
  const run=(client,action,key)=>api.change(client,{action,confirmed:true,environmentId:env,key});
  expect(await run(a,'status')).toEqual({environmentId:'a',status:'connected'});
  const pair=await run(a,'pair');
  expect(pair.code).toBe('123');
  await expect(run(b,'check',pair.key)).rejects.toThrow(/远程操作未完成/);
  expect((await run(a,'check',pair.key)).claimed).toBe(true);
  await expect(run(a,'check',pair.key)).rejects.toThrow(/远程操作未完成/);
  const {rows}=await run(a,'clients');
  expect(rows[0].clientId).toBeUndefined();
  const {key}=rows[0];
  await expect(run(b,'revoke',key)).rejects.toThrow(/远程操作未完成/);
  env='b';await expect(run(a,'revoke',key)).rejects.toThrow(/远程操作未完成/);
  env='a';await run(a,'revoke',key);
  await expect(run(a,'revoke',key)).rejects.toThrow(/远程操作未完成/);
  for(const method of ['environment/add','thread/environment/attach','remoteControl/enable','remoteControl/client/revoke'])expect(isAllowedBrowserRpcMethod(method)).toBe(false);
});
