import {createAvatar} from '@dicebear/core';
import * as bottts from '@dicebear/bottts-neutral';
import {node,button} from '../../public/panel-kit.js';
import {uiValue} from '../../public/ui-values.js';
import {avatarSlots} from './identity.js';

// Deliberate differences in both silhouette and colour at small chat sizes.
const colors=['9982ee','64adeb','52c7a4','ffb65f','ef86a2','79c9d7','b8cb64','c38ceb',
  'ef856e','899cea','55bec1','dfb572','c48bab','82bddb','90c57e','e09966',
  'ae96db','66bba3','8e9ac9','eba9af','add261','e89ccf','79c4ee','e4bf69'];
const eyes=['roundFrame01','robocop','happy','frame2','hearts','round','eva','glow','sensor','frame1','bulging','shade01'];
const images=new Map();
export function face(slot){
  const id=avatarSlots.includes(slot)?slot:0;
  if(!images.has(id))images.set(id,createAvatar(bottts,{
    seed:'room-'+id,backgroundColor:[colors[id]],eyes:[eyes[id%eyes.length]],
    mouth:[id<eyes.length?'smile01':'grill01'],mouthProbability:100
  }).toDataUri());
  const img=node('img',null,'room-avatar');
  img.src=images.get(id);img.alt='';img.width=img.height=36;
  img.dataset.avatar=String(id);
  return img;
}
export function avatarPicker(member,members,onChange){
  const picker=node('details',null,'room-picker');
  const summary=node('summary'),grid=node('div',null,'room-faces');
  picker.name='room-avatar-choice';
  summary.append(face(member.avatar),node('span','Change avatar'));
  picker.append(summary,grid);
  picker.ontoggle=()=>{
    if(!picker.open)return;
    const used=new Set(Object.values(members).map(m=>m.avatar));
    grid.replaceChildren();
    for(const id of avatarSlots){
      const option=button('',()=>{
        if(Object.values(members).some(m=>m.avatar===id))return;
        member.avatar=id;
        summary.firstChild.replaceWith(face(id));
        picker.open=false;summary.focus();onChange();
      });
      option.disabled=used.has(id);
      option.setAttribute('aria-pressed',String(member.avatar===id));
      const label=node('span',null,'sr-only');
      label.append(node('span','Avatar'),' ',uiValue(id+1));
      option.append(face(id),label);
      grid.append(option);
    }
  };
  return picker;
}
