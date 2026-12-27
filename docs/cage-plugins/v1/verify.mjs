// Offline checks for the design examples only. No Cage service or user storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../../webui/package.json', import.meta.url))
const Ajv = require('ajv/dist/2020.js').default
const ajv = new Ajv({strict:true, ownProperties:true, allErrors:true})
const load = name => JSON.parse(readFileSync(new URL(name + '.json', import.meta.url), 'utf8'))
const schema = name => {
  const key = name + '.schema.json'
  return ajv.addSchema(load(name + '.schema'), key).getSchema(key)
}
const manifest = schema('manifest'), config = schema('config')
const request = schema('request'), result = schema('result')
const changed = ajv.getSchema('result.schema.json#/$defs/invalidation')
let checks = 0
function check(validate, input, expected = true) {
  assert.equal(validate(input), expected, JSON.stringify({input, errors:validate.errors}))
  checks++
}
function closed(validate, obj, optional = []) {
  check(validate, obj)
  check(validate, {...obj, accountId:'foreign'}, false)
  for (const key of Object.keys(obj)) {
    const patch = {...obj}
    delete patch[key]
    check(validate, patch, optional.includes(key))
  }
}

const catalog = load('example.catalog')
const configure = load('example.configure')
for (const name of ['memory', 'clock']) {
  const m = load(name + '.manifest'), c = load(name + '.config'), settings = schema(name + '.settings')
  closed(manifest, m)
  const foreignStorage = m.scope === 'account' ? 'storage.home' : 'storage.account'
  check(manifest, {...m, permissions:[...m.permissions,foreignStorage]}, false)
  for (const [kind, grant] of [['jobs','jobs.run'],['mcp','mcp.serve']]) {
    if (m.contributes[kind]) check(manifest, {...m, permissions:m.permissions.filter(g => g !== grant)}, false)
  }
  closed(config, c)
  closed(settings, c.settings, name === 'memory' ? ['recallLimits'] : [])
  const linked = x => config(x) && x.id === m.id && x.settingsVersion === m.settingsVersion &&
    (x.mode === 'off' || m.modes.includes(x.mode)) && settings(x.settings)
  for (const mode of [...m.modes, 'off']) check(linked, {...c, mode})
  for (const patch of [{id:'other.plugin'}, {mode:'unknown'}, {settingsVersion:2}])
    check(linked, {...c, ...patch}, false)
  const entry = catalog.entries.find(e => e.id === m.id)
  assert(entry && catalog.entries.filter(e => e.id === m.id).length === 1)
  assert.equal(entry.version, m.version)
  assert.equal(entry.scope, m.scope)
  const {views, commands, operations} = m.contributes
  for (const [hook, grants] of Object.entries({
    'context.provide':['turn.metadata','context.provide'],
    'submission.resolved':['turn.metadata'],
    'turn.finished':['turn.metadata'],
    'history.invalidated':['history.invalidate']
  })) {
    if (m.contributes.hooks?.includes(hook)) assert(grants.every(g => m.permissions.includes(g)))
  }
  for (const [items, key] of [[views,'id'], [commands,'name'], [operations,'id']]) {
    assert.equal(new Set(items.map(i => i[key])).size, items.length)
    for (const item of items) {
      assert(item.when.modes.every(mode => m.modes.includes(mode)))
      assert(!item.when.requireMcp || m.contributes.mcp)
    }
  }
  for (const cmd of commands) {
    const op = operations.find(o => o.id === cmd.operation)
    assert(cmd.when.modes.every(mode => op.when.modes.includes(mode)))
    assert(!op.when.requireMcp || cmd.when.requireMcp)
  }
  for (const op of operations.filter(o => o.effect === 'job')) assert(m.contributes.jobs.includes(op.id))
  if (name === 'memory') {
    check(linked, configure.config)
    assert.deepEqual(configure.config, {...c, settings:{...c.settings, capture:false}})
    assert.deepEqual(entry.operations, operations.filter(o => o.when.modes.includes('builtin')).map(o => o.id))
    assert.deepEqual(entry.views, [])
    assert(views.find(v => v.id === 'center').when.requireMcp)
    const limits = c.settings.recallLimits
    assert.deepEqual(limits, {total:8, priority:8, conditional:8, onDemand:8})
    closed(recallLimits => settings({...c.settings, recallLimits}), limits)
    for (const key of Object.keys(limits)) {
      for (const n of [-1,0,0.5,32,33,'8',null]) {
        check(settings, {...c.settings, recallLimits:{...limits, [key]:n}}, n === 0 || n === 32)
      }
    }
    for (const key of Object.keys(c.settings.thresholds)) {
      const [min,max] = key === 'conversations' ? [2,10] : [700,1000]
      for (const n of [min-1,min,min+0.5,max,max+1,String(max),null]) {
        const thresholds = {...c.settings.thresholds, [key]:n}
        check(settings, {...c.settings, thresholds}, n === min || n === max)
      }
    }
  }
}

const {apiVersion,id,expectedGeneration,expectedRevision,requestId,confirmed} = configure
const guard = {id,expectedGeneration,expectedRevision}
const write = {requestId,confirmed}
const receipt = {requestId,outcome:'committed'}
const job = {jobId:'job-1',state:'queued'}
const reviewId = 'de08a891-9f3d-4107-b7f2-294c2c203004'
const snapshot = {entry:catalog.entries[0],config:load('memory.config')}
const pairs = [
  [{action:'catalog'}, {entries:catalog.entries}],
  [{action:'get',id}, {snapshot}],
  [configure, {receipt}],
  [{action:'read',...guard,operation:'injections',input:{root:'one',turns:['a']}},
    {output:[{turn:'a',count:1}]}],
  [{action:'read',...guard,operation:'injections',input:{root:'one',turns:['a'],detail:true}},
    {output:[{turn:'a',count:1,items:[{scope:'global',text:'Use metric units'}]}]}],
  [{action:'read',...guard,operation:'list',input:{}}, {output:{items:[],enabled:true,dataRevision:'data-1',nextCursor:null}}],
  [{action:'run',...guard,...write,requestId:reviewId,
    operation:'history-review',input:{days:30}}, {receipt:{...receipt,requestId:reviewId,jobId:job.jobId}}],
  [{action:'receipt',id,requestId}, {receipt}],
  [{action:'job',id,jobId:job.jobId}, {job}]
]
for (const [params, reply] of pairs) {
  closed(request, {apiVersion,...params})
  closed(result, {apiVersion,action:params.action,...reply})
  check(request, {...params,apiVersion:2}, false)
  check(result, {apiVersion:2,action:params.action,...reply}, false)
}
closed(changed, {apiVersion,id,generation:expectedGeneration,revision:expectedRevision})
for (const phase of ['off','starting','active','degraded','failed','stopping']) {
  const entry = {...snapshot.entry,phase}
  delete entry.reason
  check(result, {...catalog,entries:[entry]}, ['active','degraded'].includes(phase))
}
check(result, {...catalog,entries:[{...snapshot.entry,config:snapshot.config}]}, false)
check(result, {apiVersion,action:'configure',receipt:{requestId,outcome:'unknown'},snapshot}, false)
check(request, {...configure,requestId:'invalid'}, false)
check(request, {...configure,source:'center'})
check(request, {...configure,source:'other'}, false)
check(result, {...catalog,entries:[{...snapshot.entry,configurable:true}]})
check(result, {...catalog,entries:[{...snapshot.entry,configurable:1}]}, false)
console.log(checks, 'validation checks passed for two example plugins, seven actions and invalidation.')
