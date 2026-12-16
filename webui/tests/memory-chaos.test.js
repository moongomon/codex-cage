import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryService} from '../memory-mcp.js';

async function isolated(run){
  const home=mkdtempSync(join(tmpdir(),'cage-chaos-'));
  const worker=new MemoryService(home);
  try{await run(worker,home)}
  finally{worker.store.db.close();rmSync(home,{recursive:true,force:true})}
}
const add=text=>({action:'add',scope:'global',text,pinned:true});
const list=async worker=>(await worker.change({action:'list'})).items.map(item=>item.text);

test('locked writer, forced process death, rollback and fresh writer recovery',()=>isolated(async(reader,home)=>{
  await reader.change(add('committed'));
  reader.store.db.exec('PRAGMA busy_timeout=30');
  const writer=Bun.spawn([process.execPath,'-e',`
    import {MemoryService} from './memory-mcp.js';
    const service=new MemoryService(process.env.HOME);
    service.store.db.exec('BEGIN IMMEDIATE');
    await service.change({action:'import',items:[{scope:'global',text:'partial'},{scope:'global',text:'partial two'}]});
    console.log('uncommitted');
    setInterval(()=>{},1000);
  `],{cwd:join(import.meta.dir,'..'),env:{HOME:home},stdout:'pipe',stderr:'inherit'});
  try{
    const ready=await writer.stdout.getReader().read();
    expect(new TextDecoder().decode(ready.value).trim()).toBe('uncommitted');
    await expect(reader.change(add('blocked'))).rejects.toThrow(/locked|busy/i);
    expect(await list(reader)).toEqual(['committed']);
  }finally{
    writer.kill('SIGKILL');
    await writer.exited;
  }
  const fresh=new MemoryService(home);
  try{
    expect(fresh.store.db.query('PRAGMA integrity_check').get().integrity_check).toBe('ok');
    expect(await list(fresh)).toEqual(['committed']);
    await fresh.change(add('recovered'));
    expect(await list(reader)).toEqual(['recovered','committed']);
  }finally{fresh.store.db.close()}
}),30000);

test('SQLite page exhaustion rolls back a bulk import, then permits new writes',()=>isolated(async(api)=>{
  await api.change(add('baseline'));
  const db=api.store.db;
  const pages=db.query('PRAGMA page_count').get().page_count;
  db.exec('PRAGMA max_page_count='+pages);
  const items=Array.from({length:80},(_,i)=>add(i+' '+('容量测试'.repeat(120))));
  await expect(api.change({action:'import',items})).rejects.toThrow(/full/i);
  db.exec('PRAGMA max_page_count=10000');
  expect(await list(api)).toEqual(['baseline']);
  await api.change(add('new'));
  expect(await list(api)).toEqual(['new','baseline']);
}));

test('MCP truncated JSON, stall and disconnect never replace a working provider',()=>isolated(async(api)=>{
  await api.change(add('keep'));
  let stall=false,release;
  const gate=new Promise(resolve=>{release=resolve});
  const server=Bun.serve({unix:api.socket,async fetch(){
    if(stall)await gate;
    return new Response('{"jsonrpc":',{headers:{'Content-Type':'application/json'}});
  }});
  const select=()=>api.change({action:'provider',provider:'socket'});
  try{
    await expect(select()).rejects.toThrow('MCP');
    stall=true;
    const start=performance.now();
    await expect(select()).rejects.toThrow('MCP');
    expect(performance.now()-start).toBeLessThan(6000);
  }finally{release();server.stop(true)}
  await expect(select()).rejects.toThrow('MCP');
  expect(api.prefs().provider).toBe('builtin');
  expect(await list(api)).toEqual(['keep']);
}),30000);

test('a delayed provider probe cannot undo another worker disabling memory',()=>isolated(async(api,home)=>{
  const other=new MemoryService(home),gate=Promise.withResolvers();
  try{
    api.remote=async name=>name?{enabled:true,items:[]}:gate.promise;
    const switching=api.change({action:'provider',provider:'socket'});
    await other.change({action:'provider',provider:'off'});
    gate.resolve();
    await expect(switching).rejects.toThrow(/记忆设置已变化/);
    expect(other.prefs().provider).toBe('off');
  }finally{other.store.db.close()}
}));

test('in-flight MCP listings are discarded after a cross-worker switch',()=>isolated(async(api,home)=>{
  const other=new MemoryService(home),gate=Promise.withResolvers();
  try{
    api.remote=async()=>({enabled:true,items:[]});
    await api.change({action:'provider',provider:'socket'});
    api.remote=()=>gate.promise;
    const stale=api.change({action:'list'});
    await other.change({action:'provider',provider:'off'});
    gate.resolve({enabled:true,items:[{text:'old'}]});
    const result=await stale;
    expect(result.items).toEqual([]);
    expect(result.provider).toBe('off');
  }finally{other.store.db.close()}
}));
