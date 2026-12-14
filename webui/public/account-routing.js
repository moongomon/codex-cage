// This object is set once during authentication. A tab never changes its RPC destination in place.
export const remoteHost=globalThis.__cageRemote||null;
export const accounts = globalThis.__cageAccounts || null;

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
