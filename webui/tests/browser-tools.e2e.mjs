import {withPanel} from './panel-fixture.mjs';
import assert from 'node:assert/strict';
import {artifact} from './browser-runtime.mjs';
const bundle=await Bun.build({entrypoints:['public/preview.js'],target:'browser',format:'iife'});
assert(bundle.success);
const script=await bundle.outputs[0].text();
const sample='<html><meta charset="utf-8"><body style="margin:0"><button id="target" style="width:100vw;height:100vh">示例页面</button><script src="/preview.js" data-codex-origin="https://cage-fixture.test"></script></body></html>';
await withPanel(()=>{},async page=>{
  await page.click('#openPreview');
  const visit=async url=>{
    await page.fill('#browserUrl',url);await page.press('#browserUrl','Enter');
    await page.waitForFunction(()=>document.querySelector('#markStart').textContent==='标注元素');
  };
  // A dropped first navigation must not strand the tab or its preview bridge.
  await page.route('https://offline.example/**',route=>route.abort('connectionreset'));
  const dropped=page.waitForEvent('requestfailed',r=>r.url()==='https://offline.example/');
  await page.fill('#browserUrl','https://offline.example/');
  await page.press('#browserUrl','Enter');
  await dropped;
  await visit('https://first.example/');
  for(const width of [320,360,390]){
    await page.setViewportSize({width,height:720});
    for(const selector of ['#previewControls','#markTools']){
      const bar=page.locator(selector);
      await bar.waitFor();
      assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector+' overflows at '+width);
    }
  }
  await page.setViewportSize({width:1440,height:940});
  await page.frameLocator('#browserFrame').locator('button').evaluate(el=>el.textContent='保留状态');
  await page.click('[aria-label="新建浏览器标签页"]');
  await visit('https://second.example/');
  await page.locator('#previewTabs').getByText('first.example').click();
  assert.equal(await page.frameLocator('#browserFrame').locator('button').innerText(),'保留状态');
  await page.locator('[aria-label="预览宽度"]').selectOption('375');
  await page.locator('#previewControls').getByText('调试').click();
  await page.locator('#previewDebug pre').waitFor();
  assert.equal(JSON.parse(await page.locator('#previewDebug pre').innerText()).viewport[0],375);
  await page.locator('#previewDebug').getByText('加入草稿').click();
  assert.match(await page.inputValue('#prompt'),/viewport/);
  await page.waitForFunction(()=>document.querySelector('#markStart').textContent==='标注元素');
  await page.click('#markStart');await page.click('#markCanvas');
  await page.locator('#markNotes input[placeholder="#target"]').waitFor();
  await page.locator('#markNotes input').fill('保留标注');
  for(const selector of ['[aria-label="新建浏览器标签页"]','#browserRefresh','[aria-label="关闭标签页 1"]']){
    page.once('dialog',dialog=>dialog.dismiss());
    await page.click(selector);
    assert.equal(await page.inputValue('#markNotes input'),'保留标注');
    assert.equal(await page.locator('#previewTabs [aria-pressed]').count(),2);
    assert.equal(await page.inputValue('#browserUrl'),'https://first.example/');
  }
  await page.getByText('保存基准图',{exact:true}).click();await page.click('#markCancel');
  await page.locator('#previewTabs').getByText('second.example').click();
  await page.waitForFunction(()=>document.querySelector('#markStart').textContent==='标注元素');
  await page.click('#markStart');await page.getByText('与基准图对比',{exact:true}).click();
  await page.locator('#previewCompare').waitFor();
  await page.locator('#previewCompare input').fill('25');
  assert.match(await page.locator('#previewCompare img').last().getAttribute('style'),/25%/);
  await page.getByText('清除基准图').click();await page.click('#markCancel');
  await page.click('[aria-label="关闭标签页 2"]');
  assert.equal(await page.inputValue('#browserUrl'),'https://first.example/');
  await page.getByText('图形桌面',{exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#browserFrame').src==='https://desktop.example/');
  await page.setViewportSize({width:375,height:720});
  await page.locator('#browserPanel').screenshot({path:artifact('browser-tools.png')});
  console.log('Browser tabs, preview bridge, selector, debug, screenshot comparison and desktop passed');
},(path,req)=>{
  if(path==='/api/config')return {json:{home:'/home/dev',defaultCwd:'/workspace/demo',desktopUrl:'https://desktop.example/'}};
  if(new URL(req.url()).hostname.endsWith('.example'))return path==='/preview.js'?{body:script,contentType:'application/javascript'}:{body:sample,contentType:'text/html'};
});
