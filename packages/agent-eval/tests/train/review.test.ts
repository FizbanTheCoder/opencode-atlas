import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { runTrain } from '../../src/cli/train.js';
import { initDatabase } from '../../src/storage/database.js';
import { collapseDiff, diffLines, diffStats } from '../../src/train/diff.js';
import { adoptEdits, buildAdoption, getRunDetail, listRunsFor, sha, type RunDetail } from '../../src/train/review.js';
import type { AgentRunner } from '../../src/runner/interface.js';

describe('diff', () => {
  it('marks added, removed and unchanged lines', () => {
    const d = diffLines('a\nb\nc', 'a\nB\nc\nd');
    expect(d.map((l) => `${l.kind[0]}:${l.text}`)).toEqual(['s:a', 'd:b', 'a:B', 's:c', 'a:d']);
    expect(diffStats(d)).toEqual({ added: 2, removed: 1 });
  });
  it('treats CRLF and LF alike and handles empty input', () => {
    expect(diffStats(diffLines('a\r\nb', 'a\nb'))).toEqual({ added: 0, removed: 0 });
    expect(diffLines('', '').every((l) => l.kind === 'same')).toBe(true);
  });
  it('collapses long unchanged stretches around the changes', () => {
    const before = Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n');
    const after = before.replace('l20', 'CHANGED');
    const c = collapseDiff(diffLines(before, after), 2);
    expect(c.filter((x) => x.kind === 'gap')).toHaveLength(2);
    expect(c.find((x) => x.kind === 'add')).toMatchObject({ text: 'CHANGED' });
    expect(c.length).toBeLessThan(15);
  });
});

let root: string;
let project: string;
let data: string;
const SKILL = '---\nname: demo\ndescription: demo\n---\n# Demo\n\nBe brief.\n';

const specYaml = (n: number): string => ['skill: demo', 'mode: skill', 'test_cases:', ...Array.from({ length: n }, (_, i) => `  - id: c${i}\n    prompt: "task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`)].join('\n');
const runner: AgentRunner = {
  invoke: async (_p, config) => {
    const skill = config.skillPath && existsSync(config.skillPath) ? readFileSync(config.skillPath, 'utf-8') : '';
    return { output: skill.includes('say MAGIC') ? 'MAGIC' : 'nothing', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] };
  },
};
const optimizer: LlmClient = { provider: 'fake', model: 'fake', type: 'fake', complete: async () => ({ text: '{"edits":[{"op":"append","content":"Always say MAGIC."},{"op":"replace","target":"Be brief.","content":"Be concise."}]}', provider: 'fake', model: 'fake', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 }) as never };

let detail: RunDetail;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'train-review-'));
  project = join(root, 'project');
  data = join(root, 'data');
  mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
  writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), SKILL);
  writeFileSync(join(root, 'cases.eval.yaml'), specYaml(20));
  const out = await runTrain({ projectDir: project, target: 'skill:demo', datasets: [join(root, 'cases.eval.yaml')], model: 'p/m', steps: 1, batch: 3, yes: true }, { runner, optimizer, dbPath: join(data, 'e.db'), log: () => {} });
  const db = initDatabase(join(data, 'e.db'));
  detail = getRunDetail(db, out.runId!)!;
  db.close();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('run detail', () => {
  it('lists runs of a project and reads the stored original, trained text, report and edits', () => {
    const db = initDatabase(join(data, 'e.db'));
    expect(listRunsFor(db, project)).toHaveLength(1);
    expect(listRunsFor(db, join(root, 'elsewhere'))).toHaveLength(0);
    db.close();
    expect(detail.originalSource).toBe('run');
    expect(detail.original).toBe(SKILL);
    expect(detail.trained).toContain('Always say MAGIC.');
    expect(detail.report).toContain('# Training report');
    expect(detail.relPath).toBe('.opencode/skills/demo/SKILL.md');
    expect(detail.run.config['originalSha']).toBe(sha(SKILL));
    expect(detail.edits.map((e) => [e.id, e.selectable])).toEqual([['0:0', true], ['0:1', true]]);
    expect(detail.stats.added).toBeGreaterThan(0);
  });
});

describe('adoption', () => {
  it('rebuilds exactly the edits that were ticked', () => {
    const only = buildAdoption(detail, ['0:0']);
    expect(only.doc).toContain('Always say MAGIC.');
    expect(only.doc).toContain('Be brief.');
    expect(only.doc).not.toContain('Be concise.');
    const both = buildAdoption(detail, ['0:0', '0:1']);
    expect(both.doc).toContain('Be concise.');
    expect(both.applied).toEqual(['0:0', '0:1']);
  });

  it('refuses edits that are not adoptable', () => {
    expect(() => buildAdoption(detail, ['9:9'])).toThrow(/not an adoptable edit/);
  });

  it('writes the chosen edits, keeps a backup outside the project and leaves the frontmatter alone', () => {
    const res = adoptEdits(project, detail, ['0:0'], { dataDir: data, readOnly: false });
    const written = readFileSync(res.file, 'utf-8');
    expect(written.startsWith('---\nname: demo\ndescription: demo\n---\n')).toBe(true);
    expect(written).toContain('Always say MAGIC.');
    expect(written).not.toContain('Be concise.');
    expect(readFileSync(res.backup, 'utf-8')).toBe(SKILL);
    expect(res.backup.startsWith(project)).toBe(false);
    expect(res.applied).toEqual(['0:0']);
  });

  it('never writes into a read-only project', () => {
    expect(() => adoptEdits(project, detail, ['0:0'], { dataDir: data, readOnly: true })).toThrow(/read-only/);
    expect(readFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), 'utf-8')).toBe(SKILL);
  });

  it('refuses when the project file changed since the run, unless forced', () => {
    const file = join(project, '.opencode', 'skills', 'demo', 'SKILL.md');
    writeFileSync(file, `${SKILL}\nA line somebody added later.\n`);
    expect(() => adoptEdits(project, detail, ['0:0'], { dataDir: data, readOnly: false })).toThrow(/changed since this run started/);
    expect(readFileSync(file, 'utf-8')).toContain('A line somebody added later.');
    expect(readFileSync(file, 'utf-8')).not.toContain('Always say MAGIC.');
    const res = adoptEdits(project, detail, ['0:0', '0:1'], { dataDir: data, readOnly: false, force: true });
    const written = readFileSync(res.file, 'utf-8');
    expect(written).toContain('A line somebody added later.'); // what was there is kept, the edits are applied on top
    expect(written).toContain('Always say MAGIC.');
    expect(readFileSync(res.backup, 'utf-8')).toContain('A line somebody added later.');
  });

  it('refuses an empty selection and a target outside the project', () => {
    expect(() => adoptEdits(project, detail, [], { dataDir: data, readOnly: false })).toThrow(/no edit selected/);
    const escaped = { ...detail, relPath: '../outside.md' } as RunDetail;
    expect(() => adoptEdits(project, escaped, ['0:0'], { dataDir: data, readOnly: false })).toThrow(/leaves the project/);
  });
});
