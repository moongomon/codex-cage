import {test,expect} from 'bun:test';
import {displayTurns,historyRetrieval} from '../shared-activity.js';

test('only built-in lookups are omitted across tool kinds and providers',()=>{
  for(const tool of ['history_info','history_search','history_around','history_read','history_reader','other']){
    for(const type of ['dynamicToolCall','functionCallOutput','mcpToolCall','commandExecution']){
      for(const provider of [{},{server:'external'},{namespace:'external'}]){
        const item={type,name:tool,tool,...provider};
        const hidden=!Object.keys(provider).length&&['dynamicToolCall','functionCallOutput'].includes(type)
          && !['history_reader','other'].includes(tool);
        expect(historyRetrieval(item)).toBe(hidden);
      }
    }
  }
});

test('repeated retrieval leaves original intact and keeps handoff turn offsets',()=>{
  for(const n of [1,2,20,411,601]){
    const items=Array.from({length:n},(_,i)=>({type:'dynamicToolCall',tool:'history_read',contentItems:[{type:'text',text:String(i)}]}));
    const turns=[{id:'t',items}];
    expect(displayTurns(turns,[],{handoff:true})[0].items).toEqual([]);
    expect(displayTurns(turns,[],{left:2000})).toEqual([]);
    expect(items).toHaveLength(n);
  }
});

test('memory activity projection handles native, qualified and legacy representations',()=>{
  for(const tool of ['memory_search','memory_add','memory_update','memory_delete','memory_list']){
    for(const fields of [
      {type:'mcpToolCall',server:'cage_memory',tool},
      {type:'dynamicToolCall',namespace:'mcp__cage_memory',tool},
      {type:'functionCallOutput',name:'mcp__cage_memory__'+tool},
      {type:'functionCallOutput',name:tool},
      {type:'dynamicToolCall',tool}
    ]){
      const secret='fixture-memory-payload';
      const item={...fields,arguments:{text:secret},error:{message:secret},output:secret,contentItems:[{type:'text',text:secret}]};
      const projected=displayTurns([{id:'T',items:[item]}],[],{handoff:true});
      expect(JSON.stringify(projected)).not.toContain(secret);
      expect(JSON.stringify(projected)).toContain(tool);
      expect(item.arguments.text).toBe(secret);
    }
  }
});

test('external function outputs keep their provider across handoff projection',async()=>{
  const {sharedTool}=await import('../shared-activity.js');
  for(const provider of [{namespace:'external'},{server:'external'}]){
    const item={type:'functionCallOutput',name:'memory_search',output:'keep',...provider};
    const [turn]=displayTurns([{id:'T',items:[item]}],[],{handoff:true});
    expect(sharedTool(sharedTool(turn.items[0]))).toMatchObject({...provider,output:'keep'});
  }
});
