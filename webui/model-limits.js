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
