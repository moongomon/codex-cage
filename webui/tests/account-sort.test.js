import {test,expect} from 'bun:test';
import {accountAvailable,orderedAccounts} from '../public/account-switcher.js';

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
