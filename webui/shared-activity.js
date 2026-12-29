import {computerActivity} from './computer.js';
import {reservations} from './public/plugin-reservations.js';
import {historyTools} from './history-tools.js';

const retrievalNames=new Set(historyTools.map(t=>t.name));
export function historyRetrieval(item){
  if(item.namespace||item.server)return false;
  if(item.type==='functionCallOutput')return retrievalNames.has(item.name);
  return item.type==='dynamicToolCall'&&retrievalNames.has(item.tool);
}

// Legacy function outputs may have lost their server field. Only apply the
// bare-name fallback when a different provider is not explicitly identified.
export function sharedTool(item){
  item=computerActivity(item);
  if(!['mcpToolCall','dynamicToolCall','functionCallOutput'].includes(item.type))return item;
  const tool=item.tool||item.name||'';
  const provider=item.server||item.namespace;
  const entry=reservations.find(({server,privateTools})=>provider?
    [server,'mcp__'+server].includes(provider):
    privateTools.some(name=>tool===name||tool==='mcp__'+server+'__'+name));
  if(!entry)return item;
  const {id,status,sharedHistory}=item;
  return {id,type:'mcpToolCall',server:entry.server,tool,status,sharedHistory};
}

// Shared display and handoff projection. Only retain explicitly selected fields.
const clip=(value,n=4096)=>typeof value==='string'?
  value.length>n?value.slice(0,n)+'\n…（已截取）':value:'';

function activity(item,id,budget){
  if(historyRetrieval(item))return null;
  item=sharedTool(item);
  const status=['completed','failed','interrupted','declined','inProgress'].includes(item.status)?item.status:'completed';
  const base={id,type:item.type,status,sharedHistory:true};
  const detail=value=>{
    if(!value)return '';
    if(budget.handoff)return value;
    if(budget.left<=0)return '（输出已省略）';
    const text=clip(value,Math.min(32768,budget.left));
    budget.left-=text.length;
    return text;
  };
  switch(item.type){
    case 'commandExecution':
      return {...base,command:clip(item.command||item.commandActions?.[0]?.command,budget.handoff?Infinity:4096),
        exitCode:Number.isInteger(item.exitCode)?item.exitCode:null,
        aggregatedOutput:detail(item.aggregatedOutput)};
    case 'fileChange':
      return {...base,changes:(item.changes||[]).map(change=>({
        path:clip(change.path),kind:{type:clip(change.kind?.type,32)||'update'},diff:detail(change.diff)
      }))};
    case 'subAgentActivity':
      return {...base,kind:clip(item.kind,32)};
    case 'functionCallOutput':
      return {...base,type:'dynamicToolCall',tool:clip(item.name)||'工具调用',
        ...(item.namespace?{namespace:clip(item.namespace)}:{}),
        ...(item.server?{server:clip(item.server)}:{}),
        output:budget.handoff?detail(typeof item.output==='string'?item.output:''):undefined};
    case 'imageView':
    case 'imageGeneration':
    case 'enteredReviewMode':
    case 'exitedReviewMode':
    case 'sleep':
      return {...base,type:'dynamicToolCall',tool:{
        imageView:'查看图片',imageGeneration:'生成图片',enteredReviewMode:'进入代码审查',
        exitedReviewMode:'结束代码审查',sleep:'等待'
      }[item.type]};
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall': {
      if(!budget.handoff)return {...base,server:clip(item.server),tool:clip(item.tool)};
      const content=item.result?.content||item.contentItems;
      const output=Array.isArray(content)?content.filter(c=>c?.type==='text'||c?.type==='inputText')
        .map(c=>c.text).join('\n'):'';
      return {...base,server:clip(item.server),tool:clip(item.tool),
        ...(item.namespace?{namespace:clip(item.namespace)}:{}),
        arguments:detail(JSON.stringify(item.arguments)),output:detail(output||clip(item.error?.message))};
    }
    case 'webSearch':return {...base,query:clip(item.query)};
    case 'contextCompaction':return base;
    case 'plan':return {...base,text:detail(item.text)};
    default:return null;
  }
}

// Apply browser limits even when the original worker is offline.
export function displaySnapshot(turns,budget){
  return turns.map(turn=>({...turn,items:turn.items.map(item=>
    item.type==='userMessage'||item.type==='agentMessage'?item:activity(item,item.id,budget)
  ).filter(Boolean)}));
}

export function displayTurns(original,visible,budget){
  const byId=new Map(visible.map(turn=>[turn.id,turn]));
  return original.flatMap(turn=>{
    const saved=byId.get('shared-'+turn.id);
    const items=[];
    let index=0;
    for(const [i,item] of (turn.items||[]).entries()){
      if(item.type==='userMessage'||item.type==='agentMessage'){
        const text=item.type==='userMessage'?item.content?.some(x=>x.type==='text'&&x.text?.trim()):item.text?.trim();
        const questions=item.type==='agentMessage'&&item.questions?.map(q=>({
          title:clip(q.title),options:q.options?.map(option=>clip(option))||[]
        }));
        if((text||item.type==='userMessage'&&item.content?.some(c=>c.type==='localImage')&&saved?.items[index]?.attachments?.length)&&saved?.items[index]){
          const entry=saved.items[index++];
          items.push(questions?.length?{...entry,questions}:entry);
        }else if(questions?.length){
          items.push({type:'agentMessage',id:'shared-question-'+turn.id+'-'+i,sharedHistory:true,text:'',questions});
        }
      }else{
        const projected=activity(item,'shared-action-'+turn.id+'-'+i,budget);
        if(projected)items.push(projected);
      }
    }
    // Preserve predecessor offsets for legacy turns containing only lookups.
    if(!items.length&&!(budget.handoff&&turn.items?.some(historyRetrieval)))return [];
    return [{id:'shared-'+turn.id,status:turn.status,items,
      ...(Number.isFinite(turn.durationMs)?{durationMs:turn.durationMs}:{})}];
  });
}
