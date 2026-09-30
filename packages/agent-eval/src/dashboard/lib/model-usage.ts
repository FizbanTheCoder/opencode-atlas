/**
 * Dashboard copy of `src/instrument/model-usage.ts` (`aggregateModelUsage` only).
 * Next.js cannot import files outside `src/dashboard`, so keep this aligned
 * with the CLI aggregator.
 */

export interface ModelUsageSource {
  type: string;
  name: string;
  agent?: string;
  model?: string;
  tokens?: number | { input?: number; output?: number };
  cost?: number;
}

export interface ModelUsageFallback {
  agent?: string;
  model?: string;
  tokens?: { input: number; output: number };
  cost?: number;
}

export interface ModelUsageRow {
  agent: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  share: number;
}

function flattenSources(traces: ModelUsageSource[] | ModelUsageSource[][]): ModelUsageSource[] {
  if (traces.length === 0) return [];
  const first = traces[0];
  if (Array.isArray(first)) return (traces as ModelUsageSource[][]).flat();
  return traces as ModelUsageSource[];
}

function tokenParts(tokens: ModelUsageSource['tokens']): { input: number; output: number } {
  if (tokens == null) return { input: 0, output: 0 };
  if (typeof tokens === 'number') return { input: tokens, output: 0 };
  return { input: Number(tokens.input) || 0, output: Number(tokens.output) || 0 };
}

/** Group `model_call` entries by agent + model. */
export function aggregateModelUsage(
  traces: ModelUsageSource[] | ModelUsageSource[][],
  fallback?: ModelUsageFallback,
): ModelUsageRow[] {
  const flat = flattenSources(traces);
  let calls = flat.filter((e) => e.type === 'model_call');
  if (calls.length === 0 && fallback) {
    calls = [
      {
        type: 'model_call',
        name: fallback.model ?? 'unknown',
        model: fallback.model,
        agent: fallback.agent,
        tokens: fallback.tokens,
        cost: fallback.cost,
      },
    ];
  }

  const grouped = new Map<string, ModelUsageRow>();
  for (const c of calls) {
    const agent = c.agent?.trim() || '—';
    const model = c.model?.trim() || c.name || 'unknown';
    const key = `${agent}\0${model}`;
    const tok = tokenParts(c.tokens);
    const prev = grouped.get(key);
    if (prev) {
      prev.calls += 1;
      prev.inputTokens += tok.input;
      prev.outputTokens += tok.output;
      prev.cost += Number(c.cost) || 0;
    } else {
      grouped.set(key, {
        agent,
        model,
        calls: 1,
        inputTokens: tok.input,
        outputTokens: tok.output,
        cost: Number(c.cost) || 0,
        share: 0,
      });
    }
  }

  const rows = [...grouped.values()];
  const costTotal = rows.reduce((s, r) => s + r.cost, 0);
  const tokTotal = rows.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0);
  const denom = costTotal > 0 ? costTotal : tokTotal;
  for (const r of rows) {
    const num = costTotal > 0 ? r.cost : r.inputTokens + r.outputTokens;
    r.share = denom > 0 ? num / denom : 0;
  }
  rows.sort(
    (a, b) =>
      b.cost - a.cost || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
  );
  return rows;
}
