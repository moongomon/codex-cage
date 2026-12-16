import {test,expect} from 'bun:test';
import {presetStore,readConversation,copyReply} from '../public/command-tools.js';
import {storage} from './resilience/support.js';
test('presets are per store, preserve literal text and detect concurrent edits',()=>{
  const local=storage(),a=presetStore(local),b=presetStore(local);
  a.update(' item ','hello\nworld');
  expect(()=>b.update('item','overwritten')).toThrow(/窗口/);
  expect(presetStore(local).rows).toEqual([{name:'item',text:'hello\nworld'}]);
  expect(presetStore(storage()).rows).toEqual([]);
  a.update('item',null);expect(presetStore(local).rows).toEqual([]);
});
test('full export walks pages, refuses duplicate cursors and respects the shared projection',async()=>{
  const thread={id:'a'};
  const data=await readConversation(thread,async(m,p)=>{
    expect(m).toBe('thread/turns/list');expect(p.itemsView).toBe('full');
    return p.cursor?{data:[{id:'1'}]}:{data:[{id:'2'}],nextCursor:'page'};
  });
  expect(data.turns.map(t=>t.id)).toEqual(['1','2']);
  await expect(readConversation(thread,async()=>({data:[],nextCursor:'same'}))).rejects.toThrow(/分页/);
  expect(await readConversation(thread,async(m,p)=>{
    expect(m).toBe('cage/read');expect(p.owner).toBe('owner');
    return {thread};
  },'owner')).toEqual(thread);
  await expect(readConversation(thread,async()=>({thread:{id:'changed'}}),'owner')).rejects.toThrow(/会话已变更/);
});
test('empty replies do not touch clipboard or trigger a model call',async()=>{
  let note;
  await copyReply({turns:[]},()=>{throw Error('unexpected')},null,()=>true,v=>note=v);
  expect(note).toContain('没有回复');
});
