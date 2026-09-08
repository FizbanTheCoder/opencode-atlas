import { parseStringList } from './suite';

export interface CompareRunSummary {
  id: string;
  agent: string;
  eval_spec: string;
  status: string;
  timestamp: string;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  git_branch: string;
  git_commit: string;
  usedModels: string[];
}

export interface CompareTestCase {
  case_id: string;
  status: string;
  output: string;
  input_tokens: number;
  output_tokens: number;
  cost: number;
  duration: number;
}

export interface CompareRunDetail extends CompareRunSummary {
  testCases: CompareTestCase[];
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v == null ? fallback : String(v);
}

/** Map list-API or detail-API run payloads onto one Compare DTO. */
export function normalizeRunSummary(raw: Record<string, unknown>): CompareRunSummary {
  return {
    id: str(raw['id'] ?? raw['run_id']),
    agent: str(raw['agent']),
    eval_spec: str(raw['eval_spec']),
    status: str(raw['status']),
    timestamp: str(raw['timestamp'] ?? raw['started_at']),
    total_input_tokens: num(raw['total_input_tokens'] ?? raw['total_tokens_in']),
    total_output_tokens: num(raw['total_output_tokens'] ?? raw['total_tokens_out']),
    total_cost: num(raw['total_cost']),
    total_duration: num(raw['total_duration']),
    git_branch: str(raw['git_branch']),
    git_commit: str(raw['git_commit']),
    usedModels: parseStringList(raw['usedModels'] ?? raw['used_models']),
  };
}

export function normalizeTestCase(raw: Record<string, unknown>): CompareTestCase {
  const automated = str(raw['status']);
  const manual = raw['manual_status'];
  return {
    case_id: str(raw['case_id'] ?? raw['caseId']),
    status: typeof manual === 'string' && manual ? manual : automated,
    output: str(raw['output']),
    input_tokens: num(raw['input_tokens'] ?? raw['tokens_in']),
    output_tokens: num(raw['output_tokens'] ?? raw['tokens_out']),
    cost: num(raw['cost']),
    duration: num(raw['duration']),
  };
}

export function normalizeRunDetail(raw: Record<string, unknown>): CompareRunDetail {
  const cases = Array.isArray(raw['testCases'])
    ? (raw['testCases'] as Record<string, unknown>[]).map(normalizeTestCase)
    : [];
  return { ...normalizeRunSummary(raw), testCases: cases };
}

/** Accept the paginated `{ runs }` payload or a legacy bare array. */
export function unwrapRunsList(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === 'object' && Array.isArray((data as { runs?: unknown }).runs)) {
    return (data as { runs: Record<string, unknown>[] }).runs;
  }
  return [];
}
