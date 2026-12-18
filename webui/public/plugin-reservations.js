// A removed provider may still appear in old histories, drafts or Codex configs.
// These tombstones cannot execute plugin code or grant access to any service.
export const reservations=[{
  server:'cage_memory',context:'localMemory',command:'remember',
  privateTools:['memory_search','memory_list','memory_add','memory_update','memory_delete']
}];
export const managedServers=['cage_station',...reservations.map(r=>r.server)];
