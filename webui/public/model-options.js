import {ui} from './ui-values.js';
import {button,choice,dialogHeader,field,group,labeled,node,row} from './panel-kit.js';
import {parseOutputSchema,serviceTiers} from './model-params.js';

const summaries=[['','沿用会话'],['auto','自动'],['concise','简短'],['detailed','详细'],['none','关闭']];
export function openModelOptions({state,prefs,rpc,model,effort,currentTurn,foreign,configuration,scope,toast}){
  if(!model)return toast('当前没有可用模型');
  const source=state.active?.id,turnId=currentTurn(),revision=scope();
  const same=()=>state.selectedModel===model.model&&source===state.active?.id&&scope()===revision;
  const saved=prefs.read(model.model),next=prefs.current()?.next||{};
  const tiers=serviceTiers(model);
  const dialog=node('dialog',null,'cage-menu preference-dialog');
  const list=node('div',null,'tool-stack preference-body');
  const alert=node('div','', 'tool-error');
  alert.setAttribute('role','alert');
  const fail=e=>{alert.textContent=e.message};
  const tier=choice('会话服务等级',[['','沿用会话'],...tiers],saved.tier||'');
  const tone=choice('回复语气',[['','默认'],['friendly','友好自然'],['pragmatic','务实精简'],['formal','正式严谨']],saved.tone||'');
  const summary=choice('推理摘要',summaries,saved.summary||'');
  const agents=choice('协作偏好',[['','默认'],['explicit','仅在明确要求时协作'],['solo','独立完成']],saved.agents||'');
  const once=choice('下一轮服务等级',[['','沿用会话'],...tiers],next.tier||'');
  const schema=field('最终回复 JSON Schema',next.schema?JSON.stringify(next.schema,null,2):'','textarea');
  schema.rows=5;
  schema.spellcheck=false;
  schema.placeholder='留空则不限制输出格式';
  const example=button('填入示例',()=>{
    if(schema.value.trim()&&!confirm('替换已填写的 Schema？'))return;
    schema.value=JSON.stringify({type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false},null,2);
    schema.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const skip=new Set(next.skip||[]);
  const plugins=node('div',null,'tool-stack');
  const picker=group('本轮避免使用插件',node('small','作为本轮偏好发送。当前 CLI 的禁用列表不强制过滤插件能力，不能代替权限设置。'),plugins);
  async function loadPlugins(){
    plugins.replaceChildren(node('small','正在读取已安装插件…'));
    try{
      const {marketplaces=[]}=await rpc('plugin/installed',{cwds:state.active?.cwd?[state.active.cwd]:[]});
      if(!dialog.open)return;
      const ids=new Set([...skip,...marketplaces.flatMap(m=>m.plugins.filter(p=>p.installed&&p.enabled).map(p=>p.id))]);
      plugins.replaceChildren();
      if(!ids.size)plugins.append(node('small','没有启用的插件'));
      for(const id of ids){
        const box=field(id,'','checkbox');
        box.checked=skip.has(id);
        box.onchange=()=>box.checked?skip.add(id):skip.delete(id);
        const label=node('label',null,'tool-row');
        label.append(box,node('span',id));
        plugins.append(label);
      }
    }catch(e){plugins.replaceChildren(node('small',e.message),button('重试',loadPlugins))}
  }
  picker.ontoggle=()=>{if(picker.open&&!plugins.childNodes.length)void loadPlugins()};
  picker.open=skip.size>0;
  const ultra=model.supportedReasoningEfforts?.some(o=>o.reasoningEffort==='ultra');
  const savedFields=node('div',null,'preference-grid');
  savedFields.append(...[tier,summary,tone,agents].map(labeled));
  const title=model.displayName||model.model;
  list.append(node('strong',ui`${title} 此工作站的模型偏好`),savedFields,
    node('small','服务等级可能影响额度。语气与协作偏好通过本轮上下文传达。'+(ultra?'该模型支持在推理菜单选择 Ultra。':'')));
  if(turnId&&source&&!foreign(state.active)){
    list.append(group('更新当前运行中的回合',node('p','仅影响此回合后续步骤。不会重启正在执行的步骤，也不会修改已经启动的子任务。'),
      button('应用模型、推理强度、摘要和服务等级',async()=>{
        if(!same()||currentTurn()!==turnId)throw Error('当前回合已变化，请重新打开');
        const params={threadId:source,turnId,model:model.model,effort};
        if(summary.value)params.summary=summary.value;
        if(tier.value)params.serviceTier=tier.value==='default'?null:tier.value;
        const result=await rpc('turn/settings/update',params);
        if(result.status!=='applied'||!same()||currentTurn()!==turnId)throw Error('回合已结束或不支持此次更新');
        toast('当前回合设置已更新');
      },fail)));
  }
  list.append(node('strong','仅下一轮'),node('small','用于下一次发送新回合、加入待发队列或编辑重发。追加指令不会消耗。切换会话后清除。'),
    labeled(once),labeled(schema),row(example,button('清空',()=>{schema.value='';schema.dispatchEvent(new Event('input',{bubbles:true}))})),picker);
  const save=button('保存偏好',()=>{
    if(!same())throw Error('模型或会话已变化，请重新打开');
    const pending={tier:once.value,schema:parseOutputSchema(schema.value),skip:[...skip]};
    if(pending.skip.join('').length>8000)throw Error('选择的插件过多');
    prefs.save({tier:tier.value,summary:summary.value,tone:tone.value,agents:agents.value},pending);
    dialog.close();
    toast('模型偏好已保存');
  },fail);
  save.classList.add('primary');
  dialog.append(dialogHeader(dialog,'模型参数'),list,alert,row(button('工作站配置',()=>{dialog.close();configuration()}),save));
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
