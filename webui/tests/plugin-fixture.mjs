export function memoryCatalog(mode='builtin',recall=true,revision='v1'){
  const off=mode==='off';
  return {apiVersion:1,action:'catalog',entries:[{
    id:'cage.memory',scope:'home',version:'1.0.0',generation:'worker',revision,
    phase:off?'off':'active',commands:off?[]:['remember'],
    views:mode==='builtin'&&recall?['center']:[],operations:[]
  }]};
}
