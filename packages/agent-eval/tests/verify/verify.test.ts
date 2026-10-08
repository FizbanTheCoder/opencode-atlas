import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installSkill } from '../../src/cli/skill.js';
import { runVerify, type VerifyOptions, type VerifyOutput } from '../../src/cli/verify.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import type { RunResult, TestCaseResult } from '../../src/types.js';
import { EXIT_CODE, compareRuns, overallVerdict } from '../../src/verify/compare.js';
import { commandMarkdown, skillMarkdown, type SkillContext } from '../../src/skill/skill-text.js';

type Status = TestCaseResult['status'];

let tcId = 0;
const tcase = (caseId: string, status: Status, extra: Partial<TestCaseResult> = {}): TestCaseResult => ({
  id: `${caseId}-${++tcId}`,
  caseId,
  status,
  output: status === 'pass' ? 'fine' : 'the agent said something else entirely',
  duration: 1000,
  tokens: { input: 100, output: 50 },
  cost: 0,
  assertions: status === 'pass' ? [{ type: 'contains', expected: 'ok', actual: 'ok', passed: true }] : [{ type: 'contains', expected: '42', actual: 'no idea', passed: false, message: 'output does not contain "42"' }],
  trace: [],
  ...extra,
});

let n = 0;
const run = (suite: string, project: string, cases: Array<[string, Status]>, extra: Partial<RunResult> = {}): RunResult => ({
  runId: `run-${String(++n).padStart(4, '0')}-${suite}`,
  evalSpec: suite,
  suite,
  agent: 'demo',
  timestamp: new Date(Date.UTC(2026, 9, 7, 10, 0, n)),
  project: 'proj',
  projectPath: project,
  git: null,
  totalTokens: { input: 1000, output: 500 },
  totalCost: 0,
  totalDuration: 10_000,
  status: cases.every(([, s]) => s === 'pass') ? 'pass' : 'fail',
  testCases: cases.map(([id, s]) => tcase(id, s)),
  ...extra,
});

describe('compareRuns / overallVerdict', () => {
  it('classifies every case against the baseline: regression, fixed, new, still failing, unchanged', () => {
    const base = run('s', '/p', [['a', 'pass'], ['b', 'fail'], ['c', 'pass'], ['d', 'fail'], ['gone', 'pass']]);
    const cur = run('s', '/p', [['a', 'pass'], ['b', 'pass'], ['c', 'fail'], ['d', 'fail'], ['e', 'fail']]);
    const v = compareRuns(cur, base, { fullSuite: true });
    expect(v.regressions).toEqual(['c']);
    expect(v.fixed).toEqual(['b']);
    expect(v.stillFailing).toEqual(['d']);
    expect(v.newCases).toEqual(['e']);
    expect(v.missing).toEqual(['gone']);
    expect(v.cases.find((c) => c.caseId === 'c')).toMatchObject({ change: 'regression', baselineStatus: 'pass', status: 'fail' });
    expect(v.cases.find((c) => c.caseId === 'c')!.failedAssertions[0]).toMatchObject({ type: 'contains', expected: '42', actual: 'no idea' });
    expect(v.cases.find((c) => c.caseId === 'c')!.outputPreview).toContain('something else');
    expect(v.cases.find((c) => c.caseId === 'a')!.failedAssertions).toEqual([]);
    expect(overallVerdict([v], [])).toBe('regression');
  });

  it('a missing case is only reported when the whole suite ran; manual review overrides the automatic status', () => {
    const base = run('s', '/p', [['a', 'pass'], ['b', 'pass']]);
    const cur = run('s', '/p', [['a', 'pass']]);
    expect(compareRuns(cur, base, { fullSuite: false }).missing).toEqual([]);
    const reviewed = run('s', '/p', [['a', 'pass'], ['b', 'fail']]);
    reviewed.testCases[1] = tcase('b', 'fail', { manualStatus: 'pass' });
    expect(compareRuns(reviewed, base).regressions).toEqual([]);
  });

  it('verdict: pass, fail (no regression), error; flags big jumps in tokens and time without changing the verdict', () => {
    const base = run('s', '/p', [['a', 'pass']]);
    const heavy = run('s', '/p', [['a', 'pass']], { totalTokens: { input: 2000, output: 1000 }, totalDuration: 40_000 });
    const v = compareRuns(heavy, base);
    expect(v.flags.join(' ')).toMatch(/tokens \+100%/);
    expect(v.flags.join(' ')).toMatch(/duration \+300%/);
    expect(overallVerdict([v], [])).toBe('pass');
    expect(overallVerdict([compareRuns(run('s', '/p', [['a', 'fail']]), null)], [])).toBe('fail');
    expect(overallVerdict([compareRuns(run('s', '/p', [['a', 'timeout']]), null)], [])).toBe('error');
    expect(overallVerdict([], [])).toBe('error');
    expect(overallVerdict([v], ['the run of s exited with code 1'])).toBe('error');
    expect([EXIT_CODE.pass, EXIT_CODE.fail, EXIT_CODE.regression, EXIT_CODE.error]).toEqual([0, 1, 1, 2]);
  });

  it('no baseline: every case is new, nothing regressed', () => {
    const v = compareRuns(run('s', '/p', [['a', 'pass'], ['b', 'fail']]), null);
    expect(v.newCases).toEqual(['a', 'b']);
    expect(v.baselineRunId).toBeUndefined();
    expect(v.regressions).toEqual([]);
  });
});

describe('runVerify (the evals are not executed: a stand-in writes the run)', () => {
  let root: string;
  let project: string;
  let evals: string;
  let dbFile: string;
  let saved: string | undefined;

  const SPEC = (agent: string, ids: string[]): string => `agent: ${agent}\ndescription: demo\nlevel: e2e\nmode: standalone\ntest_cases:\n${ids.map((id) => `  - id: ${id}\n    prompt: "q ${id}"\n    assert:\n      - type: contains\n        value: "42"\n`).join('')}`;
  const opts = (o: Partial<VerifyOptions> = {}): VerifyOptions => ({ projectDir: project, evalsDir: evals, baseline: 'last', run: true, tokenPct: '25', durationPct: '50', ...o });
  const seed = (r: RunResult): void => {
    const db = initDatabase(dbFile);
    try {
      insertRun(db, r);
    } finally {
      db.close();
    }
  };
  /** Stands in for `agent-eval run`: stores a run with the given case statuses. */
  const stub = (cases: Array<[string, Status]>, code = 0) => async (suite: { suite: string }): Promise<number> => {
    if (cases.length > 0) seed(run(suite.suite, project, cases, { timestamp: new Date() }));
    return code;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agent-eval-verify-'));
    project = join(root, 'proj');
    evals = join(root, 'evals');
    mkdirSync(join(project, '.opencode'), { recursive: true });
    mkdirSync(evals, { recursive: true });
    dbFile = join(root, 'agent-eval.db');
    saved = process.env['AGENT_EVAL_DB'];
    process.env['AGENT_EVAL_DB'] = dbFile;
    writeFileSync(join(evals, 'checkout.eval.yaml'), SPEC('checkout', ['tc1', 'tc2']));
    writeFileSync(join(evals, 'search.eval.yaml'), SPEC('search', ['s1']));
  });
  afterEach(() => {
    if (saved === undefined) delete process.env['AGENT_EVAL_DB'];
    else process.env['AGENT_EVAL_DB'] = saved;
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  it('reports a regression after a fix: what passed before fails now', async () => {
    seed(run('checkout', resolve(project), [['tc1', 'pass'], ['tc2', 'pass']], { timestamp: new Date(Date.now() - 3_600_000) }));
    const r = (await runVerify(opts({ suite: ['checkout'] }), { runSuite: stub([['tc1', 'pass'], ['tc2', 'fail']]) })) as VerifyOutput;
    expect(r.verdict).toBe('regression');
    expect(r.exitCode).toBe(1);
    expect(r.summary).toMatchObject({ cases: 2, passed: 1, regressions: 1 });
    expect(r.suites[0]!.regressions).toEqual(['tc2']);
    expect(r.suites[0]!.baselineRunId).toBeDefined();
    expect(r.next.join(' ')).toContain('Fix that change, not the eval');
  });

  it('a new eval that does not pass is "fail" (not a regression); one that passes is "pass"', async () => {
    const failing = (await runVerify(opts({ suite: ['search'] }), { runSuite: stub([['s1', 'fail']]) })) as VerifyOutput;
    expect(failing).toMatchObject({ verdict: 'fail', exitCode: 1 });
    expect(failing.suites[0]!.newCases).toEqual(['s1']);
    expect(failing.suites[0]!.baselineRunId).toBeUndefined();
    const passing = (await runVerify(opts({ suite: ['search'] }), { runSuite: stub([['s1', 'pass']]) })) as VerifyOutput;
    expect(passing).toMatchObject({ verdict: 'pass', exitCode: 0 });
    expect(passing.suites[0]!.baselineStatus).toBe('fail'); // the previous run is the baseline ...
    expect(passing.suites[0]!.fixed).toEqual(['s1']); // ... and the case is reported as fixed
  });

  it('--baseline last-pass skips red runs; the run of this verification is never its own baseline', async () => {
    seed(run('checkout', resolve(project), [['tc1', 'pass'], ['tc2', 'pass']], { timestamp: new Date(Date.now() - 7_200_000) }));
    seed(run('checkout', resolve(project), [['tc1', 'fail'], ['tc2', 'fail']], { timestamp: new Date(Date.now() - 3_600_000) }));
    const last = (await runVerify(opts({ suite: ['checkout'] }), { runSuite: stub([['tc1', 'pass'], ['tc2', 'fail']]) })) as VerifyOutput;
    expect(last.suites[0]).toMatchObject({ regressions: [], fixed: ['tc1'], stillFailing: ['tc2'] });
    const lastPass = (await runVerify(opts({ suite: ['checkout'], baseline: 'last-pass' }), { runSuite: stub([['tc1', 'pass'], ['tc2', 'fail']]) })) as VerifyOutput;
    expect(lastPass.suites[0]!.regressions).toEqual(['tc2']);
  });

  it('--no-run compares the newest stored run with the one before it, and runs nothing', async () => {
    seed(run('checkout', resolve(project), [['tc1', 'pass'], ['tc2', 'pass']], { timestamp: new Date(Date.now() - 7_200_000) }));
    seed(run('checkout', resolve(project), [['tc1', 'pass'], ['tc2', 'fail']], { timestamp: new Date(Date.now() - 3_600_000) }));
    let called = 0;
    const r = (await runVerify(opts({ suite: ['checkout'], run: false }), { runSuite: async () => { called++; return 0; } })) as VerifyOutput;
    expect(called).toBe(0);
    expect(r.verdict).toBe('regression');
  });

  it('is an error, with a plain reason, when nothing was selected, a name is unknown, a directory is missing or the run produced nothing', async () => {
    expect(((await runVerify(opts({}))) as VerifyOutput).problems[0]).toContain('Choose what to verify');
    const unknown = (await runVerify(opts({ suite: ['nope'] }))) as VerifyOutput;
    expect(unknown).toMatchObject({ verdict: 'error', exitCode: 2 });
    expect(unknown.problems[0]).toContain('no eval file named "nope"');
    expect(unknown.problems[0]).toContain('checkout, search');
    expect(((await runVerify(opts({ suite: ['checkout'], evalsDir: join(root, 'missing') }))) as VerifyOutput).problems[0]).toContain('does not exist');
    const silent = (await runVerify(opts({ suite: ['checkout'] }), { runSuite: stub([], 1) })) as VerifyOutput;
    expect(silent.verdict).toBe('error');
    expect(silent.problems.join(' ')).toMatch(/exited with code 1/);
    expect(silent.problems.join(' ')).toMatch(/no run was recorded/);
  });

  it('--list shows what would run and runs nothing; --new picks eval files that never ran; --all picks everything', async () => {
    seed(run('checkout', resolve(project), [['tc1', 'pass'], ['tc2', 'pass']]));
    const listed = await runVerify(opts({ all: true, list: true }));
    expect('list' in listed && listed.list.map((s) => s.suite)).toEqual(['checkout', 'search']);
    const fresh = await runVerify(opts({ new: true, list: true }));
    expect('list' in fresh && fresh.list.map((s) => s.suite)).toEqual(['search']);
    expect('list' in listed && listed.list[0]!.cases).toEqual(['tc1', 'tc2']);
  });

  it('--changed picks eval files that are new or modified in git, and says so when the directory is not a repository', async () => {
    const notRepo = (await runVerify(opts({ changed: true }), { runSuite: stub([]) })) as VerifyOutput;
    expect(notRepo.problems.join(' ')).toContain('not inside a git repository');
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: evals, encoding: 'utf8' });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
    expect('list' in (await runVerify(opts({ changed: true, list: true }))) ? 'listed' : 'error').toBe('error'); // nothing changed yet
    writeFileSync(join(evals, 'search.eval.yaml'), SPEC('search', ['s1', 's2']));
    writeFileSync(join(evals, 'brand-new.eval.yaml'), SPEC('brandnew', ['b1']));
    const changed = await runVerify(opts({ changed: true, list: true }));
    expect('list' in changed && changed.list.map((s) => s.suite).sort()).toEqual(['brand-new', 'search']);
  }, 60_000); // several git processes: slow on a loaded Windows machine

  it('an unreadable eval file is reported, not skipped silently', async () => {
    writeFileSync(join(evals, 'broken.eval.yaml'), 'agent: [unclosed');
    const r = (await runVerify(opts({ suite: ['nope'] }))) as VerifyOutput;
    expect(r.problems.join(' ')).toContain('broken.eval.yaml cannot be read');
  });
});

describe('the OpenCode skill', () => {
  const ctx: SkillContext = { cliPath: 'C:\\tools\\agent-eval\\bin\\agent-eval.js', project: 'C:/work/proj', evalsDir: 'C:/work/evals', dbPath: 'C:/work/agent-eval.db', platform: 'win32' };

  it('is a valid OpenCode skill (name + description) with every path filled in and the commands ready to copy', () => {
    const t = skillMarkdown(ctx);
    expect(t.startsWith('---\nname: agent-eval\ndescription: ')).toBe(true);
    expect(t).toContain('node "C:/tools/agent-eval/bin/agent-eval.js" verify --project-dir "C:/work/proj" --evals-dir "C:/work/evals" --json --changed');
    expect(t).toContain('AGENT_EVAL_DB');
    expect(t).toContain('--baseline last-pass');
    expect(t).toContain('Never weaken an eval');
    expect(t).toContain('At most three attempts');
    expect(t).not.toContain('{{');
    expect(skillMarkdown({ ...ctx, platform: 'linux' })).not.toContain('PowerShell');
  });

  it('the command loads the skill and passes the task through', () => {
    const t = commandMarkdown(ctx);
    expect(t).toContain('$ARGUMENTS');
    expect(t).toContain('agent-eval` skill');
  });

  describe('install', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'agent-eval-skill-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const c = (project: string): SkillContext => ({ ...ctx, project, dbPath: join(dir, 'agent-eval.db') });

    it('writes into the project, then reports "up to date"; a different existing file needs --force', () => {
      const project = join(dir, 'proj');
      mkdirSync(project);
      const first = installSkill(c(project), { withCommand: true });
      expect(first[0]).toMatch(/^written/);
      expect(existsSync(join(project, '.opencode', 'skills', 'agent-eval', 'SKILL.md'))).toBe(true);
      expect(existsSync(join(project, '.opencode', 'commands', 'verify-evals.md'))).toBe(true);
      expect(installSkill(c(project), { withCommand: true })[0]).toMatch(/^up to date/);
      writeFileSync(join(project, '.opencode', 'skills', 'agent-eval', 'SKILL.md'), 'edited by hand');
      expect(() => installSkill(c(project), {})).toThrow(/use --force/);
      installSkill(c(project), { force: true });
      expect(readFileSync(join(project, '.opencode', 'skills', 'agent-eval', 'SKILL.md'), 'utf-8')).toContain('name: agent-eval');
    });

    it('never writes into a project marked read-only; --skills-dir and --global go elsewhere', () => {
      const project = join(dir, 'client');
      mkdirSync(project);
      writeFileSync(join(dir, 'agent-eval.projects.json'), JSON.stringify([{ path: project, readOnly: true }]));
      const env = process.env['AGENT_EVAL_PROJECTS'];
      process.env['AGENT_EVAL_PROJECTS'] = join(dir, 'agent-eval.projects.json');
      try {
        expect(() => installSkill(c(project), {})).toThrow(/read-only/);
        expect(existsSync(join(project, '.opencode'))).toBe(false);
        const own = join(dir, 'my-skills');
        installSkill(c(project), { skillsDir: own });
        expect(existsSync(join(own, 'agent-eval', 'SKILL.md'))).toBe(true);
        expect(() => installSkill(c(project), { skillsDir: own, withCommand: true })).toThrow(/not with --skills-dir/);
        const xdg = join(dir, 'xdg');
        installSkill(c(project), { global: true, withCommand: true }, { ...process.env, XDG_CONFIG_HOME: xdg });
        expect(existsSync(join(xdg, 'opencode', 'skills', 'agent-eval', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(xdg, 'opencode', 'commands', 'verify-evals.md'))).toBe(true);
      } finally {
        if (env === undefined) delete process.env['AGENT_EVAL_PROJECTS'];
        else process.env['AGENT_EVAL_PROJECTS'] = env;
      }
    });
  });
});
