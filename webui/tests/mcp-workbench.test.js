import {test,expect} from 'bun:test';
import {mkdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {temporary} from './resilience/support.js';
import {SkillRoots,mcpInspect,McpStreams,preview,inventory} from '../mcp-workbench.js';
import {mcpAction} from '../extensions.js';
import {parseArgs,expandTemplate} from '../public/mcp-workbench.js';

test('extra roots resolve inside the workstation only, are versioned and clear on restart',()=>temporary(async home=>{
  const dir=home+'/dir',calls=[];
  mkdirSync(dir);mkdirSync(dir+'/ok');
  symlinkSync(home,dir+'/escape');symlinkSync(dir+'/ok',dir+'/alias');writeFileSync(dir+'/file','text');
  const roots=new SkillRoots([dir,home+'/missing'],async(m,p)=>calls.push([m,p]));
  const version=roots.current.version;
  for(const paths of [[dir+'/escape'],[dir+'/ok',dir+'/alias'],[dir+'/missing'],['.'],[dir+'/file']])
    await expect(roots.update({paths,version})).rejects.toThrow(paths.length>1?/目录重复/:paths[0]==='.'?/绝对目录路径/:paths[0].endsWith('/missing')?/ENOENT/:
      paths[0].endsWith('/file')?/not a directory/:/outside allowed roots/);
  const current=await roots.update({paths:[dir+'/alias'],version});
  expect(calls).toEqual([['skills/extraRoots/set',{extraRoots:[dir+'/ok']}]]);
  await expect(roots.update({version,paths:[]})).rejects.toThrow(/目录列表已变化/);
  expect((await roots.update({...current,paths:[]})).paths).toEqual([]);
  roots.reset();expect(roots.current.version).not.toBe(version);
}));
test('reserved MCP entries cannot be modified or removed',async()=>{
  for(const name of ['cage_station','cage_memory'])for(const action of ['add','edit','remove'])
    await expect(mcpAction({name,action},async()=>{})).rejects.toThrow('工作站管理');
});
test('tool requires matching scope and schema before dispatch, preserves unsuccessful response',async()=>{
  const calls=[];
  const invoke=p=>mcpInspect({action:'invoke',server:'demo',environmentId:'e',threadId:'t',tool:'echo',arguments:{n:2},confirmed:true,...p},async(m,params)=>{
    if(m==='mcpServerStatus/list')return {data:[{name:'demo',environmentId:'e',tools:{echo:{inputSchema:{type:'object',required:['n'],properties:{n:{type:'integer'}}}}}}]};
    calls.push([m,params]);return {isError:true,content:[{text:'oops'}]};
  });
  for(const p of [{confirmed:false},{environmentId:'other'},{tool:'absent'},{arguments:{n:'string'}},{arguments:null},{threadId:''}])
    await expect(invoke(p)).rejects.toThrow(p.confirmed===false?/确认调用/:p.threadId===''?/对应环境的会话/:
      p.arguments===null?/JSON 对象/:p.arguments?/参数不符合工具定义/:/工具或环境已变化/);
  expect(await invoke({_meta:{secret:1}})).toEqual({isError:true,text:'oops',truncated:false});
  expect(calls).toEqual([['mcpServer/tool/call',{server:'demo',threadId:'t',environmentId:'e',tool:'echo',arguments:{n:2}}]]);
});
test('resource previews are bounded, URI components encoded and hidden metadata removed',async()=>{
  expect(expandTemplate('test://demo/{id}',{id:'a/b ?'})).toBe('test://demo/a%2Fb%20%3F');
  expect(()=>expandTemplate('demo:{+path}',{})).toThrow(/不支持的 URI/);
  expect(()=>parseArgs('[]')).toThrow(/JSON 对象/);
  const data=await mcpInspect({action:'resource',server:'test',uri:'demo:test'},async(m,p)=>{
    expect(m).toBe('mcpServer/resource/read');expect(p).toEqual({server:'test',uri:'demo:test'});
    return {contents:[{blob:'secret'},{text:'<a>hello</a>'}]};
  });
  expect(data.text).not.toContain('secret');expect(data.text).toContain('<a>');
  expect(preview({contents:[{text:'x'.repeat(33000)}]}).text.length).toBe(32768);
  const view=inventory({data:[{name:'test',httpUrl:'secret',tools:{echo:{_meta:'secret'}},resources:[{uri:'demo:test',annotations:'secret'}]}]});
  expect(JSON.stringify(view)).not.toContain('secret');
});
test('hosted notifications are restricted to their initiating socket and stop exactly once',async()=>{
  const calls=[],messages=[],client={readyState:1,send:s=>messages.push(JSON.parse(s))};
  const subscriptions=new McpStreams(async(m,p)=>{calls.push([m,p]);return {}});
  const p={threadId:'t',server:'codex_apps',name:'changes',confirmed:true,arguments:{}};
  await expect(subscriptions.start(null,p)).rejects.toThrow(/需要 WebSocket/);
  const {subscriptionId}=await subscriptions.start(client,p);
  await expect(subscriptions.stop({},subscriptionId)).rejects.toThrow(/没有该订阅/);
  subscriptions.forward({subscriptionId,notification:{method:'changed'}});
  expect(messages[0].payload.params.text).toContain('changed');
  await Promise.all([subscriptions.stop(client,subscriptionId),subscriptions.stop(client,subscriptionId)]);
  subscriptions.forward({subscriptionId,notification:{}});
  expect(messages.length).toBe(1);
  expect(calls.map(c=>c[0])).toEqual(['mcpServer/event/stream/start','mcpServer/event/stream/stop']);
});
