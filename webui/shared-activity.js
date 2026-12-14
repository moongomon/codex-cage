// Browser-only projection. Never store these records in links.history or pass
// them to the model. Keep the original text items and their stable IDs.
const clip=(value,n=4096)=>typeof value==='string'?
  value.length>n?value.slice(0,n)+'\n…（已截取）':value:'';

function activity(item,id,budget){
  const status=['completed','failed','interrupted','declined','inProgress'].includes(item.status)?item.status:'completed';
  const base={id,type:item.type,status,sharedHistory:true};
  const detail=value=>{
    if(!value)return '';
    if(budget.left<=0)return '（输出已省略）';
    const text=clip(value,Math.min(32768,budget.left));
    budget.left-=text.length;
    return text;
  };
  switch(item.type){
    case 'commandExecution':
      return {...base,command:clip(item.command||item.commandActions?.[0]?.command),
        exitCode:Number.isInteger(item.exitCode)?item.exitCode:null,
        aggregatedOutput:detail(item.aggregatedOutput)};
    case 'fileChange':
      return {...base,changes:(item.changes||[]).map(change=>({
        path:clip(change.path),kind:{type:clip(change.kind?.type,32)||'update'},diff:detail(change.diff)
      }))};
    case 'subAgentActivity':
      return {...base,kind:clip(item.kind,32)};
    case 'functionCallOutput':
      return {...base,type:'dynamicToolCall',tool:clip(item.name)||'工具调用'};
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
    case 'collabAgentToolCall':
      return {...base,server:clip(item.server),tool:clip(item.tool)};
    case 'webSearch':return {...base,query:clip(item.query)};
    case 'contextCompaction':return base;
    case 'plan':return {...base,text:detail(item.text)};
    default:return null;
  }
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
        if(text&&saved?.items[index]){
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
    if(!items.length)return [];
    return [{id:'shared-'+turn.id,status:turn.status,items,
      ...(Number.isFinite(turn.durationMs)?{durationMs:turn.durationMs}:{})}];
  });
}
