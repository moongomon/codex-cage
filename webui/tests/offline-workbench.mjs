// The whole browser runs on a fake origin. No requests go to the installed worker.
import {recordFailure,injectFault} from './fixture-outcomes.mjs';
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {launchOptions} from './browser-runtime.mjs';
import assert from 'node:assert/strict';

export async function workbench({handle,thread,models,viewport,profiles,profileApi,locale='zh-CN',setup}={},run){
  const browser=await chromium.launch(launchOptions());
  try{
    const page=await browser.newPage({viewport:viewport||{width:1280,height:840}});
    const errors=[],calls=[];
    page.on('pageerror',e=>errors.push(e.stack||e.message));
    page.setDefaultTimeout(10000);
    await page.addInitScript(({id,locale,account})=>{
      if(top!==window)return;
      if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>({});
      localStorage.setItem('codex-webui-locale',locale);
      if(id)localStorage.setItem((account?'cage:'+account+':':'')+'codex-webui-active-thread',id);
    },{id:thread?.id,locale,account:profiles?.[0].id});
    if(setup)await setup(page);
    let send;
    await page.routeWebSocket('**/ws',ws=>{
      send=payload=>ws.send(JSON.stringify(payload));
      ws.onMessage(async raw=>{
        const message=JSON.parse(raw),{id,method,params}=message;
        injectFault(method,params);
        calls.push(message);
        if(!method)return;
        const data={
          'thread/list':{data:thread?[thread]:[]},
          'thread/read':{thread},'thread/resume':{thread},'thread/turns/list':{data:thread?.turns?.slice().reverse()||[]},
          'host/thread/live':{},'host/queue':{items:[]},
          'model/list':{data:models||[{id:'m',model:'m',isDefault:true}]},
          'permissionProfile/list':{data:[]},'account/rateLimits/read':{rateLimits:{}},
          'thread/start':{thread:{id:'new',cwd:'/workspace',status:{type:'idle'},turns:[]}},
          'turn/start':{turn:{id:'answer',status:'inProgress',items:[]}}
        };
        try{
          const response=await handle?.(method,params,message);
          send({id,type:'rpc/result',result:response===undefined?data[method]||{data:[]}:response});
        }catch(e){send({id,type:'rpc/error',error:recordFailure(errors,method,e)})}
      });
      send({type:'bridge/status',status:'connected'});
    });
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()),path=url.pathname;
      if(url.hostname!=='cage-fixture.test')return route.abort();
      if(path==='/api/auth/status')return route.fulfill({json:{authenticated:true,multiAccount:!!profiles}});
      if(profiles&&path==='/api/profiles')return route.fulfill({json:profiles});
      const worker=profiles?.find(p=>path.startsWith('/_profiles/'+p.id+'/api/'));
      if(worker){
        const api=path.slice(('/_profiles/'+worker.id).length);
        if(api!=='/api/config')return route.fulfill({json:await profileApi(worker,api,route.request())});
      }
      if(worker||path==='/api/config')return route.fulfill({json:{home:'/home/dev',defaultCwd:'/workspace'}});
      if(path.startsWith('/api/'))return route.fulfill({json:{}});
      if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
      const file=path==='/'?'index.html':path.slice(1);
      const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
      return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://cage-fixture.test/');
    await page.waitForFunction(id=>window.__codexWebuiDebug?.state?.models?.length>0&&(!id||window.__codexWebuiDebug.state.active?.id===id),thread?.id);
    const command=async name=>{
      await page.fill('#prompt','/'+name);
      await page.locator('[data-autocomplete-id="'+name+'"]').click();
    };
    const notify=(method,params)=>send({type:'codex/notification',payload:{method,params}});
    await run({page,calls,command,notify,send});
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
