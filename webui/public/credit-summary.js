// Reset vouchers and ordinary credit balances are distinct. Never infer a count from capped details.
export function resetSummary(data){
  const count=data?.availableCount;
  if(!Number.isSafeInteger(count)||count<0)return null;
  const expirations=[];
  if(Array.isArray(data.credits)&&count){
    for(const row of data.credits){
      if(row?.status!=='available'||row.resetType!=='codexRateLimits')continue;
      if(Number.isSafeInteger(row.expiresAt)&&row.expiresAt>0&&row.expiresAt<8640000000000)
        expirations.push(row.expiresAt);
    }
  }
  return {count,earliestReportedExpiry:expirations.length?expirations.reduce((a,b)=>Math.min(a,b)):null};
}
