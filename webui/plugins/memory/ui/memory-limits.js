// Shared by the threshold editor, the host and the background recall worker.
export const maxRecall=32;
export const defaultRecallLimits=Object.freeze({total:8,priority:8,conditional:8,onDemand:8});
export const recallKeys=Object.freeze(Object.keys(defaultRecallLimits));

export function validRecallLimits(limits){
  return limits!==null&&typeof limits==='object'&&!Array.isArray(limits)&&
    Object.keys(limits).length===recallKeys.length&&recallKeys.every(key=>
      Object.hasOwn(limits,key)&&Number.isInteger(limits[key])&&limits[key]>=0&&limits[key]<=maxRecall);
}
