import { describe, it, expect } from 'vitest';
import type { EvalSpec, RunResult, TestCaseResult, TraceEntry } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import {
  buildAtlasRuntime,
  findProject,
  loadRunsForProject,
  branchesForProject,
  normalizeProjectPath,
  specDisplayPath,
  summarizeAtlasRuntime,
  isStubSpec,
  type EvalSpecEntry,
} from '../../src/instrument/atlas-runtime.js';
import { smallGraph } from '../discovery/atlas-adapter.test.js';

const T = (iso: string) => new Date(iso);

function tc(id: string, status: TestCaseResult['status'], trace: TraceEntry[] = [], manualStatus?: 'pass' | 'fail'): TestCaseResult {
  return {
    id,
    caseId: id,
    status,
    output: '',
    duration: 1,
    tokens: { input: 1, output: 1 },
    cost: 0,
    assertions: [],
    trace,
    manualStatus: manualStatus ?? null,
  };
}

const sub = (name: string): TraceEntry => ({ timestamp: 1, type: 'subagent', name, agent: name, duration: 0 });
const task = (name: string): TraceEntry => ({ timestamp: 1, type: 'tool_call', name: 'task', input: JSON.stringify({ subagent_type: name }), duration: 0 });
const read = (p: string): TraceEntry => ({ timestamp: 1, type: 'file_read', name: 'read', input: p, duration: 0 });

function run(partial: Partial<RunResult> & Pick<RunResult, 'runId' | 'agent' | 'timestamp'>): RunResult {
  return {
    evalSpec: `${partial.suite ?? partial.agent}.eval.yaml`,
    git: { branch: 'main', commit: 'abc', dirty: false },
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 1,
    status: 'pass',
    testCases: [tc(`${partial.runId}-1`, 'pass')],
    projectPath: 'C:\\proj',
    project: 'proj',
    ...partial,
  };
}

function spec(file: string, s: Partial<EvalSpec>): EvalSpecEntry {
  return {
    file,
    spec: { test_cases: [{ id: 'c1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }], sourceFile: file.split('/').pop()!, ...s },
  };
}

describe('buildAtlasRuntime — runtime from runs', () => {
  const graph = smallGraph();
  const runs: RunResult[] = [
    // standalone orchestrator run: delegates to qualify (subtask part) and runner (task tool), loads a skill
    run({
      runId: 'r1',
      agent: 'test-wizard',
      suite: 'test-wizard-vlinks',
      timestamp: T('2026-09-11T10:00:00Z'),
      usedAgents: ['test-wizard', 'test-wizard-qualify'],
      usedSkills: [],
      testCases: [
        tc('r1-1', 'pass', [sub('test-wizard-qualify'), read('C:\\proj\\.opencode\\skills\\gauge-spec-guard\\SKILL.md')]),
        tc('r1-2', 'fail', [task('test-wizard-runner'), sub('unknown-helper')]),
      ],
      status: 'fail',
    }),
    // subagent-mode run via parent
    run({
      runId: 'r2',
      agent: 'test-wizard-qualify',
      parent: 'test-wizard',
      mode: 'subagent',
      suite: 'test-wizard-qualify-delegate',
      timestamp: T('2026-09-12T10:00:00Z'),
      usedAgents: ['test-wizard', 'test-wizard-qualify'],
      testCases: [tc('r2-1', 'pass', [sub('test-wizard-qualify')])],
    }),
    // command-mode run: primary agent comes from the command's frontmatter (D10 edge)
    run({
      runId: 'r3',
      agent: 'opsx-apply',
      command: 'opsx-apply',
      mode: 'command',
      suite: 'opsx-apply',
      timestamp: T('2026-09-13T10:00:00Z'),
      usedAgents: ['test-wizard'],
      usedCommands: ['opsx-apply'],
      testCases: [tc('r3-1', 'pass', [sub('test-wizard-runner')])],
    }),
  ];
  const rt = buildAtlasRuntime({ graph, runs, specs: [], now: () => '2026-10-01T00:00:00.000Z' });

  it('counts node invocations per run and maps short names to atlas ids', () => {
    expect(rt.nodes['agent:test-wizard']!.runtime).toEqual({ invocations: 3, lastSeen: '2026-09-13T10:00:00.000Z', runIds: ['r1', 'r2', 'r3'] });
    expect(rt.nodes['agent:test-wizard/test-wizard-qualify']!.runtime).toEqual({ invocations: 2, lastSeen: '2026-09-12T10:00:00.000Z', runIds: ['r1', 'r2'] });
    expect(rt.nodes['agent:test-wizard/test-wizard-runner']!.runtime!.runIds).toEqual(['r1', 'r3']);
    expect(rt.nodes['skill:gauge-spec-guard']!.runtime!.runIds).toEqual(['r1']);
    expect(rt.nodes['command:opsx-apply']!.runtime!.runIds).toEqual(['r3']);
  });

  it('derives agent→subagent / agent→skill call edges from traces (parent or command agent as source)', () => {
    expect(Object.keys(rt.edges)).toEqual([
      'agent:test-wizard->agent:test-wizard/test-wizard-qualify',
      'agent:test-wizard->agent:test-wizard/test-wizard-runner',
      'agent:test-wizard->skill:gauge-spec-guard',
    ]);
    expect(rt.edges['agent:test-wizard->agent:test-wizard/test-wizard-qualify']).toEqual({ invocations: 2, lastSeen: '2026-09-12T10:00:00.000Z', runIds: ['r1', 'r2'] });
    expect(rt.edges['agent:test-wizard->agent:test-wizard/test-wizard-runner']!.runIds).toEqual(['r1', 'r3']);
  });

  it('reports names it could not map', () => {
    expect(rt.unmatched).toEqual([{ name: 'unknown-helper', kind: 'agent', invocations: 1, source: 'runs' }]);
  });

  it('fills the window and header', () => {
    expect(rt).toMatchObject({ version: 1, source: 'agent-eval', projectRoot: 'C:/proj', generatedAt: '2026-10-01T00:00:00.000Z' });
    expect(rt.window).toEqual({ runs: 3, from: '2026-09-11T10:00:00.000Z', to: '2026-09-13T10:00:00.000Z' });
  });

  it('records the branch / since filters in the window', () => {
    const r = buildAtlasRuntime({ graph, runs: [], specs: [], branch: 'main', since: '2026-01-01T00:00:00.000Z' });
    expect(r.window).toEqual({ runs: 0, branch: 'main', since: '2026-01-01T00:00:00.000Z' });
    expect(r.nodes).toEqual({});
  });
});

describe('buildAtlasRuntime — eval coverage from specs', () => {
  const graph = smallGraph();
  const specs: EvalSpecEntry[] = [
    spec('evals/test-wizard-vlinks.eval.yaml', {
      agent: 'test-wizard',
      test_cases: [
        { id: 'a', prompt: 'p', assert: [{ type: 'invocation', expect_subagents: ['test-wizard-runner'], expect_skills: ['gauge-spec-guard'] }] },
        { id: 'b', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] },
      ],
    }),
    spec('evals/test-wizard-qualify-delegate.eval.yaml', { agent: 'test-wizard-qualify', parent: 'test-wizard', mode: 'subagent' }),
    spec('evals/opsx-apply.eval.yaml', { command: 'opsx-apply', mode: 'command' }),
    spec('evals/ghost.eval.yaml', { agent: 'ghost-agent', test_cases: [{ id: 'g', prompt: 'p', assert: [{ type: 'invocation', expect_commands: ['nope'] }] }] }),
  ];
  const runs: RunResult[] = [
    run({ runId: 'old', agent: 'test-wizard', suite: 'test-wizard-vlinks', timestamp: T('2026-09-01T00:00:00Z'), status: 'pass' }),
    run({
      runId: 'new',
      agent: 'test-wizard',
      suite: 'test-wizard-vlinks',
      timestamp: T('2026-09-02T00:00:00Z'),
      status: 'fail',
      testCases: [tc('n-1', 'pass'), tc('n-2', 'fail'), tc('n-3', 'fail', [], 'pass'), tc('n-4', 'error')],
    }),
    run({ runId: 'q', agent: 'test-wizard-qualify', parent: 'test-wizard', mode: 'subagent', suite: 'test-wizard-qualify-delegate', timestamp: T('2026-09-03T00:00:00Z') }),
  ];
  const rt = buildAtlasRuntime({ graph, runs, specs });

  it('direct coverage: specs, case count and the newest run with pass rate (manual overrides honoured)', () => {
    const w = rt.nodes['agent:test-wizard']!.evals!;
    expect(w.specs).toEqual(['evals/test-wizard-vlinks.eval.yaml']);
    expect(w.cases).toBe(2);
    expect(w.indirect).toBeUndefined();
    expect(w.indirectSpecs).toEqual(['evals/opsx-apply.eval.yaml', 'evals/test-wizard-qualify-delegate.eval.yaml']);
    expect(w.lastRun).toEqual({ runId: 'new', status: 'fail', passRate: 0.5, timestamp: '2026-09-02T00:00:00.000Z', cases: 4, passed: 2, spec: 'evals/test-wizard-vlinks.eval.yaml' });
  });

  it('indirect coverage: parent, expect_* assertions and the command agent are marked indirect', () => {
    const runner = rt.nodes['agent:test-wizard/test-wizard-runner']!.evals!;
    expect(runner).toMatchObject({ specs: [], cases: 0, indirect: true, indirectSpecs: ['evals/test-wizard-vlinks.eval.yaml'] });
    // last run falls back to the indirect spec's newest run
    expect(runner.lastRun?.runId).toBe('new');
    expect(rt.nodes['skill:gauge-spec-guard']!.evals).toMatchObject({ indirect: true, indirectSpecs: ['evals/test-wizard-vlinks.eval.yaml'] });
    const qualify = rt.nodes['agent:test-wizard/test-wizard-qualify']!.evals!;
    expect(qualify.specs).toEqual(['evals/test-wizard-qualify-delegate.eval.yaml']);
    expect(qualify.lastRun?.runId).toBe('q');
    expect(rt.nodes['command:opsx-apply']!.evals).toMatchObject({ specs: ['evals/opsx-apply.eval.yaml'], cases: 1 });
    expect(rt.nodes['command:opsx-apply']!.evals!.lastRun).toBeUndefined();
  });

  it('specs that target or expect unknown names are reported as unmatched (source evals)', () => {
    expect(rt.unmatched).toEqual([
      { name: 'ghost-agent', kind: 'agent', invocations: 0, source: 'evals', specs: ['evals/ghost.eval.yaml'] },
      { name: 'nope', kind: 'command', invocations: 0, source: 'evals', specs: ['evals/ghost.eval.yaml'] },
    ]);
  });

  it('summarises coverage as three states: own specs (nodesCovered), indirect only, uncovered', () => {
    const s = summarizeAtlasRuntime(graph, rt);
    expect(s.runs).toBe(3);
    // 5 nodes carry evals: 3 with a spec of their own + 2 reached only through another spec — indirect is NOT "covered"
    expect(s.nodesCovered).toBe(3);
    expect(s.nodesStubOnly).toBe(0);
    expect(s.nodesIndirectOnly).toBe(2);
    expect(Object.values(rt.nodes).filter((n) => n.evals).length).toBe(s.nodesCovered + s.nodesStubOnly + s.nodesIndirectOnly);
    expect(s.nodesFailing).toEqual(['agent:test-wizard', 'agent:test-wizard/test-wizard-runner', 'skill:gauge-spec-guard']);
    expect(s.uncovered).toEqual(['agent:a/dup', 'agent:b/dup', 'skill:coding-conventions']);
    expect(s.unmatched).toHaveLength(2);
  });
});

describe('loaders', () => {
  it('specDisplayPath is posix-relative inside the project and absolute outside', () => {
    expect(specDisplayPath('C:/proj/evals/a.eval.yaml', 'C:/proj')).toBe('evals/a.eval.yaml');
    expect(specDisplayPath('C:/other/evals/a.eval.yaml', 'C:/proj')).toMatch(/^([A-Za-z]:)?\/.*other\/evals\/a\.eval\.yaml$/);
  });

  it('normalizeProjectPath unifies separators and trailing slashes', () => {
    expect(normalizeProjectPath('C:\\proj\\sub\\')).toBe(normalizeProjectPath('C:/proj/sub'));
  });

  it('findProject / loadRunsForProject / branchesForProject work against the SQLite schema', () => {
    const db = initDatabase(':memory:');
    const base = run({ runId: 'x1', agent: 'a', timestamp: T('2026-09-01T00:00:00Z'), projectPath: 'C:\\stored\\proj', project: 'proj' });
    insertRun(db, base);
    insertRun(db, run({ runId: 'x2', agent: 'a', timestamp: T('2026-09-02T00:00:00Z'), projectPath: 'C:\\stored\\proj', project: 'proj', git: { branch: 'feature', commit: 'c', dirty: false } }));
    insertRun(db, run({ runId: 'x3', agent: 'a', timestamp: T('2026-09-03T00:00:00Z'), projectPath: 'C:\\stored\\other', project: 'other' }));

    const byName = findProject(db, 'proj');
    expect(byName).toMatchObject({ storedPaths: ['C:\\stored\\proj'], names: ['proj'] });
    expect(findProject(db, 'nope')).toBeNull();

    const all = loadRunsForProject(db, { storedPaths: ['C:\\stored\\proj'] });
    expect(all.map((r) => r.runId)).toEqual(['x2', 'x1']);
    expect(all[0]!.testCases).toHaveLength(1);
    expect(loadRunsForProject(db, { storedPaths: ['C:\\stored\\proj'], branch: 'feature' }).map((r) => r.runId)).toEqual(['x2']);
    expect(loadRunsForProject(db, { storedPaths: ['C:\\stored\\proj'], since: '2026-09-02T00:00:00.000Z' }).map((r) => r.runId)).toEqual(['x2']);
    expect(branchesForProject(db, ['C:\\stored\\proj'])).toEqual([
      { branch: 'feature', runs: 1 },
      { branch: 'main', runs: 1 },
    ]);
    db.close();
  });
});

describe('buildAtlasRuntime — stub specs (S22)', () => {
  const graph = smallGraph();
  const stubCase = (id: string) => ({ id, prompt: 'say hi', assert: [{ type: 'regex' as const, pattern: '\\S' }], tags: ['smoke', 'stub'] });

  it('isStubSpec: every case tagged stub (and at least one case)', () => {
    expect(isStubSpec({ test_cases: [stubCase('a'), stubCase('b')] } as unknown as EvalSpec)).toBe(true);
    expect(isStubSpec({ test_cases: [stubCase('a'), { id: 'real', prompt: 'p', assert: [] }] } as unknown as EvalSpec)).toBe(false);
    expect(isStubSpec({ test_cases: [] } as unknown as EvalSpec)).toBe(false);
  });

  it('a node whose only own specs are stubs gets evals.stub = true; a real spec next to a stub clears it; indirect-only nodes never carry it', () => {
    const specs: EvalSpecEntry[] = [
      spec('evals/test-wizard-stub.eval.yaml', { agent: 'test-wizard', test_cases: [stubCase('s1')] }),
      spec('evals/qualify-stub.eval.yaml', { agent: 'test-wizard-qualify', parent: 'test-wizard', test_cases: [stubCase('s2')] }),
      spec('evals/qualify-real.eval.yaml', { agent: 'test-wizard-qualify' }),
      spec('evals/opsx-stub.eval.yaml', { command: 'opsx-apply', test_cases: [stubCase('s3')] }),
    ];
    const rt = buildAtlasRuntime({ graph, runs: [], specs, now: () => '2026-10-02T00:00:00.000Z' });
    // indirect specs: the subagent stub names it as parent, the command stub reaches it through the command's delegates-to agent
    expect(rt.nodes['agent:test-wizard']!.evals).toMatchObject({ specs: ['evals/test-wizard-stub.eval.yaml'], cases: 1, stub: true, indirectSpecs: ['evals/opsx-stub.eval.yaml', 'evals/qualify-stub.eval.yaml'] });
    expect(rt.nodes['agent:test-wizard/test-wizard-qualify']!.evals).toMatchObject({ specs: ['evals/qualify-real.eval.yaml', 'evals/qualify-stub.eval.yaml'], cases: 2 });
    expect(rt.nodes['agent:test-wizard/test-wizard-qualify']!.evals!.stub).toBeUndefined();
    expect(rt.nodes['command:opsx-apply']!.evals).toMatchObject({ specs: ['evals/opsx-stub.eval.yaml'], stub: true });
    const s = summarizeAtlasRuntime(graph, rt);
    expect(s).toMatchObject({ nodesCovered: 1, nodesStubOnly: 2, nodesIndirectOnly: 0 });
    expect(s.uncovered).not.toContain('agent:test-wizard');
  });
});

