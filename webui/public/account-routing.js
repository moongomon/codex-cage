// This object is set once during authentication. A tab never changes its RPC destination in place.
export const remoteHost=globalThis.__cageRemote||null;
export const accounts = globalThis.__cageAccounts || null;

export function otherThreadWriter(thread,directory=accounts){
  const id=thread.cageLastWriter||thread.cageOwner;
  if(!directory||!id||id===directory.current.id)return null;
  return directory.profiles.find(profile=>profile.id===id)??null;
}

export function threadWriter(thread,directory=accounts){
  if(!directory)return null;
  const id=thread.cageLastWriter||thread.cageOwner||directory.current.id;
  const profile=id===directory.current.id?directory.current:directory.profiles.find(p=>p.id===id);
  return profile?.name||id;
}

export function accountPath(path, id = accounts?.current.id) {
  if(remoteHost)return '/_remote/'+remoteHost.id+path;
  if (!id) return path;
  return '/_profiles/' + id + path;
}

export function preferenceKey(key, id = accounts?.current.id) {
  if(remoteHost)return 'cage:remote:'+remoteHost.id+':'+key;
  if (!id || key === 'codex-webui-model' || key.startsWith('codex-webui-effort:')
      || key === 'codex-webui-review-preferences') return key;
  return 'cage:' + id + ':' + key;
}

export function browserAddress(url, port, hostname=location.hostname) {
  if (Number.isInteger(port) && /^(?:localhost|[0-9.]+|\[[0-9a-f:]+\])$/i.test(hostname)) {
    return 'https://'+hostname+':'+port+'/';
  }
  return url;
}

export function sharedDirectory(cwd) {
  return typeof cwd==='string' && !cwd.split('/').some(part=>part==='.' || part==='..') &&
    ['/workspace','/home/dev'].some(root=>cwd===root || cwd.startsWith(root+'/'));
}

// Keep the viewing account separate from the worker that owns a shared thread.
// The latter may not appear on the first page of a fresh browser's sidebar.
export function threadAddress(href,thread,account=accounts?.current){
  const url=new URL(href);
  const id=thread?.cageRoot||thread?.id;
  if(id)url.searchParams.set('thread',id);
  else url.searchParams.delete('thread');
  if(id&&account?.shared&&thread.cageOwner&&thread.cageOwner!==account.id)
    url.searchParams.set('threadOwner',thread.cageOwner);
  else url.searchParams.delete('threadOwner');
  return url;
}
