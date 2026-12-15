import {test,expect} from 'bun:test';
import {JSDOM} from 'jsdom';
import {browserAuthorization} from '../public/account-enrollment.js';
import {matrix,generated,fc,fault,rules} from './resilience/support.js';

const authorization='https://example.invalid/authorize';

async function withDialog(run){
  const previous=globalThis.document;
  const dom=new JSDOM('<dialog open></dialog>',{url:'https://localhost:8899'});
  globalThis.document=dom.window.document;
  try{
    const dialog=document.querySelector('dialog');
    const clipboard={};
    Object.defineProperty(dom.window.navigator,'clipboard',{value:clipboard});
    await run(dialog,clipboard);
  }finally{
    globalThis.document=previous;
    dom.window.close();
  }
}

test('copy is explicit, and manual opening does not require clipboard access',()=>withDialog(async(dialog,clipboard)=>{
  const copies=[];
  let opened=0;
  clipboard.writeText=async text=>copies.push(text);
  dialog.append(browserAuthorization(authorization,{openBrowser:()=>opened++}));
  const input=dialog.querySelector('input');
  expect(input.readOnly).toBe(true);
  expect(input.value).toBe(authorization);
  expect(dialog.textContent).toContain('手机号');
  expect(opened).toBe(0);
  const [copy,manual]=dialog.querySelectorAll('button');
  await manual.onclick();
  expect(opened).toBe(1);
  expect(copies).toEqual([]);
  await copy.onclick();
  expect(opened).toBe(2);
  expect(copies).toEqual([authorization]);
}));

generated('browser entry is independent of authorization link contents',fc.tuple(
  fc.integer({min:1024,max:65535}),fc.string({maxLength:60})
),([port,query])=>withDialog(async dialog=>{
  const url=authorization+'?value='+encodeURIComponent(query);
  dialog.append(browserAuthorization(url,{job:{port,browser:'https://example.invalid/'}}));
  const link=dialog.querySelector('a');
  expect(link.href).toBe('https://localhost:'+port+'/');
  expect(link.rel).toBe('noopener noreferrer');
  expect(link.target).toBe('_blank');
  expect(dialog.textContent).not.toContain(authorization);
}));

rules('only the current open dialog may continue after copying',()=>withDialog(async(dialog,clipboard)=>{
  for(const [state,allowed] of matrix(['open','closed','replaced','removed'],[true,false])){
    document.body.append(dialog);
    dialog.open=true;
    let opened=0;
    const wait=Promise.withResolvers();
    clipboard.writeText=()=>wait.promise;
    const panel=browserAuthorization(authorization,{openBrowser:()=>opened++});
    dialog.replaceChildren(panel);
    const result=panel.querySelector('button').onclick();
    if(state==='closed')dialog.open=false;
    if(state==='replaced')dialog.replaceChildren();
    if(state==='removed')dialog.remove();
    if(allowed)wait.resolve();
    else wait.reject(Error('unavailable'));
    await result;
    expect(opened).toBe(Number(state==='open'&&allowed));
    const feedback=panel.querySelector('[role=status]');
    expect(Boolean(feedback.textContent)).toBe(state==='open');
  }
}));

fault('denied clipboard access and delayed duplicate clicks recover without opening twice',()=>withDialog(async(dialog,clipboard)=>{
  let opened=0,attempts=0;
  const wait=Promise.withResolvers();
  clipboard.writeText=()=>++attempts===1?Promise.reject(Error('blocked')):wait.promise;
  dialog.append(browserAuthorization(authorization,{openBrowser:()=>opened++}));
  const copy=dialog.querySelector('button');
  await copy.onclick();
  expect(opened).toBe(0);
  expect(dialog.querySelector('input').selectionEnd).toBe(authorization.length);
  const retry=copy.onclick();
  copy.click();
  expect(attempts).toBe(2);
  wait.resolve();
  await retry;
  expect(opened).toBe(1);
}));
