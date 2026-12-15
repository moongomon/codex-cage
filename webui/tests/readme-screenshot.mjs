import {workbench} from './offline-workbench.mjs';
import {resolve} from 'node:path';
import {root} from './browser-runtime.mjs';
import assert from 'node:assert/strict';

const diff = `diff --git a/src/chart.ts b/src/chart.ts
--- a/src/chart.ts
+++ b/src/chart.ts
@@ -1,5 +1,8 @@
 export const chart = {
-  height: 320,
-  labels: 'all',
+  height: 240,
+  labels: 'auto',
+  mobile: {
+    maxTicks: 4,
+  },
   theme: 'system',
 };`;

for(const locale of ['zh-CN','en']){
  const zh=locale==='zh-CN';
  const names=zh?['优化移动端图表','添加日期筛选','导出每周报告']:['Refine mobile charts','Add a date filter','Export weekly reports'];
  const turns=[];
  function exchange(question,answer){
    const id=String(turns.length+1);
    turns.push({id,status:'completed',items:[
      {id:'q'+id,type:'userMessage',content:[{type:'text',text:question}]},
      {id:'a'+id,type:'agentMessage',text:answer}
    ]});
  }
  exchange(zh?'每周趋势图在手机上有点挤，帮我看看原因。':'Why does the weekly chart feel crowded on phones?',
    zh?'图表在 `src/chart.ts` 里固定为 320 像素高，而且会显示所有日期。窄屏上相邻的日期标签容易重叠。':'The chart in `src/chart.ts` has a fixed height of 320 pixels and shows every date. On narrow screens, adjacent labels overlap.');
  exchange(zh?'缩小图表高度，手机上最多显示四个日期，保留所有数据点。':'Make it shorter and show up to four dates on phones. Keep every data point.',
    zh?'已更新 `src/chart.ts`。\n\n- 图表高度从 **320** 调整为 **240** 像素。\n- 手机端最多显示 **4 个日期标签**，所有数据点仍然可见。\n\n在 375 像素宽的预览中，日期标签已不再重叠。':'Updated `src/chart.ts`.\n\n- Reduced the chart height from **320** to **240** pixels.\n- Limited mobile charts to **four date labels** while keeping every data point visible.\n\nThe labels no longer overlap in the 375 px preview.');
  const data=names.map((name,i)=>({cageOwner:'station0',cageShared:true,id:'demo'+i,name,cwd:'/workspace/atlas',status:{type:'idle'},turns:i?[]:turns,updatedAt:Math.floor(Date.now()/1000)-i*3600}));
  const thread=data[0];
  const profiles=['Atlas','Lumen'].map((name,i)=>({id:'station'+i,name:(zh?'演示账号 ':'Demo account ')+name,shared:true}));
  const usage=index=>({rateLimits:{
    primary:{windowDurationMins:300,usedPercent:[14,32][index]},
    secondary:{windowDurationMins:10080,usedPercent:[28,45][index]}
  }});
  function profileApi(profile,path,request){
    const index=profiles.indexOf(profile);
    if(path==='/api/account')return {type:'chatgpt',displayName:['Atlas','Lumen'][index],planType:'pro',initials:['A','L'][index]};
    if(path==='/api/profile/activity')return {connected:true,running:0};
    if(path==='/api/rpc'){
      const {method}=request.postDataJSON();
      if(method==='thread/list')return {result:{data}};
      if(method==='account/rateLimits/read')return {result:usage(index)};
    }
    return {};
  }
  await workbench({thread,locale,profiles,profileApi,viewport:{width:1440,height:850},
    models:[{id:'gpt-5.5',model:'gpt-5.5',isDefault:true}],
    handle:method=>method==='account/rateLimits/read'?usage(0):method==='cage/list'?{data}:method==='cage/read'?{thread}:undefined
  },async({page,notify})=>{
    await page.getByText(/375/).first().waitFor();
    notify('turn/diff/updated',{turnId:'2',threadId:thread.id,diff});
    await page.click('#toggleSidePanel');
    await page.click('[data-side-panel-action="review"]');
    await page.waitForSelector('.review-file');
    await page.evaluate(()=>document.fonts.ready);
    const sidebar=await page.locator(".sidebar").innerText();
    for(const label of [...names,...(zh?["任务中心","对话工具","已归档的会话"]:["Task center","Conversation tools","Archived sessions"])])assert.ok(sidebar.includes(label),sidebar);
    assert.equal(await page.locator('#threadTitle').innerText(),names[0]);
    assert.equal(await page.locator('#activeAccount').innerText(),profiles[0].name);
    await page.getByText('86%',{exact:true}).first().waitFor();
    await page.locator('#switchAccount').waitFor();
    await page.screenshot({path:resolve(root,'../docs/images',zh?'workspace.png':'workspace.en.png'),animations:'disabled'});
    await page.click('#switchAccount');
    const dialog=page.locator('.account-switcher[open]');
    await page.waitForFunction(()=>document.querySelector('.account-switcher').innerText.includes('55%'));
    assert.equal(await dialog.locator('section').count(),2);
    await dialog.getByRole('button',{name:zh?'切换':'Switch',exact:true}).waitFor();
    for(const profile of profiles)assert.ok((await dialog.innerText()).includes(profile.name));
    await dialog.screenshot({path:resolve(root,'../docs/images',zh?'accounts.png':'accounts.en.png'),animations:'disabled'});
  });
}
