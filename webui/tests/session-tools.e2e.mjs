import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';
const turns=[{id:'t',status:'completed',items:[{id:'m',type:'userMessage',content:[{type:'text',text:'问题'}]},{id:'a',type:'agentMessage',text:'测试答案'}]}];
let saved=false;
await withPanel((method,p,thread,send)=>{
  if(method==='thread/list')return {data:[thread,{...thread,id:'second',name:'Second'}]};
  if(method==='thread/read')return {thread:{...thread,id:p.threadId,turns:p.threadId==='second'?[]:turns}};
  if(method==='thread/fork')return {thread:{...thread,id:'fork'}};
  if(method==='memory/status')return {v2Ready:true,v2ConsolidatedThreads:3};
  if(method==='thread/memory/read')return {summary:'记忆内容'};
  if(method==='thread/prediction/request')send('thread/prediction/updated',{...p,result:{type:'completed',text:'下一条建议'}});
  if(method==='host/text'){
    if(p.action==='read')return {content:'old',version:'v1'};
    saved=p.content==='new'&&p.version==='v1';return {version:'v2'};
  }
},async(page,calls)=>{
  await page.evaluate(()=>{
    window.SpeechRecognition=class{start(){this.onresult({results:[[{transcript:'测试录音'}]]});this.onend()}};
  });
  await page.click('#workspaceOptions');
  const prefs=page.locator('#userOptions');
  await prefs.locator('[aria-label=主题]').selectOption('dark');
  await prefs.locator('[aria-label=对话字号]').selectOption('20');
  await prefs.getByText('记忆',{exact:true}).click();
  await prefs.getByText('查看摘要').click();await prefs.getByText('记忆内容').waitFor();
  await prefs.getByText('停用记忆').click();await prefs.getByText('当前会话已停用记忆').waitFor();
  await prefs.getByText(/快捷键 ·/).click();
  await prefs.locator('[aria-label=对话工具]').fill('B');await prefs.getByText('保存快捷键').click();
  await prefs.getByText('关闭').click();
  await page.reload();await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--codex-chat-font-size')),'20px');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.appearance),'dark');
  await page.keyboard.press('Control+Shift+b');
  const panel=page.locator('#sessionPanel');
  await panel.getByText('测试答案').waitFor();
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
  await page.waitForTimeout(150);
  assert(calls.some(c=>c.method==='thread/fork'&&c.params.lastTurnId==='t'));
  await page.click('#newTab');await page.click('[data-side-panel-action=files]');
  await page.locator('.file-actions').getByText('预览').click();
  await page.locator('#filePreviewContent strong').waitFor();await page.keyboard.press('Escape');
  await page.locator('.file-actions').getByText('编辑').click();await page.fill('#textEditor textarea','new');
  await page.keyboard.press('Control+s');await page.getByText('已保存',{exact:true}).waitFor();
  assert(saved);
  console.log('Session tools and editor passed');
},path=>{
  if(path==='/api/folders')return {json:{folders:[],files:[{name:'file.md',path:'/workspace/demo/file.md'}]}};
  if(path==='/api/files/download')return {body:'**preview**'};
});
