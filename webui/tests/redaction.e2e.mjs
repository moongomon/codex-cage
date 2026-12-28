import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Redaction} from '../redaction.js';
import {redactBundle} from '../plugins/redact/host.js';
import {WorkstationPlugins} from '../cage-plugins.js';
import {ExpectedRejection} from './fixture-outcomes.mjs';
import {withPanel} from './panel-fixture.mjs';

const home=mkdtempSync(join(tmpdir(),'privacy-panel-'));
writeFileSync(join(home,'auth.json'),JSON.stringify({OPENAI_API_KEY:'synthetic'}));
const redaction=new Redaction({codexHome:home,settingsHome:join(home,'global')});
let busy=false;
const host=new WorkstationPlugins({redaction,switchProtection:(commit,publish)=>busy?publish():commit()},[redactBundle]);
try{
  await withPanel((m,p)=>m==='host/cagePlugins'?host.rpc(p):undefined,async(page,calls,push)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    await page.keyboard.press('Control+Shift+u');
    const panel=page.locator('#redactSettings');
    assert.equal(await page.locator('#generalPreferences #redactSettings').count(),0);
    const nav=page.locator('[data-settings-page="redaction"]');
    await page.locator('#settingsSearch').fill('masking');
    await nav.click();
    assert.equal(new URL(page.url()).pathname,'/settings/redaction');
    await panel.getByText('Preview only. Messages are not protected.',{exact:true}).waitFor();
    assert(!(await panel.innerText()).includes('Unsupported attachments'));
    assert.doesNotMatch(await panel.innerText(),/ChatGPT|Model route|API key sign-in/);
    assert.match(await panel.innerText(),/All accounts and workstations share/);
    assert(await panel.getByRole('button',{name:'Enable masking'}).isEnabled());
    const sample=panel.getByLabel('Sample text',{exact:true});
    await sample.fill('clean');
    const run=panel.getByRole('button',{name:'Try masking'});
    await run.click();
    await panel.locator('pre').waitFor();
    assert.deepEqual(await panel.locator('.redact-stats data').allTextContents(),['0','0']);
    await panel.getByText('Custom detection',{exact:true}).click();
    await panel.getByLabel('New terms, one per line').fill('SyntheticHarbor888');
    await sample.fill('SyntheticHarbor888 '.repeat(50));
    await run.click();
    await panel.locator('pre').waitFor();
    assert(!(await panel.locator('pre').innerText()).includes('SyntheticHarbor888'));
    assert.equal(await panel.locator('pre bdi[data-i18n-ignore]').count(),1);
    await panel.getByRole('button',{name:'Save masking rules'}).click();
    await page.waitForFunction(()=>document.querySelector('#redactSettings data')?.textContent==='1');
    assert.equal(redaction.route,'');
    await panel.getByRole('button',{name:'Enable masking'}).click();
    await panel.getByRole('button',{name:'Disable masking'}).waitFor();
    assert.equal(redaction.route,'api');
    redaction.opened({id:'sample',ephemeral:false});
    assert(!JSON.stringify(await redaction.prepare({method:'turn/start',params:{threadId:'sample',input:[{type:'text',text:'SyntheticHarbor888'}]}})).includes('SyntheticHarbor888'));
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await page.setViewportSize({width:375,height:812});
    await panel.getByRole('button',{name:'关闭脱敏保护'}).click();
    assert.match(await panel.innerText(),/关闭所有账号和工作站的保护/);
    await panel.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(redaction.route,'api');
    await panel.getByRole('button',{name:'关闭脱敏保护'}).click();
    await panel.getByRole('button',{name:'确认关闭'}).click();
    await panel.getByRole('button',{name:'开启脱敏保护'}).waitFor();
    assert.equal(redaction.route,'');
    await panel.getByText('自定义识别',{exact:true}).click();
    assert.equal(await panel.locator('data').first().innerText(),'1');
    assert.equal(await panel.locator('textarea').first().inputValue(),'');
    const field=panel.locator('textarea').last();
    await field.fill('-----BEGIN PRIVATE KEY-----\nfictional\n-----END PRIVATE KEY-----');
    await panel.getByRole('button',{name:'预览脱敏结果'}).click();
    await panel.getByText('请求已阻止',{exact:true}).waitFor();
    assert.equal(await panel.locator('pre').count(),0);
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const draft=panel.locator('textarea').first();
    await draft.fill('UnsavedExample');
    const peer=new Redaction({codexHome:join(home,'peer'),settingsHome:join(home,'global')});
    try{
      await peer.save({addWords:['SecondExample']},peer.revision);
      assert(redaction.refresh());
      push('host/cagePlugins/changed',{apiVersion:1,id:'cage.redact'});
      const reload=panel.getByRole('button',{name:'放弃修改并重新加载'});
      await reload.waitFor();
      assert.equal(await draft.inputValue(),'UnsavedExample');
      assert(await panel.getByRole('button',{name:'保存脱敏规则'}).isDisabled());
      await reload.click();
      await page.waitForFunction(()=>document.querySelector('#redactSettings data')?.textContent==='2');
      assert.equal(peer.revision,redaction.revision);
      assert(!redaction.policy.words.includes('UnsavedExample'));
    }finally{peer.close()}
    busy=true;
    await panel.getByRole('button',{name:'开启脱敏保护'}).click();
    await panel.getByText(/已开启脱敏，重新连接前暂停发送新消息/).waitFor();
    assert.equal(redaction.route,'');
    assert(!redaction.valid());
    await page.selectOption('#languageSelect','en',{force:true});
    await panel.getByText(/New messages are paused until reconnection/).waitFor();
    busy=false;
    assert(redaction.refresh());
    push('host/cagePlugins/changed',{apiVersion:1,id:'cage.redact'});
    await panel.getByRole('button',{name:'Disable masking'}).waitFor();
    assert.equal(redaction.route,'api');
    assert(!calls.some(c=>c.method==='turn/start'||c.method==='turn/steer'));
  });
  console.log('Privacy settings preview, save, local-only rules and block passed');
}finally{host.close();redaction.close();rmSync(home,{recursive:true,force:true})}

const folder=mkdtempSync(join(tmpdir(),'masked-history-'));
writeFileSync(join(folder,'auth.json'),JSON.stringify({OPENAI_API_KEY:'fixture'}));
const guard=new Redaction({codexHome:folder,settingsHome:'',route:'api'});
const plugins=new WorkstationPlugins({redaction:guard},[redactBundle]);
try{
  await guard.save({addWords:['SyntheticHarbor888']},guard.revision);
  guard.opened({id:'one',ephemeral:false});
  const checked=await guard.prepare({method:'turn/start',params:{threadId:'one',input:[{type:'text',text:'SyntheticHarbor888'}]}});
  guard.accepted(checked,'recorded');
  const bytes=guard.dispatched(checked);
  const turns=['old','recorded'].map(id=>({id,status:'completed',items:[{id:'item-'+id,type:'userMessage',
    content:[{type:'text',text:id==='old'?'Earlier prompt':JSON.parse(bytes).params.input[0].text}]}]}));
  let offline=true;
  await withPanel(async(m,p,thread,send)=>{
    thread.turns=turns;
    thread.canAcceptDirectInput=true;
    if(m==='turn/start'){
      const incoming=await guard.prepare({method:m,params:{threadId:'one',input:p.input}});
      const item={type:'userMessage',id:'masked',content:JSON.parse(guard.dispatched(incoming)).params.input};
      const turn={id:'live',items:[item],status:'inProgress'};
      turns.push(turn);
      guard.accepted(incoming,turn.id);
      send('turn/started',{threadId:'one',turn});
      send('item/started',{threadId:'one',turnId:turn.id,item});
      return {turn};
    }
    if(m==='host/cagePlugins'&&p.operation==='page'&&offline){
      offline=false;
      throw new ExpectedRejection('Offline');
    }
    if(m==='host/cagePlugins'&&p.action==='catalog'){
      const result=await plugins.rpc(p);
      result.entries.push({id:'cage.memory',version:'1.0.0',scope:'home',phase:'active',
        generation:'fixture',revision:'fixture',operations:['injections'],commands:[],views:[]});
      return result;
    }
    if(m==='host/cagePlugins'&&p.operation==='injections')
      return {action:'read',apiVersion:1,output:p.input.turns.map(turn=>({turn,count:1}))};
    if(m==='host/cagePlugins')return plugins.rpc(p);
  },async(page,calls)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    const history=id=>page.locator('[data-plugin-turn="'+id+'"] .user-bubble .redact-checks[data-turn="'+id+'"]');
    const record=history('recorded'),old=history('old');
    await record.locator('summary').waitFor();
    const memory=page.locator('[data-plugin-turn="recorded"] .memory-injection');
    await memory.locator('summary').waitFor();
    const metrics=detail=>detail.locator('summary').evaluate(el=>{
      const s=getComputedStyle(el);
      return [s.fontSize,s.fontWeight,s.color,s.lineHeight,s.gap,s.minHeight,
        ...Array.from(el.querySelectorAll('svg'),svg=>[svg.clientWidth,svg.clientHeight])];
    });
    const adjacent=async()=>{
      const [m,r]=await Promise.all([memory,record].map(el=>el.locator('summary').boundingBox()));
      assert(m&&r&&m.width>0&&r.width>0);
      assert(Math.abs(m.y+m.height/2-r.y-r.height/2)<2,'record summaries share one line');
      assert(m.x>=0&&m.x+m.width<r.x&&r.x+r.width<=page.viewportSize().width);
      assert(r.x-m.x-m.width<=12,'no edit or fork action between summaries');
    };
    for(const width of [1440,375,320,720,721,1440]){
      await page.setViewportSize({width,height:940});
      await page.mouse.move(0,0);
      await adjacent();
      const actual=await metrics(record);
      assert.deepEqual(actual,await metrics(memory));
      assert.deepEqual(actual.slice(-2),[[13,13],[13,13]]);
    }
    assert.equal(await page.locator('#conversation .redact-checks').count(),2);
    assert(!calls.some(c=>c.params?.operation==='page'));
    await old.locator('summary').click();
    await old.getByText('Masking record unavailable').waitFor();
    await old.getByText('Retry loading').click();
    await old.getByText('No record for this turn').waitFor();
    assert.equal(await old.locator('data').count(),0);
    await old.locator('summary').click();
    assert(!calls.some(c=>c.params?.operation==='term'));
    guard.active.set('one','recorded');
    await guard.check('one',{result:'SyntheticHarbor888'},'outbound');
    await record.locator('summary').click();
    await record.getByText('Before the model',{exact:true}).waitFor();
    assert.equal(await record.locator('.redact-stats').count(),2);
    await adjacent();
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await page.setViewportSize({width:320,height:800});
    await record.getByText('脱敏记录',{exact:true}).waitFor();
    await memory.getByText('注入记忆',{exact:true}).waitFor();
    await adjacent();
    await page.selectOption('#languageSelect','en',{force:true});
    await page.setViewportSize({width:1440,height:940});
    assert(!(await record.innerText()).includes('SyntheticHarbor888'));
    await record.getByText('Show saved term',{exact:true}).first().click();
    await record.getByText('SyntheticHarbor888',{exact:true}).waitFor();
    await record.locator('summary').click();
    await page.waitForFunction(()=>!document.querySelector('.redact-checks .redact-stats'));
    assert(!(await record.textContent()).includes('SyntheticHarbor888'));
    await page.mouse.move(0,0);
    await page.reload();
    await record.locator('summary').waitFor();
    await memory.locator('summary').waitFor();
    await adjacent();
    assert.deepEqual(await metrics(record),await metrics(memory));
    assert(!(await record.textContent()).includes('SyntheticHarbor888'));
    await page.fill('#prompt','SyntheticHarbor888');
    await page.click('#sendButton');
    const live=history('live');
    await live.locator('summary').click();
    await live.getByText('Before Codex',{exact:true}).waitFor();
    assert.equal(await page.locator('#conversation .user-message').count(),3);
    assert(!(await page.locator('#conversation').textContent()).includes('SyntheticHarbor888'));
    assert.equal(await page.locator('[data-optimistic-user]').count(),0);
    assert.equal(calls.filter(c=>c.method==='turn/start').length,1);
    await guard.check('one','ordinary','outbound',{turn:'live'});
    await live.getByText('No matches',{exact:true}).waitFor();
    assert.equal(await live.locator('data').first().innerText(),'0');
    turns.at(-1).status='completed';
    await live.locator('summary').click();
    const archive=guard.archive();
    archive.db.transaction(()=>{
      for(let i=0;i<51;i++)archive.add('one',{stage:'outbound',at:1,turn:'live',count:0,hits:{},ms:0});
    })();
    guard.reset();guard.opened({id:'one',ephemeral:false});
    await page.reload();
    await live.locator('summary').waitFor();
    await page.selectOption('#languageSelect','zh-CN',{force:true});
    await page.setViewportSize({width:375,height:812});
    await live.getByText('脱敏记录',{exact:true}).click();
    await live.getByText('更早的记录').click();
    await live.getByText('提交给 Codex 前',{exact:true}).waitFor();
    assert.equal(await live.locator('time[data-i18n-ignore]').count(),3);
    assert.equal(await live.locator('.redact-stats button').count(),0);
    assert(await live.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await live.getByText('较新的记录').click();
    await live.getByText('更早的记录').waitFor();
    assert.equal(await live.locator('time').count(),50);
    await live.locator('summary').click();
    await page.keyboard.press('Control+Shift+u');
    const panel=page.locator('#redactSettings');
    await page.locator('.settings-page:not([hidden]) .settings-mobile-back').click();
    await page.locator('[data-settings-page="redaction"]').click();
    await panel.getByText('部署配置要求开启保护。').waitFor();
    assert(await panel.getByRole('button',{name:'关闭脱敏保护'}).isDisabled());
    await panel.getByText('检查记录',{exact:true}).click();
    await panel.getByText('更早的记录').click();
    await panel.getByText('较新的记录').waitFor();
    assert.equal(await panel.locator('time').count(),5);
    assert(!(await panel.textContent()).includes('SyntheticHarbor888'));
    if(process.env.CAGE_REDACTION_MODELS)await realDetectors(page);
  },path=>path==='/api/config'?{json:{home:'/home/dev',defaultCwd:'/workspace/demo',redaction:true}}:undefined);
  console.log('Per-turn checks, late outbound request, local reveal and reload passed');
}finally{plugins.close();guard.close();rmSync(folder,{recursive:true,force:true})}

// Optional offline integration. The models are installed explicitly outside
// the checkout. No network or real user image is required.
async function realDetectors(page){
  const image=await page.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=700;c.height=220;
    const ctx=c.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,700,220);
    ctx.fillStyle='black';ctx.font='48px DejaVu Sans';
    ctx.fillText('SUNRISE',30,75);ctx.fillText('PUBLIC',30,175);
    return c.toDataURL();
  });
  const input=[{type:'image',url:image}];
  const request={method:'turn/start',params:{threadId:'one',input}};
  await guard.save({ocr:true,model:true,addWords:['SUNRISE']},guard.revision);
  const masked=await guard.prepare(request);
  const url=JSON.parse(guard.dispatched(masked)).params.input[0].url;
  assert.equal(input[0].url,image);
  assert.equal(masked.row.sources.image,1);
  const second=await guard.check('one',{type:'input_image',image_url:url},'outbound');
  const output=JSON.parse(guard.dispatched(second)).image_url;
  const pixels=await page.evaluate(async([a,b])=>{
    async function decode(url){
      const img=new Image();img.src=url;await img.decode();
      const c=document.createElement('canvas');
      c.width=img.width;c.height=img.height;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
      return ctx.getImageData(0,0,c.width,c.height).data;
    }
    const before=await decode(a),after=await decode(b);
    let covered=0,missed=0,changed=0;
    for(let i=0;i<before.length;i+=4){
      const y=Math.floor(i/2800);
      if(y<100&&before[i]<128){
        if(after[i]===0&&after[i+4]===0)covered++;
        else missed++;
      }
      if(y>135&&before[i]!==after[i])changed++;
    }
    return {covered,missed,changed};
  },[image,output]);
  assert(pixels.covered>500&&pixels.missed===0&&pixels.changed===0,JSON.stringify(pixels));
  await guard.save({addRules:[{kind:'DENY',regex:'RISE'}],block:[...guard.policy.block,'DENY']},guard.revision);
  await assert.rejects(guard.prepare(request));
  assert.throws(()=>guard.dispatched(masked));
  console.log('Local model and OCR, two passes, unchanged public pixels and block precedence passed');
}
