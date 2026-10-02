import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import { runExportAtlas, resolveEvalsDirForExport, type ExportAtlasIo } from '../../src/cli/export-atlas.js';
import type { RunResult } from '../../src/types.js';
import type { AtlasRuntime } from '../../src/instrument/atlas-runtime.js';

function makeRun(projectPath: string, partial: Partial<RunResult> & Pick<RunResult, 'runId' | 'agent' | 'timestamp'>): RunResult {
  return {
    evalSpec: 'x.eval.yaml',
    git: { branch: 'main', commit: 'abc', dirty: false },
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 1,
    status: 'pass',
    projectPath,
    project: 'proj',
    testCases: [
      {
        id: `${partial.runId}-1`,
        caseId: 'c1',
        status: 'pass',
        output: '',
        duration: 1,
        tokens: { input: 1, output: 1 },
        cost: 0,
        assertions: [],
        trace: [{ timestamp: 1, type: 'subagent', name: 'wizard-qualify', agent: 'wizard-qualify', duration: 0 }],
      },
    ],
    ...partial,
  };
}

describe('export-atlas (runExportAtlas)', () => {
  let dir: string;
  let project: string;
  let dbPath: string;
  const lines: string[] = [];
  const warns: string[] = [];
  const io: ExportAtlasIo = { log: (l) => lines.push(l), warn: (l) => warns.push(l) };

  beforeEach(() => {
    lines.length = 0;
    warns.length = 0;
    dir = join(tmpdir(), `export-atlas-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    project = join(dir, 'proj');
    dbPath = join(dir, 'eval.db');
    mkdirSync(join(project, '.opencode', 'agents', 'wizard'), { recursive: true });
    mkdirSync(join(project, '.opencode', 'skills', 'guard'), { recursive: true });
    mkdirSync(join(project, 'evals'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'agents', 'wizard.md'), '---\ndescription: orchestrator\npermission:\n  task:\n    "wizard-qualify": allow\n---\nUse the `guard` skill, delegate to @wizard-qualify.\n');
    writeFileSync(join(project, '.opencode', 'agents', 'wizard', 'wizard-qualify.md'), '---\ndescription: qualify\nmode: subagent\n---\n');
    writeFileSync(join(project, '.opencode', 'agents', 'lonely.md'), '---\ndescription: never tested\n---\n');
    writeFileSync(join(project, '.opencode', 'skills', 'guard', 'SKILL.md'), '---\nname: guard\ndescription: g\n---\n');
    writeFileSync(join(project, 'evals', 'wizard.eval.yaml'), 'agent: wizard\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: invocation\n        expect_subagents: [wizard-qualify]\n');
    writeFileSync(join(project, 'evals', 'broken.eval.yaml'), 'test_cases: []\n');
    writeFileSync(join(project, 'evals', 'phantom.eval.yaml'), 'agent: phantom\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n');

    const db = initDatabase(dbPath);
    insertRun(db, makeRun(project, { runId: 'r1', agent: 'wizard', suite: 'wizard', timestamp: new Date('2026-09-01T00:00:00Z'), usedAgents: ['wizard', 'wizard-qualify'], usedSkills: ['guard'] }));
    insertRun(db, makeRun(project, { runId: 'r2', agent: 'wizard', suite: 'wizard', timestamp: new Date('2026-09-02T00:00:00Z'), usedAgents: ['wizard'], git: { branch: 'feature', commit: 'c', dirty: false } }));
    db.close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes atlas-runtime.json with runtime, coverage and unmatched names; reports problems visibly', async () => {
    const out = join(dir, 'out', 'runtime.json');
    const result = await runExportAtlas({ project, out, db: dbPath, branch: 'all', cwd: dir }, io);

    expect(existsSync(out)).toBe(true);
    const rt = JSON.parse(readFileSync(out, 'utf-8')) as AtlasRuntime;
    expect(rt.version).toBe(1);
    expect(rt.window).toMatchObject({ runs: 2 });
    expect(rt.window.branch).toBeUndefined();
    expect(rt.nodes['agent:wizard']!.runtime!.invocations).toBe(2);
    expect(rt.nodes['agent:wizard/wizard-qualify']!.runtime!.runIds).toEqual(['r1', 'r2']);
    expect(rt.nodes['skill:guard']!.runtime!.runIds).toEqual(['r1']);
    expect(rt.edges['agent:wizard->agent:wizard/wizard-qualify']!.invocations).toBe(2);
    expect(rt.nodes['agent:wizard']!.evals).toMatchObject({ specs: ['evals/wizard.eval.yaml'], cases: 1 });
    expect(rt.nodes['agent:wizard']!.evals!.lastRun).toMatchObject({ runId: 'r2', status: 'pass', passRate: 1 });
    expect(rt.nodes['agent:wizard/wizard-qualify']!.evals).toMatchObject({ indirect: true, indirectSpecs: ['evals/wizard.eval.yaml'] });
    expect(rt.unmatched).toEqual([{ name: 'phantom', kind: 'agent', invocations: 0, source: 'evals', specs: ['evals/phantom.eval.yaml'] }]);

    expect(result.summary.uncovered).toEqual(['agent:lonely', 'skill:guard']);
    expect(result.warnings.some((w) => w.includes('broken.eval.yaml'))).toBe(true);
    expect(lines.some((l) => l.startsWith('unmatched:'))).toBe(true);
    // three states, printed as such: wizard has its own spec, wizard-qualify is only expected by it, lonely + guard have nothing
    expect(result.summary).toMatchObject({ nodesCovered: 1, nodesStubOnly: 0, nodesIndirectOnly: 1 });
    expect(lines.some((l) => l.startsWith('coverage:') && l.includes('1 own, 0 stub, 1 indirect, 2 none'))).toBe(true);
  });

  it('filters by branch and --since and explains an empty window', async () => {
    const r1 = await runExportAtlas({ project, out: '-', db: dbPath, branch: 'feature', cwd: dir }, io);
    expect(r1.runtime.window).toMatchObject({ runs: 1, branch: 'feature' });
    expect(r1.runtime.nodes['agent:wizard']!.runtime!.runIds).toEqual(['r2']);

    const r2 = await runExportAtlas({ project, out: '-', db: dbPath, branch: 'nope', cwd: dir }, io);
    expect(r2.runtime.window.runs).toBe(0);
    expect(r2.warnings.some((w) => w.includes('no runs on branch "nope"') && w.includes('feature (1)') && w.includes('main (1)'))).toBe(true);

    const r3 = await runExportAtlas({ project, out: '-', db: dbPath, branch: 'all', since: '2026-09-02T00:00:00Z', cwd: dir }, io);
    expect(r3.runtime.window).toMatchObject({ runs: 1, since: '2026-09-02T00:00:00.000Z' });
  });

  it('accepts a project name recorded in the DB and rejects unknown ones', async () => {
    const r = await runExportAtlas({ project: 'proj', out: '-', db: dbPath, branch: 'all', cwd: dir }, io);
    expect(r.runtime.window.runs).toBe(2);
    await expect(runExportAtlas({ project: 'does-not-exist', out: '-', db: dbPath, cwd: dir }, io)).rejects.toThrow(/neither a directory nor a project name/);
  });

  it('warns when the database is missing and still exports coverage', async () => {
    const r = await runExportAtlas({ project, out: '-', db: join(dir, 'missing.db'), branch: 'all', cwd: dir }, io);
    expect(r.warnings[0]).toMatch(/no eval database/);
    expect(r.runtime.window.runs).toBe(0);
    expect(r.runtime.nodes['agent:wizard']!.evals!.specs).toEqual(['evals/wizard.eval.yaml']);
  });

  it('merges the runs of several databases (S23): de-duplicated by run id, newest first, a database without runs only warns', async () => {
    const olderDb = join(dir, 'older.db');
    const otherDb = join(dir, 'other.db');
    const a = initDatabase(olderDb);
    // r1 exists in both databases (same run id) and must be counted once; r0 is only in the older one
    insertRun(a, makeRun(project, { runId: 'r0', agent: 'wizard', suite: 'wizard', timestamp: new Date('2026-08-01T00:00:00Z'), usedAgents: ['wizard'] }));
    insertRun(a, makeRun(project, { runId: 'r1', agent: 'wizard', suite: 'wizard', timestamp: new Date('2026-09-01T00:00:00Z'), usedAgents: ['wizard', 'wizard-qualify'] }));
    a.close();
    initDatabase(otherDb).close(); // knows nothing about the project

    const r = await runExportAtlas({ project, out: '-', db: [dbPath, olderDb, otherDb], branch: 'all', cwd: dir }, io);
    expect(r.runtime.window.runs).toBe(3);
    expect(r.runtime.nodes['agent:wizard']!.runtime!.runIds).toEqual(['r0', 'r1', 'r2']);
    expect(r.warnings.some((w) => w.includes('no runs recorded for') && w.includes('other.db'))).toBe(true);
    expect(lines.some((l) => l.startsWith('db:') && l.includes('runs: 2 + 2 + 0') && l.includes('duplicates merged'))).toBe(true);

    // a single --db behaves exactly as before, and an unknown project is still an error naming every database
    const one = await runExportAtlas({ project, out: '-', db: dbPath, branch: 'all', cwd: dir }, io);
    expect(one.runtime.window.runs).toBe(2);
    await expect(runExportAtlas({ project: 'does-not-exist', out: '-', db: [dbPath, olderDb], cwd: dir }, io)).rejects.toThrow(/eval\.db, .*older\.db/);
  });

  it('resolveEvalsDirForExport prefers the flag, then <project>/evals, then config', () => {
    expect(resolveEvalsDirForExport({ evalsDir: 'x', projectRoot: project, configEvalsDir: './evals', cwd: dir })).toBe(join(dir, 'x'));
    expect(resolveEvalsDirForExport({ projectRoot: project, configEvalsDir: './nope', cwd: dir })).toBe(join(project, 'evals'));
    expect(resolveEvalsDirForExport({ projectRoot: join(dir, 'empty'), configEvalsDir: './nope', cwd: dir })).toBeUndefined();
  });
});
