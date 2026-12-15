import {ui} from './ui-values.js';
import {createControl,controlModel} from './standard-controls.js';
const $ = id => document.getElementById(id);
const clamp = x => Math.max(0, Math.min(1, x));
export function region(a, b) {
  const x = Math.min(a.x,b.x), y = Math.min(a.y,b.y);
  return [x,y,Math.abs(a.x-b.x),Math.abs(a.y-b.y)];
}
export function describeMarks(url, marks) {
  const page = url ? new URL(url) : null;
  const source = page ? page.origin + page.pathname : '导入的截图';
  return ['网页标注 '+source+'（左、上、宽、高，按截图百分比）',
    ...marks.map(({rect,note,selector},i) => {
      const box = rect.map(v => (100*v).toFixed(1)+'%').join(', ');
      return `#${i+1} ${selector||''} [${box}] ${note.trim()}`;
    })].join('\n');
}

async function capture(frame,external=false) {
  const media = navigator.mediaDevices;
  if (!media?.getDisplayMedia || (!external && !window.CropTarget)) throw Error('请在 HTTPS 下用 Chrome 或 Edge 打开，或导入截图。');
  const stream = await media.getDisplayMedia({video:{displaySurface:'browser'},audio:false,preferCurrentTab:!external,selfBrowserSurface:external?'exclude':'include'});
  const video = document.createElement('video');
  try {
    const [track] = stream.getVideoTracks();
    if (track.getSettings().displaySurface !== 'browser' || (!external && !track.cropTo)) throw Error('请选择当前标签页。');
    if(!external) await track.cropTo(await CropTarget.fromElement(frame));
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await new Promise((resolve,reject) => {
      const timeout=setTimeout(()=>reject(Error('没有收到画面，请重试。')),5000);
      video.requestVideoFrameCallback(()=>{clearTimeout(timeout);resolve();});
    });
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video,0,0);
    return canvas;
  } finally {
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  }
}

export function installAnnotations({open, attach, toast, remoteUrl, navigate}) {
  let frame = $('browserFrame');
  const editor = $('markEditor'), canvas = $('markCanvas');
  const ctx = () => canvas.getContext('2d');
  let marks = [], start, source, url, connected = false, generation = 0, serial = 0;
  function ask(type, data = {}, timeout = 600) {
    const target=frame,origin = new URL(frame.src).origin, id = ++serial;
    return new Promise(resolve => {
      function finish(value) {
        clearTimeout(timer); window.removeEventListener('message', receive); resolve(value);
      }
      function receive(e) {
        if (frame===target && e.source===target.contentWindow && e.origin===origin && e.data?.type==='preview-result' && e.data.id===id) finish(e.data);
      }
      const timer = setTimeout(()=>finish({}),timeout);
      window.addEventListener('message',receive);
      frame.contentWindow.postMessage({type,id,...data},origin);
    });
  }
  function reset() {
    generation++; editor.hidden = true; marks = []; start = source = null;
    canvas.width = canvas.height = 0; $('markNotes').replaceChildren();
  }
  reset.canLeave=()=>!editor.inert&&(!marks.length||confirm('标注还没有加入对话。放弃这些标注？'));
  $('openPreview').onclick = open;
  $('containerBrowser').onclick = () => {
    const url = remoteUrl();
    if (!url) return toast('请先设置 CODEX_WEBUI_BROWSER_URL。');
    if(navigate(url)){
      $('remoteLink').href=url;
      $('remoteGuide').hidden=false;
    }
  };
  $('markTab').onclick = async () => {
    const current = generation;
    try {
      const image = await capture(null,true);
      if (current===generation) edit(image,null);
    } catch(e) { toast(e.message,5000); }
  };
  $('markSnippet').textContent = '<script src="/codex-preview.js" data-codex-origin="'+location.origin+'"></script>';
  $('markHelp').onclick = () => { $('markGuide').hidden = !$('markGuide').hidden; };
  $('markStart').disabled = true;
  const observer=new MutationObserver(()=>{
    connected=false;
    const remote=remoteUrl();
    const isRemote=remote&&new URL(remote).origin===new URL(frame.src).origin;
    $('remoteGuide').hidden=!isRemote;
    if(isRemote)$('remoteLink').href=remote;
    $('markStart').disabled=true;
    $('markStart').textContent='截图标注';
  });
  async function connect() {
    if (!frame.src || !/^https?:/.test(frame.src)) return;
    if(!editor.hidden&&marks.length)return;
    reset(); connected = false;
    const remote = remoteUrl();
    const isRemote = remote && new URL(remote).origin===new URL(frame.src).origin;
    $('remoteGuide').hidden = !isRemote;
    if(isRemote) $('remoteLink').href = remote;
    const current = generation;
    $('markStart').disabled = false;
    if(isRemote || new URL(frame.src).origin===location.origin){
      $('markStart').title='授权共享当前标签页，仅截取网页区域';return;
    }
    const response = await ask('preview-ping');
    if (current !== generation) return;
    connected = response.ready===true;
    $('markStart').textContent = connected ? '标注元素' : '截图标注';
    $('markStart').title = connected ? '点击元素或拖动框选' : '授权共享当前标签页，仅截取网页区域';
  }
  function bind(){
    observer.disconnect();
    frame.removeEventListener('load',connect);
    frame=$('browserFrame');connected=false;
    $('remoteGuide').hidden=true;$('markStart').disabled=true;
    observer.observe(frame,{attributes:true,attributeFilter:['src']});
    frame.addEventListener('load',connect);
    if(frame.src)void connect();
  }
  $('browserFrameShell').addEventListener('preview-switch',bind);
  bind();
  function edit(image, address) {
    if(!reset.canLeave())return;
    reset(); source = image; url = address;
    canvas.width = image.width; canvas.height = image.height;
    editor.hidden = false; render();
  }
  $('markStart').onclick = async () => {
    const current = generation;
    $('markStart').disabled = true;
    try {
      if (!connected) {
        const image = await capture(frame);
        if (generation === current) edit(image,$('remoteGuide').hidden?frame.src:null);
      } else {
        const response = await ask('preview-snapshot',{},8000);
        if (generation !== current) return;
        if (!/^data:image\/png;base64,/.test(response.png)) {
          connected = false; $('markStart').textContent = '截图标注';
          throw Error('页面预览失败，请改用截图标注。');
        }
        const image = new Image(); image.src = response.png; await image.decode();
        if (generation === current) edit(image,new URL(frame.src).origin+response.path);
      }
    } catch(e) { toast(e.name==='NotAllowedError'?'未授权截图，可以导入图片。':e.message,5000); }
    finally { $('markStart').disabled = false; }
  };
  $('markImport').onclick = () => $('markFile').click();
  $('markFile').onchange = async e => {
    const file = e.target.files[0], current = generation; e.target.value = '';
    if (!file) return;
    try {
      if (file.size>25*1024*1024) throw Error();
      const image = await createImageBitmap(file);
      if (image.width*image.height>24000000) throw Error();
      if (current===generation) edit(image,null);
    } catch { toast('请使用较小的 PNG、JPEG 或 WebP 图片。'); }
  };
  function paint(extra) {
    const c=ctx(), w=canvas.width, h=canvas.height, radius=Math.max(10,Math.min(w,h)/45);
    c.drawImage(source,0,0,w,h);
    (extra ? [...marks,extra] : marks).forEach(({rect},i)=>{
      const [x,y,b,d]=rect.map((v,j)=>v*(j%2?h:w));
      c.lineWidth=Math.max(2,radius/5); c.strokeStyle='#175ae8'; c.fillStyle='#397fff20';
      c.fillRect(x,y,b,d); c.strokeRect(x,y,b,d);
      const cx=Math.max(radius,Math.min(w-radius,x)), cy=Math.max(radius,Math.min(h-radius,y));
      c.fillStyle='#175ae8'; c.beginPath(); c.arc(cx,cy,radius,0,2*Math.PI); c.fill();
      c.font='bold '+radius+'px sans-serif'; c.textAlign='center'; c.textBaseline='middle';
      c.fillStyle='white'; c.fillText(String(i+1),cx,cy);
    });
  }
  function render() {
    paint();
    const notes=$('markNotes');
    notes.textContent=marks.length?'':(connected&&url?'点击元素，或拖动框选。':'点击标记位置，或拖动框选。')+'请先检查截图里有没有隐私信息。';
    $('markAdd').disabled=!marks.length;
    marks.forEach((mark,i)=>{
      const row=document.createElement('div'), number=document.createElement('b');
      number.replaceChildren(ui`#${i+1}`);
      const input=createControl('input');
      input.setAttribute('aria-label','标注 '+(i+1)+' 的修改说明');
      input.value=mark.note; input.placeholder=mark.selector||'你想怎么改？'; input.maxLength=1000;
      controlModel(input).subscribe(value=>mark.note=value);
      const del=createControl('button'); del.type='button'; del.textContent='删除';
      del.setAttribute('aria-label','删除标注 '+(i+1));
      del.onclick=()=>{marks.splice(i,1);render();};
      row.append(number,input,del); notes.append(row);
    });
  }
  function point(e) {
    const r=canvas.getBoundingClientRect();
    return {x:clamp((e.clientX-r.left)/r.width),y:clamp((e.clientY-r.top)/r.height)};
  }
  canvas.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0) return;
    canvas.setPointerCapture(e.pointerId); start=point(e);
  };
  canvas.onpointermove=e=>{if(start&&e.isPrimary) paint({rect:region(start,point(e))});};
  canvas.onpointercancel=()=>{start=null;paint();};
  canvas.onpointerup=async e=>{
    if(!start||!e.isPrimary)return;
    const a=start, current=generation;
    start=null;
    let rect=region(a,point(e)), selector='';
    if(rect[2]*canvas.clientWidth<5 && rect[3]*canvas.clientHeight<5){
      const target=connected&&url?await ask('preview-pick',a):{};
      if (generation!==current) return;
      if(Array.isArray(target.rect)&&target.rect.length===4&&target.rect.every(Number.isFinite)){
        const [x,y,w,h]=target.rect;
        rect=region({x:clamp(x),y:clamp(y)},{x:clamp(x+w),y:clamp(y+h)});
        selector=String(target.selector||'').slice(0,180);
      }else rect=[a.x,a.y,0,0];
    }
    marks.push({rect,selector,note:''}); render(); $('markNotes').lastChild.querySelector('input').focus();
  };
  $('markCancel').onclick=reset;
  $('markAdd').onclick=async()=>{
    const missing=marks.findIndex(m=>!m.note.trim());
    if(missing>=0){$('markNotes').children[missing].querySelector('input').focus();toast('请填写标注说明。');return;}
    const current=generation, text=describeMarks(url,marks);
    editor.inert=true;
    try {
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob)throw Error('图片导出失败');
      if(current===generation && await attach(blob,text,()=>generation===current))reset();
    }catch(e){toast(e.message,5000);}
    finally{editor.inert=false;}
  };
  return reset;
}
