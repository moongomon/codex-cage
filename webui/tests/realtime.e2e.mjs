import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
const thread={id:'one',name:'Audio',cwd:'/workspace',turns:[],status:{type:'idle'}};
const handle=(method,p)=>{
  if(method!=='host/voice')return;
  if(p.action==='voices')return {voices:{v1:['alloy']}};
  if(p.action==='history')return {rows:[{role:'user',text:'old text'}]};
  if(p.action==='sessions')return {rows:[]};
  return {};
};
await workbench({thread,handle},async({page,command,notify,calls})=>{
  await page.evaluate(()=>{
    window.attempts=0;
    navigator.mediaDevices.getUserMedia=async()=>{
      if(++window.attempts===1)throw Error('denied');
      const ctx=window.testAudio=new AudioContext(),o=ctx.createOscillator(),dest=ctx.createMediaStreamDestination();
      o.connect(dest);o.start();window.track=dest.stream.getAudioTracks()[0];return dest.stream;
    };
  });
  await command('realtime');
  const box=page.getByRole('dialog',{name:'实时语音'}),click=name=>box.getByRole('button',{name,exact:true}).click();
  for(const title of ['服务音色说明','工作站通话']){
    const summary=box.getByText(title,{exact:true});
    await summary.click();
    assert(await summary.evaluate(el=>el.parentElement.open));
    await summary.click();
  }
  assert.equal(await page.evaluate(()=>window.attempts),0);
  await click('开始通话');await box.getByText(/音频初始化失败/).waitFor();
  assert(!calls.some(c=>c.params?.action==='start'));
  await click('开始通话');await box.getByText(/通话中/).waitFor();
  const {key}=calls.find(c=>c.params?.action==='start').params;
  await page.waitForFunction(()=>track.enabled);
  await page.waitForTimeout(450);
  assert(calls.some(c=>c.params?.action==='audio'&&atob(c.params.data).length===4096));
  await click('静音');assert.equal(await page.evaluate(()=>track.enabled),false);
  await click('打开麦克风');
  const send=p=>notify('host/voice',{key,threadId:'one',role:'assistant',...p});
  send({event:'outputAudio/delta',audio:{data:'AAAAAA==',sampleRate:24000,numChannels:1}});
  send({event:'transcript/delta',text:'pending'});await box.getByText(/pending/).waitFor();
  send({event:'transcript/done',text:'finished'});
  send({event:'transcript/done',text:'stale',key:'other'});
  await box.getByText(/finished/).waitFor();
  assert.equal(await box.getByText(/stale|pending|跳过/).count(),0);
  await box.getByLabel('发送文字到实时通话').fill('example');await click('发送文字');
  await box.getByText('本会话语音历史').click();await click('读取历史');
  await box.getByText(/old text/).waitFor();
  await click('停止通话');await page.waitForFunction(()=>track.readyState==='ended');
  await click('开始通话');await box.getByText(/通话中/).waitFor();
  await page.keyboard.press('Escape');await page.waitForFunction(()=>track.readyState==='ended');
  assert.equal(calls.filter(c=>c.params?.action==='stop').length,2);
});
