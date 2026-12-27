// Commands own their own submission. A draft always means the user's input,
// even when the previous turn can be continued in this tab.
export function composerAction(active,draft,ready,command){
  if(command)return {id:command.id,label:command.label,icon:'check'};
  if(active)return draft?{id:'steer',label:'Steer',icon:'arrowUp'}:
    {id:'pause',label:'Pause task',icon:'pause'};
  if(!draft&&ready)return {id:'continue',label:'Continue paused task',icon:'play'};
  return {id:'send',label:'Send message',icon:'arrowUp'};
}

export function pauseAfterTurn(saved,turn,latest=false){
  if(!saved||!turn?.id)return saved;
  if(saved!==turn.id&&saved!=='ready:'+turn.id){
    // A stray completion can be old. Only a current snapshot proves that
    // a newer turn finished while this tab missed its start.
    if(turn.status==='inProgress'||(latest&&saved.startsWith('ready:')))return null;
    return saved;
  }
  if(turn.status==='interrupted')return 'ready:'+turn.id;
  return ['completed','failed'].includes(turn.status)?null:saved;
}

// A pointer press or Space key can span a change of thread, turn or draft.
// Let the browser submit the form only if it still means the same thing.
export function guardComposerButton(button,prompt,context){
  let pointer,space,clicked=false;
  prompt.addEventListener('input',()=>{clicked=false});
  button.addEventListener('pointerdown',()=>{pointer=context()});
  button.addEventListener('pointercancel',()=>{pointer=undefined});
  button.addEventListener('keydown',event=>{
    if(event.repeat&&event.key==='Enter')event.preventDefault();
    if(!event.repeat&&event.key===' ')space=context();
  });
  button.addEventListener('blur',()=>{space=undefined});
  button.addEventListener('click',event=>{
    const pressed=event.detail?pointer:space;
    pointer=space=undefined;
    // The second click of a double-click must not invoke the next action.
    // Mobile taps may still count as consecutive after typing a new draft.
    if((event.detail>1&&clicked)||(pressed!==undefined&&pressed!==context()))event.preventDefault();
    clicked=event.detail>0;
  });
}
