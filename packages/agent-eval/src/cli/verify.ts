import { Command } from 'commander';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { initDatabase } from '../storage/database.js';
import { getRun, listRuns } from '../storage/runs.js';
import type { RunResult } from '../types.js';
import { EXIT_CODE, compareRuns, overallVerdict, type SuiteVerdict, type Verdict } from '../verify/compare.js';
import { listSuites, selectChanged, selectNamed, type SuiteFile } from '../verify/select.js';
import { resolveDbPath } from './db-path.js';
import { assertDirExists, resolveEvalsDir, resolveProjectDir } from './run-paths.js';

/**
 * `agent-eval verify`: run evals and answer, in a form an agent can act on, two questions: do they pass, and did anything that
 * passed before stop passing (a regression after a fix)? It starts the normal `run` for each selected eval file, then reads the
 * stored runs and compares each with the previous run of the same eval file in the same project.
 */

export interface VerifyOptions {
  projectDir?: string;
  evalsDir?: string;
  suite?: string[];
  case?: string;
  tag?: string;
  changed?: string | boolean;
  new?: boolean;
  all?: boolean;
  baseline: string;
  run: boolean;
  list?: boolean;
  json?: boolean;
  runner?: string;
  runnerModel?: string;
  judgeProvider?: string;
  judgeModel?: string;
  repeats?: string;
  isolation?: string;
  parallel?: string;
  tokenPct: string;
  durationPct: string;
}

export interface VerifyOutput {
  verdict: Verdict;
  exitCode: number;
  project: string;
  evalsDir: string;
  baseline: string;
  selected: string[];
  suites: SuiteVerdict[];
  summary: { cases: number; passed: number; regressions: number; fixed: number; newCases: number; stillFailing: number };
  problems: string[];
  next: string[];
}

export interface VerifyListing {
  list: Array<{ suite: string; file: string; cases: string[] }>;
  problems: string[];
}

export interface VerifyIo {
  /** Runs one eval file and returns the exit code (default: a child `agent-eval run`). */
  runSuite?: (suite: SuiteFile, opts: VerifyOptions, project: string, evalsDir: string) => Promise<number>;
  /** Progress lines (default: none). */
  log?: (line: string) => void;
}

const NEXT: Record<Verdict, string[]> = {
  pass: ['Everything selected passes and nothing regressed. Report the result; nothing else to do.'],
  regression: [
    'Something that passed before fails now: the last change to the agent / skill / prompt most likely broke it. Fix that change, not the eval.',
    'Read failedAssertions of each regression: they say what was expected and what the agent did.',
    'Run `verify` again for the same suite(s). Stop after three attempts and report what is still failing instead of loosening the eval.',
  ],
  fail: [
    'Nothing regressed, but at least one case does not pass. For a new eval: decide whether the agent is wrong or the expectation is too strict or too vague, from failedAssertions and outputPreview.',
    'Change the eval only when the expectation itself is wrong, and say so in the report. Otherwise fix the agent / skill and run `verify` again.',
    'Stop after three attempts and report what is still failing.',
  ],
  error: [
    'The evals could not run properly (runner error, timeout, or nothing was produced): this says nothing about the agent.',
    'Check `agent-eval providers doctor` and that the opencode CLI works, then run `verify` again. Report the problem if it persists.',
  ],
};

function runSuiteChild(cliPath: string, suite: SuiteFile, opts: VerifyOptions, project: string, evalsDir: string, quiet: boolean): Promise<number> {
  const args = [cliPath, 'run', '--spec', suite.suite, '--project-dir', project, '--evals-dir', evalsDir];
  if (opts.case) args.push('--case', opts.case);
  if (opts.tag) args.push('--tag', opts.tag);
  if (opts.runner) args.push('--runner', opts.runner);
  if (opts.runnerModel) args.push('--runner-model', opts.runnerModel);
  if (opts.judgeProvider) args.push('--judge-provider', opts.judgeProvider);
  if (opts.judgeModel) args.push('--judge-model', opts.judgeModel);
  if (opts.repeats) args.push('--repeats', opts.repeats);
  if (opts.isolation) args.push('--isolation', opts.isolation);
  if (opts.parallel) args.push('--parallel', opts.parallel);
  return new Promise((done) => {
    // with --json the progress of the runs goes to stderr, so stdout stays one JSON document
    const child = spawn(process.execPath, args, { stdio: ['ignore', quiet ? process.stderr : 'inherit', 'inherit'], windowsHide: true });
    child.on('error', () => done(127));
    child.on('close', (code) => done(code ?? 1));
  });
}

function pickBaseline(db: ReturnType<typeof initDatabase>, suite: string, project: string, which: string, before?: Date): RunResult | null {
  if (which !== 'last' && which !== 'last-pass') return getRun(db, which);
  const rows = listRuns(db, { suite, project, limit: 40 }).filter((r) => !before || new Date(r.timestamp) < before);
  const row = which === 'last-pass' ? rows.find((r) => r.status === 'pass') : rows[0];
  return row ? getRun(db, row.run_id) : null;
}

const failed = (opts: VerifyOptions, message: string): VerifyOutput => ({
  verdict: 'error',
  exitCode: 2,
  project: '',
  evalsDir: '',
  baseline: opts.baseline,
  selected: [],
  suites: [],
  summary: { cases: 0, passed: 0, regressions: 0, fixed: 0, newCases: 0, stillFailing: 0 },
  problems: [message],
  next: NEXT.error,
});

/** The whole verification as a function: nothing is printed and no exit code is set, so tests and other tools can use it. */
export async function runVerify(opts: VerifyOptions, io: VerifyIo = {}): Promise<VerifyOutput | VerifyListing> {
  const config = loadConfig();
  const project = resolveProjectDir(opts.projectDir ?? '.')!;
  let evalsDir: string;
  try {
    evalsDir = resolveEvalsDir(config.evals_dir, opts.evalsDir);
    assertDirExists(evalsDir, 'evals directory');
    assertDirExists(project, 'project directory');
  } catch (err) {
    return failed(opts, err instanceof Error ? err.message : String(err));
  }
  if (!opts.suite?.length && opts.changed === undefined && !opts.new && !opts.all) return failed(opts, 'Choose what to verify: --suite <name>, --changed, --new or --all.');

  const listing = listSuites(evalsDir);
  const problems: string[] = listing.broken.map((b) => `${b.file} cannot be read: ${b.error}`);
  const chosen = new Map<string, SuiteFile>();
  if (opts.suite?.length) {
    const { suites, unknown } = selectNamed(listing, opts.suite);
    suites.forEach((s) => chosen.set(s.suite, s));
    for (const u of unknown) problems.push(`no eval file named "${u}" in ${evalsDir} (available: ${listing.suites.map((s) => s.suite).join(', ') || 'none'})`);
  }
  if (opts.changed !== undefined) {
    const { suites, note } = await selectChanged(evalsDir, listing, typeof opts.changed === 'string' ? opts.changed : undefined);
    suites.forEach((s) => chosen.set(s.suite, s));
    if (note) problems.push(note);
  }
  const db0 = initDatabase(resolveDbPath({ configStorage: config.storage }));
  if (opts.new) for (const s of listing.suites) if (listRuns(db0, { suite: s.suite, project, limit: 1 }).length === 0) chosen.set(s.suite, s);
  if (opts.all) listing.suites.forEach((s) => chosen.set(s.suite, s));
  const selected = [...chosen.values()];

  if (selected.length === 0) {
    db0.close();
    return failed(opts, problems.length ? problems.join('\n') : 'Nothing to verify: no eval file matches the selection (is the eval file saved in the evals directory?).');
  }
  if (opts.list) {
    db0.close();
    return { list: selected.map((s) => ({ suite: s.suite, file: s.file, cases: s.caseIds })), problems };
  }

  // baselines are fixed before anything runs, so a run can never be its own baseline
  const started = new Date();
  const baselines = new Map<string, RunResult | null>();
  const latest = new Map<string, RunResult | null>();
  for (const s of selected) {
    if (opts.run) baselines.set(s.suite, pickBaseline(db0, s.suite, project, opts.baseline));
    else {
      const rows = listRuns(db0, { suite: s.suite, project, limit: 1 });
      const newest = rows[0] ? getRun(db0, rows[0].run_id) : null;
      latest.set(s.suite, newest);
      baselines.set(s.suite, newest ? pickBaseline(db0, s.suite, project, opts.baseline, new Date(newest.timestamp)) : null);
    }
  }
  db0.close();

  if (opts.run) {
    const runOne = io.runSuite ?? ((suite, o, p, e) => runSuiteChild(resolve(process.argv[1]!), suite, o, p, e, o.json === true));
    for (const s of selected) {
      io.log?.(`\n▶ verifying ${s.suite} …`);
      const code = await runOne(s, opts, project, evalsDir);
      if (code !== 0) problems.push(`the run of ${s.suite} exited with code ${code}${code === 127 ? ' (could not start agent-eval)' : ''}`);
    }
  }

  const db = initDatabase(resolveDbPath({ configStorage: config.storage }));
  const suites: SuiteVerdict[] = [];
  const wholeSuite = !opts.case && !opts.tag;
  for (const s of selected) {
    const runs = opts.run
      ? listRuns(db, { suite: s.suite, project }).filter((r) => new Date(r.timestamp) >= started).map((r) => getRun(db, r.run_id)).filter((r): r is RunResult => r !== null)
      : [latest.get(s.suite)].filter((r): r is RunResult => !!r);
    if (runs.length === 0) problems.push(`${s.suite}: no run was recorded${opts.run ? '' : ' (nothing stored yet for this project)'}`);
    for (const r of runs) suites.push(compareRuns(r, baselines.get(s.suite) ?? null, { tokenPct: Number(opts.tokenPct), durationPct: Number(opts.durationPct), fullSuite: wholeSuite }));
  }
  db.close();

  const verdict = overallVerdict(suites, problems);
  const count = (pick: (s: SuiteVerdict) => number): number => suites.reduce((n, s) => n + pick(s), 0);
  return {
    verdict,
    exitCode: EXIT_CODE[verdict],
    project,
    evalsDir,
    baseline: opts.baseline,
    selected: selected.map((s) => s.suite),
    suites,
    summary: {
      cases: count((s) => s.cases.length),
      passed: count((s) => s.cases.filter((c) => c.status === 'pass').length),
      regressions: count((s) => s.regressions.length),
      fixed: count((s) => s.fixed.length),
      newCases: count((s) => s.newCases.length),
      stillFailing: count((s) => s.stillFailing.length),
    },
    problems,
    next: NEXT[verdict],
  };
}

function printText(v: VerifyOutput): void {
  const icon = { pass: '✓', fail: '✗', regression: '✗', error: '!' }[v.verdict];
  console.log(`\n${icon} verdict: ${v.verdict.toUpperCase()}  (${v.selected.length} eval file(s): ${v.selected.join(', ')})`);
  for (const s of v.suites) {
    const base = s.baselineRunId ? `baseline ${s.baselineRunId.slice(0, 8)} (${s.baselineStatus})` : 'no baseline (first run)';
    console.log(`\n  ${s.suite}: ${s.runStatus}  run ${s.runId.slice(0, 8)}, ${base}`);
    console.log(`    tokens ${s.tokens.current.toLocaleString()}${s.tokens.deltaPct !== undefined ? ` (${s.tokens.deltaPct >= 0 ? '+' : ''}${s.tokens.deltaPct}%)` : ''}, ${(s.durationMs.current / 1000).toFixed(1)} s`);
    for (const c of s.cases) {
      const mark = c.change === 'regression' ? '✗ REGRESSION' : c.change === 'fixed' ? '✓ fixed' : c.change === 'new' ? (c.status === 'pass' ? '✓ new' : '✗ new') : c.change === 'still-failing' ? '✗ still failing' : '✓';
      console.log(`    ${mark.padEnd(16)} ${c.caseId}${c.status !== 'pass' && c.status !== 'fail' ? ` (${c.status})` : ''}`);
      for (const a of c.failedAssertions) console.log(`        - ${a.type}: ${a.message ?? `expected ${a.expected ?? '?'}, got ${a.actual ?? '?'}`}`);
    }
    for (const f of s.flags) console.log(`    note: ${f}`);
  }
  for (const p of v.problems) console.log(`\n  problem: ${p}`);
  console.log('\nNext:');
  for (const n of v.next) console.log(`  - ${n}`);
}

export const verifyCommand = new Command('verify')
  .description('Run evals and say plainly whether they pass and whether anything that passed before now fails (for people and for agents)')
  .option('--project-dir <path>', 'Project (the folder with .opencode/) the evals test; default: the current directory')
  .option('--evals-dir <path>', 'Directory with the *.eval.yaml files (overrides config evals_dir)')
  .option('--suite <name...>', 'Eval file(s) to verify (file name with or without .eval.yaml)')
  .option('--case <id>', 'Only this test case (with --suite)')
  .option('--tag <tag>', 'Only test cases with this tag')
  .option('--changed [ref]', 'Eval files that are new or modified in git (working tree), plus changed since <ref> when given')
  .option('--new', 'Eval files that have never run for this project')
  .option('--all', 'Every eval file in the directory')
  .option('--baseline <which>', 'Compare with: last (previous run of the same eval file), last-pass, or a run id', 'last')
  .option('--no-run', 'Do not run anything: compare the newest stored run of each selected eval file with its baseline')
  .option('--list', 'Only show which eval files would be verified')
  .option('--json', 'Print one JSON document (verdict, per-case results, next steps) instead of text')
  .option('--runner <backend>', 'Runner backend (see `agent-eval run --help`)')
  .option('--runner-model <id>', 'Model for the runner (provider/model)')
  .option('--judge-provider <id>', 'Provider for model-judged assertions')
  .option('--judge-model <id>', 'Model for the judge provider')
  .option('--repeats <n>', 'Override the repeat count of all test cases')
  .option('--isolation <mode>', 'none | worktree | copy')
  .option('--parallel <n>', 'Concurrent test-case executions (needs isolation)')
  .option('--token-pct <n>', 'Flag a token increase above this percentage', '25')
  .option('--duration-pct <n>', 'Flag a duration increase above this percentage', '50')
  .addHelpText('after', '\nExit codes: 0 everything passes, 1 a case fails or regressed, 2 the evals could not run / nothing selected / bad usage.\nExamples:\n  agent-eval verify --project-dir ./proj --evals-dir ./evals --changed --json\n  agent-eval verify --project-dir ./proj --suite checkout --baseline last-pass\n')
  .action(async (opts: VerifyOptions) => {
    const json = opts.json === true;
    const r = await runVerify(opts, { log: json ? () => undefined : (l) => console.log(l) });
    if ('list' in r) {
      if (json) console.log(JSON.stringify({ selected: r.list, problems: r.problems }, null, 2));
      else for (const s of r.list) console.log(`${s.suite}  (${s.cases.length} case(s): ${s.cases.join(', ')})`);
      return;
    }
    if (json) console.log(JSON.stringify(r, null, 2));
    else if (r.selected.length === 0) console.error(r.problems.join('\n'));
    else printText(r);
    process.exitCode = r.exitCode;
  });
