import type { TokenUsage, TraceEntry } from '../types.js';

/** Loose trace shape so the dashboard copy can stay structurally identical. */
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
  tokens?: TokenUsage;
  cost?: number;
}

/** One (agent, model) bucket after summing every `model_call` in a trace. */
export interface ModelUsageRow {
  agent: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  /** Share of run/case cost, or of tokens when every cost is 0. */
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

/**
 * Group `model_call` entries by agent + model.
 *
 * When the trace has no per-step calls (legacy lumped runs), `fallback`
 * becomes a single row so the dashboard still shows tokens/cost.
 */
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

/**
 * Older runners appended one lumped `model_call`. Keep that fallback when the
 * event stream had no per-step usage, and skip it when it did.
 */
export function ensureFallbackModelCall(
  trace: TraceEntry[],
  fallback: {
    name: string;
    duration: number;
    tokens: TokenUsage;
    cost?: number;
    agent?: string;
  },
): TraceEntry[] {
  if (trace.some((t) => t.type === 'model_call')) return trace;
  return [
    ...trace,
    {
      timestamp: 0,
      type: 'model_call',
      name: fallback.name,
      model: fallback.name,
      agent: fallback.agent,
      duration: fallback.duration,
      tokens: fallback.tokens,
      cost: fallback.cost,
    },
  ];
}
