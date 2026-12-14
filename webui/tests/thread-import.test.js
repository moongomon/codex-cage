import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {importThread,recoveryNote} from '../thread-import.js';

for(const fork of [false,true])test('import complete history, fork='+fork,async()=>{
  const root=mkdtempSync(tmpdir()+'/thread-copy-');
  try{
    const header=id=>({type:'session_meta',payload:{id,session_id:id}});
    const log=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('');
    const history=log([header('parent'),{type:'response_item',payload:{type:'function_call_output',output:'结果'}},
      {type:'event_msg',payload:{type:'thread_settings_applied',thread_id:'parent'}}]);
    writeFileSync(root+'/parent',history+(fork?log([{type:'event_msg',payload:{message:'later'}}]):''));
    const child=header('child');
    child.ordinal=3;
    child.payload.history_base={thread_id:'parent',end_byte_offset:Buffer.byteLength(history)};
    child.payload.forked_from_id='parent';
    writeFileSync(root+'/child',log([child,{ordinal:4,type:'compacted',payload:{message:'summary'}}]));
    const turns=[{status:'completed',items:[]}],source=fork?'child':'parent';
    const rpc=async(method,{threadId:id,path})=>{
      if(method==='thread/resume'){
        const raw=readFileSync(path,'utf8'),rows=raw.trim().split('\n').map(JSON.parse);
        expect(raw).not.toContain('later');
        expect(raw).not.toContain('parent');
        expect(rows.map(r=>r.ordinal)).toEqual(fork?[0,1,2,3,4]:[0,1,2,3]);
        expect(rows[1].payload.content[0].text).toBe(recoveryNote);
        expect(rows[2].payload.output).toBe('结果');
        expect(rows[3].payload.thread_id).toBe(id);
        expect(rows[0].payload.session_id).toBe(id);
        if(fork)expect(rows[4].type).toBe('compacted');
      }else expect(['thread/read','thread/name/set']).toContain(method);
      return {thread:{id,sessionId:id,path:root+'/'+id,turns,status:{type:'idle'}}};
    };
    const result=await importThread(source,root,rpc,{list:()=>({items:[]})});
    expect(result.thread.id).not.toBe(source);
    await expect(importThread(source,root,rpc,{list:()=>({items:[{}]})})).rejects.toThrow('队列');
  }finally{rmSync(root,{recursive:true,force:true})}
});
