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
