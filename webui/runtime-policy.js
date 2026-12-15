// Shared memory is served by cage_memory. Keep the CLI's separate memory
// engine and telemetry disabled even if a profile opts into them.
export const localOnlyFlags=[
  'features.memories=false',
  'features.external_agent_memory_import=false',
  'analytics.enabled=false',
  'feedback.enabled=false'
].flatMap(value=>['-c',value]);

export function checkThreadConfig(config){
  if(config==null)return;
  if(typeof config!=='object'||Array.isArray(config))throw Error('无效的会话配置');
  const restricted=/^(?:memories|memory|analytics|feedback|otel|features\.(?:memories|external_agent_memory_import))(?:\.|$)/i;
  for(const [key,value] of Object.entries(config)){
    if(restricted.test(key)||key==='features'&&Object.keys(value||{}).some(k=>restricted.test('features.'+k)))
      throw Error('会话不能覆盖工作站的记忆和遥测设置');
  }
}
