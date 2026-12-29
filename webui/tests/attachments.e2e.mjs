import assert from 'node:assert/strict';
import {workbench} from './offline-workbench.mjs';
import {ExpectedRejection} from './fixture-outcomes.mjs';

const thread={id:'draft',cwd:'/workspace',turns:[],name:'Draft',status:{type:'idle'},canAcceptDirectInput:true};
const viewport={width:375,height:760};
const fixture={thread,viewport,locale:'en',setup:async page=>{
  await page.addInitScript(()=>{
    if(top!==window)return;
    const request=window.fetch;
    window.uploads=[];
    window.fetch=async(url,options)=>{
      const target=new URL(url,location.href);
      if(target.pathname!=='/api/files/upload')return request(url,options);
      const name=target.searchParams.get('name'),body=options.body;
      const path='/tmp/attachment-'+(uploads.length+1)+'/'+name;
      uploads.push({name,path,body});
      const fault=window.fault;
      window.fault='';
      if(fault==='offline')throw TypeError('offline');
      if(fault==='invalid')return Response.json({path:'/etc/hosts'});
      if(fault==='hold')await new Promise(resolve=>window.release=resolve);
      return Response.json({path},{status:201});
    };
    window.paste=files=>{
      const clipboardData=new DataTransfer();
      for(const file of files)clipboardData.items.add(file);
      document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    };
    window.picture=async(name,width,height,type='image/png')=>{
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');
      const pixels=ctx.createImageData(width,height);
      let seed=17;
      for(let i=0;i<pixels.data.length;i+=4){
        seed=(seed*16807)%2147483647;
        pixels.data.set([seed&255,seed>>8&255,seed>>16&255,127],i);
      }
      ctx.putImageData(pixels,0,0);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,type,0.97));
      return new File([blob],name,{type});
    };
  });
}};
const tray='#composerContextTray';
const active=page=>page.evaluate(()=>window.__codexWebuiDebug.state.attachments);
const attempt=c=>c.method==='turn/start'||c.method==='turn/steer'||c.method==='host/queue'&&c.params.action==='add';
const files=page=>page.evaluate(()=>uploads.map(({path})=>path));
const waitReady=(page,n)=>page.waitForFunction(n=>document.querySelectorAll('#composerContextTray [data-upload=ready]').length===n&&!document.querySelector('#sendButton').disabled,n);
const imageName='Retry · '+'图'.repeat(45)+'.png';
let fail=true;
await workbench({...fixture,handle(method){
  if(method==='turn/start'&&fail){fail=false;throw new ExpectedRejection('service unavailable')}
}},async({page,calls})=>{
  await page.fill('#prompt','both files');
  await page.evaluate(async name=>{
    window.original=await picture(name,3072,48);
    window.fault='offline';
    paste([new File(['text'],'Retry'),original]);
  },imageName);
  const failed=page.locator(tray+' [data-upload=failed]');
  await failed.waitFor();
  await page.locator(tray+' [data-upload=ready]').waitFor();
  assert.equal(await page.isDisabled('#sendButton'),true);
  assert.equal(await failed.locator('bdi').textContent(),'Retry');
  await page.press('#prompt','Enter');
  await page.evaluate(()=>{
    const api=window.__codexWebuiDebug;
    api.syncTurnSnapshot({id:'running',status:'inProgress',items:[],itemsView:'full'});
    document.querySelector('#composer').requestSubmit();
    document.querySelector('#enqueue').onclick();
  });
  assert.equal(await page.isDisabled('#enqueue'),true);
  assert.equal(await page.inputValue('#prompt'),'both files');
  assert.deepEqual(calls.filter(attempt),[]);
  // A successful HTTP response with an unrelated local path is still a failure.
  await page.evaluate(()=>{window.fault='invalid'});
  await failed.locator('.attachment-info button').click();
  await failed.waitFor();
  assert.equal(await page.isDisabled('#sendButton'),true);
  await failed.locator('.attachment-info button').click();
  await waitReady(page,2);
  const paths=await files(page);
  assert.equal(paths.length,4);
  assert.deepEqual(await active(page),[paths[3],paths[1]]);
  assert.deepEqual(await page.evaluate(async()=>{
    const body=uploads[1].body,image=await createImageBitmap(body);
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const alpha=ctx.getImageData(0,0,1,1).data[3];
    const result=[image.width,image.height,alpha,body.type,body.size<original.size];
    image.close();return result;
  }),[2048,32,127,'image/png',true]);
  assert.equal(await page.locator(tray+' data.ui-value').count(),2);
  await page.evaluate(()=>window.__codexWebuiI18n.setPreference('zh-CN'));
  await page.getByText('用原图',{exact:true}).waitFor();
  assert.equal(await page.locator(tray+' .attachment-info bdi').textContent(),imageName);
  assert.equal(await page.locator(tray+' .attachment-file bdi').first().textContent(),'Retry');
  assert.ok(await page.locator(tray).evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.evaluate(()=>{
    window.__codexWebuiDebug.syncTurnSnapshot({id:'running',status:'completed',items:[],itemsView:'full'});
    window.__codexWebuiI18n.setPreference('en');
    window.fault='offline';
  });
  await page.getByText('Use original',{exact:true}).click();
  await failed.waitFor();
  assert.equal(await page.isDisabled('#sendButton'),true);
  await failed.locator('.attachment-info button').first().click();
  await waitReady(page,2);
  assert.ok(await page.evaluate(async()=>{
    const body=uploads[5].body;
    const bytes=new Uint8Array(await original.arrayBuffer()),uploaded=new Uint8Array(await body.arrayBuffer());
    return bytes.length===uploaded.length&&bytes.every((b,i)=>b===uploaded[i]);
  }));
  await page.getByText('Use smaller image',{exact:true}).click();
  assert.deepEqual(await active(page),[paths[3],paths[1]]);
  await page.getByText('Use original',{exact:true}).click();
  const posted=await files(page);
  assert.equal(posted.length,6);
  assert.deepEqual(await active(page),[paths[3],posted[5]]);
  // The first rejected turn restores both selected files and the reversible choice.
  await page.click('#sendButton');
  await page.getByText('Use smaller image',{exact:true}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'both files');
  assert.equal(calls.filter(attempt).length,1);
  await page.click('#sendButton');
  await page.waitForFunction(()=>document.querySelector('#sendButton').dataset.turnId==='answer');
  const starts=calls.filter(attempt);
  assert.equal(starts.length,2);
  for(const {method,params} of starts){
    assert.equal(method,'turn/start');
    assert.equal(params.threadId,thread.id);
    assert.deepEqual(params.input,[
      {type:'text',text:'both files\nAttached file: '+JSON.stringify(paths[3])+'\nAttached file: '+JSON.stringify(posted[5])},
      {type:'localImage',path:posted[5]}
    ]);
  }
  assert.deepEqual(await active(page),[]);
  assert.equal(await page.inputValue('#prompt'),'');
  assert.equal(await page.locator(tray+' [data-upload]').count(),0);
});

await workbench(fixture,async({page,calls})=>{
  await page.fill('#prompt','resume');
  await page.evaluate(async()=>{
    const photo=await picture('x.jpg',64,4096,'image/jpeg');
    const tiny=await picture('tiny.png',1,1);
    const apng=new File([new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,97,99,84,76])],'motion.png',{type:'image/png'});
    const decode=window.createImageBitmap;
    window.decoded=[];
    window.createImageBitmap=(file,...args)=>{decoded.push(file.name);return decode(file,...args)};
    window.sources=[photo,tiny,apng,new File([],'empty.txt')];
    paste(sources);
  });
  await waitReady(page,4);
  assert.deepEqual(await page.evaluate(async()=>{
    const {width,height}=await createImageBitmap(uploads[0].body);
    return [width,height,uploads[0].body.type,...uploads.slice(1).map(({body},n)=>sources[n+1]===body),
      decoded.includes('motion.png')];
  }),[32,2048,'image/jpeg',true,true,true,false]);
  const saved=await active(page);
  await page.evaluate(()=>{
    window.fault='hold';
    paste([new File(['another'],'lost.txt')]);
  });
  await page.waitForFunction(()=>Boolean(window.release));
  await page.reload();
  const missing=page.locator(tray+' [data-upload=failed]');
  await missing.waitFor();
  assert.equal(await page.inputValue('#prompt'),'resume');
  assert.deepEqual(await active(page),saved);
  assert.equal(await page.isDisabled('#sendButton'),true);
  assert.deepEqual(await files(page),[]);
  const chooser=page.waitForEvent('filechooser');
  await missing.locator('.attachment-info button').click();
  await (await chooser).setFiles({name:'recovered.txt',mimeType:'text/plain',buffer:Buffer.from('again')});
  await waitReady(page,5);
  assert.deepEqual(await active(page),[...saved,'/tmp/attachment-1/recovered.txt']);
  assert.deepEqual(calls.filter(attempt),[]);
  await page.evaluate(()=>{
    const api=window.__codexWebuiDebug;
    api.state.models.find(item=>item.model===api.state.selectedModel).inputModalities=['text'];
    api.syncTurnSnapshot({id:'running',status:'inProgress',items:[],itemsView:'full'});
  });
  await page.click('#enqueue');
  await page.waitForFunction(()=>!document.querySelector('#prompt').value);
  const queued=calls.filter(attempt);
  assert.equal(queued.length,1);
  assert.equal(queued[0].method,'host/queue');
  assert.deepEqual(queued[0].params.input,[{type:'text',text:['resume',...[...saved,'/tmp/attachment-1/recovered.txt'].map(path=>'Attached file: '+JSON.stringify(path))].join('\n')}]);
});
console.log('PASS: PNG, JPEG, original bytes, retry, native images, partial delivery guards and draft recovery');
