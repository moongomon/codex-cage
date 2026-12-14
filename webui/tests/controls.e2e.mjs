import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';

await withPanel(()=>undefined,async page=>{
  assert.equal(await page.locator('[data-icon]:not(:has(> svg))').count(),0);
  await page.locator('.thread-options svg').first().waitFor({state:'attached'});
  for(const group of ['.top-actions','.composer-right','.folder-path-row','.side-panel-tools','.browser-nav',
    '.change-summary','#textEditor .tool-row','#taskCenter header','.image-viewer-toolbar']){
    const actions=page.locator(group+' :is(button,a)');
    assert.ok(await actions.count(),group);
    assert.deepEqual(await actions.evaluateAll(items=>items.filter(el=>el.textContent.trim()||
      !el.querySelector('svg')||!(el.title||el.getAttribute('aria-label'))).map(el=>el.id)),[],group);
  }
  for(const group of ['#goalDialog footer','.folder-actions','.mark-tools','.permission-confirm-actions']){
    assert.equal(await page.locator(group+' button svg').count(),0,group);
  }
  assert.equal(await page.locator('#enqueue').isVisible(),false);
  const dialog=page.locator('#goalDialog');
  for(const motion of ['no-preference','reduce']){
    await page.emulateMedia({reducedMotion:motion});
    const transitions=await dialog.evaluate(async el=>{
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      const fading=()=>el.getAnimations().some(a=>a.transitionProperty==='opacity');
      el.showModal();
      await frame();
      const enter=fading();
      await Promise.allSettled(el.getAnimations().map(a=>a.finished));
      el.close();
      await frame();
      const exit=fading();
      await Promise.allSettled(el.getAnimations().map(a=>a.finished));
      return [enter,exit];
    });
    assert.deepEqual(transitions,motion==='reduce'?[false,false]:[true,true]);
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  for(const [width,colorScheme] of [[1440,'light'],[390,'dark'],[320,'light']]){
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({colorScheme});
    const style=selector=>page.locator(selector).first().evaluate(el=>{
      const c=getComputedStyle(el);
      return [c.borderRadius,c.backgroundColor,c.color,c.borderColor];
    });
    assert.deepEqual(await style('#goalDialog input'),await style('.task-filters select'));
    assert.deepEqual(await style('#markStart'),await style('#goalDialog button[type=submit]'));
    const surface=selector=>page.locator(selector).evaluate(el=>{
      const c=getComputedStyle(el);
      return [c.borderRadius,c.backgroundColor,c.boxShadow,getComputedStyle(el,'::backdrop').backgroundColor];
    });
    const reference=await surface('#goalDialog');
    for(const id of ['goalDialog','taskCenter','textEditor','previewDebug','previewCompare','folderDialog']){
      const dialog=page.locator('#'+id);
      await dialog.evaluate(async el=>{
        // Reproduce the editor's loading state without opening a real file.
        if(el.id==='textEditor'){
          el.querySelector('textarea').disabled=true;
          el.querySelector('strong').textContent='/workspace/'+ 'long-folder/'.repeat(5)+'README.md';
        }
        el.showModal();
        await Promise.allSettled(el.getAnimations().map(animation=>animation.finished));
      });
      assert.deepEqual(await surface('#'+id),reference,id+' surface');
      const close=dialog.locator('.dialog-header .icon-button').last();
      const label=await close.getAttribute('aria-label');
      assert.ok(label&&label===await close.getAttribute('title'),id+' close label');
      await close.locator('svg').waitFor();
      const box=await close.boundingBox();
      assert.equal(box.width,width<=640?36:28,id+' close width');
      assert.equal(box.height,box.width,id+' close height');
      const header=await dialog.locator('.dialog-header').boundingBox();
      assert.ok(Math.abs(header.y+header.height/2-box.y-box.height/2)<1,id+' vertical alignment');
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),id+' overflow');
      await page.keyboard.press('Tab');
      await close.focus();
      assert.ok(await close.evaluate(el=>getComputedStyle(el).outlineStyle!=='none'));
      if(process.env.CAGE_STYLE_CAPTURE)await dialog.screenshot({path:'/tmp/'+id+width+'.png'});
      await close.click();
      await dialog.waitFor({state:'hidden'});
    }
  }
});
console.log('PASS control icons, focus, theme consistency and dialog layout');
