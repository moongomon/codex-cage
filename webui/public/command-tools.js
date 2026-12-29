import {hasEarlier} from './history-reader.js';
import {ui} from './ui-values.js';
import {node,field,button,row,labeled,skeleton} from './panel-kit.js';
import {messages,serialize} from './session-tools.js';
import {saveLocal} from './local-report.js';
import {livePanel} from './live-panel.js';

const presetKey='prompt-presets-v1';
export function presetStore(storage){
  let revision=storage.getItem(presetKey);
  const rows=JSON.parse(revision||'[]');
  if(!Array.isArray(rows)||rows.some(r=>!r||typeof r.name!=='string'||typeof r.text!=='string'))throw Error('预设格式无效');
  return {
    rows,
    update(name,text){
      name=name.trim();
      if(!name||name.length>80||text!==null&&(typeof text!=='string'||!text.trim()||text.length>12000))throw Error('请输入名称和提示词，名称最多 80 字，提示词最多 12000 字。');
      const next=rows.filter(r=>r.name!==name);
      if(text!==null)next.unshift({name,text});
      if(next.length>100)throw Error('最多保存 100 条预设');
      if(storage.getItem(presetKey)!==revision)throw Error('预设已在其他窗口修改，请重新打开');
      const encoded=JSON.stringify(next);
      storage.setItem(presetKey,encoded);
      revision=encoded;rows.splice(0,rows.length,...next);
    }
  };
}
export function presets(storage,draft,scope){
  const store=presetStore(storage),target=scope();
  const dialog=livePanel('提示词预设');
  const name=field('预设名称'),body=field('提示词内容','','textarea'),status=node('p'),list=node('div');
  name.maxLength=80;body.maxLength=12000;body.rows=5;
  const error=e=>{status.textContent=e.message};
  const insert=text=>{
    if(scope()!==target)throw Error('会话已切换，请重新打开预设');
    if(!text.trim())throw Error('请输入提示词');
    dialog.close();draft(text);
  };
  function render(){
    list.replaceChildren();
    if(!store.rows.length)list.append(node('p','还没有预设'));
    for(const entry of store.rows)list.append(row(node('strong',entry.name),
      button('插入草稿',()=>insert(entry.text),error),
      button('编辑',()=>{name.value=entry.name;body.value=entry.text;name.focus();status.textContent='修改名称后保存将新增一条预设。'}),
      button('删除',()=>{
        if(!confirm('删除预设「'+entry.name+'」？'))return;
        store.update(entry.name,null);status.textContent='已删除';render();
      },error)));
  }
  const save=button('保存预设',()=>{
    if(store.rows.some(r=>r.name===name.value.trim())&&!confirm('覆盖同名预设「'+name.value.trim()+'」？'))return;
    store.update(name.value,body.value);
    status.textContent='已保存在当前浏览器';render();
  },error);
  dialog.append(node('p','按工作站保存在当前浏览器。插入只修改草稿。请勿保存密码或令牌。'),
    labeled(name),labeled(body),row(save,button('插入当前内容',()=>insert(body.value),error)),status,list);
  render();
}

export async function readConversation(thread,rpc,sharedOwner,live=()=>true){
  if(sharedOwner){
    const result=await rpc('cage/read',{threadId:thread.id,owner:sharedOwner});
    if(!live()||result.thread.id!==thread.id)throw Error('会话已变更，请重新打开');
    return result.thread;
  }
  const turns=[],seen=new Set(),ids=new Set();
  let cursor=null;
  do{
    const page=await rpc('thread/turns/list',{threadId:thread.id,limit:20,itemsView:'full',sortDirection:'desc',cursor});
    if(!live())throw Error('读取已取消');
    for(const turn of page.data){
      if(ids.has(turn.id))throw Error('读取到重复回合，请重试');
      ids.add(turn.id);turns.push(turn);
    }
    cursor=page.nextCursor;
    if(cursor&&seen.has(cursor))throw Error('历史分页重复，请重试');
    seen.add(cursor);
  }while(cursor);
  return {...thread,turns:turns.reverse()};
}
export function exportConversation(thread,rpc,owner){
  const dialog=livePanel('导出对话'),box=node('div');
  dialog.append(node('p','Exports text from users, the supervisor and the assistant. Keep private information safe.'),box);
  async function load(){
    box.replaceChildren(skeleton('读取完整对话…','list'));
    try{
      const data=await readConversation(thread,rpc,owner,()=>dialog.open);
      if(!dialog.open)return;
      const total=messages(data).length;
      box.replaceChildren(node('p',ui`${thread.name||thread.id} ${total} 条消息`));
      if(total)box.append(row(...['md','json'].map(format=>button(format==='md'?'下载 Markdown':'下载 JSON',()=>{
        saveLocal('conversation-'+thread.id+'.'+format,serialize(data,format),format==='md'?'text/markdown':'application/json');
      }))));
    }catch(e){box.replaceChildren(node('p',e.message),button('重试',load))}
  }
  void load();
}
export async function copyReply(thread,rpc,owner,live,toast){
  const latest=t=>messages(t).findLast(m=>m.role==='Codex')?.text;
  let text=latest(thread);
  if(!text&&hasEarlier(thread))text=latest(await readConversation(thread,rpc,owner,live));
  if(!live())return;
  if(!text)return toast('当前会话还没有回复');
  try{await navigator.clipboard.writeText(text);toast('已复制最新回复')}
  catch{
    if(!live())return;
    const dialog=livePanel('复制最新回复'),value=field('最新回复',text,'textarea');
    value.readOnly=true;value.rows=15;
    dialog.append(node('p','无法访问剪贴板，请手动复制。'),value);
    value.select();
  }
}
