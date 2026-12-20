// Store a palette index, never an external URL, image payload or account ID.
// Reserve explicit choices before assigning defaults to older records.
export const avatarCount=24;
export const avatarSlots=Array.from({length:avatarCount},(_,i)=>i);
export function assignAvatars(members){
  const rows=Object.values(members),used=new Set();
  for(const m of rows){
    if(m.avatar===undefined)continue;
    if(!avatarSlots.includes(m.avatar)||used.has(m.avatar))return false;
    used.add(m.avatar);
  }
  const free=avatarSlots.filter(n=>!used.has(n));
  for(const m of rows)if(m.avatar===undefined)m.avatar=free.shift();
  return true;
}
