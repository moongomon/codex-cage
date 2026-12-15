// The same definitions drive form controls and validation on the worker.
// Never treat arbitrary keys from an RPC as editable config paths.
const efforts=['none','minimal','low','medium','high','xhigh','max','ultra','persistent'];
export const fields=[
  ['model','默认模型','模型','model'],
  ['model_reasoning_effort','默认推理强度','模型',efforts],
  ['plan_mode_reasoning_effort','计划模式推理强度','模型',efforts],
  ['model_reasoning_summary','推理摘要','模型',['auto','concise','detailed','none']],
  ['model_verbosity','输出详细度','模型',['low','medium','high']],
  ['review_model','独立审查模型','模型','model'],
  ['model_auto_compact_token_limit','自动压缩阈值（token）','上下文','number'],
  ['model_auto_compact_token_limit_scope','阈值统计范围','上下文',['total','body_after_prefix']],
  ['model_post_turn_compact_threshold_percent','回合后压缩阈值（%）','上下文','number',100],
  ['tool_output_token_limit','工具输出上限（token）','上下文','number'],
  ['project_doc_max_bytes','项目说明上限（字节）','上下文','number'],
  ['compact_prompt','自定义压缩提示','上下文','textarea'],
  ['agents.enabled','允许子 Agent','子 Agent','boolean'],
  ['agents.default_subagent_model','子 Agent 默认模型','子 Agent','model'],
  ['agents.default_subagent_reasoning_effort','子 Agent 默认推理强度','子 Agent',efforts],
  ['agents.max_concurrent_threads_per_session','每会话最大并发','子 Agent','number'],
  ['agents.max_depth','最大嵌套深度','子 Agent','number'],
  ['agents.job_max_runtime_seconds','批量任务最长运行时间（秒）','子 Agent','number'],
  ['web_search','网页搜索','工作站',['disabled','cached','indexed','live']],
  ['thread_unload_delay_secs','闲置会话释放延迟（秒）','工作站','number'],
  ['hide_agent_reasoning','隐藏推理摘要','工作站','boolean'],
  ['include_environment_context','包含环境上下文','工作站','boolean'],
  ['include_environment_context_time','包含环境时间','工作站','boolean'],
  ['check_for_update_on_startup','启动时检查更新','工作站','boolean']
];
export function configValue(key,value){
  const definition=fields.find(([name])=>name===key);
  if(!definition)throw Error('该配置项未开放');
  if(value===null)return null;
  const [,label,,type,max=Number.MAX_SAFE_INTEGER]=definition;
  if(Array.isArray(type)&&type.includes(value))return value;
  if(type==='boolean'&&typeof value==='boolean')return value;
  if(type==='number'&&Number.isSafeInteger(value)&&value>0&&value<=max)return value;
  if(type==='model'&&typeof value==='string'&&/^[\w./:+@-]{1,180}$/.test(value))return value;
  if(type==='textarea'&&typeof value==='string'&&value.trim()&&value.length<=32000&&!value.includes('\0'))return value;
  throw Error('请检查「'+label+'」的值');
}
