import {test,expect} from 'bun:test';
import {accountAvailable,orderedAccounts,quotaScore,highestQuotaProfile} from '../public/account-switcher.js';
import {fc,generated,rules,fault} from './resilience/support.js';
import {traverse} from './state-graph.js';

test('availability requires both windows or a reset voucher, independent of window order',()=>{
  const values=[undefined,null,-1,0,99.99,100,101,NaN,Infinity,'0'];
  for(const a of values)for(const b of values)for(const count of [undefined,-1,0,1,2,0.5,'1']){
    const primary={windowDurationMins:300,usedPercent:a};
    const secondary={windowDurationMins:10080,usedPercent:b};
    const data={rateLimitResetCredits:{availableCount:count}};
    const expected=[1,2].includes(count)||[0,99.99].includes(a)&&[0,99.99].includes(b);
    expect(accountAvailable({...data,rateLimits:{primary,secondary}})).toBe(expected);
    expect(accountAvailable({...data,rateLimitsByLimitId:{codex:{primary:secondary,secondary:primary}}})).toBe(expected);
  }
});

test('missing or conflicting quota reports do not inherit stale availability',()=>{
  const primary={windowDurationMins:300,usedPercent:0};
  const rateLimits={primary,secondary:{windowDurationMins:10080,usedPercent:0}};
  expect(accountAvailable({rateLimits})).toBe(true);
  for(const data of [null,{}, {rateLimits:{primary,secondary:primary,credits:{unlimited:true}}},
    {rateLimits,rateLimitsByLimitId:{codex:{primary}}}]){
    expect(accountAvailable(data)).toBe(false);
  }
  expect(accountAvailable({rateLimitResetCredits:{availableCount:1}})).toBe(true);
});

test('quota priority preserves addition order for every availability pattern and mode change',()=>{
  for(let size=0;size<=7;size++)for(let mask=0;mask<2**size;mask++){
    const cards=Array.from({length:size},(_,id)=>({id,available:Boolean(mask & (1<<id))}));
    const original=cards.slice();
    const grouped=[...cards.filter(c=>c.available),...cards.filter(c=>!c.available)];
    for(const mode of [undefined,'available','default','invalid','default']){
      expect(orderedAccounts(cards,mode)).toEqual(mode==='default'?original:grouped);
      expect(cards).toEqual(original);
    }
  }
});

function usageFor(hours,week,reverse=false){
  const short={windowDurationMins:300,usedPercent:100-hours};
  const long={windowDurationMins:10080,usedPercent:100-week};
  return reverse
    ?{rateLimitsByLimitId:{codex:{primary:long,secondary:short}}}
    :{rateLimits:{primary:short,secondary:long}};
}

function entry(id,usage){
  return {id,available:accountAvailable(usage),score:quotaScore(usage)};
}

rules('weekly quota caps five-hour priority only below 15.65% and only when tighter',()=>{
  expect(quotaScore(usageFor(100-99.99999999999999,100))).toBeGreaterThan(0);
  for(const reverse of [false,true]){
    for(const [hours,week,score] of [
      [100,100,100],[100,15.65,100],[100,15.64,100*1564/1565],
      [90,7.825,50],[50,7.825,50],[30,7.825,30],[0,90,0],[90,0,0]
    ])expect(quotaScore(usageFor(hours,week,reverse))).toBeCloseTo(score,10);
    const cards=[[95,7.825],[50,100],[100,15.65],[100,80],[51,20],[49,10]]
      .map(([h,w],id)=>entry(id,usageFor(h,w,reverse)));
    for(const input of [cards,cards.toReversed()]){
      const ids=orderedAccounts(input,'available').map(c=>c.id);
      expect(ids).toEqual(input===cards?[2,3,4,0,1,5]:[3,2,4,1,0,5]);
    }
  }
});

generated('quota priority matches exact integer comparisons and preserves order added',
  fc.array(fc.tuple(fc.integer({min:0,max:10000}),fc.integer({min:0,max:10000})),{minLength:2,maxLength:20}),
  quotas=>{
    // Both quotas are in basis points. Compare numerators over a common denominator.
    const weights=quotas.map(([h,w])=>Math.min(h*1565,w*10000));
    const cards=quotas.map(([h,w],id)=>entry(id,usageFor(h/100,w/100,id%2)));
    const original=structuredClone(cards);
    const expected=original.toSorted((a,b)=>weights[b.id]-weights[a.id]);
    expect(orderedAccounts(cards,'available')).toEqual(expected);
    expect(orderedAccounts(cards,'default')).toEqual(original);
    expect(cards).toEqual(original);
  });

fault('missing, malformed and repeated quota snapshots clear stale scores and recover independently',()=>{
  const healthy=usageFor(90,100);
  const credit={rateLimitResetCredits:{availableCount:1}};
  const others=[entry('missing',null),entry('credit',credit),entry('middle',usageFor(60,90))];
  const before=structuredClone(others);
  for(const usage of [healthy,null,{},usageFor(NaN,50),usageFor(101,80),usageFor(80,-1),
    {rateLimits:{primary:healthy.rateLimits.primary}},healthy,healthy]){
    const current=entry('current',usage);
    expect(current.score).toBe(usage===healthy?90:0);
    expect(orderedAccounts([...others,current],'available').map(c=>c.id)).toEqual(usage===healthy
      ?['current','middle','credit','missing']:['middle','credit','missing','current']);
    expect(others).toEqual(before);
  }
});

rules('open with most quota excludes private accounts and zero scores, even with credits',async()=>{
  const profiles=[{shared:false},{shared:true},{shared:true}];
  for(const a of [0,50,100])for(const b of [0,50,100]){
    const seen=[];
    const chosen=await highestQuotaProfile(profiles,p=>{
      seen.push(p);
      return {...usageFor(p===profiles[1]?a:b,80),rateLimitResetCredits:{availableCount:1}};
    });
    expect(seen).toEqual(profiles.slice(1));
    expect(chosen).toBe(a||b?profiles[a>=b?1:2]:undefined);
  }
});

generated('highest quota opens the first eligible maximum',fc.array(fc.integer({min:0,max:100})),async values=>{
  const profiles=values.map(value=>({shared:true,value}));
  const max=Math.max(0,...values);
  expect(await highestQuotaProfile(profiles,p=>usageFor(p.value,50))).toBe(
    max?profiles[values.indexOf(max)]:undefined);
});

fault('out-of-order responses, disconnected profiles and recovery choose fresh scores',async()=>{
  const profiles=[{id:0,shared:true},{id:1,shared:true}];
  const delayed=Promise.withResolvers();
  const choice=highestQuotaProfile(profiles,p=>p.id?usageFor(80,50):delayed.promise);
  delayed.resolve(usageFor(80,50));
  expect(await choice).toBe(profiles[0]);
  expect(await highestQuotaProfile(profiles,p=>p.id?usageFor(80,50):Promise.reject(Error('offline')))).toBe(profiles[1]);
  expect(await highestQuotaProfile(profiles,()=>null)).toBeUndefined();
  expect(await highestQuotaProfile(profiles,p=>usageFor(p.id?90:100,p.id?50:5))).toBe(profiles[1]);
});

test('graph: highest quota refreshes after disconnect, weekly cap, tie and recovery',async()=>{
  const profiles=[{id:'a',shared:true},{id:'b',shared:true}];
  const snapshots={
    offline:[null,null,undefined],
    recovered:[[90,100],[60,100],'a'],
    limited:[[90,7.825],[60,100],'b'],
    tie:[[50,100],[50,100],'a'],
    exhausted:[[0,100],[100,0],undefined],
    partial:[null,[60,100],'b']
  };
  const states=Object.keys(snapshots);
  await traverse('offline',states,[...states,'refresh'],async(trace,step)=>{
    let state='offline';
    for(const action of trace){
      const next=action==='refresh'?state:action;
      const [a,b,expected]=snapshots[next];
      const seen=[];
      const chosen=await highestQuotaProfile(profiles,p=>{
        seen.push(p.id);
        const quota=p.id==='a'?a:b;
        if(!quota)throw Error('disconnected');
        return usageFor(...quota);
      });
      expect(seen).toEqual(['a','b']);
      expect(chosen?.id).toBe(expected);
      step({from:state,action,to:next});
      state=next;
    }
  },{pairs:true});
});
