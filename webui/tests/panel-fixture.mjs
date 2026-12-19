import {recordFailure,injectFault} from './fixture-outcomes.mjs';
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {launchOptions} from './browser-runtime.mjs';
import assert from 'node:assert/strict';

export async function withPanel(mock,run,api=()=>undefined){
  const browser=await chromium.launch(launchOptions());
  try{
    // Use an isolated test origin so the service worker cannot bypass
    // page.route and fetch a live workstation's HTML on reload.
    const page=await browser.newPage({viewport:{width:1440,height:940}});
    const errors=[],calls=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    const thread={id:'one',cwd:'/workspace/demo',name:'Demo',status:{type:'idle'},turns:[]};
    await page.addInitScript(()=>{
      if(window!==window.top)return;
      localStorage.setItem('codex-webui-active-thread','one');
      if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>({});
    });
    let send;
    await page.routeWebSocket('**/ws',ws=>{
      send=(method,params)=>ws.send(JSON.stringify({type:'codex/notification',payload:{method,params}}));
      ws.onMessage(async raw=>{
        const {id,method,params}=JSON.parse(raw);
        injectFault(method,params);
        calls.push({method,params});
        try{
          let result=await mock(method,params,thread,send);
          if(result===undefined){
            if(method==='thread/list')result={data:[thread]};
            else if(method==='thread/read'||method==='thread/resume')result={thread};
            else if(method==='host/queue')result={items:[]};
            else if(method==='model/list')result={data:[{id:'model',model:'model',isDefault:true}]};
            else result={data:[]};
          }
          ws.send(JSON.stringify({type:'rpc/result',id,result}));
        }catch(e){ws.send(JSON.stringify({type:'rpc/error',id,code:e.code,error:recordFailure(errors,method,e)}))}
      });
      ws.send(JSON.stringify({type:'bridge/status',status:'connected'}));
    });
    await page.route('**/*',async route=>{
      const path=new URL(route.request().url()).pathname;
      const reply=await api(path,route.request());
      if(reply!==undefined)return route.fulfill(reply);
      if(path==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
      if(path==='/api/config')return route.fulfill({json:{home:'/home/dev',defaultCwd:'/workspace/demo'}});
      if(path.startsWith('/api/'))return route.fulfill({json:{}});
      if(!/^\/[a-z.0-9-]*$/.test(path))return route.fulfill({status:404});
      const file=path==='/'?'index.html':path.slice(1);
      const body=await readFile(new URL('../public/'+file,import.meta.url)).catch(()=>null);
      return route.fulfill({body:body||'',contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://cage-fixture.test/');
    await page.waitForFunction(()=>document.querySelector('#threadTitle').textContent==='Demo');
    await run(page,calls,(...args)=>send(...args));
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
