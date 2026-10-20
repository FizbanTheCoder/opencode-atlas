import type { AssertionResult, DelegationRule, TraceEntry } from '../types.js';
import { extractTaskSubagentNames } from '../instrument/invocation-tracker.js';

/** One observed delegation: `from` issued a subagent call to `to`. */
export interface DelegationCall {
  from: string;
  to: string;
  entry: TraceEntry;
}

export const DEFAULT_ROOT_AGENT = 'agent';

const TASK_TOOL_RE = /^(task|agent|subagent)$/i;

function cleanName(name: string): string {
  return name.trim().replace(/^@/, '');
}

/**
 * Collect delegations from a trace.
 *
 * Source of truth is `TraceEntry.type === 'subagent'` (OpenCode `subtask` parts,
 * Claude `Task`/`Agent` tool uses). The caller is `entry.parentAgent` when the
 * runner recorded it (Claude runner via `parent_tool_use_id`), else the run's
 * primary agent — OpenCode's event stream does not expose nested callers, so a
 * grandchild delegation is attributed to the root there.
 *
 * When a trace has no `subagent` entries at all, `task` tool calls are used
 * instead (OpenCode sometimes records delegation only as the `task` tool).
 */
export function collectDelegations(trace: TraceEntry[], rootAgent = DEFAULT_ROOT_AGENT): DelegationCall[] {
  const calls: DelegationCall[] = [];
  for (const entry of trace) {
    if (entry.type !== 'subagent') continue;
    calls.push({ from: cleanName(entry.parentAgent ?? rootAgent), to: cleanName(entry.name), entry });
  }
  if (calls.length > 0) return calls;

  for (const entry of trace) {
    if (entry.type !== 'tool_call' || !TASK_TOOL_RE.test(entry.name) || !entry.input) continue;
    for (const name of extractTaskSubagentNames(entry.input)) {
      calls.push({ from: cleanName(entry.parentAgent ?? rootAgent), to: cleanName(name), entry });
    }
  }
  return calls;
}

export interface DelegationOpts {
  expect_delegations?: DelegationRule[];
  forbid_delegations?: DelegationRule[];
}

function ruleMatches(rule: DelegationRule, call: DelegationCall): boolean {
  if (cleanName(rule.to) !== call.to) return false;
  if (rule.from !== undefined && cleanName(rule.from) !== call.from) return false;
  return true;
}

function ruleLabel(rule: DelegationRule): string {
  return `${rule.from !== undefined ? cleanName(rule.from) : '*'} → ${cleanName(rule.to)}`;
}

/** `a → b ×2, a → c ×1` — the actual pairs, counted. */
export function formatDelegations(calls: DelegationCall[]): string {
  if (calls.length === 0) return 'none';
  const counts = new Map<string, number>();
  for (const c of calls) {
    const key = `${c.from} → ${c.to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
}

/**
 * `delegation`: structural check of who delegated to whom.
 *
 * - `expect_delegations: [{from?, to, min?, max?}]` — each pair must occur at
 *   least `min` (default 1) and at most `max` times; `from` omitted = any caller.
 * - `forbid_delegations: [{from?, to}]` — the pair must not occur.
 *
 * The failure message always prints the actual pairs so a wrong `from`/`to`
 * name in the spec is obvious.
 */
export function assertDelegation(
  trace: TraceEntry[],
  opts: DelegationOpts,
  rootAgent = DEFAULT_ROOT_AGENT,
): AssertionResult {
  const calls = collectDelegations(trace, rootAgent);
  const issues: string[] = [];

  for (const rule of opts.expect_delegations ?? []) {
    const n = calls.filter((c) => ruleMatches(rule, c)).length;
    const min = rule.min ?? 1;
    if (n < min) issues.push(`expected ${ruleLabel(rule)} at least ${min}×, got ${n}`);
    if (rule.max !== undefined && n > rule.max) issues.push(`expected ${ruleLabel(rule)} at most ${rule.max}×, got ${n}`);
  }
  for (const rule of opts.forbid_delegations ?? []) {
    const n = calls.filter((c) => ruleMatches(rule, c)).length;
    if (n > 0) issues.push(`forbidden ${ruleLabel(rule)} occurred ${n}×`);
  }

  const expectedParts = [
    ...(opts.expect_delegations ?? []).map((r) => {
      const range =
        r.max !== undefined ? ` [${r.min ?? 1}..${r.max}]` : (r.min ?? 1) !== 1 ? ` [≥${r.min}]` : '';
      return `${ruleLabel(r)}${range}`;
    }),
    ...(opts.forbid_delegations ?? []).map((r) => `not ${ruleLabel(r)}`),
  ];
  const actual = formatDelegations(calls);
  const passed = issues.length === 0;
  return {
    type: 'delegation',
    expected: expectedParts.length ? expectedParts.join('; ') : 'none',
    actual,
    passed,
    message: passed ? undefined : `${issues.join('; ')}; actual delegations: ${actual}`,
  };
}
