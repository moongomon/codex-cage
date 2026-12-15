import {ui} from './ui-values.js';
import {livePanel,liveKey,liveListener} from './live-panel.js';
import {node,field,row,button,skeleton} from './panel-kit.js';

export function watchEditor(rpc,path,changed,failed){
  const key=liveKey(),call=action=>rpc('host/files',{action,key,path});
  let open=true;
  const off=liveListener('host/files',p=>{
    if(open&&p.key===key&&p.event==='changed')changed();
  });
  const offline=liveListener('offline',()=>{if(open){stop();failed()}});
  const stop=()=>{
    if(!open)return;
    open=false;off();offline();
    void call('stop').catch(()=>{});
  };
  call('watch').catch(()=>{if(open){stop();failed()}});
  return stop;
}

export function fileStreams(cwd,rpc,draft,current){
  let search,watch,timer;
  const call=(action,key,params={})=>rpc('host/files',{action,key,...params});
  const stop=key=>{if(key)void call('stop',key).catch(()=>{})};
  const dialog=livePanel('查找与监听文件','host/files',receive,()=>{
    clearTimeout(timer);stop(search);stop(watch);
  });
  const input=field('模糊查找文件'),results=node('div'),status=node('p'),changes=node('div');
  const path=field('监听文件或目录',cwd),watchStatus=node('p');
  const toggle=button('开始监听',async()=>{
    if(watch){
      stop(watch);watch=null;toggle.textContent='开始监听';path.disabled=false;
      watchStatus.textContent='监听已停止';return;
    }
    const key=watch=liveKey();path.disabled=true;
    changes.replaceChildren();
    try{
      await call('watch',key,{path:path.value});
      watchStatus.textContent='监听中 最近 50 条';toggle.textContent='停止监听';
    }catch(e){watch=null;path.disabled=false;watchStatus.textContent=e.message}
  });
  function receive(p){
    if(p.key===watch&&p.event==='changed'){
      for(const name of p.paths)changes.prepend(node('p',ui`${new Date().toLocaleTimeString()} ${name}`));
      while(changes.childElementCount>50)changes.lastChild.remove();
    }
    if(p.key!==search||p.query!==input.value.trim()||p.event!=='results')return;
    status.replaceChildren(p.rows.length?ui`当前 ${p.rows.length} 项 最多显示 50 项`:'暂未找到匹配项');
    results.replaceChildren(...p.rows.map(r=>row(button('插入路径',()=>{
      if(current()!==cwd){status.textContent='项目已切换，请重新打开';return}
      dialog.close();draft(cwd.replace(/\/$/,'')+'/'+r.path);
    }),node('span',ui`${r.path}${r.directory?'/':null}`))));
  }
  input.maxLength=256;
  let ready;
  input.oninput=()=>{
    const query=input.value.trim();
    clearTimeout(timer);results.replaceChildren();
    if(!query){stop(search);search=null;status.textContent='';return}
    status.replaceChildren(skeleton('查找中…','compact'));
    timer=setTimeout(async()=>{
      if(!search){search=liveKey();ready=call('search',search,{path:cwd})}
      const key=search;
      try{
        await ready;
        if(key===search&&query===input.value.trim()&&dialog.open)await call('query',key,{query});
      }catch(e){
        if(search===key&&query===input.value.trim()){
          stop(key);search=null;status.textContent=e.message;
        }
      }
    },160);
  };
  dialog.append(node('p',cwd),input,status,results,node('h3','文件变化'),path,row(toggle),watchStatus,changes);
  input.focus();
}
