import {ui} from './ui-values.js';
import {node,button,row,field,skeleton} from './panel-kit.js';
import {livePanel} from './live-panel.js';

const labels={AGENTS_MD:'项目指令',COMMANDS:'命令转技能',SKILLS:'技能',SUBAGENTS:'子 Agent',SESSIONS:'会话历史'};
export function migration(rpc,cwd,refresh){
  let key,waiting=false,early=[],timer;
  const dialog=livePanel('导入 Claude Code','host/migration',receive,()=>clearTimeout(timer));
  const status=node('p'),list=node('div'),result=node('div');
  status.setAttribute('role','status');
  const home=field('包含用户目录和会话历史',false,'checkbox'),include=node('label');
  include.append(home,'包含用户目录和会话历史');
  const project=field('检测当前项目',!!cwd,'checkbox'),here=node('label');
  project.disabled=!cwd;
  here.append(project,ui`当前项目 ${cwd||'未选择'}`);
  const call=(action,params={})=>rpc('host/migration',{action,...params});
  const error=e=>{status.textContent=e.message};
  function lock(value){
    waiting=value;
    preview.hidden=value;home.disabled=value;project.disabled=value||!cwd;
    apply.hidden=true;
  }
  function receive(p){
    if(!waiting)return;
    if(!key){if(early.length===20)early.shift();early.push(p);return}
    if(p.key!==key)return;
    if(p.done)result.replaceChildren();
    for(const r of p.rows){
      if(!Object.hasOwn(labels,r.type))continue;
      let line=result.querySelector('[data-result="'+r.type+'"]');
      if(!line){line=node('p');line.dataset.result=r.type;result.append(line)}
      line.replaceChildren(ui`${labels[r.type]} 成功 ${r.ok} 失败 ${r.failed}`);
    }
    if(p.done){
      clearTimeout(timer);
      status.textContent=p.rows.some(r=>r.failed)?'导入结束，有失败项。请核对目标。':'导入完成';
      key=null;lock(false);refresh();
    }
  }
  const preview=button('检测可导入内容',async()=>{
    result.replaceChildren();list.replaceChildren();apply.hidden=true;
    home.disabled=project.disabled=true;
    try{
      status.replaceChildren(skeleton('正在检测…','compact'));
      const data=await call('preview',{includeHome:home.checked,cwd:project.checked?cwd:null});
      if(!dialog.open)return;
      status.replaceChildren(ui`可选 ${data.rows.length} 项，跳过 ${data.skipped} 项。已有目标、超出工作区或不支持的项目会跳过。`);
      for(const r of data.rows){
        const option=node('label'),check=field('选择 '+r.name,false,'checkbox');
        check.value=r.key;
        option.append(check,ui`${labels[r.type]} ${r.name}`,node('small',ui` ${r.project||'用户目录'}`));
        list.append(row(option));
      }
      apply.hidden=!data.rows.length;
    }finally{home.disabled=false;project.disabled=!cwd}
  },error);
  const apply=button('导入选中内容',async()=>{
    const selected=[...list.querySelectorAll('input:checked')];
    if(!selected.length)throw Error('请选择要导入的内容');
    if(!confirm('导入以下内容到当前工作站？项目指令与技能可能影响后续模型行为，仅导入可信来源。\n'+selected.map(input=>input.parentNode.textContent).join('\n')))return;
    lock(true);early=[];key=null;
    list.replaceChildren();
    status.textContent='正在复查并导入，请勿重复操作。';
    try{
      const result=await call('import',{keys:selected.map(input=>input.value),confirmed:true});
      key=result.key;
      if(!dialog.open)return;
      timer=setTimeout(()=>{status.textContent='仍在等待完成回执，请核对目标，避免重复导入。'},60000);
      for(const p of early)receive(p);
    }catch(e){lock(false);throw e}
    finally{early=[]}
  },error);
  apply.hidden=true;
  home.onchange=project.onchange=()=>{list.replaceChildren();status.textContent='';apply.hidden=true};
  dialog.append(node('p','检测本机项目指令、纯 Markdown 技能、命令、子 Agent 和最近 250 个会话。跳过记忆、登录配置、插件、MCP 及 Hooks。'),
    node('small','导入会写入本地文件，历史可能包含敏感信息。请事先核对源文件并备份。关闭此窗口不会撤销已提交的导入。'),
    row(here),row(include),row(preview),status,result,list,row(apply));
}
