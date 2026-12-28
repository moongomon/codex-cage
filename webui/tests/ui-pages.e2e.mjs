// Run only against the intercepted fixture origin, never a live workstation.
import {withPanel} from './panel-fixture.mjs';
import {artifact} from './browser-runtime.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const dir=join(process.env.CAGE_UI_AUDIT||artifact('audit'),'pages');
mkdirSync(dir,{recursive:true});
const report=[];
const fixture=(m,p)=>{
  if(m==='host/preferences'){
    if(p.action==='read')return {version:'v1',rows:{model:{effective:'model'}},layers:[{type:'user'}]};
    if(p.action==='hooks')return {hooks:[{event:'preToolUse',kind:'command',source:'user',enabled:false,trust:'modified',timeout:10}],errors:0,warnings:0};
    if(p.action==='features')return {version:'v1',rows:[{name:'example',label:'示例选项',enabled:false,value:null}]};
    if(p.action==='providers')return {data:[{id:'example',name:'示例',settings:{type:'openai'}},
      ...['customGateway','gcp','aws'].map(type=>({id:type,name:type,canEdit:true,settings:{type}}))],defaultProviderId:'example'};
    if(p.action==='capabilities')return {imageGeneration:false,webSearch:true};
    if(p.action==='limits')return {allowRemoteControl:false};
  }
  if(m==='host/project')return {root:'/workspace/demo',refs:['refs/heads/main'],conflicts:[],stashes:[],history:[],trees:[],remote:{},identities:[],scripts:[],files:[],branch:'main',worktrees:'/workspace/demo [main]'};
  if(m==='host/schedules')return {zone:'UTC',jobs:[{id:'daily',time:'09:00',enabled:true,text:'每日检查',runs:[{id:'sample',startedAt:1797325200000,status:'completed',unread:true}]}]};
  if(m==='host/catalog')return {version:'v1',rows:[],data:[],apps:[]};
  if(m==='skills/list')return {data:[{skills:[{name:'example',enabled:true,path:'/workspace/demo/SKILL.md',scope:'user',description:'示例技能'}]}]};
  if(m==='host/mcp')return [];
  if(m==='mcpServerStatus/list')return {data:[{name:'demo',authStatus:'notLoggedIn',tools:{sample:{description:'工具说明',inputSchema:{type:'object'}}}}]};
  if(m==='plugin/list'||m==='plugin/installed')return {marketplaces:[{name:'Demo',plugins:[{name:'sample',installed:true,id:'sample@Demo'}]}]};
};
await withPanel(fixture,async page=>{
  page.on('dialog',async d=>{console.log('Native dialog',d.type(),d.message());await d.dismiss()});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>localStorage.setItem('codex-webui-locale','zh-CN'));
  await page.reload();
  await page.locator('.thread-item').first().waitFor();
  const title=page.locator('.window-brand .sidebar-product');
  assert.equal(await title.textContent(),'Codex');
  await title.click();
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.equal(await title.evaluate(el=>el.tabIndex),-1);
  assert.equal(await title.locator('svg,button,[aria-haspopup]').count(),0);
  await page.click('#sidebarSearchButton');
  await page.locator('#threadSearch').waitFor();
  await page.click('#sidebarSearchClose');
  await page.click('#sidebarHelpButton');
  await page.locator('#sidebarHelpMenu').waitFor();
  await page.keyboard.press('Escape');
  await page.click('#modeButton');
  await page.click('[data-permission-mode="full-access"]');
  await page.locator('#fullAccessDialog[open]').waitFor();
  await page.locator('#fullAccessDialog').screenshot({path:join(dir,'fullAccess.png')});
  await page.keyboard.press('Escape');
  const ids=await page.locator('[data-settings-page]').evaluateAll(items=>items.map(el=>el.dataset.settingsPage));
  assert.ok(ids.length&&new Set(ids).size===ids.length);
  const dialog=page.locator('#settingsDialog');
  for(const [device,width,height] of [['desktop',1360,900],['mobile',390,844]]){
    await page.setViewportSize({width,height});
    if(!await dialog.isVisible()){await page.click('#accountButton');await page.click('#accountSettings')}
    for(const id of ids){
      const nav=page.locator('[data-settings-page="'+id+'"]');
      // The resize handler opens the current page before mobile navigation is available.
      if(device==='mobile')await dialog.locator('.settings-mobile-back:visible').first().click();
      await nav.click();
      const content=dialog.locator('[data-settings-content]:visible').first();
      await content.waitFor();
      assert.equal(await nav.evaluate(el=>el.classList.contains('active')),true,id);
      await page.waitForFunction(()=>!document.querySelector('#settingsContent .settings-page:not([hidden]) .skeleton'));
      await page.waitForTimeout(100);
      const fields=await content.evaluate(el=>{
        const seen=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
        const targets=[...el.querySelectorAll('details')].filter(seen);
        const clipped=[...el.querySelectorAll('button,small,p,summary,time,data')].filter(e=>seen(e)&&e.clientWidth&&e.scrollWidth>e.clientWidth+3&&getComputedStyle(e).textOverflow!=='ellipsis'&&getComputedStyle(e).overflowX!=='auto').map(e=>e.textContent.slice(0,55));
        return {title:document.querySelector('[data-settings-page].active').textContent.trim(),
          text:el.innerText,details:targets.length,clipped,
          overflow:el.scrollWidth>el.clientWidth+3,values:el.querySelectorAll('.ui-value').length};
      });
      const record={device,id,...fields,opened:[],images:[]};
      const capture=async suffix=>{
        const file=device+'-'+id+suffix+'.png';
        await dialog.screenshot({path:join(dir,file),animations:'disabled'});
        record.images.push(file);
      };
      await capture('');
      // Exercise native disclosures without submitting forms or invoking external services.
      const summaries=content.locator('details:not([open])>summary:visible');
      for(let n=0;n<40&&await summaries.count();n++){
        const summary=await summaries.first().elementHandle();
        const title=(await summary.innerText()).trim();
        await summary.click();
        await page.waitForTimeout(45);
        if(!await summary.evaluate(el=>el.parentElement.open).catch(()=>false))break;
        record.opened.push(title);
        await capture('-open-'+n);
      }
      if(id==='agent'){
        const add=content.getByRole('button',{name:'添加自定义网关',exact:true});
        await add.waitFor();
        const edits=content.getByRole('button',{name:'编辑',exact:true});
        assert.equal(await edits.count(),3);
        for(const [n,button] of [add,...await edits.all()].entries()){
          await button.click();
          const form=page.locator('dialog.preference-dialog[open]');
          await form.waitFor();
          assert.ok(await form.locator('input').count());
          assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+2));
          const file=device+'-provider-'+n+'.png';
          await form.screenshot({path:join(dir,file),animations:'disabled'});
          record.images.push(file);
          await page.keyboard.press('Escape');
          await form.waitFor({state:'detached'});
        }
      }
      report.push(record);
      writeFileSync(join(dir,'pages.json'),JSON.stringify(report,null,2));
      console.log(device,id,record.opened.length,record.clipped.length);
    }
  }
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1360,height:900});
  await page.click('#toggleSidePanel');
  for(const [action,target] of Object.entries({review:'reviewPanelContent',files:'filesPanel',browser:'browserPanel','side-task':'sideTaskPanel',terminal:'sideTerminalPanel',git:'gitPanel'})){
    await page.click('#newTab');
    await page.click('[data-side-panel-action="'+action+'"]');
    await page.locator('#'+target).waitFor();
    await page.locator('#sidePanel').screenshot({path:join(dir,'side-'+action+'.png'),animations:'disabled'});
  }
  for(const mode of ['setup','login','offline']){
    await page.route('**/api/auth/status',route=>route.fulfill(mode==='offline'?{status:503}:{json:{authenticated:false,passwordRequired:true,setupRequired:mode==='setup'}}),{times:1});
    await page.reload();
    await page.locator('#passwordGate:visible').waitFor();
    if(mode!=='offline')assert.equal(await page.locator('#passwordConfirmInput').isVisible(),mode==='setup');
    await page.locator('#passwordLoginForm').screenshot({path:join(dir,'entry-'+mode+'.png')});
  }
  assert.equal(report.length,ids.length*2);
  assert.deepEqual(report.filter(r=>r.overflow||r.text.includes('·')).map(r=>[r.device,r.id]),[]);
},
  path=>path==='/api/account'?{json:{type:'chatgpt',displayName:'示例账号',planType:'plus'}}:undefined);
