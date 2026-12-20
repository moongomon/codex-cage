export const manifest={
  apiVersion:1,schemaVersion:1,settingsVersion:1,id:'cage.rooms',scope:'account',version:'1.0.0',
  permissions:['storage.account','jobs.run','rooms.execute'],
  contributes:{views:[{id:'rooms',surfaces:['sidebar','quickActions']}],commands:[]}
};
export const modes=['auto','approval','discussion'];
export const actions=['create','configure','message','start','pause','stop','retry','revise','accept','archive','restore','remove','extend'];
