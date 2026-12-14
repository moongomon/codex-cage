import {test,expect} from 'bun:test';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {QuotaHistory,observeQuota,estimateQuota} from '../quota-history.js';
import {cumulativeUsage} from '../public/account-switcher.js';

const now=Math.floor(Date.now()/1000),day=86400;
const weekly=(used,end=now+day)=>({usedPercent:used,windowDurationMins:10080,resetsAt:end});
const short=(used,end=now+9000)=>({usedPercent:used,windowDurationMins:300,resetsAt:end});
const limits=(primary,secondary)=>({limitId:'codex',planType:'plus',primary,secondary});
const usage=(id,used)=>({accountId:id,rateLimitsByLimitId:{codex:limits(short(80),weekly(used))}});
const empty=()=>({weeks:[],hours:[]});

test('same reset jitter and overlapping gauges count once even when reordered',()=>{
  const h=empty();
  for(const n of [78,30,81,81,25]){
    observeQuota(h,limits(short(n),weekly(n,now+day+n%3)),now-45+n%3);
  }
  expect(estimateQuota(h)).toMatchObject({weekly:81,short:81,weekCount:1,percent:81/100/4.348*100,extra:0});
});
test('distinct weeks accumulate beyond a month with no calendar reset or 100% cap',()=>{
  const h=empty();
  for(let i=0;i<6;i++)observeQuota(h,limits(weekly(100,now+day-i*7*day)),now-i*7*day);
  const e=estimateQuota(h);
  expect(e.percent).toBeCloseTo(138.0,1);
  expect(cumulativeUsage(e).label).toContain('138.0% · 折合 27.60 美元');
});
test('five-hour fallback is replaced by weekly coverage without double counting',()=>{
  const h=empty();
  observeQuota(h,limits(short(100,now-9*day+5)),now-9*day);
  const e=estimateQuota(h);
  expect(e.extra).toBeCloseTo(15.65);
  expect(cumulativeUsage(e).detail).toContain('累计周额度 无记录');
  expect(cumulativeUsage(e).label).toContain('3.6% · 折合 0.72 美元');
  observeQuota(h,limits(short(10),weekly(20)),now-100);
  observeQuota(h,limits(weekly(30),short(60)),now);
  expect(estimateQuota(h).extra).toBeCloseTo(15.65);
  expect(estimateQuota(h).weekly).toBe(30);
  observeQuota(h,limits(weekly(70,now-8*day)),now-9*day);
  expect(estimateQuota(h)).toMatchObject({weekly:100,extra:0});
  expect(cumulativeUsage(estimateQuota(h)).label).toContain('23.0% · 折合 4.60 美元');
});
test('one Plus equivalent uses the unrounded percentage for dollars',()=>{
  const h=empty();
  for(let i=0;i<5;i++)observeQuota(h,limits(weekly(i===4?34.8:100,now+day-i*7*day)),now-i*7*day);
  expect(cumulativeUsage(estimateQuota(h)).label).toContain('100.0% · 折合 20.00 美元');
  const partial=empty();
  observeQuota(partial,limits(weekly(4)),now);
  expect(cumulativeUsage(estimateQuota(partial)).label).toContain('0.9% · 折合 0.18 美元');
  observeQuota(partial,limits(weekly(55)),now);
  expect(cumulativeUsage(estimateQuota(partial)).label).toContain('12.6% · 折合 2.53 美元');
});
test('invalid and expired windows cannot create a misleading zero',()=>{
  const h=empty();
  for(const w of [weekly(-1),weekly(101),weekly(null),weekly(2,now-1),weekly(10,now+9*day)])
    observeQuota(h,limits(w),now);
  expect(estimateQuota(h)).toBeNull();
  expect(cumulativeUsage(null)).toBeNull();
});
test('live and archived rollouts, copied records and concurrent requests stay scoped across restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'quota-'));
  const file=(owner,used,plan='plus')=>[
    JSON.stringify({type:'session_meta',payload:{creator_account_id:owner}}),
    JSON.stringify({type:'event_msg',timestamp:new Date((now-7*day)*1000).toISOString(),
      payload:{type:'token_count',rate_limits:{limit_id:'codex',plan_type:plan,
        primary:{window_minutes:10080,used_percent:used,resets_at:now-6*day}}}}),
    '{"incomplete":'
  ].join('\n');
  try{
    const sessions=join(root,'sessions','2026','01','03'),archive=join(root,'archived_sessions');
    mkdirSync(sessions,{recursive:true});mkdirSync(archive);
    writeFileSync(join(sessions,'copy.jsonl'),file('account-A',45));
    writeFileSync(join(archive,'original.jsonl'),file('account-A',52));
    writeFileSync(join(archive,'private.jsonl'),file('account-B',85));
    writeFileSync(join(archive,'unattributed.jsonl'),file(null,90));
    writeFileSync(join(archive,'different-plan.jsonl'),file('account-A',100,'pro'));
    const history=new QuotaHistory(root);
    const [a,b]=await Promise.all([history.summary(usage('account-A',30)),history.summary(usage('account-A',30))]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({weekly:82,weekCount:2,partial:false});
    expect((await history.summary(usage('account-B',8))).weekly).toBe(93);
    expect(await history.summary(usage(null,60))).toBeNull();
    const pro=usage('account-A',60);
    pro.rateLimitsByLimitId.codex.planType='pro';
    expect(await history.summary(pro)).toBeNull();
    rmSync(archive,{recursive:true});
    expect((await new QuotaHistory(root).summary(usage('account-A',35))).weekly).toBe(87);
    for(const name of readdirSync(join(root,'codex-cage'))){
      expect(readFileSync(join(root,'codex-cage',name),'utf8')).not.toContain('account-');
    }
  }finally{rmSync(root,{recursive:true,force:true})}
});
