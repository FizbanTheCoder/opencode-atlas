import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTrainArgs, datasetEntries } from '../../src/train/args.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'train-args-'));
  mkdirSync(join(dir, 'gauge'));
  writeFileSync(join(dir, 'cases.eval.yaml'), 'x');
  writeFileSync(join(dir, 'notes.txt'), 'x');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ctx = (confirm = false) => ({ project: '/p', datasetsDir: dir, confirm });

describe('dashboard start request', () => {
  it('lists only datasets: folders and eval files', () => {
    expect(datasetEntries(dir)).toEqual(['cases.eval.yaml', 'gauge']);
    expect(datasetEntries(join(dir, 'missing'))).toEqual([]);
  });

  it('builds an argv with defaults and without --yes unless confirmed', () => {
    const a = buildTrainArgs({ target: 'skill:x', dataset: 'gauge' }, ctx());
    expect(a.slice(0, 4)).toEqual(['train', 'run', '--project-dir', '/p']);
    expect(a).toContain('--dry-run');
    expect(a).not.toContain('--yes');
    expect(a.join(' ')).toMatch(/--steps 5 --batch 6 --repeats 2 --parallel 3/);
    const b = buildTrainArgs({ target: 'agent:questmaster', dataset: 'cases.eval.yaml', model: 'github-copilot/gpt-6-luna', judgeModel: 'github-copilot/claude-sonnet-5.5', stratify: true, maxRuns: 300 }, ctx(true));
    expect(b).toContain('--yes');
    expect(b).not.toContain('--dry-run');
    expect(b.join(' ')).toContain('--model github-copilot/gpt-6-luna');
    expect(b.join(' ')).toContain('--judge-model github-copilot/claude-sonnet-5.5');
    expect(b).toContain('--stratify');
    expect(b.join(' ')).toContain('--max-runs 300');
  });

  it('rejects anything that is not a plain, expected value', () => {
    const bad = (req: object, re: RegExp) => expect(() => buildTrainArgs({ target: 'skill:x', dataset: 'gauge', ...req }, ctx())).toThrow(re);
    expect(() => buildTrainArgs({ target: 'skill:x; rm -rf /', dataset: 'gauge' }, ctx())).toThrow(/target must look like/);
    expect(() => buildTrainArgs({ target: 'skill:x', dataset: '../../etc/passwd' }, ctx())).toThrow(/dataset must be one of/);
    expect(() => buildTrainArgs({ target: 'skill:x', dataset: 'notes.txt' }, ctx())).toThrow(/dataset must be one of/);
    bad({ model: 'a b; c' }, /model is not a valid id/);
    bad({ judgeModel: '--yes' }, /not a valid id/);
    bad({ steps: 99 }, /steps must be/);
    bad({ repeats: 0 }, /repeats must be/);
    bad({ parallel: 'x' }, /parallel must be/);
    bad({ workspace: '../..' }, /workspace must be/);
    bad({ backend: 'rm' }, /backend must be/);
  });
});

describe('memory options from the dashboard', () => {
  it('turns them into flags and bounds them', () => {
    const a = buildTrainArgs({ target: 'skill:x', dataset: 'gauge', lowMemory: true, minFreeMem: 4096, noCache: true }, ctx());
    expect(a).toContain('--low-memory');
    expect(a).toContain('--no-cache');
    expect(a.join(' ')).toContain('--min-free-mem 4096');
    const plain = buildTrainArgs({ target: 'skill:x', dataset: 'gauge' }, ctx());
    expect(plain).not.toContain('--low-memory');
    expect(plain).not.toContain('--no-cache');
    expect(plain.join(' ')).not.toContain('--min-free-mem');
    expect(() => buildTrainArgs({ target: 'skill:x', dataset: 'gauge', minFreeMem: -1 }, ctx())).toThrow(/minFreeMem must be/);
    expect(() => buildTrainArgs({ target: 'skill:x', dataset: 'gauge', minFreeMem: 'lots' }, ctx())).toThrow(/minFreeMem must be/);
  });
});
