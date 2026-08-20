import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRunEvents, OpenCodeCliRunner } from '../../src/runner/opencode-cli-runner.js';

const SAMPLE = [
  '{"type":"step_start","part":{"type":"step-start"}}',
  '{"type":"tool_use","part":{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"ls"},"output":"a\\nb","time":{"start":1000,"end":1150}}}}',
  '{"type":"text","part":{"type":"text","text":"DONE"}}',
  '{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":120,"output":8},"cost":0.02}}',
].join('\n');

describe('parseRunEvents', () => {
  it('A4: extracts output, tokens, cost, and a tool trace from the JSONL stream', () => {
    const r = parseRunEvents(SAMPLE);
    expect(r.output).toBe('DONE');
    expect(r.tokens).toEqual({ input: 120, output: 8 });
    expect(r.cost).toBeCloseTo(0.02);
    expect(r.trace).toHaveLength(1);
    expect(r.trace[0]).toMatchObject({ type: 'tool_call', name: 'bash', duration: 150 });
  });

  it('sums tokens/cost across multiple step_finish events', () => {
    const two = [
      '{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":10,"output":1},"cost":0.01}}',
      '{"type":"text","part":{"type":"text","text":"hi"}}',
      '{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":5,"output":2},"cost":0.02}}',
    ].join('\n');
    const r = parseRunEvents(two);
    expect(r.tokens).toEqual({ input: 15, output: 3 });
    expect(r.cost).toBeCloseTo(0.03);
  });

  it('is defensive against blank / non-JSON lines', () => {
    const r = parseRunEvents('\nnot json\n{"type":"text","part":{"type":"text","text":"ok"}}\n');
    expect(r.output).toBe('ok');
  });
});

describe('OpenCodeCliRunner (stub executable)', () => {
  let tmp: string;
  let stub: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'occli-'));
    stub = join(tmp, 'opencode-stub.sh');
    // Stub: find --dir, write a file there, emit canned JSONL.
    writeFileSync(
      stub,
      [
        '#!/usr/bin/env bash',
        'dir="."',
        'prev=""',
        'for a in "$@"; do',
        '  if [ "$prev" = "--dir" ]; then dir="$a"; fi',
        '  prev="$a"',
        'done',
        'echo "created" > "$dir/stub-created.txt"',
        `echo '{"type":"tool_use","part":{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"echo"},"output":"ok","time":{"start":0,"end":5}}}}'`,
        `echo '{"type":"text","part":{"type":"text","text":"DONE"}}'`,
        `echo '{"type":"step_finish","part":{"type":"step-finish","tokens":{"input":10,"output":2},"cost":0.01}}'`,
        'exit 0',
      ].join('\n'),
      'utf-8',
    );
    chmodSync(stub, 0o755);
  });

  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it('runs the executable in the target dir and returns parsed output/tokens/trace', async () => {
    const runner = new OpenCodeCliRunner({ executable: stub });
    const out = await runner.invoke('do it', { cwd: tmp, timeout: 30 });

    // Stub wrote its file into the --dir we passed.
    expect(existsSync(join(tmp, 'stub-created.txt'))).toBe(true);
    expect(readFileSync(join(tmp, 'stub-created.txt'), 'utf-8').trim()).toBe('created');

    expect(out.output).toBe('DONE');
    expect(out.tokens).toEqual({ input: 10, output: 2 });
    expect(out.cost).toBeCloseTo(0.01);
    // trace = the parsed tool entry + a trailing model_call entry.
    expect(out.trace.map((t) => t.type)).toEqual(['tool_call', 'model_call']);
    expect(out.trace[0]).toMatchObject({ name: 'bash', type: 'tool_call' });
  });

  it('throws when the executable exits non-zero', async () => {
    const bad = join(tmp, 'bad.sh');
    writeFileSync(bad, '#!/usr/bin/env bash\necho boom 1>&2\nexit 3\n', 'utf-8');
    chmodSync(bad, 0o755);
    const runner = new OpenCodeCliRunner({ executable: bad });
    await expect(runner.invoke('x', { cwd: tmp, timeout: 30 })).rejects.toThrow(/exited 3/);
  });
});
