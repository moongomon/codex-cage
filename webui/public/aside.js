import {isSupervisorMessage} from './message-source.js';
import {ui,uiList} from './ui-values.js';
import {node,field,button,dialogHeader} from './panel-kit.js';

function panel(title){
  const dialog=node('dialog',null,'item-reader aside-dialog');
  dialog.append(dialogHeader(dialog,title));
  document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();
  return dialog;
}

export function recapRows(thread){
  const rows=[];
  for(const turn of (thread.turns||[]).slice(-8)){
    const inputs=turn.items.filter(i=>i.type==='userMessage');
    const excerpt=items=>items.flatMap(i=>i.content||[]).filter(c=>c.type==='text').map(c=>c.text).join(' ').slice(0,220);
    const user=excerpt(inputs.filter(i=>!isSupervisorMessage(i)));
    const supervisor=excerpt(inputs.filter(isSupervisorMessage));
    const reply=turn.items.findLast(i=>i.type==='agentMessage'&&i.text)?.text;
    const files=new Set(turn.items.filter(i=>i.type==='fileChange').flatMap(i=>i.changes||[]).map(c=>c.path));
    if(user||supervisor||reply||files.size)rows.push({user,supervisor,reply:reply?.slice(0,650),files:[...files],status:turn.status});
  }
  return rows;
}
export function recap(thread){
  const dialog=panel('近期回顾');
  dialog.append(node('p','本地摘录 最近已加载的 8 个回合，长消息仅展示开头。'));
  const rows=recapRows(thread);
  if(!rows.length)dialog.append(node('p','暂无可显示的内容'));
  for(const r of rows){
    if(r.supervisor)dialog.append(node('strong','Supervisor'),node('pre',r.supervisor));
    if(r.user||!r.supervisor)dialog.append(node('strong',ui`${r.user||r.status}`));
    if(r.reply)dialog.append(node('pre',r.reply));
    if(r.files.length)dialog.append(node('p',ui`文件 ${uiList(r.files)}`));
  }
}

export async function side(thread,rpc,toast){
  const target=window.open('about:blank','_blank');
  if(!target)return toast('请允许弹出新标签页后重试');
  target.opener=null;
  try{
    const {thread:fork}=await rpc('thread/fork',{threadId:thread.id,excludeTurns:true,deferGoalContinuation:true});
    const url=new URL(location.href);
    url.pathname='/';url.hash='';
    url.searchParams.delete('threadOwner');
    url.searchParams.set('thread',fork.id);
    if(target.closed)return toast('分叉已创建，可从会话列表打开');
    target.location.replace(url.href);
  }catch(e){target.close();toast(e.message)}
}

export function temporaryChat(rpc,source,model){
  const dialog=panel(source?'临时插问':'临时会话');
  const log=node('div',null,'aside-log');
  const input=field('输入问题','','textarea');
  const status=node('p');
  status.setAttribute('role','status');
  let key,timer,output,busy=false;
  const call=(action,params={})=>rpc('host/aside',{action,key,...params});
  function update(result){
    if(!dialog.open)return;
    busy=result.busy;
    output.textContent=result.text||'';
    status.textContent=result.error||(busy?'回答中…':'');
    send.disabled=busy;
    stop.hidden=!busy;
    retry.hidden=true;
    if(busy)timer=setTimeout(poll,800);
    else if(!output.textContent&&!result.error)status.textContent='回合已结束，未收到文本。';
    log.scrollTop=log.scrollHeight;
  }
  function failed(error){
    status.textContent=error.message;
    retry.hidden=!key;
    send.disabled=!!key;
    if(!key)busy=false;
  }
  async function poll(){
    clearTimeout(timer);
    if(!dialog.open||!key)return;
    try{update(await call('read'))}catch(e){failed(e)}
  }
  const send=button('发送问题');
  send.onclick=async()=>{
    const text=input.value.trim();
    if(!text||busy)return;
    busy=true;send.disabled=true;status.textContent='正在连接…';
    try{
      if(!key)key=(await call('open',{source})).key;
      if(!dialog.open){void call('close').catch(()=>{});return}
      output=node('pre');
      log.append(node('strong',text),output);
      if(input.value.trim()===text)input.value='';
      update(await call('send',{text,model:model||undefined}));
    }catch(e){failed(e)}
  };
  const stop=button('停止',async()=>{await call('stop');await poll()},failed);
  const retry=button('重新读取',poll);
  stop.hidden=retry.hidden=true;
  if(source)dialog.append(node('small','Only recent conversation text is included. Attachments, tool results and hidden memory context are excluded.'));
  dialog.append(node('small','使用当前账号额度。关闭后释放临时会话，不进入 WebUI 历史、队列或长期记忆。'),log,input,send,stop,retry,status);
  dialog.onclose=()=>{
    clearTimeout(timer);
    if(key)void call('close').catch(()=>{});
    dialog.remove();
  };
  input.focus();
}
