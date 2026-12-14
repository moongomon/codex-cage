import assert from 'node:assert/strict';
import {withPanel} from './panel-fixture.mjs';

let response;
await withPanel(()=>undefined,async page=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  const dialog=page.locator('#folderDialog');
  const list=dialog.locator('#folderList');
  const geometry=async()=>Promise.all([dialog,dialog.locator('.dialog-header'),dialog.locator('.folder-actions')].map(el=>el.boundingBox()));
  for(const [width,height] of [[1360,820],[320,580],[670,310]]){
    await page.setViewportSize({width,height});
    for(const count of [80,0,-1]){
      response=Promise.withResolvers();
      await page.locator('#projectButton').evaluate(el=>el.click());
      const skeleton=list.locator('.skeleton');
      await skeleton.waitFor();
      assert.equal(await skeleton.evaluate(el=>getComputedStyle(el).animationName),'none');
      assert.ok(await skeleton.getAttribute('role')==='status' && await skeleton.textContent());
      const before=await geometry();
      const folders=Array.from({length:Math.max(0,count)},(_,n)=>({path:'/workspace/'+n,name:'很长的文件夹名'.repeat(20)+n}));
      response.resolve(count<0?{status:503,json:{error:'未连接'}}:{json:{path:'/workspace',folders}});
      await skeleton.waitFor({state:'detached'});
      assert.deepEqual(await geometry(),before,'dialog and controls moved at '+width+'px / '+count);
      assert.equal(await list.locator('.folder-entry').count(),folders.length);
      if(count>0){
        assert.ok(await list.evaluate(el=>el.scrollHeight>el.clientHeight));
        await list.evaluate(el=>el.scrollTop=el.scrollHeight);
        assert.deepEqual(await geometry(),before);
      }
      if(count<0)await list.getByRole('alert').waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
    }
    for(const id of ['fullAccessDialog','goalDialog','previewCompare','previewDebug','textEditor','filePreview','imageViewer','settingsDialog','taskCenter']){
      const box=page.locator('#'+id);
      const fits=await box.evaluate(el=>{
        el.showModal();
        const r=el.getBoundingClientRect();
        const fits=r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1;
        el.close();
        return fits;
      });
      assert.ok(fits,id+' at '+width+'px');
    }
  }
},path=>path==='/api/folders'?response.promise:undefined);
console.log('PASS stable dialog bounds, scroll, empty/error results and reduced motion');
