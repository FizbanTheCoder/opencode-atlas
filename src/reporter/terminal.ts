import type { RunResult, TestCaseResult } from '../types.js';
import { aggregateModelUsage } from '../instrument/model-usage.js';

/** Format a single test case line for terminal display. */
function formatTestCase(tc: {
  caseId: string;
  status: string;
  duration: number;
  tokens: { input: number; output: number };
  cost: number;
}): string {
  const icon = tc.status === 'pass' ? '  ✓' : '  ✗';
  const dur = (tc.duration / 1000).toFixed(1) + 's';
  const tok = (tc.tokens.input + tc.tokens.output).toLocaleString() + ' tok';
  const cost = '$' + tc.cost.toFixed(2);
  return `${icon} ${tc.caseId.padEnd(30)} ${dur.padStart(8)} ${tok.padStart(12)} ${cost.padStart(8)}`;
}

/** Extra lines showing which agent/model spent tokens on this case. */
function formatModelBreakdown(tc: TestCaseResult): string[] {
  const rows = aggregateModelUsage(tc.trace);
  if (rows.length < 2) return [];
  return rows.map((r, i) => {
    const branch = i === rows.length - 1 ? '└─' : '├─';
    const tok = (r.inputTokens + r.outputTokens).toLocaleString() + ' tok';
    const cost = '$' + r.cost.toFixed(2);
    const calls = r.calls === 1 ? '1 call' : `${r.calls} calls`;
    return `    ${branch} ${r.agent.padEnd(16)} ${r.model.padEnd(22)} ${calls.padStart(8)} ${tok.padStart(12)} ${cost.padStart(8)}`;
  });
}

/** Format the full run summary for terminal output. */
export function formatRunSummary(
  run: RunResult,
  previous?: RunResult
): string {
  const lines: string[] = [];
  lines.push(`agent-eval — ${run.evalSpec}${run.runner ? ` [${run.runner}]` : ''}\n`);

  for (const tc of run.testCases) {
    lines.push(formatTestCase(tc));
    lines.push(...formatModelBreakdown(tc));
    if (tc.status === 'error' || tc.status === 'timeout') {
      const detail = (tc.output || 'runner error').replace(/\s+/g, ' ').trim();
      lines.push(`    └─ ERROR: ${detail.slice(0, 400)}`);
    }
    const failures = tc.assertions.filter((a) => !a.passed);
    for (const f of failures) {
      lines.push(
        `    └─ FAIL: ${f.type} — ${f.message ?? 'assertion failed'}`
      );
    }
  }

  const passed = run.testCases.filter((tc) => tc.status === 'pass').length;
  const total = run.testCases.length;
  const dur = (run.totalDuration / 1000).toFixed(1) + 's';
  const tok = (
    run.totalTokens.input + run.totalTokens.output
  ).toLocaleString();
  const cost = '$' + run.totalCost.toFixed(2);

  lines.push('');
  lines.push(`  ${passed}/${total} passed │ ${dur} │ ${tok} tokens │ ${cost}`);

  if (previous) {
    const prevTok =
      previous.totalTokens.input + previous.totalTokens.output;
    const curTok = run.totalTokens.input + run.totalTokens.output;
    const tokDelta =
      prevTok > 0
        ? ((curTok - prevTok) / prevTok * 100).toFixed(0)
        : 'N/A';
    const regressed = run.testCases
      .filter((tc) => tc.status === 'fail')
      .filter(
        (tc) =>
          previous.testCases.find((p) => p.caseId === tc.caseId)?.status ===
          'pass'
      )
      .map((tc) => tc.caseId);

    lines.push(
      `  Δ vs last: tokens ${Number(tokDelta) >= 0 ? '+' : ''}${tokDelta}% │ regressed: ${
        regressed.length > 0 ? regressed.join(', ') : 'none'
      }`
    );
  }

  lines.push('');
  lines.push(`  Run ID: ${run.runId}`);

  return lines.join('\n');
}

/** Print run result to stdout. */
export function printRunResult(
  result: RunResult,
  previous?: RunResult
): void {
  console.log(formatRunSummary(result, previous));
}
