// This object is set once during authentication. A tab never changes its RPC destination in place.
export const accounts = globalThis.__cageAccounts || null;

export function accountPath(path, id = accounts?.current.id) {
  if (!id) return path;
  return '/_profiles/' + id + path;
}

export function preferenceKey(key, id = accounts?.current.id) {
  if (!id || key === 'codex-webui-model' || key.startsWith('codex-webui-effort:')
      || key === 'codex-webui-review-preferences') return key;
  return 'cage:' + id + ':' + key;
}

export function sessionDraft(storage, id) {
  const key = 'cage:handoff:' + id;
  const raw = storage.getItem(key);
  if (!raw) return null;
  storage.removeItem(key);
  try {
    const draft = JSON.parse(raw);
    if (draft.to === id && draft.expires > Date.now() && typeof draft.text === 'string') return draft;
  } catch {}
  return null;
}

export function browserAddress(url, port, hostname=location.hostname) {
  if (Number.isInteger(port) && /^(?:localhost|[0-9.]+|\[[0-9a-f:]+\])$/i.test(hostname)) {
    return 'https://'+hostname+':'+port+'/';
  }
  return url;
}
