// bun --preload ./tests/ui-audit-preload.mjs tests/<isolated fixture>.e2e.mjs
import {chromium} from 'playwright';
import {appendFileSync} from 'node:fs';
import {basename,join} from 'node:path';
const dir=process.env.CAGE_UI_AUDIT;
if(!dir)throw Error('Set CAGE_UI_AUDIT to an existing report directory');
const log=join(dir,basename(process.argv[1])+'.jsonl');
function observe(){
  if(top!==window||window.__observingUI)return;
  window.__observingUI=true;
  const seen=new Set();
  const visible=el=>el&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const emit=(kind,id,info='')=>{
    const row=JSON.stringify([innerWidth<=480?'mobile':'desktop',kind,id,info]);
    if(!seen.has(row)){seen.add(row);console.debug('CAGE-AUDIT '+row)}
  };
  const key=e=>e.id||e.getAttribute('aria-label')||e.className||e.localName;
  const overlays='#sidebarHelpMenu:not([hidden]),dialog[open],[role=dialog],[role=menu],[role=listbox],[popover]:popover-open,details[open],.approval-card,.cage-questions,.cage-menu,.model-menu,.account-menu,.composer-autocomplete,.thread-context-menu,[role=alert],[role=alertdialog],[role=tooltip],.toast.show';
  function sample(){
    if(!document.body)return;
    const roots=[...document.querySelectorAll(overlays)].filter(visible);
    for(const el of document.querySelectorAll('[id][role=tabpanel],[id$=Panel],[id$=Menu],[id$=Gate],[id$=Tray],[id$=Notice],[id$=Editor],[id$=Launcher]')){
      if(visible(el))emit('panel',el.id);
    }
    const settings=document.querySelector('#settingsDialog[open]');
    if(settings&&visible(document.querySelector('#settingsContent')))emit('settings',location.pathname);
    for(const root of roots){
      const id=String(key(root)).slice(0,100);
      const title=root.querySelector(':scope>summary,:scope>header strong,:scope>h2,:scope>h3')?.textContent.trim().slice(0,60)||'';
      emit(root.localName==='details'?'details':'surface',id,title);
      if(root.clientWidth>0&&root.scrollWidth>root.clientWidth+3&&getComputedStyle(root).overflowX!=='auto')emit('overflow',id,title);
      const r=root.getBoundingClientRect();
      if(root.localName==='dialog'&&(r.left< -2||r.right>innerWidth+2))emit('viewport',id,title);
    }
    for(const el of document.querySelectorAll('[aria-expanded=true],[data-state=error],[data-state=stale],.skeleton,[role=tab][aria-selected=true]')){
      if(visible(el))emit('condition',String(key(el)).slice(0,90),el.dataset.state||el.getAttribute('role')||'expanded');
    }
    for(const el of document.querySelectorAll('button[aria-haspopup],button[aria-controls],summary')){
      if(!visible(el))continue;
      const owner=key(el.closest('dialog,[role=dialog]')||document.body);
      const label=el.id||el.getAttribute('aria-label')||el.textContent.trim().slice(0,55);
      emit('opener',owner,label);
      if(el.getAttribute('aria-expanded')==='true'||el.parentElement.open||document.getElementById(el.getAttribute('aria-controls'))?.open)emit('expanded',owner,label);
    }
    for(const el of document.querySelectorAll('small,p,summary,button,label,[role=status],span,time,data,strong,h2,h3,option,[aria-label],[title]')){
      if(!visible(el)||el.closest('pre,code,.message-text,.activity-output,.user-message,.ui-value,[contenteditable],.terminal-host'))continue;
      const text=[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.data).join('').trim();
      const id=String(key(el.closest('dialog,[role=dialog]')||document.body)).slice(0,85);
      if([text,el.title,el.getAttribute('aria-label')].some(t=>t?.includes('·')))emit('separator',id,[key(el),text,el.title,el.getAttribute('aria-label')].join(' ').slice(0,150));
      if(/\d{1,2}:\d{2}|\d+\s*(?:%|次|条|个|秒|分钟|字节|美元|项|tokens?\b)/i.test(text)&&!el.matches('time,data,option'))emit('mixed',id,text.slice(0,100));
    }
  }
  let scheduled=false;
  function update(){
    if(scheduled)return;
    scheduled=true;
    requestAnimationFrame(()=>{scheduled=false;sample()});
  }
  new MutationObserver(update).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','aria-expanded','aria-selected','data-state','class']});
  addEventListener('resize',update);
  addEventListener('click',e=>{
    const el=e.target.closest?.('button,summary,[role=menuitem]');
    if(el)emit('click',key(el.closest('dialog,[role=dialog]')||document.body),el.id||el.getAttribute('aria-label')||el.textContent.trim().slice(0,55));
  },true);
  document.addEventListener('toggle',e=>{
    if(e.target.matches('dialog[open],details[open]'))sample();
  },true);
  addEventListener('pagehide',sample);
}
const launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{
  const browser=await launch(options);
  const hooked=new WeakSet();
  async function attach(page){
    if(hooked.has(page))return page;
    hooked.add(page);
    page.on('console',msg=>{
      if(msg.type()==='debug'&&msg.text().startsWith('CAGE-AUDIT '))appendFileSync(log,msg.text().slice(11)+'\n');
    });
    await page.addInitScript(observe);
    await page.evaluate(observe);
    return page;
  }
  const page=browser.newPage.bind(browser);
  browser.newPage=async opts=>attach(await page(opts));
  const context=browser.newContext.bind(browser);
  browser.newContext=async opts=>{
    const ctx=await context(opts),open=ctx.newPage.bind(ctx);
    ctx.newPage=async()=>attach(await open());
    return ctx;
  };
  return browser;
};
