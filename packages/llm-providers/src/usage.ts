import path from "node:path";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { defaultUsageLogPath, type ModelPricing, type Role, type Tool } from "./settings.js";

/** Token counts of one call (or an aggregate). `cost` is USD when the provider reported it or pricing was configured. */
export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number;
}

export interface UsageRecord {
  /** ISO timestamp. */
  ts: string;
  tool: Tool;
  role: Role | string;
  provider: string;
  model: string;
  /** Who made the call: `atlas enrich`, `agent-eval run`, `providers test`, `dashboard` … */
  caller: string;
  usage: Usage;
  durationMs?: number;
  /** Project the call was made for (absolute path), when known. */
  project?: string;
  /** `true` when `cost` came from the provider, `"pricing"` when computed from a configured price table. */
  costSource?: "provider" | "pricing";
}

export const EMPTY_USAGE: Readonly<Usage> = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  const out: Usage = { input: a.input + b.input, output: a.output + b.output, cacheRead: (a.cacheRead ?? 0) + (b.cacheRead ?? 0), cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0) };
  if (a.cost !== undefined || b.cost !== undefined) out.cost = (a.cost ?? 0) + (b.cost ?? 0);
  return out;
}

/** USD for a call from a per-1M-token price table; undefined when no pricing matches the model (or `*`). */
export function computeCost(usage: Usage, pricing: Record<string, ModelPricing> | undefined, model: string): number | undefined {
  const p = pricing?.[model] ?? pricing?.["*"];
  if (!p) return undefined;
  const perTok = (n: number | undefined, price: number | undefined) => ((n ?? 0) * (price ?? 0)) / 1_000_000;
  return perTok(usage.input, p.input) + perTok(usage.output, p.output) + perTok(usage.cacheRead, p.cacheRead ?? p.input / 10) + perTok(usage.cacheWrite, p.cacheWrite ?? p.input * 1.25);
}

export interface RecordUsageOptions {
  /** JSONL file; default `~/.config/opencode-atlas/usage.jsonl` (`$LLM_USAGE_LOG`). */
  logFile?: string;
  /** Disable writing (tests, `--no-usage-log`). */
  disabled?: boolean;
}

/** Appends one line to the usage log (creating directories). Never throws — a broken log must not fail an enrich run. */
export function recordUsage(record: Omit<UsageRecord, "ts"> & { ts?: string }, options: RecordUsageOptions = {}): UsageRecord {
  const full: UsageRecord = { ts: record.ts ?? new Date().toISOString(), ...record } as UsageRecord;
  if (options.disabled) return full;
  const file = options.logFile ?? defaultUsageLogPath();
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(full) + "\n", "utf8");
  } catch {
    /* usage logging is best effort */
  }
  return full;
}

export interface ReadUsageOptions {
  logFile?: string;
  /** Inclusive lower bound (ISO or Date). */
  since?: string | Date;
  tool?: Tool;
}

export function readUsage(options: ReadUsageOptions = {}): UsageRecord[] {
  const file = options.logFile ?? defaultUsageLogPath();
  if (!existsSync(file)) return [];
  const since = options.since ? new Date(options.since).getTime() : undefined;
  const out: UsageRecord[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const r = JSON.parse(s) as UsageRecord;
      if (!r || typeof r !== "object" || typeof r.ts !== "string") continue;
      if (since !== undefined && new Date(r.ts).getTime() < since) continue;
      if (options.tool && r.tool !== options.tool) continue;
      out.push(r);
    } catch {
      /* skip corrupt line */
    }
  }
  return out;
}

export interface UsageBucket {
  key: string;
  tool?: Tool | string;
  role?: string;
  provider?: string;
  model?: string;
  calls: number;
  usage: Usage;
  /** Sum of known costs; `unknownCostCalls` says how many calls had none. */
  cost: number;
  unknownCostCalls: number;
}

export type UsageGroupKey = "tool" | "role" | "provider" | "model" | "caller";

/** Groups records by the given keys (in order), e.g. `["tool","role","provider","model"]` for the dashboard tile. */
export function summarizeUsage(records: UsageRecord[], groupBy: UsageGroupKey[] = ["tool", "role", "provider", "model"]): { total: UsageBucket; buckets: UsageBucket[] } {
  const map = new Map<string, UsageBucket>();
  const total: UsageBucket = { key: "total", calls: 0, usage: { ...EMPTY_USAGE }, cost: 0, unknownCostCalls: 0 };
  const add = (b: UsageBucket, r: UsageRecord) => {
    b.calls++;
    const { cost: _cost, ...tokens } = r.usage;
    b.usage = addUsage(b.usage, tokens);
    delete b.usage.cost;
    if (typeof r.usage.cost === "number") b.cost += r.usage.cost;
    else b.unknownCostCalls++;
  };
  for (const r of records) {
    add(total, r);
    const parts = groupBy.map((k) => String((r as unknown as Record<string, unknown>)[k] ?? ""));
    const key = parts.join("|");
    let b = map.get(key);
    if (!b) {
      b = { key, calls: 0, usage: { ...EMPTY_USAGE }, cost: 0, unknownCostCalls: 0 };
      groupBy.forEach((k, i) => {
        if (k !== "caller") (b as unknown as Record<string, unknown>)[k] = parts[i];
      });
      map.set(key, b);
    }
    add(b, r);
  }
  const buckets = [...map.values()].sort((a, b) => b.cost - a.cost || b.usage.input + b.usage.output - (a.usage.input + a.usage.output));
  return { total, buckets };
}

/** In-memory accumulator for one process (e.g. one `atlas enrich` run) that also appends every call to the log. */
export class UsageRecorder {
  readonly records: UsageRecord[] = [];
  total: Usage = { ...EMPTY_USAGE };
  calls = 0;
  constructor(private readonly base: Pick<UsageRecord, "tool" | "role" | "caller"> & Partial<Pick<UsageRecord, "project">>, private readonly options: RecordUsageOptions = {}) {}

  record(entry: { provider: string; model: string; usage: Usage; durationMs?: number; costSource?: UsageRecord["costSource"]; role?: UsageRecord["role"] }): UsageRecord {
    const { role, durationMs, costSource, ...rest } = entry;
    const r = recordUsage({ ...this.base, ...rest, role: role ?? this.base.role, ...(durationMs !== undefined ? { durationMs } : {}), ...(costSource ? { costSource } : {}) }, this.options);
    this.records.push(r);
    this.calls++;
    this.total = addUsage(this.total, r.usage);
    return r;
  }
}

export function formatUsage(u: Usage): string {
  const parts = [`in ${u.input}`];
  if (u.cacheRead || u.cacheWrite) parts.push(`(cache read ${u.cacheRead ?? 0}, write ${u.cacheWrite ?? 0})`);
  parts.push(`out ${u.output}`);
  if (u.cost !== undefined) parts.push(`$${u.cost.toFixed(4)}`);
  return parts.join(" ");
}
