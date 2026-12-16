import {test,expect} from 'bun:test';
import {stationService,stationCall,stationServer} from '../station-mcp.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {Schedules} from '../schedules.js';
import {mkdtempSync,rmSync} from 'node:fs';
test('local MCP commands, isolation, rejected writes and socket loss',async()=>{
  const dir=mkdtempSync('/tmp/station-test-');
  const jobs=new Schedules(dir+'/jobs.json',[dir],()=>{throw Error()});
  const a=stationService(jobs,{snapshot:()=>({reason:'slow'})},{usage:()=>({status:'observed'}),notices:()=>({items:[{text:'local'}]})});
  const b=stationService(new Schedules(dir+'/other.json',[dir],null),null);
  const call=(name,args={})=>stationCall(a.socket,name,args);
  const client=new Client({name:'test',version:'1'});
  try{
    const [left,right]=InMemoryTransport.createLinkedPair();
    await Promise.all([stationServer(a.socket).connect(left),client.connect(right)]);
    const tools=(await client.listTools()).tools;
    expect(tools.length).toBe(7);
    for(const name of ['account_usage','account_announcements']){
      expect(tools.find(t=>t.name===name).annotations.readOnlyHint).toBe(true);
      await expect(call(name,{owner:'b'})).rejects.toThrow(/Local operation rejected/);
    }
    expect(await call('account_usage')).toEqual({status:'observed'});
    expect(await stationCall(b.socket,'account_usage',{})).toEqual({status:'unknown'});
    expect((await call('account_announcements')).items[0].text).toBe('local');
    expect((await stationCall(b.socket,'account_announcements',{})).items).toEqual([]);
    expect((await client.callTool({name:'account_health',arguments:{}})).content[0].text).toContain('slow');
    const {id}=await call('schedule_create',{cwd:dir,text:'test',time:'00:00',frequency:'daily'});
    expect((await stationCall(b.socket,'schedule_list',{})).jobs).toEqual([]);
    for(const [name,args] of [['schedule_remove',{id:'unknown'}],['schedule_list',{owner:'b'}],['schedule_run',{id}],['schedule_create',{}]])
      await expect(call(name,args)).rejects.toThrow(/Local operation rejected/);
    for(let bits=0;bits<8;bits++)for(let i=0;i<3;i++){
      const enabled=!!(bits&(1<<i));
      await call('schedule_enabled',{id,enabled});
      expect(jobs.jobs[0].enabled).toBe(enabled);
    }
    jobs.jobs[0].needsOwner=true;
    await expect(call('schedule_remove',{id})).rejects.toThrow(/Local operation rejected/);
    jobs.jobs[0].needsOwner=false;
    await call('schedule_remove',{id});
    expect(jobs.jobs).toEqual([]);
  }finally{await client.close();a.close();b.close();rmSync(dir,{recursive:true,force:true})}
  await expect(call('schedule_list')).rejects.toThrow(/ENOENT|ECONNREFUSED|closed|connect/);
},180000);
