import {memoryCatalog} from './plugin-fixture.mjs';
import {expectRequests} from './fixture-outcomes.mjs';
import {workbench} from './offline-workbench.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const thread={id:'one',name:'Demo',cwd:'/workspace',status:{type:'idle'},turns:[
  {id:'1',status:'completed',items:[{id:'answer',type:'agentMessage',text:'latest reply'}]}
]};
let accept=false;
const handle=(m,p)=>{
  if(m==='host/cagePlugins')return memoryCatalog();
  if(m==='host/project'&&p.action==='overview')return {root:'/workspace',branch:'main',files:[],refs:['refs/heads/main'],identities:[],stashes:[],conflicts:[],history:[],trees:[],scripts:[],remote:{}};
  if(m==='thread/name/set'&&p.threadId===thread.id){thread.name=p.name;return {}}
  if(m==='thread/fork')return {thread:{...thread,id:'copy'}};
  if(m==='thread/read'||m==='thread/resume')return {thread:{...thread,id:p.threadId}};
  if(m==='thread/turns/list')return p.cursor?{data:[{id:'0',items:[{type:'userMessage',content:[{type:'text',text:'older question'}]}]}]}:{data:thread.turns,nextCursor:'two'};
  if(m==='thread/goal/get')return {goal:null};
  if(m==='plugin/installed')return {marketplaces:[]};
  if(m==='host/catalog')return {rows:[]};
  if(m==='host/preferences')return {rows:{},layers:[],data:[],hooks:[],features:[]};
  if(m==='mcpServerStatus/list')return {data:[]};
};
await workbench({thread,handle},async({page,command,calls})=>{
  assert.equal(new URL(page.url()).searchParams.get('thread'),'one');
  page.on('dialog',d=>accept?d.accept('Renamed'):d.dismiss());
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>window.copied=t}});
    window.SpeechRecognition=class{start(){this.onresult({results:[[{transcript:'voice sample'}]]});this.onend()}};
    window.open=()=>window.popup={location:{replace:url=>window.popup.url=url}};
  });
  const expected='goal remember model plan project reasoning init mcp compact status new resume fork rename archive delete review diff worktree skills plugins permissions usage export copy agents subagents config theme voice side btw recap presets hooks apps experimental warnings debug-config ps stop cd pwd import'.split(' ');
  await page.fill('#prompt','/');
  const ids=await page.locator('[data-autocomplete-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.autocompleteId));
  assert.equal(new Set(ids).size,ids.length);
  for(const id of expected)assert(ids.includes(id),id);
  for(const id of expected){
    await page.fill('#prompt','/'+id);
    assert.equal(await page.locator('#composerAutocomplete .selected').getAttribute('data-autocomplete-id'),id,id);
  }
  const escape=async()=>{
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
  };
  const visible=async(id,selector)=>{
    await command(id);await page.locator(selector).waitFor();
  };
  await command('remember');
  assert.equal(await page.inputValue('#prompt'),'/remember ');
  assert(!calls.some(c=>c.method==='host/memory'&&c.params.action==='add'));
  await command('init');assert.equal((await page.inputValue('#prompt')).trim(),'/init');
  await command('plan');assert(await page.evaluate(()=>__codexWebuiDebug.state.planMode));
  await command('plan');
  await command('compact');assert(calls.some(c=>c.method==='thread/compact/start'));
  await command('status');assert.match(await page.textContent('#toast'),/one/);
  await command('pwd');assert.equal(await page.textContent('#toast'),'/workspace');
  await command('voice');assert.equal(await page.inputValue('#prompt'),'voice sample');
  await command('copy');await page.waitForFunction(()=>window.copied==='latest reply');
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('clipboard unavailable')}});
  await command('copy');
  const fallback=page.getByRole('dialog',{name:'复制最新回复'});
  assert.equal(await fallback.locator('textarea').inputValue(),'latest reply');
  await escape();
  await command('export');const download=page.waitForEvent('download');
  await page.getByText('下载 JSON').click();
  const data=JSON.parse(await readFile(await (await download).path(),'utf8'));
  assert.deepEqual(data.messages.map(m=>m.text),['older question','latest reply']);
  await escape();
  await command('presets');
  const presets=page.getByRole('dialog',{name:'提示词预设'});
  await presets.getByLabel('预设名称').fill('title');
  await presets.getByLabel('提示词内容').fill('my draft');
  await presets.getByText('保存预设').click();
  await presets.getByText('插入草稿').click();
  assert.equal(await page.inputValue('#prompt'),'my draft');
  assert(!calls.some(c=>c.method==='turn/start'));
  for(const id of ['rename','archive','delete'])await command(id);
  assert(!calls.some(c=>['thread/name/set','thread/archive','thread/delete'].includes(c.method)));
  accept=true;await command('rename');accept=false;
  expectRequests(calls,'thread/name/set',[{threadId:'one',name:'Renamed'}]);
  await page.locator('#threadTitle').filter({hasText:/^Renamed$/}).waitFor();
  assert.equal(thread.name,'Renamed');
  await command('side');await page.waitForFunction(()=>window.popup.url?.includes('thread=copy'));
  for(const [cmd,selector] of Object.entries({goal:'#goalDialog[open]',project:'#folderDialog[open]',cd:'#folderDialog[open]',agents:'#taskCenter[open]',subagents:'#taskCenter[open]',btw:'dialog[aria-label="临时插问"]',recap:'dialog[aria-label="近期回顾"]',import:'dialog[aria-label="导入 Claude Code"]',usage:'dialog[aria-label="当前工作站用量"]',warnings:'dialog[open] h3',ps:'dialog[open] h3',stop:'dialog[open] h3'})){
    await visible(cmd,selector);
    if(cmd.endsWith('agents'))assert.equal(await page.textContent('#tasksTitle'),cmd==='agents'?'任务中心':'子 Agent 任务');
    await escape();
  }
  for(const [cmd,pageId] of Object.entries({theme:'appearance',skills:'skills-settings',plugins:'plugins-settings',config:'agent',mcp:'connections',hooks:'hooks-settings',apps:'apps-settings',experimental:'experimental','debug-config':'config-sources'})){
    const currentThread=new URL(page.url()).searchParams.get('thread');
    await visible(cmd,'#settingsDialog[open] [data-settings-page="'+pageId+'"].active');
    assert.equal(new URL(page.url()).searchParams.get('thread'),currentThread);
    await escape();await page.waitForFunction(()=>!location.pathname.startsWith('/settings'));
    assert.equal(new URL(page.url()).searchParams.get('thread'),currentThread);
  }
  for(const cmd of ['model','reasoning','permissions']){
    await visible(cmd,cmd==='permissions'?'#permissionMenu':'#modelMenu');
    await page.keyboard.press('Escape');
  }
  await visible('resume','#sidebarSearchPanel');await page.click('#sidebarSearchClose');
  for(const cmd of ['review','worktree','diff']){
    await visible(cmd,cmd==='diff'?'#reviewPanelContent':'#gitPanel');
    if(cmd!=='diff')await page.getByRole('button',{name:cmd==='review'?'审查未提交的修改':'创建工作树',exact:true}).waitFor();
    await page.click('#toggleSidePanel');
  }
  await command('fork');await page.waitForFunction(()=>__codexWebuiDebug.state.active?.id==='copy');
  await command('new');await page.waitForFunction(()=>!__codexWebuiDebug.state.active);
  assert(!calls.some(c=>c.method==='turn/start'));
  console.log('Checked all '+expected.length+' planned slash commands');
});
