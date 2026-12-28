import {memoryCatalog} from './plugin-fixture.mjs';
import {expectRequests} from './fixture-outcomes.mjs';
import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';
const turns=[{id:'t',status:'completed',items:[{id:'m',type:'userMessage',content:[{type:'text',text:'问题'}]},{id:'a',type:'agentMessage',text:'测试答案'}]}];
let external=false,saved=false,hold,listing,filename="file.md";
await withPanel(async(method,p,thread,send)=>{
  if(method==='host/cagePlugins')return memoryCatalog();
  if(method==='account/rateLimits/read')return {rateLimits:{primary:{windowDurationMins:300,usedPercent:100}},rateLimitResetCredits:{availableCount:2}};
  if(method==='thread/list')return {data:[thread,{...thread,id:'second',name:'Second'}]};
  if(method==='thread/read'&&hold&&p.includeTurns)await hold.promise;
  if(method==='thread/read')return {thread:{...thread,id:p.threadId,turns:p.threadId==='second'?[]:turns}};
  if(method==='thread/fork')return {thread:{...thread,id:'fork'}};
  if(method==='host/memory')return {provider:p.provider??'builtin',capture:p.capture??true,enabled:p.enabled??true,items:[{id:1,scope:'global',target:'',text:'记忆内容',enabled:true}]};
  if(method==='thread/prediction/request')send('thread/prediction/updated',{...p,result:{type:'completed',text:'下一条建议'}});
  if(method==='host/text'){
    if(p.action==='read')return {content:'old',version:external?'outside':'v1'};
    saved=p.content==='new'&&p.version==='v1';return {version:'v2'};
  }
},async(page,calls,send)=>{
  await page.selectOption("#languageSelect","zh-CN",{force:true});
  await page.evaluate(()=>{
    window.SpeechRecognition=class{start(){this.onresult({results:[[{transcript:'测试录音'}]]});this.onend()}};
  });
  await page.fill('#prompt','/usage');
  await page.locator('[data-autocomplete-id=usage]').click();
  await page.getByText('可用重置次数 2').waitFor();
  await page.getByText('5 小时剩余 0%').waitFor();
  await page.keyboard.press('Escape');
  await page.fill('#prompt','/voice');
  await page.locator('[data-autocomplete-id=voice]').click();
  assert.equal(await page.inputValue('#prompt'),'测试录音');
  await page.fill("#prompt","/remember project 运行测试");
  await page.click("#sendButton");
  await page.waitForFunction(()=>!document.querySelector("#prompt").value);
  assert.ok(calls.some(c=>c.method==="host/memory"&&c.params.target==="/workspace/demo"&&c.params.text==="运行测试"));
  assert.ok(!calls.some(c=>c.method==="turn/start"));
  assert.equal(await page.locator('#workspaceOptions,#userOptions').count(),0);
  await page.keyboard.press('Control+Shift+u');
  const prefs=page.locator('#settingsDialog');
  await prefs.locator('[aria-label=识别语言]').selectOption('en-US');
  await prefs.getByText('本地共享记忆').click();
  await prefs.getByText('记忆内容').waitFor();
  await prefs.getByText('关闭自动写入').click();
  await prefs.getByText('开启自动写入').waitFor();
  await prefs.locator('[aria-label=记忆服务]').selectOption('off');
  await prefs.getByText('应用服务').click();
  await prefs.getByText('记忆已关闭').waitFor();
  await prefs.locator('[aria-label=记忆服务]').selectOption('builtin');
  await prefs.getByText('应用服务').click();
  await prefs.getByText('关闭自动召回').click();await prefs.getByText('开启自动召回').waitFor();
  await prefs.locator('[data-settings-page=appearance]').click();
  await prefs.locator('[aria-label=主题]').selectOption('dark');
  await prefs.locator('[aria-label=对话字号]').selectOption('20');
  await prefs.locator('[data-settings-page=keyboard-shortcuts]').click();
  await prefs.locator('[aria-label=对话工具]').fill('B');await prefs.getByText('保存快捷键').click();
  await page.fill('#settingsSearch','记忆');
  await prefs.locator('[data-settings-page=general-settings]').click();
  assert.equal(await prefs.locator('[aria-label=识别语言]').inputValue(),'en-US');
  await page.click('#closeSettingsNav');
  await prefs.waitFor({state:'hidden'});
  await page.reload();await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--codex-chat-font-size')),'20px');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.appearance),'dark');
  await page.locator('#conversation').getByText('测试答案').first().waitFor();
  hold=Promise.withResolvers();
  await page.keyboard.press('Control+Shift+b');
  const panel=page.locator('#sessionPanel');
  await panel.getByText('测试答案').waitFor();
  assert.equal(await panel.getByText('导出 JSON').count(),0);
  hold.resolve();hold=null;
  await panel.getByText('导出 JSON').waitFor();
  await panel.locator('select').selectOption('second');await panel.getByText(/0 条消息/).waitFor();
  await panel.locator('select').selectOption('');
  await panel.locator('input').fill('答案');
  await panel.getByText('引用').click();assert.match(await page.inputValue('#prompt'),/测试答案/);
  for(const [label,ext] of [['JSON','json'],['Markdown','md']]){
    const download=page.waitForEvent('download');await panel.getByText('导出 '+label).click();assert((await download).suggestedFilename().endsWith('.'+ext));
  }
  await page.evaluate(()=>{window.SpeechRecognition=class{start(){this.onresult({results:[[{transcript:'录音结果'}]]});setTimeout(()=>this.onend(),20)}}});
  await panel.getByText('语音输入').click();
  assert.match(await page.inputValue('#prompt'),/录音结果/);
  await panel.getByText('预测下一条输入').click();await panel.getByText('加入草稿').click();
  assert.match(await page.inputValue('#prompt'),/下一条建议/);
  await panel.getByText('从此轮分叉').click();
  await page.waitForURL(url=>url.searchParams.get('thread')==='fork');
  expectRequests(calls,'thread/fork',[{threadId:'one',lastTurnId:'t'}]);
  await page.locator('#conversation').getByText('测试答案',{exact:true}).first().waitFor();
  await page.click('#newTab');await page.click('[data-side-panel-action=files]');
  await page.locator('.file-actions').getByText('预览').click();
  await page.locator('#filePreviewContent strong').waitFor();await page.keyboard.press('Escape');
  await page.locator('.file-actions').getByText('编辑').click();await page.fill('#textEditor textarea','new');
  const watch=calls.find(c=>c.method==='host/files'&&c.params.action==='watch');
  external=true;
  send('host/files',{key:watch.params.key,event:'changed',paths:['file.md']});
  await page.getByText(/文件已在外部更改/).waitFor();
  assert.equal(await page.inputValue('#textEditor textarea'),'new');
  external=false;
  await page.keyboard.press('Control+s');await page.getByText('已保存',{exact:true}).waitFor();
  assert(saved);
  await page.keyboard.press('Escape');
  listing=Promise.withResolvers();
  filename='updated.md';
  await page.click('#newTab');await page.click('[data-side-panel-action=files]');
  await page.locator('#filesTree').getByText('file.md',{exact:true}).waitFor();
  listing.resolve();listing=null;
  await page.locator('#filesTree').getByText('updated.md',{exact:true}).waitFor();
  assert.equal(await page.locator('#filesTree').getByText('file.md',{exact:true}).count(),0);
  await page.locator('#filesTree summary').click();
  await page.locator('#filesTree').getByText('nested-updated.md').waitFor();
  filename='live.md';
  send('item/completed',{threadId:'background',item:{type:'fileChange'}});
  await page.locator('#filesTree').getByText('nested-live.md').waitFor();
  assert.equal(await page.locator('#filesTree details[open]').count(),1);
  assert.equal(await page.locator('#filesTree').getByText('live.md',{exact:true}).count(),1);
  console.log('Session tools, editor and live file tree passed');
},async (path,req)=>{
  if(path==='/api/folders'&&listing)await listing.promise;
  if(path==='/api/folders'&&new URL(req.url()).searchParams.get('path')==='/workspace/demo/sub')
    return {json:{folders:[],files:[{name:'nested-'+filename,path:'/workspace/demo/sub/nested-'+filename}]}};
  if(path==='/api/folders')return {json:{folders:[{name:'sub',path:'/workspace/demo/sub'}],files:[{name:filename,path:'/workspace/demo/'+filename}]}};
  if(path==='/api/files/download')return {body:'**preview**'};
});

// The browser can report network failure without ever dispatching end.
// Exercise the real click, shortcut, draft and send paths with delayed callbacks.
await withPanel(async method=>{
  if(method==='turn/start')return {turn:{id:'sent',status:'inProgress',items:[]}};
},async(page,calls)=>{
  const mic=page.locator('[data-composer-control="dictation"]');
  await page.selectOption('#languageSelect','zh-CN',{force:true});
  await page.evaluate(()=>{
    window.attempts=[];
    window.SpeechRecognition=class{
      start(){window.attempts.push(this)}
      abort(){this.aborted=true}
    };
  });
  await page.fill('#prompt','原文 0%');
  await mic.click();
  await page.evaluate(()=>window.attempts[0].onerror({error:'network'}));
  assert.equal(await mic.getAttribute('aria-pressed'),'false');
  assert.match(await page.locator('#toast.show').textContent(),/语音识别服务/);
  assert.equal(await page.inputValue('#prompt'),'原文 0%');
  await page.keyboard.press('Control+Shift+v');
  assert.equal(await mic.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#toast.show').count(),0);
  await page.fill('#prompt','继续编辑');
  await page.evaluate(()=>{
    const [old,retry]=window.attempts;
    old.onend();
    old.onerror({error:'network'});
    old.onresult({results:[[{transcript:'失效'}]]});
    retry.onresult({results:[[{transcript:'新结果'}]]});
    retry.onresult({results:[[{transcript:'重复'}]]});
  });
  assert.equal(await page.inputValue('#prompt'),'继续编辑\n新结果');
  assert.equal(await page.locator('#toast.show').count(),0);
  assert.ok(!calls.some(c=>c.method==='turn/start'));

  await mic.click();
  await page.click('#sendButton');
  await page.waitForFunction(()=>!document.querySelector('#prompt').value);
  await page.fill('#prompt','下一条');
  await page.evaluate(()=>window.attempts[2].onresult({results:[[{transcript:'发送前'}]]}));
  assert.equal(await page.inputValue('#prompt'),'下一条');
  assert.equal(calls.filter(c=>c.method==='turn/start').length,1);

  await page.click('#newTask',{button:'right'});
  await page.fill('#prompt','已存的草稿');
  await page.click('#newTask',{button:'right'});
  await mic.click();
  await page.click('#previousDraft');
  await page.evaluate(()=>window.attempts[3].onresult({results:[[{transcript:'恢复前'}]]}));
  assert.equal(await page.inputValue('#prompt'),'已存的草稿');
  assert.equal(await mic.getAttribute('aria-pressed'),'false');
  assert.ok(await page.evaluate(()=>window.attempts.slice(2).every(a=>a.aborted)));
});

// The local installation must work even if the browser's speech API fails.
// Feed synthetic audio through the browser's actual resampler and worklet.
let uploads=0;
await withPanel(async()=>{},async(page,calls)=>{
  const mic=page.locator('[data-composer-control="dictation"]');
  await page.selectOption('#languageSelect','zh-CN',{force:true});
  await page.evaluate(()=>{
    window.SpeechRecognition=window.webkitSpeechRecognition=class{
      constructor(){throw Error('Unexpected use of browser recognition')}
    };
    const Node=AudioWorkletNode;
    window.AudioWorkletNode=class extends Node{
      constructor(...args){
        super(...args);
        window.capture=this;
        this.frames=0;
        this.port.addEventListener('message',e=>this.frames+=e.data.length);
      }
    };
    navigator.mediaDevices.getUserMedia=async()=>{
      const ctx=new AudioContext({sampleRate:48000});
      const source=ctx.createOscillator(),out=ctx.createMediaStreamDestination();
      source.connect(out);source.start();await ctx.resume();
      window.audioTest={ctx,track:out.stream.getAudioTracks()[0]};
      return out.stream;
    };
  });
  await page.fill('#prompt','原文');
  for(const action of ['processorerror','stop']){
    await mic.click();
    await page.waitForFunction(()=>window.capture?.frames>=6400);
    if(action==='processorerror')await page.evaluate(()=>capture.dispatchEvent(new Event('processorerror')));
    else{
      await page.fill('#prompt','保留编辑');
      await mic.click();
    }
    await page.waitForFunction(()=>document.querySelector('[data-composer-control="dictation"]').getAttribute('aria-pressed')==='false');
    assert.equal(await page.evaluate(()=>audioTest.track.readyState),'ended');
    await page.evaluate(()=>{window.capture=null;return audioTest.ctx.close()});
    assert.equal(await page.inputValue('#prompt'),action==='stop'?'保留编辑\n转写 0%':'原文');
    assert.equal(uploads,action==='stop'?1:0);
  }
  assert.equal(await mic.getAttribute('aria-label'),'开始本地听写');
  assert.ok(!calls.some(c=>c.method==='turn/start'));
},async(path,request)=>{
  if(path==='/'){
    const {readFile}=await import('node:fs/promises');
    const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
    return {contentType:'text/html',body:html.replace('<head>','<head><meta name="cage-dictation" content="local">')};
  }
  if(path==='/api/dictation'){
    uploads++;
    const body=request.postDataBuffer();
    assert.ok(body.length>=12800&&body.length%2===0&&body.some(n=>n!==0));
    assert.equal(request.headers()['x-cage-language'],'zh-CN');
    return {json:{text:' 转写 0% '}};
  }
});
