import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,symlinkSync,unlinkSync} from 'node:fs';
import {StationAccount,readBulletins,projectUsage,subscriptionEnd} from '../station-account.js';
import {usageText} from '../public/account-switcher.js';

test('project only reported counters, no account or voucher identifiers',()=>{
  const data={accountId:'secret',rateLimits:{primary:{windowDurationMins:300,usedPercent:100},secondary:{windowDurationMins:10080,usedPercent:0},
    credits:{hasCredits:false,unlimited:false,balance:'0',id:'secret'}},
    rateLimitResetCredits:{availableCount:4,credits:[{status:'available',id:'secret',resetType:'codexRateLimits',expiresAt:2000}]},
    cageUsageEstimate:{since:1,usd:0,percent:0,more:'secret',partial:true}};
  const view=projectUsage(data,1000);
  expect(JSON.stringify(view)).not.toContain('secret');
  expect(view.windows.map(w=>w.remainingPercent)).toEqual([0,100]);
  expect(view.estimate.partial).toBe(true);
  expect(view.resets).toEqual({count:4,earliestReportedExpiry:2000});
  for(const label of ['信用余额 0','每周剩余 100%','5 小时剩余 0%','可用重置次数 4','已知最早到期'])expect(usageText(data)).toContain(label);
  expect(projectUsage({rateLimits:{}},1)).toBeNull();
});
test('announcement file is local, limited and expires at the deadline',()=>{
  const home=mkdtempSync('/tmp/station-');
  try{
    mkdirSync(home+'/codex-cage');
    const file=home+'/codex-cage/announcements.json';
    expect(readBulletins(home).items).toEqual([]);
    writeFileSync(file,JSON.stringify([{text:'<b>local</b>',expiresAt:'2030-01-01T00:00:00Z',id:'secret'},null,{text:'no date'}]));
    const end=Date.parse('2030-01-01T00:00:00Z');
    expect(readBulletins(home,end-1).items).toEqual([{text:'<b>local</b>',expiresAt:end}]);
    expect(readBulletins(home,end).items).toEqual([]);
    writeFileSync(file,'x'.repeat(33000));
    expect(readBulletins(home).unavailable).toBe(true);
    unlinkSync(file);symlinkSync('/dev/null',file);
    expect(readBulletins(home).unavailable).toBe(true);
  }finally{rmSync(home,{recursive:true,force:true})}
});
test('login cancellation binds to the workstation and the outstanding attempt',async()=>{
  const a=new StationAccount(),b=new StationAccount(),calls=[];
  const request=async(method,p)=>{
    calls.push([method,p]);
    return {'account/read':{},'account/login/start':{type:'chatgpt',loginId:'internal',authUrl:'https://example.org'},'account/login/cancel':{status:'canceled'}}[method];
  };
  const login=await a.start(request);
  expect(JSON.stringify(login)).not.toContain('internal');
  expect(await a.start(request)).toEqual(login);
  expect((await b.cancel(request,login.token)).status).toBe('notFound');
  expect((await a.cancel(request,login.token)).status).toBe('canceled');
  expect(calls.at(-1)).toEqual(['account/login/cancel',{loginId:'internal'}]);
  const later=await a.start(request);
  expect((await a.cancel(request,login.token)).status).toBe('notFound');
  expect(later.token).not.toBe(login.token);
  const attempted=[];
  await expect(b.start(async method=>{attempted.push(method);return {account:{}}})).rejects.toThrow(/工作站已登录/);
  expect(b.login).toBeFalsy();
  expect(b.busy).toBe(false);
  await expect(b.start(async()=>{b.reset();return {}})).rejects.toThrow(/身份已变化/);
  expect(b.login).toBeNull();
  expect((await b.start(request)).url).toBe('https://example.org');
  expect(attempted).toEqual(['account/read']);
});

test('background refresh retains dated estimates only for the same known Plus identity',async()=>{
  const station=new StationAccount();
  const history={summary:async()=>({percent:10,usd:2,since:1})};
  const read=accountId=>async()=>({accountId,rateLimits:{planType:'plus',primary:{windowDurationMins:300,usedPercent:1}}});
  for(const id of ['first','second',null]){
    await station.capture(read('first'),history);
    const stamp=station.usage().estimate.observedAt;
    await station.capture(read(id));
    if(id==='first')expect(station.usage().estimate.observedAt).toBe(stamp);
    else expect(station.usage().estimate).toBeNull();
  }
});

test('subscription snapshots survive partial rewrites without mixing accounts or using login expiry',()=>{
  const home=mkdtempSync('/tmp/subscription-'),file=home+'/auth.json';
  const identity={type:'chatgpt',email:'sample@example.org',planType:'plus'};
  const read=()=>subscriptionEnd(home,identity);
  function write(end,id='a'){
    const payload={email:identity.email,exp:1,'https://api.openai.com/auth':{
      chatgpt_account_id:id,chatgpt_plan_type:'plus',chatgpt_subscription_active_until:end}};
    const id_token='header.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.signature';
    writeFileSync(file,JSON.stringify({tokens:{account_id:'a',id_token}}));
  }
  try{
    expect(read()).toBeNull();
    for(let i=0;i<64;i++){
      const instant=new Date(Date.UTC(2024,i,29,i,30)).toISOString();
      write(instant);
      expect(read()).toBe(instant);
    }
    const end='2028-02-29T01:20:00+08:00';
    write(end);
    expect(read()).toBe('2028-02-28T17:20:00.000Z');
    expect(subscriptionEnd(home+'/other',identity,file)).toBe(read());
    for(const type of ['chatgpt','apiKey','unknown'])for(const planType of ['plus','free','pro'])
      for(const email of [identity.email,'other@example.org',null])
        expect(Boolean(subscriptionEnd(home,{type,planType,email}))).toBe(type==='chatgpt'&&planType==='plus'&&email===identity.email);
    write(end,'b');
    expect(read()).toBeNull();
    for(const value of [null,42,'2027-02-29T00:00:00Z','2027-01-01','2027-01-01T12:00:00']){
      write(value);
      expect(read()).toBeNull();
    }
    for(const broken of ['{','x'.repeat(65537),'{}']){
      writeFileSync(file,broken);
      expect(read()).toBeNull();
      write(end);
      expect(read()).not.toBeNull();
    }
    unlinkSync(file);symlinkSync('/dev/null',file);
    expect(read()).toBeNull();
  }finally{rmSync(home,{recursive:true,force:true})}
});
