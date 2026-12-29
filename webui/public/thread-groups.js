import {ui} from './ui-values.js';
import {button,dialogHeader,node,row} from './panel-kit.js';

const root=t=>t.cageRoot||t.id;
export function groupStore(storage,key){
  let groups=[],members=new Map(),positions=new Map();
  function install(next){
    const index=new Map(),order=new Map();
    next.forEach((g,rank)=>{
      if(!g.id?.startsWith('group:')||order.has(g.id)||typeof g.name!=='string'||!g.name.trim()||!Array.isArray(g.ids))throw Error('分组记录无效');
      order.set(g.id,rank);
      g.ids.forEach((id,position)=>{
        if(typeof id!=='string'||!id||index.has(id))throw Error('会话分组重复');
        index.set(id,{group:g,position});
      });
    });
    groups=next;members=index;positions=order;
  }
  function reload(){
    const next=JSON.parse(storage.getItem(key)||'[]');
    install(next);
  }
  try{reload()}catch{/* Malformed storage must not stop the rest of the sidebar. */}
  function change(action,{id,name,threadId,threadIds,delta}={}){
    reload();
    const next=groups.map(g=>({...g,ids:g.ids.slice()}));
    const group=next.find(g=>g.id===id);
    if(action==='create'||action==='rename'){
      name=name?.trim();
      if(!name||name.length>60||next.some(g=>g.name===name&&(action==='create'||g!==group)))throw Error('请输入不重复的分组名称，最多 60 字');
    }
    if(action==='create'){
      const bytes=crypto.getRandomValues(new Uint8Array(16));
      id='group:'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
      next.push({id,name,ids:[]});
    }else if(action==='move'){
      const ids=threadIds??[threadId];
      if(!Array.isArray(ids)||ids.some(t=>typeof t!=='string'||!t)||(!group&&id!==null))throw Error('无效的会话或分组');
      // Install the whole batch in one write, preserving existing destinations.
      const moving=new Set(ids.filter(t=>(members.get(t)?.group.id??null)!==id));
      if(!moving.size)return;
      for(const g of next)g.ids=g.ids.filter(t=>!moving.has(t));
      group?.ids.push(...moving);
    }else if(!group)throw Error('分组已变化，请重新打开');
    else if(action==='remove')next.splice(next.indexOf(group),1);
    else if(action==='rename')group.name=name;
    else if(action==='order'){
      const list=threadId?group.ids:next;
      const i=list.indexOf(threadId||group);
      if(i<0||![-1,1].includes(delta))throw Error('排序参数无效');
      if(i+delta<0||i+delta>=list.length)return;
      [list[i],list[i+delta]]=[list[i+delta],list[i]];
    }else throw Error('未知分组操作');
    storage.setItem(key,JSON.stringify(next));
    install(next);
    return id;
  }
  return {reload,change,get all(){return groups},
    group:t=>members.get(root(t))?.group,
    position:t=>members.get(root(t))?.position??0,
    rank:id=>positions.get(id)??groups.length,
    name:id=>groups[positions.get(id)]?.name};
}

export function threadGroups({key,render,title,threads,toast}){
  const store=groupStore(localStorage,key);
  let draw;
  window.addEventListener('storage',e=>{
    if(e.key!==key&&e.key!==null)return;
    try{store.reload();render();draw?.()}catch(e){toast(e.message)}
  });
  function open(selected){
    const dialog=node('dialog',null,'cage-menu group-editor');
    document.body.append(dialog);
    dialog.onclose=()=>{dialog.remove();draw=null};
    function change(action,p){
      const id=store.change(action,p);
      render();draw();
      return id;
    }
    draw=()=>{
      const target=selected?.id?root(selected):null;
      const current=target&&store.group(selected);
      const list=node('div',null,'menu-items');
      const known=new Map(threads().map(t=>[root(t),t]));
      if(target)known.set(target,selected);
      dialog.replaceChildren(dialogHeader(dialog,'会话分组'),list);
      list.append(node('small','仅保存在本浏览器。置顶会话优先，移动分组不会改变工作目录。'));
      if(target){
        list.append(node('strong',title(selected)));
        if(current)list.append(button('恢复按项目显示',()=>change('move',{id:null,threadId:target})));
      }
      list.append(button(target?'新建分组并移入':'新建分组',()=>{
        const name=prompt('分组名称');
        if(name==null)return;
        const id=change('create',{name});
        if(target)change('move',{id,threadId:target});
      }));
      function arrows(group,threadId){
        const items=threadId?group.ids:store.all;
        const index=items.indexOf(threadId||group);
        return [-1,1].map(delta=>{
          const b=button(delta<0?'上移':'下移',()=>change('order',{id:group.id,threadId,delta}));
          b.disabled=index+delta<0||index+delta>=items.length;
          return b;
        });
      }
      for(const group of store.all){
        const {id,name}=group;
        const section=node('section');
        section.append(node('strong',ui`${name}${current===group?' 当前分组':null}`));
        if(target&&current!==group)section.append(button('移入此组',()=>change('move',{id,threadId:target})));
        section.append(row(...arrows(group),button('改名',()=>{
          const value=prompt('新的分组名称',name);
          if(value!=null)change('rename',{id,name:value});
        }),button('删除分组',()=>{
          if(confirm('删除分组“'+name+'”？会话将恢复按项目显示。'))change('remove',{id});
        })));
        for(const threadId of group.ids){
          const t=known.get(threadId);
          section.append(row(node('span',t?title(t):ui`未加载 ${threadId.slice(0,8)}`),...arrows(group,threadId)));
        }
        list.append(section);
      }
    };
    draw();
    dialog.showModal();
  }
  return {store,open};
}
