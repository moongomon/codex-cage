import {ui} from './ui-values.js';
// The fitted image is the reference frame. Translation stays in viewport pixels.
export function installImageViewer(dialog){
  const stage=dialog.querySelector('.image-viewer-stage');
  const image=stage.querySelector('img');
  const minus=dialog.querySelector('#imageZoomOut'),plus=dialog.querySelector('#imageZoomIn');
  const reset=dialog.querySelector('#imageReset'),label=dialog.querySelector('#imageScale');
  const pointers=new Map();
  const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
  let scale=1,x=0,y=0;

  function paint(){
    // Leave a grab handle visible even for small images panned to a corner.
    const bound=(offset,view,length)=>{
      const size=length*scale;
      const limit=Math.max(0,(view+size)/2-Math.min(40,size));
      return clamp(offset,-limit,limit);
    };
    x=bound(x,stage.clientWidth,image.offsetWidth);
    y=bound(y,stage.clientHeight,image.offsetHeight);
    image.style.transform=`translate(${x}px,${y}px) scale(${scale})`;
    label.replaceChildren(ui`${Math.round(scale*100)}%`);
    minus.disabled=image.hidden||scale<=0.1;
    plus.disabled=image.hidden||scale>=32;
    reset.disabled=image.hidden;
  }
  function fit(){
    pointers.clear();
    stage.classList.remove('dragging');
    scale=1;x=y=0;
    paint();
  }
  function zoom(factor,point){
    if(image.hidden)return;
    const next=clamp(scale*factor,0.1,32);
    const rect=stage.getBoundingClientRect();
    const cx=point?point.clientX-rect.left-rect.width/2:0;
    const cy=point?point.clientY-rect.top-rect.height/2:0;
    x=cx+(x-cx)*next/scale;
    y=cy+(y-cy)*next/scale;
    scale=next;
    paint();
  }
  stage.addEventListener('wheel',event=>{
    event.preventDefault();
    const unit=event.deltaMode===1?16:event.deltaMode===2?stage.clientHeight:1;
    zoom(Math.exp(clamp(-event.deltaY*unit*.002,-.7,.7)),event);
  },{passive:false});
  const gesture=()=>{
    const [a,b]=pointers.values();
    if(!b)return {clientX:a.clientX,clientY:a.clientY,distance:1};
    return {clientX:(a.clientX+b.clientX)/2,clientY:(a.clientY+b.clientY)/2,
      distance:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
  };
  stage.onpointerdown=event=>{
    if(image.hidden||event.button!==0||pointers.size>=2)return;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId,event);
    stage.classList.add('dragging');
  };
  stage.onpointermove=event=>{
    if(!pointers.has(event.pointerId))return;
    const before=gesture();
    pointers.set(event.pointerId,event);
    const after=gesture();
    x+=after.clientX-before.clientX;
    y+=after.clientY-before.clientY;
    if(pointers.size===2)zoom(after.distance/before.distance,after);
    else paint();
  };
  stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=event=>{
    pointers.delete(event.pointerId);
    if(!pointers.size)stage.classList.remove('dragging');
  };
  stage.ondblclick=reset.onclick=fit;
  minus.onclick=()=>zoom(1/1.25);
  plus.onclick=()=>zoom(1.25);
  dialog.addEventListener('keydown',event=>{
    if(event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return;
    if(['+','='].includes(event.key))plus.click();
    else if(event.key==='-')minus.click();
    else if(event.key==='0')fit();
    else return;
    event.preventDefault();
  });
  new ResizeObserver(()=>{if(dialog.open)paint()}).observe(stage);
  dialog.addEventListener('close',fit);
  return fit;
}
