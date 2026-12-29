// Build a distribution with the entire plugin source tree absent. Never edit
// the working tree or reuse its bundle, account, database or running service.
import {cpSync,mkdirSync,mkdtempSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
const root=mkdtempSync(join(tmpdir(),'cage-empty-'));
const source=resolve(import.meta.dir,'..'),app=join(root,'webui');
try{
  mkdirSync(join(app,'tests'),{recursive:true});
  const copy=path=>cpSync(join(source,path),join(app,path),{recursive:true});
  for(const path of readdirSync(source)){
    if(/\.(ts|js)$/.test(path)&&!path.startsWith('bundled-'))copy(path);
  }
  for(const path of readdirSync(join(source,'public'))){
    if(!path.startsWith('bundled-')&&!path.endsWith('.bundle.js'))copy('public/'+path);
  }
  for(const name of ['native-workbench','panel-fixture','fixture-elicitation','fixture-outcomes','browser-runtime'])
    copy('tests/'+name+'.mjs');
  for(const name of ['storage_guidance.py','storage-guidance.md'])copy('../scripts/'+name);
  symlinkSync(join(source,'node_modules'),join(app,'node_modules'),'dir');
  for(const [file,name] of [['bundled-plugins','bundles'],['public/bundled-views','views']])
    writeFileSync(join(app,file+'.js'),'export const '+name+'=[];\n');
  const run=async(...args)=>{
    const child=Bun.spawn([process.execPath,...args],{cwd:app,stdout:'inherit',stderr:'inherit'});
    assert.equal(await child.exited,0,args.join(' '));
  };
  await run('build','public/app.js','--target=browser','--outfile=public/app.bundle.js');
  await run('build','server.ts','--target=bun','--outfile=dist/server.js');
  const {withPanel}=await import(join(app,'tests/panel-fixture.mjs'));
  await withPanel(method=>method==='host/cagePlugins'?{action:'catalog',apiVersion:1,entries:[]}:undefined,async(page,calls)=>{
    await page.selectOption('#languageSelect','en',{force:true});
    assert.equal(await page.locator('#memoryCenter,#memoryCenterButton').count(),0);
    await page.keyboard.press('Control+Shift+u');
    await page.locator('#generalPreferences').waitFor();
    assert.equal(await page.getByText('Local shared memory',{exact:true}).count(),0);
    await page.keyboard.press('Escape');
    const draft='/remember private example';
    await page.fill('#prompt',draft);
    await page.click('#sendButton');
    await page.getByText('Plugin unavailable. Your draft was kept.').waitFor();
    assert.equal(await page.inputValue('#prompt'),draft);
    assert(!calls.some(c=>['host/memory','turn/start','turn/steer'].includes(c.method)));
    assert(await page.isVisible('#taskCenterButton'));
  });
  await run('tests/native-workbench.mjs','--empty');
  await run('tests/native-workbench.mjs','--extract');
}finally{rmSync(root,{recursive:true,force:true})}
