import {ui} from './ui-values.js';
import {skeleton,button,field,node,row} from './panel-kit.js';

// Keep the choice local to Git views. Never change the conversation's cwd.
const choices=new Map();
export const repositoryFor=cwd=>choices.get(cwd)||cwd;
export function rememberRepository(cwd,path){
  if(path===cwd)choices.delete(cwd);
  else choices.set(cwd,path);
}

export function repositoryPicker(rpc,select,error){
  const box=node('div',null,'tool-stack');
  const reason=error?.message||'';
  const message=reason.includes('outside allowed roots')?'当前目录不在 Git 工作区内。':
    reason.includes('not a git repository')?'当前目录不是 Git 仓库。':reason;
  const info=node('small',message);
  const options=node('div',null,'tool-row');
  const input=field('仓库目录');
  const open=button('打开仓库',()=>{
    if(input.value.trim())return select(input.value.trim());
    input.focus();
  });
  input.onkeydown=event=>{
    if(event.key==='Enter'&&!event.isComposing){event.preventDefault();open.click()}
  };
  const pending=skeleton('正在读取仓库…','compact');
  box.append(info,pending,options,row(input,open));
  rpc('host/project',{action:'repositories'}).then(({root,paths})=>{
    info.replaceChildren(message?ui`${message} `:'',ui`请选择仓库，或输入 ${root} 下的仓库路径。`);
    for(const path of paths)options.append(button(path,()=>select(path)));
  }).catch(()=>{info.replaceChildren(ui`${message} 请填写仓库完整路径。`)}).finally(()=>pending.remove());
  return box;
}
