// Older rooms have no executionAccess field. A malformed stored setting
// must never grant permissions. Task file rules remain separate.
export const accessLabels={full:'Full access',sandbox:'Restricted sandbox'};
export function executionAccess(value){
  return value===undefined||value==='full'?'full':'sandbox';
}
export function sandboxArgs(value,taskAccess){
  if(executionAccess(value)==='full')return ['--sandbox','danger-full-access','-c','approval_policy="never"'];
  const write=taskAccess==='write'||taskAccess==='append';
  return ['--sandbox',write?'workspace-write':'read-only','-c','sandbox_workspace_write.network_access=false'];
}
