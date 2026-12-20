import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

// A fresh, intercepted origin: no workstation, account, or model traffic.
const source=await readFile(new URL('../public/conversation-cache.js',import.meta.url));
const browser=await chromium.launch(launchOptions());
try{
  const context=await browser.newContext();
  const errors=[];
  await context.route('**/*',route=>route.fulfill(route.request().url().endsWith('/conversation-cache.js')
    ?{body:source,contentType:'text/javascript'}:{body:'<!doctype html>',contentType:'text/html'}));
  const origin='http://cache-preview.test';
  async function initialize(page){
    await page.evaluate(async()=>{
      const {conversationCache,clearConversationCache}=await import('/conversation-cache.js');
      window.signOut=clearConversationCache;
      window.openCache=conversationCache;
      window.events=[];
      window.mine=conversationCache({scope:'shared',onInvalidate:id=>events.push(id)});
      window.other=conversationCache({scope:'private'});
      window.snapshot=(n=1)=>({id:'leaf',cageRoot:'root',olderCursor:'more',
        turns:[{id:'turn',items:[{type:'agentMessage',text:'Text 😀 '+n}]}]});
      window.list={data:[{id:'leaf',cageRoot:'root',name:'First'}],nextCursor:{first:'next'}};
    });
  }
  async function tab(){
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    await initialize(page);
    return page;
  }
  const a=await tab();
  const expected=await a.evaluate(async()=>{
    localStorage.setItem('fixture-draft','unchanged');
    const ticket=mine.begin(),body=snapshot();
    const pending=mine.putThread('same',body,ticket);
    body.turns.length=0;
    const results=await Promise.all([pending,mine.putList('same',list,ticket),
      other.putThread('same',snapshot(2),ticket),openCache({scope:''}).getThread('same')]);
    const size=new TextEncoder().encode(JSON.stringify(list)+JSON.stringify(snapshot())).length;
    return {results,body:snapshot(),list,size,stats:await mine.stats()};
  });
  assert.deepEqual(expected.results,[true,true,false,null]);
  assert.equal(expected.stats.bytes,expected.size);
  assert.equal(expected.stats.entries,2);
  assert.equal(expected.stats.hitRate,null);
  await a.reload();
  await initialize(a);
  const [body,list,privateCopy,missing,usage]=await a.evaluate(async()=>[
    await mine.getThread('same'),await mine.getList('same'),await other.getThread('same'),
    await mine.getThread('missing'),await mine.stats()
  ]);
  assert.deepEqual([body,list,privateCopy,missing],[expected.body,expected.list,null,null]);
  assert.equal(usage.hits,2);assert.equal(usage.misses,1);
  assert.equal(usage.hitRate,2/3);assert(usage.available&&usage.readMs>=0);
  const b=await tab();
  assert.deepEqual(await b.evaluate(()=>mine.getThread('same')),expected.body);
  await a.evaluate(async()=>{window.slow=mine.begin();await mine.stats()});
  assert(await b.evaluate(()=>mine.putThread('same',snapshot(3),mine.begin())));
  assert(!await a.evaluate(()=>mine.putThread('same',snapshot(2),slow)));
  assert.equal(await a.evaluate(async()=>(await mine.getThread('same')).turns[0].items[0].text),'Text 😀 3');
  await a.evaluate(async()=>{
    await other.putList('separate',[{id:'keep'}],other.begin());
    await other.putThread('other',snapshot(4),other.begin());
    window.slow=mine.begin();
    await mine.stats();
  });
  assert(await b.evaluate(()=>mine.remove('root')));
  await a.waitForFunction(()=>events.includes('root'));
  assert.deepEqual(await a.evaluate(async()=>[
    await mine.getList('same'),await mine.getThread('same'),await other.getThread('other'),
    await other.getList('separate'),await mine.putThread('same',snapshot(5),slow),events
  ]),[null,null,await a.evaluate(()=>snapshot(4)),[{id:'keep'}],false,['root']]);
  assert.deepEqual(await b.evaluate(()=>events),[]);
  assert(await a.evaluate(()=>mine.putThread('same',snapshot(6),mine.begin())));
  await b.evaluate(async()=>{window.late=mine.begin();await mine.stats()});
  assert(await a.evaluate(()=>signOut()));
  await b.waitForFunction(()=>events.includes(null));
  assert.deepEqual(await b.evaluate(async()=>[
    await mine.getThread('same'),await mine.putThread('same',snapshot(),late),
    await mine.putThread('same',snapshot(),mine.begin()),await other.getList('separate')
  ]),[null,false,false,null]);
  assert.deepEqual(await a.evaluate(()=>events),['root']);
  await b.close();
  await a.reload();await initialize(a);
  assert.equal(await a.evaluate(async()=>(await mine.stats()).entries),0);
  assert.equal(await a.evaluate(()=>localStorage.getItem('fixture-draft')),'unchanged');
  console.log('PASS reload, independent scopes, page cursors, two-tab races, delete and sign out');

  // Abort between issuing metadata and payload writes. The previous complete
  // snapshot must still be available and the next attempt must work.
  assert(await a.evaluate(()=>mine.putThread('same',snapshot(),mine.begin())));
  const interrupted=await a.evaluate(async()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      if(key)throw new DOMException('Fixture','QuotaExceededError');
      return put.call(this,value,key);
    };
    const rejected=await mine.putThread('same',snapshot(7),mine.begin());
    IDBObjectStore.prototype.put=put;
    return [rejected,await mine.getThread('same'),await mine.putThread('same',snapshot(8),mine.begin()),
      (await mine.stats()).errors];
  });
  assert.deepEqual(interrupted,[false,expected.body,true,1]);
  // A missing completion event is ambiguous: reread rather than assuming a rollback.
  assert.deepEqual(await a.evaluate(async()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      if(key)this.transaction.oncomplete=null;
      return put.call(this,value,key);
    };
    const acknowledged=await mine.putThread('same',snapshot(),mine.begin());
    IDBObjectStore.prototype.put=put;
    return [acknowledged,await mine.getThread('same')];
  }),[false,expected.body]);
  assert.deepEqual(await a.evaluate(async()=>{
    const oversized={...snapshot(),extra:'中'.repeat(3*1024*1024)};
    const result=await mine.putThread('same',oversized,mine.begin());
    const missing=await mine.getThread('same');
    const now=Date.now();
    await mine.putThread('same',snapshot(),mine.begin());
    Date.now=()=>now+8*86400000;
    const expired=await mine.getThread('same');
    return [result,missing,expired,(await mine.stats()).entries];
  }),[false,null,null,0]);
  await a.reload();await initialize(a);
  const bounded=await a.evaluate(async()=>{
    for(let i=0;i<120;i+=10){
      const ok=await Promise.all(Array.from({length:10},(_,j)=>mine.putThread('k'+(i+j),snapshot(i+j),mine.begin())));
      if(!ok.every(Boolean))throw Error('unexpected write failure');
    }
    return [await mine.stats(),await mine.getThread('k23'),!!await mine.getThread('k24')];
  });
  assert.equal(bounded[0].entries,96);assert.equal(bounded[0].entries,bounded[0].maxEntries);
  assert(bounded[0].bytes<bounded[0].maxBytes);
  assert.deepEqual(bounded.slice(1),[null,true]);

  // If IDB fails during logout, the separate generation marker survives reload.
  assert.equal(await a.evaluate(async()=>{
    IDBObjectStore.prototype.clear=()=>{throw Error('Interrupted sign out')};
    return signOut();
  }),false);
  await a.reload();await initialize(a);
  assert.equal(await a.evaluate(async()=>(await mine.stats()).entries),0);
  assert(await a.evaluate(()=>mine.putThread('same',snapshot(),mine.begin())));
  await a.reload();await initialize(a);
  assert.deepEqual(await a.evaluate(async()=>{
    const open=IDBFactory.prototype.open;
    IDBFactory.prototype.open=()=>{throw new DOMException('Denied','SecurityError')};
    const denied=await mine.getThread('same'),stats=await mine.stats();
    IDBFactory.prototype.open=open;
    return [denied,stats.available,await mine.getThread('same')];
  }),[null,false,expected.body]);
  assert.deepEqual(errors,[]);
  console.log('PASS aborted write, lost commit event, expiry, capacity, interrupted cleanup and recovery');
}finally{await browser.close()}
