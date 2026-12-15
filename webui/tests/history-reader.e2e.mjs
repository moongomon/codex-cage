import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const browser=await chromium.launch(launchOptions());
try{
  const page=await browser.newPage();
  await page.addScriptTag({type:'module',content:readFileSync('public/history-reader.js','utf8')+'\nwindow.showItems=showItems'});
  await page.waitForFunction(()=>window.showItems);
  await page.evaluate(()=>{
    window.reads=0;
    showItems({id:'local',turns:[{id:'turn1',items:[]}]},async(method,p)=>{
      const entry={turnId:'turn1',item:{type:'commandExecution',id:'i',command:'<img>'}};
      if(method==='thread/items/list')return {data:p.cursor?[]:[{...entry,outputDeferred:true}],nextCursor:'cursor'};
      if(!window.reads++)throw Error('offline');
      return {data:[{...entry,item:{...entry.item,aggregatedOutput:'<svg onload=alert(1)>large output'}}]};
    });
  });
  assert.equal(await page.evaluate(()=>window.reads),0);
  await page.locator('summary').click();
  await page.getByText('重试',{exact:true}).click();
  await page.getByText('large output',{exact:false}).waitFor();
  assert.equal(await page.locator('svg,img').count(),0);
  await page.getByText('较早消息').click();
  await page.getByText('分页游标重复').waitFor();
  await page.getByText('较新消息').click();
  await page.locator('summary').waitFor();
  await page.getByText('关闭').click();
  await page.locator('dialog').waitFor({state:'detached'});
  console.log('PASS item history pagination, output retry and text safety');
}finally{await browser.close()}
