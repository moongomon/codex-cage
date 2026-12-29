import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';

let roots=[],allow=false,authorized=false,status='starting';
const fixture={name:'demo',tools:{echo:{description:'local echo',inputSchema:{type:'object'}}},
  resources:[{name:'Greeting',uri:'test://hello'}],resourceTemplates:[{name:'By ID',uriTemplate:'test://item/{id}'}]};
await withPanel(async(method,p,thread,send)=>{
  if(method==='skills/list')return {data:[{skills:[]}]};
  if(method==='host/skill'){
    if(p.action==='setRoots')roots=p.paths;
    return {version:'v',paths:roots};
  }
  if(method==='mcpServerStatus/list')return {data:[{...fixture,runtimeStatus:status,authStatus:authorized?'oAuth':'notLoggedIn'},{name:'codex_apps',tools:{}}]};
  if(method==='mcpServer/oauth/login')return {authorizationUrl:'https://example.org/oauth',loginId:'current'};
  if(method==='host/mcp'){
    if(p.action==='list')return [];
    if(p.action==='resource')return {text:'<img> '+p.uri};
    if(p.action==='invoke')return {text:'hello '+p.arguments.text};
    if(p.action==='subscribe'){
      send('mcpServer/event/stream/notification',{subscriptionId:'sub',text:'early event'});
      send('mcpServer/event/stream/notification',{subscriptionId:'sub',text:'second event'});
      return {subscriptionId:'sub'};
    }
    return {};
  }
},async(page,calls,send)=>{
  page.on('dialog',d=>allow?d.accept():d.dismiss());
  const pageFor=key=>page.click('[data-settings-page="'+key+'"]');
  const box=page.locator('#settingsPlaceholderRows');
  const click=name=>box.getByText(name,{exact:true}).first().click();
  await page.selectOption('#languageSelect','zh-CN',{force:true});
  await page.click('#accountButton');await pageFor('skills-settings');
  await click('额外技能目录');
  await box.getByLabel('绝对目录路径').fill('/workspace/demo');
  await click('添加目录');
  await page.waitForFunction(()=>!document.querySelector('#settingsPlaceholderRows details[open]'));
  assert.deepEqual(roots,['/workspace/demo']);
  await pageFor('connections');
  await box.getByText('启动中',{exact:true}).waitFor();
  status='connected';
  await click('刷新状态');
  await box.getByText('已连接',{exact:true}).waitFor();
  await click('OAuth 授权');
  await box.getByText('打开授权页面').waitFor();
  const receipt={name:'demo',threadId:'one',success:true};
  send('mcpServer/oauthLogin/completed',{...receipt,loginId:'old'});
  send('mcpServer/startupStatus/updated',{name:'demo',threadId:'one',status:'ready',durationMs:22});
  await box.getByText(/已就绪.*22 ms/).waitFor();
  assert.equal(await box.getByText('打开授权页面').count(),1);
  authorized=true;
  send('mcpServer/oauthLogin/completed',{...receipt,loginId:'current'});
  await box.getByText('授权成功',{exact:true}).waitFor();
  await click('工具 0');
  await click('资源和模板 2');
  await click('Greeting');
  await click('Greeting');
  await click('By ID');
  await box.getByLabel('id',{exact:true}).fill('hello/world');
  await box.getByRole('button',{name:'读取资源',exact:true}).click();
  await box.getByText('<img> test://item/hello%2Fworld').waitFor();
  assert.equal(await box.locator('pre img').count(),0);
  await click('工具 1');await click('echo');
  const input=box.getByRole('textbox',{name:'JSON 参数'});
  await input.fill('[]');await click('手动调用');
  await box.getByText('请输入 JSON 对象').waitFor();
  await input.fill('{"text":"test"}');await click('手动调用');
  const invoked=()=>calls.filter(c=>c.params?.action==='invoke');
  assert.equal(invoked().length,0);
  allow=true;await click('手动调用');await box.getByText('hello test').waitFor();
  assert.equal(invoked().length,1);
  assert.equal(invoked()[0].params.threadId,'one');
  await click('托管应用事件');
  await box.getByLabel('事件名称').fill('test');
  await click('开始订阅');
  await box.getByText(/second event.*early event/s).waitFor();
  await click('停止订阅');
  await box.getByText('已停止',{exact:true}).waitFor();
  await click('开始订阅');
  await box.getByText('停止订阅').waitFor();
  await pageFor('skills-settings');
  await box.getByText('额外技能目录').waitFor();
  assert.equal(calls.filter(c=>c.params?.action==='unsubscribe').length,2);
});
