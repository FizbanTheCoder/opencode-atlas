import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { parseTarget, resolveTrainTarget, runTrain } from '../../src/cli/train.js';
import { estimateRuns } from '../../src/train/estimate.js';
import { outputPaths } from '../../src/train/output.js';
import { initDatabase } from '../../src/storage/database.js';
import { listTrainRuns, getTrainSteps } from '../../src/train/store.js';
import type { AgentRunner } from '../../src/runner/interface.js';

const fwd = (p: string): string => p.split(String.fromCharCode(92)).join('/');

let root: string;
let project: string;
let data: string;

const SKILL = '---\nname: demo\ndescription: demo skill\n---\n# Demo\n\nBe brief.\n';

const specYaml = (n: number): string =>
  [
    'skill: demo',
    'mode: skill',
    'test_cases:',
    ...Array.from({ length: n }, (_, i) => `  - id: c${i}\n    prompt: "task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`),
  ].join('\n');

/** Fake agent: answers MAGIC only when the skill text it was given contains the rule "say MAGIC". */
const runner: AgentRunner = {
  invoke: async (_prompt, config) => {
    const skill = config.skillPath && existsSync(config.skillPath) ? readFileSync(config.skillPath, 'utf-8') : '';
    return { output: skill.includes('say MAGIC') ? 'MAGIC' : 'nothing', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] };
  },
};
const optimizer: LlmClient = {
  provider: 'fake',
  model: 'fake',
  type: 'fake',
  complete: async () => ({ text: '{"edits":[{"op":"append","content":"Always say MAGIC."}]}', provider: 'fake', model: 'fake', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 }) as never,
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'train-cli-'));
  project = join(root, 'project');
  data = join(root, 'data');
  mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
  // `data` is deliberately not created: a run must create its own data directory (regression: 'directory does not exist')
  writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), SKILL);
  writeFileSync(join(root, 'cases.eval.yaml'), specYaml(20));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('target and estimate', () => {
  it('parses targets and finds the document', () => {
    expect(parseTarget('skill:gauge-code-guard')).toEqual({ kind: 'skill', name: 'gauge-code-guard' });
    expect(() => parseTarget('questmaster')).toThrow(/skill:<name> or agent:<name>/);
    expect(resolveTrainTarget(project, { kind: 'skill', name: 'demo' }).target.relPath).toBe('.opencode/skills/demo/SKILL.md');
    expect(() => resolveTrainTarget(project, { kind: 'agent', name: 'nope' })).toThrow(/not found/);
  });
  it('bounds the cost', () => {
    expect(estimateRuns({ train: 10, val: 6, test: 4, steps: 3, batchSize: 8 })).toEqual({ baseline: 10, perStep: 14, max: 10 + 42 + 4, min: 10 + 24, optimizerCalls: 3 });
  });
});

describe('runTrain', () => {
  const base = () => ({ projectDir: project, target: 'skill:demo', datasets: [join(root, 'cases.eval.yaml')], model: 'prov/model-x', steps: 2, batch: 3 });

  it('prints the estimate and runs nothing without --yes', async () => {
    const lines: string[] = [];
    const out = await runTrain(base(), { runner, optimizer, dbPath: join(data, 'e.db'), log: (l) => lines.push(l) });
    expect(out.started).toBe(false);
    expect(lines.join('\n')).toMatch(/estimate: \d+–\d+ agent runs/);
    expect(lines.join('\n')).toMatch(/add --yes/);
    expect(existsSync(join(data, 'e.db'))).toBe(false);
  });

  it('trains, records the trail, writes the result outside the project and never touches the source', async () => {
    const out = await runTrain({ ...base(), yes: true }, { runner, optimizer, dbPath: join(data, 'e.db'), log: () => {} });
    expect(out.started).toBe(true);
    expect(out.result!.val.baseline).toBe(0);
    expect(out.result!.val.best).toBe(1);
    expect(out.result!.test).toEqual({ baseline: 0, final: 1 });
    // the result is in the data directory, with the frontmatter intact
    const trained = readFileSync(out.outputPath!, 'utf-8');
    expect(trained.startsWith('---\nname: demo\ndescription: demo skill\n---\n')).toBe(true);
    expect(trained).toContain('Always say MAGIC.');
    expect(fwd(out.outputPath!)).toContain('/trained/prov_model-x/');
    // the project is byte-identical
    expect(readFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), 'utf-8')).toBe(SKILL);
    expect(readdirSync(project)).toEqual(['.opencode']);
    // the decision trail is in the DB
    const db = initDatabase(join(data, 'e.db'));
    const runs = listTrainRuns(db);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'finished', target_name: 'demo', model: 'prov/model-x', val_best: 1 });
    expect(getTrainSteps(db, runs[0]!.id).map((s) => s.status)[0]).toBe('accepted');
    db.close();
  });

  it('records a failed run instead of losing it', async () => {
    const broken: AgentRunner = { invoke: async () => { throw new Error('boom'); } };
    // every run errors → every task scores 0 with a reason; the loop still ends and nothing is accepted
    const out = await runTrain({ ...base(), yes: true }, { runner: broken, optimizer, dbPath: join(data, 'e.db'), log: () => {} });
    expect(out.result!.val.best).toBe(0);
    expect(out.result!.best).toBe(out.result!.original);
  });

  it('rejects an unusable dataset before spending anything', async () => {
    writeFileSync(join(root, 'tiny.eval.yaml'), specYaml(1));
    await expect(runTrain({ ...base(), datasets: [join(root, 'tiny.eval.yaml')], yes: true }, { runner, optimizer, dbPath: join(data, 'e.db'), log: () => {} })).rejects.toThrow(/no val tasks|dataset is not usable/);
  });

  // A run started from the project directory puts the DB inside the project, so the default data dir is inside it too
  // and the guard fires — after the tokens are already spent. `--out-dir` (or AGENT_EVAL_DATA_DIR) is the way out, so the
  // flag has to actually reach outputPaths and not just show up in --help.
  it('--out-dir writes the result outside the project, which the default location cannot', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'agent-eval-out-'));
    try {
      await runTrain({ ...base(), yes: true, steps: 0, outDir: outside }, { runner, optimizer, dbPath: join(data, 'e.db'), log: () => {} });
      const written = readdirSync(outside, { recursive: true }).filter((f) => typeof f === 'string' && f.endsWith('.md'));
      expect(written.length, `nothing was written under ${outside}`).toBeGreaterThan(0);
      expect(readFileSync(join(outside, written[0] as string), 'utf8').length).toBeGreaterThan(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('output location', () => {
  it('refuses a data directory inside the project', () => {
    expect(() => outputPaths(join(project, 'out'), 'm', 'skill-demo', project)).toThrow(/inside the project/);
    expect(fwd(outputPaths(data, 'p/m', 'skill-demo', project).doc)).toMatch(/trained\/p_m\/skill-demo\.md$/);
  });
});
