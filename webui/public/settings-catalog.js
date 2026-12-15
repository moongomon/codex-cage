import {localReport} from './local-report.js';
import {node,row,button,choice,skeleton,link} from './panel-kit.js';

const trusts={managed:'受管',trusted:'已信任',untrusted:'未信任',modified:'内容已更改'};
const sources={user:'用户',project:'项目',plugin:'插件',system:'系统',sessionFlags:'会话',mdm:'设备管理'};
export function settingsCatalog(container,{openRemote,page,rpc,cwd,warnings,state,remoteHost,hosts}){
  const box=node('div',null,'tool-stack extension-list');
  container.replaceChildren(box);
  if(page==='cloud-environments'){
    box.append(node('strong','当前运行位置 · '+(remoteHost?.name||'本机')),node('small','在新标签页选择项目，当前会话和草稿保留在原工作站。'));
    for(const host of [{name:'本机',id:''},...(hosts||[])]){
      const url=new URL('/',location.origin);
      if(host.id)url.searchParams.set('remote',host.id);
      url.hash='choose-project';
      box.append(row(link([host.transport,host.name].filter(Boolean).join(' · '),url.href)));
    }
    if(openRemote)box.append(row(button('执行环境与远程控制',openRemote)));
    if(!hosts?.length)box.append(node('small','未配置远程工作站'));
    return;
  }
  const invoke=(action,params={})=>rpc('host/preferences',{action,cwd,...params});
  const refresh=button('刷新',()=>load());
  const status=node('small');
  status.setAttribute('role','status');
  const content=node('div',null,'tool-stack');
  box.append(row(refresh,status),content);
  let ticket=0;
  async function load(message=''){
    const id=++ticket;
    status.textContent=message;
    content.replaceChildren(skeleton('正在读取…','compact'));
    try{
      if(page==='diagnostics'){
        const clear=button('清空本页提示',()=>{warnings.length=0;load()});
        content.replaceChildren(node('strong','当前页面 · '+(state.connected?'已连接':'未连接')),
          node('small','可用模型 '+state.models.length+' 个 · 图形桌面'+(state.config.desktopUrl?'已配置':'未配置')),
          row(button('导出诊断报告',()=>localReport(state,warnings)),button('整理问题反馈',()=>localReport(state,warnings,true))),
          row(node('strong','近期配置和模型提示'),clear),
          ...(warnings.length?warnings:['暂无提示']).map(text=>node('p',text)));
        return;
      }
      if(page==='hooks-settings'){
        const {hooks,warnings,errors}=await invoke('hooks',{cwd});
        if(id!==ticket||!box.isConnected)return;
        content.replaceChildren(node('strong',cwd),node('small','只读清单 · '+hooks.length+' 项 · '+warnings+' 条警告 · '+errors+' 个错误'));
        if(errors||warnings)content.append(node('p','请核对当前目录的 Hook 配置。原始错误可能包含命令或凭据，已省略。'));
        if(!hooks.length)content.append(node('p','当前目录没有 Hook'));
        for(const h of hooks)content.append(row(node('strong',h.event+' · '+h.kind),
          node('small',[h.enabled?'已启用':'已停用',sources[h.source]||h.source,trusts[h.trust]||'信任状态未知',
            h.managed?'受管':'',h.timeout!=null?h.timeout+' 秒':''].filter(Boolean).join(' · '))));
        return;
      }
      const {rows,version}=await invoke('features');
      if(id!==ticket||!box.isConnected)return;
      content.replaceChildren(node('small','仅列当前版本支持的部分实验功能。保存到工作站用户配置，可能需要重启 Codex。终端功能仅影响 CLI。'));
      if(!rows.length)content.append(node('p','当前版本没有可显示的实验功能'));
      for(const item of rows){
        const select=choice(item.label,[['','继承默认'],['true','开启'],['false','关闭']],String(item.value??''));
        select.disabled=item.locked;
        const save=button('保存',async()=>{
          const value=select.value===''?null:select.value==='true';
          if(!confirm('修改当前工作站的「'+item.label+'」？'))return;
          select.disabled=true;
          refresh.disabled=true;
          try{
            await invoke('featureSet',{name:item.name,value,version});
            await load('已保存，当前状态以重新读取的结果为准');
          }finally{select.disabled=item.locked;refresh.disabled=false}
        },error=>{status.textContent="保存失败，请刷新并核对配置版本和当前值"});
        save.disabled=true;
        select.onchange=()=>{save.disabled=item.locked||select.value===String(item.value??'')};
        content.append(row(node('strong',item.label),node('small',[item.name,item.stage==='beta'?'测试版':'开发中',
          item.enabled?'当前已开启':'当前已关闭',item.locked?'其他配置层管理或不可写':''].filter(Boolean).join(' · ')),select,save));
      }
    }catch(error){
      if(id!==ticket||!box.isConnected)return;
      content.replaceChildren(node('p','读取失败，请检查工作站连接后刷新。','tool-error'));
    }
  }
  if(page==='diagnostics')box.addEventListener('refresh-diagnostics',()=>load());
  void load();
}
