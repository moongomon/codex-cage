export async function highestQuotaProfile(profiles,read){
  const ranked=await Promise.all(profiles.filter(profile=>profile.shared===true).map(async profile=>{
    try{
      const score=quotaScore(await read(profile));
      return {profile,score,available:score>0};
    }catch{return {profile,score:0,available:false}}
  }));
  return orderedAccounts(ranked,'available').find(row=>row.available)?.profile;
}

export function orderedAccounts(cards,mode){
  if(mode==='default')return cards;
  return [...cards].sort((a,b)=>
    (b.score??0)-(a.score??0)||Number(b.available)-Number(a.available));
}

export function quotaScore(usage){
  const limits=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
  function remaining(minutes){
    const used=[limits?.primary,limits?.secondary].find(w=>w?.windowDurationMins===minutes)?.usedPercent;
    return Number.isFinite(used)&&used>=0&&used<=100?100-used:0;
  }
  // Normalize subtraction noise so equal caps keep addition order.
  return Number(Math.min(remaining(300),remaining(10080)*100/15.65).toPrecision(14));
}

// Automatic continuation and room dispatch require an authenticated,
// healthy worker in addition to a positive quota reading.
export function continuationScore(data){
  return data?.signedIn===true&&!data.health?quotaScore(data.usage):0;
}
