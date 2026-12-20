import {expectRequests} from './fixture-outcomes.mjs';
import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
const models=[{model:'m',displayName:'Example',isDefault:true,defaultReasoningEffort:'medium',
  supportedReasoningEfforts:['medium','ultra','persistent'].map(reasoningEffort=>({reasoningEffort})),
  serviceTiers:[{id:'priority',name:'Fast'}]}];
let writes=[];
function handle(method,p){
  if(method==='plugin/installed')return {marketplaces:[{plugins:[{id:'test@local',installed:true,enabled:true}]}]};
  if(method==='host/preferences'){
    if(p.action==='read')return {version:'v1',rows:{model:{effective:'m'}},layers:[{type:'user'}]};
    if(p.action==='write'){writes.push(p);return {status:'ok'}}
    if(p.action==='providers')return {data:[{id:'test',name:'Example',settings:{type:'openai'}},{id:'local',name:'Local',settings:{type:'customGateway',auth:{mode:'externallyConfigured'}}}],defaultProviderId:'test'};
    if(p.action==='capabilities')return {imageGeneration:false,webSearch:true};
    if(p.action==='limits')return {allowRemoteControl:false};
  }
}
await workbench({models,handle},async({page,calls,command})=>{
  // A viewport resize can resolve before the media-query change is dispatched.
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:840});
    await page.waitForFunction(mobile=>document.documentElement.classList.contains('mobile-device')===mobile,width===390);
    const label=page.locator('#modelLabel');
    assert.equal(await label.innerText(),'Example');
    assert(await label.evaluate(el=>{
      const box=el.getBoundingClientRect(),button=el.closest('button').getBoundingClientRect();
      return el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&box.width>0&&box.height>0&&
        el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1&&
        box.left>=button.left&&box.right<=button.right&&box.top>=button.top&&box.bottom<=button.bottom&&
        button.left>=0&&button.right<=innerWidth&&button.top>=0&&button.bottom<=innerHeight&&
        document.documentElement.scrollWidth<=innerWidth;
    }),`Model name must fit the visible picker at ${width}px`);
  }
  expectRequests(calls,'turn/start',[]);
  await page.click('#modelButton');
  await page.locator('[data-value=persistent]').waitFor();
  await page.click('#modelAdvancedButton');
  const dialog=page.locator('dialog.preference-dialog');
  await dialog.getByLabel('会话服务等级',{exact:true}).selectOption('priority');
  await dialog.getByLabel('下一轮服务等级').selectOption('default');
  await dialog.getByLabel('推理摘要').selectOption('concise');
  await dialog.getByLabel('回复语气').selectOption('friendly');
  await dialog.getByText('本轮避免使用插件').click();
  await dialog.getByLabel('test@local').check();
  await dialog.locator('textarea').fill('{');
  await dialog.getByText('保存偏好').click();
  await dialog.getByRole('alert').getByText(/检查 JSON/).or(dialog.getByText(/检查 JSON/)).first().waitFor();
  expectRequests(calls,'turn/start',[]);
  assert.equal(await dialog.locator('textarea').inputValue(),'{');
  console.log('PASS expected rejection of malformed JSON before sending');
  await dialog.locator('textarea').fill('');
  await dialog.getByText('填入示例').click();
  await dialog.getByText('保存偏好').click();
  await page.locator('#nextModelOptions').waitFor();
  await page.fill('#prompt','test');
  await page.click('#sendButton');
  await page.locator('#nextModelOptions').waitFor({state:'hidden'});
  expectRequests(calls,'turn/start',[{threadId:'new',model:'m',serviceTier:'priority'}]);
  assert.equal(new URL(page.url()).searchParams.get('thread'),'new');
  const turn=calls.find(c=>c.method==='turn/start').params;
  assert.equal(turn.serviceTierForTurn,'default');
  assert.equal(turn.summary,'concise');
  assert.equal(turn.outputSchema.type,'object');
  assert.match(turn.additionalContext.responsePreferences.value,/test@local/);
  assert.equal(turn.input[0].text,'test');
  await command('config');
  const panel=page.locator('.configuration-panel');
  await panel.getByLabel('输出详细度').selectOption('medium');
  await panel.getByText('上下文',{exact:true}).click();
  await panel.getByLabel('自动压缩阈值（token）').fill('200000');
  await panel.getByText('保存 2 项修改').click();
  await panel.getByText('已保存工作站配置').waitFor();
  assert.deepEqual(writes,[{action:'write',version:'v1',changes:{model_verbosity:'medium',model_auto_compact_token_limit:200000}}]);
  await panel.getByText('模型提供商',{exact:true}).click();
  await panel.getByText(/图像生成 不支持/).waitFor();
  await panel.getByText(/外部管理认证，OAuth 登录状态未知/).waitFor();
  await panel.getByText('配置来源与受管限制',{exact:true}).click();
  await panel.getByText(/allowRemoteControl/).waitFor();
});
await workbench({models,handle,viewport:{width:375,height:730}},async({page,command})=>{
  await command('options');
  const d=page.locator('.preference-dialog');
  assert(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=innerHeight));
  await d.getByText('保存偏好').click();
});
console.log('PASS model options, send, config, providers and mobile layout');
