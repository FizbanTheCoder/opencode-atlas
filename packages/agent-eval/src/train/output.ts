import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import type { TrainResult } from './loop.js';

/**
 * Where a trained document goes (1.6, F13, F14): `<dataDir>/trained/<model>/<name>.md` plus a report, **never** inside the project
 * the skill came from. Adopting the result into a project is a separate, explicit step (see the dashboard/CLI `adopt`).
 */

const slug = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'default';

const inside = (parent: string, child: string): boolean => {
  const r = relative(resolve(parent), resolve(child));
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

export interface OutputPaths {
  dir: string;
  doc: string;
  report: string;
}

export function outputPaths(dataDir: string, model: string | undefined, name: string, projectDir: string): OutputPaths {
  const dir = join(resolve(dataDir), 'trained', slug(model || 'default-model'));
  if (inside(projectDir, dir)) throw new Error(`refusing to write the trained document inside the project (${projectDir}); choose a data directory outside it`);
  const base = slug(name);
  return { dir, doc: join(dir, `${base}.md`), report: join(dir, `${base}.report.md`) };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

const oneLine = (t: string, n: number): string => t.replace(/\s+/g, ' ').trim().slice(0, n);

/** Which tasks the original document failed and why: tells a weak skill from a broken run (timeouts, errors) at a glance. */
function baselineFailures(r: TrainResult): string[] {
  const rows = (label: string, scores: readonly { id: string; passed: boolean; failures: string[]; output: string; errored?: boolean }[] | undefined): string[] =>
    (scores ?? []).filter((s) => !s.passed).map((s) => `- ${label} \`${s.id}\`: ${s.failures.map((f) => oneLine(f, 160)).join('; ') || 'a check failed'}${s.errored ? ' [NOT SCORED: the run could not complete]' : s.output ? '' : ' (empty reply)'}`);
  const lines = [...rows('val', r.baselineScores.val), ...rows('test', r.baselineScores.test)];
  return lines.length ? ['## Original document: failed tasks', '', ...lines, ''] : [];
}

export function renderReport(r: TrainResult, meta: { name: string; kind: string; model?: string; optimizer?: string; sourcePath: string }): string {
  const lines = [
    `# Training report — ${meta.kind} ${meta.name}`,
    '',
    `- Target model: ${meta.model || '(runner default)'}`,
    `- Optimizer: ${meta.optimizer || '(role default)'}`,
    `- Source (untouched): ${meta.sourcePath}`,
    `- Agent runs used: ${r.runsUsed}${r.stopped === 'budget' ? ' (stopped at the run budget)' : ''}`,
    '',
    '## Result',
    '',
    `| | before | after |`,
    `|---|---|---|`,
    `| val (gate) | ${pct(r.val.baseline)} | ${pct(r.val.best)} |`,
    ...(r.test ? [`| test (unseen) | ${pct(r.test.baseline)} | ${pct(r.test.final)} |`] : []),
    '',
    r.best === r.original ? '**No edit was accepted — the original is the best document found.**' : `Accepted edits changed the document from ${r.original.length} to ${r.best.length} characters.`,
    '',
    ...(r.warnings.length ? ['## Warnings', '', ...r.warnings.map((w) => `- ${w}`), ''] : []),
    ...baselineFailures(r),
    '## Steps',
    '',
    '| step | status | val | edits applied |',
    '|---|---|---|---|',
    ...r.steps.map((s) => `| ${s.step + 1} | ${s.status} | ${s.gate ? `${pct(s.gate.currentScore)} → ${pct(s.gate.candidateScore)}` : '–'} | ${s.reports.filter((x) => x.status === 'applied').length}/${s.edits.length} |`),
    '',
  ];
  return lines.join('\n');
}

export function writeOutput(paths: OutputPaths, r: TrainResult, report: string): void {
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.doc, r.best, 'utf-8');
  writeFileSync(paths.report, report, 'utf-8');
}
