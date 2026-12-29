export const labels={
  find:'Conversation tools',voice:'Voice input',prefs:'Settings',tasks:'Task center',
  new:'New chat',bottom:'Toggle bottom panel',sidePanel:'Toggle side panel',resume:'Search chats',
  model:'Select model',permissions:'Choose permissions',focus:'Focus composer',goal:'Conversation goal',
  copy:'Copy latest reply',export:'Export conversation',groups:'Manage groups',timeline:'Conversation timeline'
};
export const defaults={find:'F',voice:'V',prefs:'U',tasks:'T',new:'Mod+K',bottom:'Mod+J'};
export const modifiers=['Mod+Shift','Mod','Mod+Alt','Mod+Alt+Shift','Alt+Shift'];

export function shortcut(value){
  if(typeof value!=='string'||!value)return;
  const parts=value.split('+'),key=parts.pop(),mod=parts.length?parts.join('+'):'Mod+Shift';
  if(!modifiers.includes(mod)||!(/^[A-Z0-9]$/).test(key))return;
  // Preserve native text editing, clipboard and undo.
  if(mod==='Mod'&&'ACVXYZ'.includes(key)||mod==='Mod+Shift'&&'Z'.includes(key))return;
  return {key,mod};
}
export function normalizeKeys(saved){
  const keys={},used=new Set();
  for(const id of Object.keys(labels)){
    const value=saved?.[id]??defaults[id]??'';
    if(value===''){keys[id]='';continue}
    const chord=shortcut(value);
    if(!chord||used.has(chord.mod+chord.key))throw Error('Invalid or duplicate shortcut. Clear a key to unbind.');
    used.add(chord.mod+chord.key);
    keys[id]=chord.mod+'+'+chord.key;
  }
  return keys;
}
export function matchShortcut(event,bindings){
  if(event.defaultPrevented||event.isComposing||event.repeat||event.keyCode===229||event.getModifierState?.('AltGraph'))return;
  const mod=[event.metaKey||event.ctrlKey?'Mod':'',event.altKey?'Alt':'',event.shiftKey?'Shift':''].filter(Boolean).join('+');
  if(!modifiers.includes(mod))return;
  return Object.keys(bindings).find(id=>{
    const combo=shortcut(bindings[id]);
    return combo?.mod===mod&&event.code===(/^[0-9]$/.test(combo.key)?'Digit':'Key')+combo.key;
  });
}
