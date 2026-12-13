import { readFile } from 'node:fs/promises';

const positive = n => Number.isSafeInteger(n) && n > 0;

export async function addModelLimits(models, cachePath) {
  if (!Array.isArray(models)) return;
  let cache = new Map();
  try {
    const data = JSON.parse(await readFile(cachePath, 'utf8'));
    cache = new Map(data.models.map(m => [m.slug, m]));
  } catch {
    // The cache is optional. A refresh may temporarily leave it unreadable.
  }
  for (const model of models) {
    const entry = cache.get(model.model);
    const normal = model.contextWindow ?? model.context_window ?? entry?.context_window;
    const max = model.maxContextWindow ?? model.max_context_window ?? entry?.max_context_window;
    const percent = model.effectiveContextWindowPercent ?? model.effective_context_window_percent ?? entry?.effective_context_window_percent;
    if (!positive(normal)) continue;
    const limits = { normal };
    if (positive(max) && max >= normal) limits.max = max;
    if (positive(percent) && percent <= 100) limits.percent = percent;
    model.catalogLimits = limits;
  }
}

// The CLI clamps model_context_window to each model's own max_context_window,
// including when switching models within an already loaded thread.
export function contextConfig(models) {
  if (!Array.isArray(models)) return {};
  let window = 0;
  for (const entry of models) {
    const max = entry?.max_context_window ?? entry?.maxContextWindow;
    if (positive(max)) window = Math.max(window, max);
  }
  return window ? {
    model_context_window: window,
  } : {};
}

export async function contextConfigFromCache(path) {
  try {
    return contextConfig(JSON.parse(await readFile(path, 'utf8')).models);
  } catch {
    return {};
  }
}

if (import.meta.main) {
  const config = await contextConfigFromCache(process.argv[2]);
  for (const [key, value] of Object.entries(config)) console.log(key + '=' + JSON.stringify(value));
}
