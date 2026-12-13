import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addModelLimits, contextConfigFromCache, contextConfig } from '../model-limits.js';

test('keep live capacity separate from catalog defaults and expose only matched numeric limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limits-'));
  try {
    const file = join(root, 'models_cache.json');
    const models = [{model:'astra',modelContextWindow:258400},{model:'other'}];
    await writeFile(file, JSON.stringify({models:[{slug:'astra',context_window:272000,
      max_context_window:872000,effective_context_window_percent:95,description:'private'}]}));
    expect(await contextConfigFromCache(file)).toEqual({model_context_window:872000});
    await addModelLimits(models,file);
    expect(models).toEqual([{model:'astra',modelContextWindow:258400,
      catalogLimits:{normal:272000,max:872000,percent:95}},{model:'other'}]);
    await writeFile(file,'{');
    expect(await contextConfigFromCache(file)).toEqual({});
    const direct = [{model:'astra',contextWindow:500,maxContextWindow:1}];
    await addModelLimits(direct,file);
    expect(direct[0].catalogLimits).toEqual({normal:500});
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('request the highest catalog ceiling and leave all compaction settings to the CLI',()=>{
  expect(contextConfig([{max_context_window:500000},{maxContextWindow:872000},{max_context_window:-1}]))
    .toEqual({model_context_window:872000});
  expect(contextConfig([null,{}, {context_window:272000},{max_context_window:Infinity}])).toEqual({});
});
