import {node,row,field,button,labeled,choice} from './panel-kit.js';
import {livePanel} from './live-panel.js';
import {diagnosticText} from './protocol-ui.js';

export function localSummary(state,warnings){
  return {
    format:1,generatedAt:new Date().toISOString(),
    connected:state.connected===true,
    protocol:['ws','sse'].includes(state.transport)?state.transport:'unknown',
    models:Array.isArray(state.models)?state.models.length:0,
    desktop:!!state.config?.desktopUrl,
    warnings:{
      config:warnings.filter(v=>v.startsWith('配置警告')).length,
      model:warnings.filter(v=>v.startsWith('模型切换')).length
    }
  };
}
export function issueText(value){
  return String(value).slice(0,4000).split(/\r?\n/).map(line=>{
    if(diagnosticText(line)==='已隐藏可能含凭据的内容'||/-----BEGIN|\b(?:gh[pousr]_|github_pat_|AKIA)[a-z0-9_]+/i.test(line))
      return '[已隐藏敏感行]';
    return line.replace(/(?:https?|wss?):\/\/\S+|[\w.+-]+@[\w.-]+|(?:[a-z]:[\\/]|\/(?:home|Users|workspace|root|tmp|etc|mnt)\/)\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9_-]{32,}\b/gi,'[已隐藏]')
      .replace(/[\x00-\x1f]/g,' ');
  }).join('\n');
}
export function saveLocal(name,text,type='text/plain'){
  const a=node('a');a.download=name;
  a.href=URL.createObjectURL(new Blob([text],{type:type+';charset=utf-8'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
export function localReport(state,warnings,issue=false){
  const dialog=livePanel(issue?'本地问题反馈':'诊断报告');
  const data=localSummary(state,warnings);
  const result=node('pre'),note=node('small');
  const kind=choice('问题类型',['连接','会话','显示','文件','扩展','其他']);
  const steps=field('复现步骤','','textarea'),expected=field('预期结果'),actual=field('实际结果');
  function update(){
    note.textContent='';
    const report=issue?{category:kind.value,steps:issueText(steps.value),expected:issueText(expected.value),actual:issueText(actual.value),diagnostics:data}:data;
    result.textContent=JSON.stringify(report,null,2);
  }
  dialog.append(node('p','仅在浏览器内整理。不会上传、保存草稿或附带对话和原始日志。复制或下载前，请核对预览中的隐私信息。'));
  if(issue){
    for(const input of [kind,steps,expected,actual]){
      if(input!==kind)input.maxLength=4000;
      input.oninput=update;input.onchange=update;
      dialog.append(labeled(input));
    }
  }
  update();
  const copy=button('复制预览',async()=>{
    await navigator.clipboard.writeText(result.textContent);note.textContent='已复制';
  },()=>{note.textContent='无法访问剪贴板，请手动复制预览。'});
  dialog.append(node('h3','文件预览'),result,row(copy,button('下载 JSON',()=>{
    saveLocal(issue?'cage-issue.json':'cage-diagnostics.json',result.textContent,'application/json');
  })),note);
}
