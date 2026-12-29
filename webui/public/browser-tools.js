import {node,row,button,choice,iconButton} from './panel-kit.js';
import {normalizeBrowserUrl} from './browser-panel.js';

export function developerUrls(text){
  const clean=text.replace(/\x1b\[[0-9;]*m/g,'');
  const found=new Set();
  for(const match of clean.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{1,5}(?![\d@])/gi)){
    const {url}=normalizeBrowserUrl(match[0].replace('0.0.0.0','localhost'));
    if(url)found.add(url);
  }
  return [...found];
}
export function browserTools({state,navigate,update,reset,status,draft,desktop,toast}){
  const $=id=>document.getElementById(id);
  const shell=$('browserFrameShell'),tabs=$('previewTabs'),controls=$('previewControls');
  const entries=[],ports=new Set();
  let active,previous;
  const template=$('browserFrame').cloneNode(false);
  template.removeAttribute('id');template.removeAttribute('src');
  function add(frame){
    const entry={frame:frame||template.cloneNode(false),history:[],index:-1,width:''};
    if(!frame)shell.append(entry.frame);
    entries.push(entry);return entry;
  }
  const widths=choice('预览宽度',[['','自适应'],['375','手机 375'],['768','平板 768'],['1280','桌面 1280']]);
  function size(){
    const width=Number(active.width),factor=width?Math.min(1,shell.clientWidth/width):1;
    const frame=active.frame;
    frame.style.width=width?width+'px':'100%';
    frame.style.height=factor?100/factor+'%':'100%';
    frame.style.transformOrigin='top left';
    frame.style.transform='scale('+(factor||1)+')';
    widths.value=active.width;
  }
  widths.onchange=()=>{active.width=widths.value;size()};
  const resize=new ResizeObserver(size);
  function render(){
    tabs.replaceChildren();
    for(const [i,entry] of entries.entries()){
      const url=entry.history[entry.index];
      const select=button(url?new URL(url).host:'新页面',()=>{if(entry!==active&&reset.canLeave())selectTab(entry)});
      select.title=url||'空白标签页';select.setAttribute('aria-pressed',String(entry===active));
      const close=iconButton('x','关闭标签页 '+(i+1),()=>{
        if(entry===active&&!reset.canLeave())return;
        if(entries.length===1)add();
        entries.splice(entries.indexOf(entry),1);
        if(entry===active)selectTab(entries[Math.min(i,entries.length-1)]);
        entry.frame.remove();render();
      });
      tabs.append(row(select,close));
    }
    tabs.append(iconButton('plus','新建浏览器标签页',()=>{
      if(!reset.canLeave())return;
      selectTab(add());$('browserUrl').focus();
    }));
    const selected=tabs.querySelector('[aria-pressed=true]');
    if(selected&&tabs.clientWidth)tabs.scrollLeft=selected.offsetLeft-tabs.offsetLeft;
  }
  function save(){
    active.history=state.history;active.index=state.index;render();
  }
  function selectTab(entry){
    if(entry===active)return;
    clearTimeout(state.loadTimer);state.loadRequest++;
    reset();
    active.frame.hidden=true;active.frame.removeAttribute('id');
    active=entry;active.frame.id='browserFrame';
    state.history=entry.history;state.index=entry.index;
    const url=entry.history[entry.index];
    $('browserUrl').value=url||'';$('browserUrl').removeAttribute('aria-invalid');
    $('browserEmpty').hidden=Boolean(url);active.frame.hidden=!url;
    $('browserNotice').hidden=$('browserLoading').hidden=true;
    shell.setAttribute('aria-busy','false');
    shell.dispatchEvent(new Event('preview-switch'));
    status(url?'已切换页面':'请输入网址');update();size();render();
  }
  active=add($('browserFrame'));resize.observe(shell);render();
  const dev=choice('开发服务',[['','终端中的服务']]);
  dev.onchange=()=>{if(dev.value){navigate(dev.value);dev.value=''}};
  function terminal(data){
    const text=typeof data==='string'?data:new TextDecoder().decode(data);
    for(const url of developerUrls(text)){
      if(ports.has(url)||ports.size>=25)continue;
      ports.add(url);dev.add(new Option(url,url));
    }
  }
  const debug=button('调试',async()=>{
    const frame=active.frame;
    if(!frame.src)throw Error('请先打开开发页面。');
    const origin=new URL(frame.src).origin;
    const id=crypto.randomUUID();
    const result=await new Promise(resolve=>{
      const finish=value=>{clearTimeout(timer);window.removeEventListener('message',receive);resolve(value)};
      const receive=e=>{
        if(e.source===frame.contentWindow&&e.origin===origin&&e.data?.type==='preview-result'&&e.data.id===id)finish(e.data);
      };
      const timer=setTimeout(()=>finish(null),1200);
      window.addEventListener('message',receive);
      frame.contentWindow.postMessage({type:'preview-debug',id},origin);
    });
    if(frame!==active.frame)return;
    if(!result){$('markGuide').hidden=false;return toast('请在开发页面引入预览脚本。')}
    const dialog=$('previewDebug'),pre=dialog.querySelector('pre');
    pre.textContent=JSON.stringify(result.report,null,2).slice(0,36000);
    dialog.querySelector('[data-quote]').onclick=()=>{dialog.close();draft(pre.textContent)};
    dialog.showModal();
  },e=>toast(e.message));
  const gui=button('图形桌面',()=>{
    const address=desktop();
    if(!address)return toast('此工作站尚未配置图形桌面。');
    if(!reset.canLeave())return;
    selectTab(add());navigate(address);
  });
  controls.append(widths,dev,debug,gui);
  const compare=button('保存基准图',()=>{
    const current=$('markCanvas');
    if(!current.width)return;
    const after=current.toDataURL('image/png');
    if(!previous){
      previous=after;compare.textContent='与基准图对比';
      toast('基准图已保存在当前页面。切换内容后再次截图即可对比。');return;
    }
    const dialog=$('previewCompare'),images=dialog.querySelectorAll('img'),slider=dialog.querySelector('input');
    images[0].src=previous;images[1].src=after;
    slider.oninput=()=>images[1].style.clipPath='inset(0 0 0 '+slider.value+'%)';
    slider.value=50;slider.oninput();dialog.showModal();
    dialog.onclose=()=>images.forEach(image=>image.removeAttribute('src'));
  });
  $('markCancel').after(compare);
  $('previewCompare').querySelector('[data-clear]').onclick=()=>{
    previous=null;compare.textContent='保存基准图';$('previewCompare').close();
  };
  function resetWorker(){
    previous=null;compare.textContent='保存基准图';
    ports.clear();dev.length=1;
    const old=entries.splice(0);
    selectTab(add());
    for(const {frame} of old)frame.remove();
  }
  return {save,terminal,resetWorker};
}
