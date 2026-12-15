import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage();
  const build=await Bun.build({entrypoints:['public/protocol-ui.js'],target:'browser',format:'esm'});
  await page.evaluate(async code=>{
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    try{
      const mod=await import(url);
      window.ui=mod;
    }finally{URL.revokeObjectURL(url)}
  },await build.outputs[0].text());
  await page.evaluate(()=>{
    window.calls=[];
    window.confirm=()=>true;
    ui.terminals('test',async(method,params)=>{
      calls.push([method.split('/').pop(),params.threadId,params.processId]);
      return {data:[{processId:params.cursor||'a',command:'<img>',cwd:'/tmp'}],nextCursor:params.cursor?null:'b'};
    });
  });
  await page.getByText('终止',{exact:true}).last().click();
  await page.getByText('全部清理').click();
  assert.deepEqual(await page.evaluate(()=>calls.filter(([m])=>m!=='list')),[['terminate','test','b'],['clean','test',undefined]]);
  assert.equal(await page.locator('img').count(),0);
  await page.getByText('关闭').click();
  await page.evaluate(()=>{
    document.body.append(ui.requestForm({method:'mcpServer/elicitation/request',params:{mode:'form',requestedSchema:{type:'object',required:['count'],properties:{count:{type:'integer',minimum:1},enabled:{type:'boolean',default:false}}}}},r=>window.reply=r));
  });
  await page.locator('input').fill('0');
  await page.getByText('提交').click();
  assert.equal(await page.evaluate(()=>window.reply),undefined);
  await page.locator('input').fill('2');
  await page.getByText('提交').click();
  assert.deepEqual(await page.evaluate(()=>reply.content),{count:2,enabled:false});
}finally{await browser.close()}
