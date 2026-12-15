import {button,node} from './panel-kit.js';
import {browserAddress} from './account-routing.js';

// Only open the workstation's own browser. The authorization URL stays out
// of browser launch parameters and is copied only on a user gesture.
export function browserAuthorization(url,{job,openBrowser}){
  const box=node('div',null,'browser-authorization');
  const view=box.ownerDocument.defaultView;
  const active=()=>box.isConnected&&box.closest('dialog[open]');
  const input=Object.assign(node('input'),{value:url,readOnly:true,autocomplete:'off',spellcheck:false});
  input.setAttribute('aria-label','授权链接');
  const feedback=node('small');
  feedback.setAttribute('role','status');
  const open=job?node('a','打开新账号浏览器','cage-action'):button('打开容器浏览器',openBrowser);
  if(job){
    open.href=browserAddress(job.browser,job.port,view.location.hostname);
    open.target='_blank';
    open.rel='noopener noreferrer';
  }
  const copy=button('复制链接并打开浏览器',async()=>{
    try{
      await view.navigator.clipboard.writeText(url);
    }catch{
      if(!active())return;
      input.select();
      feedback.textContent='链接已选中，请手动复制，再打开浏览器。';
      return;
    }
    if(!active())return;
    feedback.textContent='链接已复制。若浏览器未打开，请手动打开。';
    open.click();
  });
  copy.classList.add('primary-action');
  const actions=node('footer');
  actions.append(copy,open);
  box.append(node('small','在此账号的 Chromium 地址栏粘贴链接，按回车进入官方登录页。请勿分享链接。'),
    node('small','如需手机号或二次验证，请在同一页面手动完成，无需重新获取链接。'),
    input,actions,feedback);
  return box;
}
