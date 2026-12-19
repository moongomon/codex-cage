import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { launchOptions } from './browser-runtime.mjs';
const dir=import.meta.dir+'/../public/';
const bundle=async name=>(await Bun.build({entrypoints:[dir+name+'.js'],target:'browser',format:'iife'})).outputs[0];
const app=await bundle('app'), preview=await bundle('preview');
let upload, sent, answers, starts=0;
const models=['alpha','beta'].map(model=>({
  model,displayName:model,defaultReasoningEffort:'low',
  supportedReasoningEfforts:['low','high'].map(reasoningEffort=>({reasoningEffort}))
}));
const site=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){
  if(new URL(req.url).pathname==='/desktop')return new Response('<video></video>',{headers:{'Content-Type':'text/html'}});
  if(new URL(req.url).pathname==='/preview.js')return new Response(preview);
  return new Response('<button id="login" style="width:180px;height:80px">Login</button><script src="/preview.js" data-codex-origin="'+host.url.origin+'"></script>',{headers:{'Content-Type':'text/html'}});
}});
const host=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
  const path=new URL(req.url).pathname;
  if(path==='/api/auth/status')return Response.json({authenticated:true});
  if(path==='/api/config')return Response.json({defaultCwd:'/tmp',home:'/tmp',browserUrl:site.url.href.replace('127.0.0.1','localhost')+'desktop'});
  if(path==='/api/files/upload'){
    upload=await req.bytes(); return Response.json({path:'/tmp/attachment-fixture/preview.png'});
  }
  if(path==='/api/codex/respond'){answers=await req.json();return Response.json({});}
  if(path==='/api/rpc'){
    const payload=await req.json();
    if(payload.method==='model/list')return Response.json({type:'rpc/result',result:{data:models}});
    if(payload.method==='turn/start'){
      sent=payload.params;
      starts++;
      return Response.json({type:'rpc/result',result:{turn:{id:'answer',status:'inProgress',items:[]}}});
    }
    return Response.json({type:'rpc/result',result:{data:[]}});
  }
  if(path==='/app.bundle.js')return new Response(app);
  if(path==='/'||['/style.css','/auth-bootstrap.js','/standard-controls.js','/i18n.js','/codex-brand.js'].includes(path))
    return new Response(Bun.file(dir+(path==='/'?'index.html':path.slice(1))));
  return new Response('',{status:404});
}});
const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>console.error(e.message));
  await page.goto(host.url.href);
  await page.waitForFunction(()=>!!window.__codexWebuiDebug?.state.config);
  await page.evaluate(()=>{
    const {state}=window.__codexWebuiDebug;
    Object.assign(state,{connected:true,transport:'sse',active:{id:'t',cwd:'/tmp',turns:[],canAcceptDirectInput:true}});
  });
  await page.evaluate(()=>window.__codexWebuiDebug.loadInitial());
  await page.click('#modelButton');
  await page.click('#modelSubmenuButton');
  await page.click('[data-model="beta"]');
  await page.click('#modelButton');
  await page.click('.model-effort-row[data-value="high"]');
  await page.fill('#prompt','/plan');
  await page.locator('[data-autocomplete-id="plan"]').click();
  await page.click('#openPreview');
  await page.click('#containerBrowser');
  await page.locator('#remoteGuide').waitFor();
  await page.waitForFunction(()=>document.querySelector('#markStart').textContent==='截图标注');
  // Exercise both permission paths with synthetic screen pixels, never a real display.
  await page.evaluate(()=>{
    window.CropTarget={fromElement:async node=>node.id};
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const image=document.createElement('canvas');image.width=480;image.height=320;
      const ctx=image.getContext('2d');
      const timer=setInterval(()=>{ctx.fillStyle='orange';ctx.fillRect(0,0,480,320)},30);
      const stream=image.captureStream(15),track=stream.getVideoTracks()[0];
      window.liveTrack=track;
      track.getSettings=()=>({displaySurface:'browser'});
      track.cropTo=async target=>{window.crop=target;};
      const stop=track.stop.bind(track);
      track.stop=()=>{clearInterval(timer);stop();};
      return stream;
    };
  });
  for(const button of ['#markStart','#markTab']){
    await page.click(button);
    await page.locator('#markCanvas').waitFor();
    assert.equal(await page.evaluate(()=>window.liveTrack.readyState),'ended');
    assert.equal(await page.evaluate(()=>window.crop),button==='#markStart'?'browserFrame':null);
    await page.evaluate(()=>{window.crop=null;});
    await page.click('#markCanvas');
    await page.locator('#markNotes input').fill('测试容器标注');
    await page.click('#markCancel');
    assert.equal(upload,undefined);
  }
  await page.fill('#browserUrl',site.url.href);
  await page.press('#browserUrl','Enter');
  await page.waitForFunction(()=>document.querySelector('#markStart').textContent==='标注元素');
  await page.click('#markStart');
  await page.locator('#markCanvas').waitFor();
  const box=await page.locator('#markCanvas').boundingBox();
  await page.mouse.click(box.x+32,box.y+26);
  await page.fill('#markNotes input','改成蓝色');
  await page.mouse.move(box.x+50,box.y+110);
  await page.mouse.down();
  await page.mouse.move(box.x+115,box.y+130);
  await page.mouse.up();
  await page.locator('#markNotes input').nth(1).fill('这里加一行');
  await page.click('#markAdd');
  await page.waitForFunction(()=>document.querySelector('#prompt').value.includes('这里加一行'));
  assert.equal(upload[0],137);
  assert.match(await page.inputValue('#prompt'),/#login/);
  assert.equal(sent,undefined);
  assert.equal(await page.locator('#composerContextTray > *').count(),1);
  await page.click('#sendButton');
  await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer');
  assert.equal(starts,1);
  assert.equal(sent.model,'beta');
  assert.equal(sent.effort,'high');
  assert.equal(sent.collaborationMode.settings.model,'beta');
  assert.equal(sent.collaborationMode.settings.reasoning_effort,'high');
  assert.equal(sent.threadId,'t');
  assert.match(sent.input[0].text,/改成蓝色/);
  assert.match(sent.input[0].text,/这里加一行/);
  assert.equal(await page.inputValue('#prompt'),'');
  assert.equal(await page.inputValue('#effortSelect'),'high');
  assert.equal(await page.textContent('#modelLabel'),'beta');
  assert.deepEqual(sent.input[1],{type:'localImage',path:'/tmp/attachment-fixture/preview.png'});
  assert.equal(sent.collaborationMode.mode,'plan');
  await page.evaluate(()=>window.__codexWebuiDebug.request({id:12,method:'item/tool/requestUserInput',params:{
    threadId:'t',turnId:'r',questions:[{id:'q',question:'颜色？',options:[{label:'蓝',description:'blue'}]}]
  }}));
  await page.check('.cage-questions input[type=radio]');
  await page.click('.cage-questions button');
  await page.waitForSelector('.cage-questions',{state:'detached'});
  assert.deepEqual(answers.result.answers.q.answers,['蓝']);
  console.log('PASS: selected button, dragged region, reviewed draft, submitted image');
}finally{await browser.close();host.stop(true);site.stop(true);}
