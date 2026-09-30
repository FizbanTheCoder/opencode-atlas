import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCopilotEvents, CopilotRunner } from '../../src/runner/copilot-runner.js';

describe('parseCopilotEvents', () => {
  it('A1: extracts assistant text, tool trace, and token/cost usage from JSONL', () => {
    const stream = [
      '{"type":"init"}',
      '{"type":"tool_call","name":"bash","input":{"command":"ls"}}',
      '{"type":"assistant","text":"Hello, "}',
      '{"type":"message","role":"assistant","content":"world."}',
      '{"type":"usage","usage":{"input_tokens":100,"output_tokens":8},"cost":0.01}',
    ].join('\n');
    const r = parseCopilotEvents(stream);
    expect(r.output).toBe('Hello, world.');
    expect(r.tokens).toEqual({ input: 100, output: 8 });
    expect(r.cost).toBeCloseTo(0.01);
    expect(r.trace.map((t) => t.type)).toEqual(['tool_call', 'model_call']);
    expect(r.trace[0]).toMatchObject({ type: 'tool_call', name: 'bash' });
    expect(r.trace[0]!.input).toContain('ls');
    expect(r.trace[1]).toMatchObject({
      type: 'model_call',
      tokens: { input: 100, output: 8 },
      cost: 0.01,
    });
  });

  it('records a model_call per usage event when the model is named', () => {
    const stream = [
      '{"type":"usage","model":"gpt-5","usage":{"input_tokens":10,"output_tokens":2},"cost":0.004}',
      '{"type":"usage","model":"claude-haiku","usage":{"input_tokens":5,"output_tokens":1},"cost":0.001}',
    ].join('\n');
    const r = parseCopilotEvents(stream);
    expect(r.tokens).toEqual({ input: 15, output: 3 });
    expect(r.cost).toBeCloseTo(0.005);
    expect(r.trace).toEqual([
      expect.objectContaining({
        type: 'model_call',
        name: 'gpt-5',
        model: 'gpt-5',
        tokens: { input: 10, output: 2 },
        cost: 0.004,
      }),
      expect.objectContaining({
        type: 'model_call',
        name: 'claude-haiku',
        model: 'claude-haiku',
        tokens: { input: 5, output: 1 },
        cost: 0.001,
      }),
    ]);
  });

  it('handles content arrays and prompt/completion token names', () => {
    const stream = [
      '{"role":"assistant","content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}',
      '{"type":"usage","usage":{"prompt_tokens":3,"completion_tokens":2}}',
    ].join('\n');
    const r = parseCopilotEvents(stream);
    expect(r.output).toBe('ab');
    expect(r.tokens).toEqual({ input: 3, output: 2 });
  });

  it('does not treat user/tool events as assistant text', () => {
    const stream = [
      '{"type":"message","role":"user","content":"the question"}',
      '{"type":"assistant","text":"the answer"}',
    ].join('\n');
    expect(parseCopilotEvents(stream).output).toBe('the answer');
  });

  it('is defensive against blank / non-JSON / non-object lines', () => {
    expect(parseCopilotEvents('\nnot json\n42\n{"type":"assistant","text":"ok"}\n').output).toBe('ok');
    expect(parseCopilotEvents('')).toEqual({ output: '', tokens: { input: 0, output: 0 }, cost: 0, trace: [] });
  });
});

describe.skipIf(process.platform === 'win32')('CopilotRunner (stub executable)', () => {
  let tmp: string;
  let stub: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'copilot-'));
    stub = join(tmp, 'copilot-stub.sh');
    writeFileSync(
      stub,
      [
        '#!/usr/bin/env bash',
        'dir="."; prev=""',
        'for a in "$@"; do if [ "$prev" = "-C" ]; then dir="$a"; fi; prev="$a"; done',
        'echo "copilot ran" > "$dir/copilot-created.txt"',
        `echo '{"type":"tool_call","name":"bash","input":{"command":"echo hi"}}'`,
        `echo '{"type":"assistant","text":"All done"}'`,
        `echo '{"type":"usage","usage":{"input_tokens":42,"output_tokens":3},"cost":0.005}'`,
        'exit 0',
      ].join('\n'),
      'utf-8',
    );
    chmodSync(stub, 0o755);
  });

  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  it('A2: runs the executable in cfg.cwd (-C) and returns parsed output/tokens/trace', async () => {
    const runner = new CopilotRunner({ executable: stub });
    const out = await runner.invoke('do it', { cwd: tmp, timeout: 30 });

    // Ran in the -C directory we passed.
    expect(existsSync(join(tmp, 'copilot-created.txt'))).toBe(true);
    expect(readFileSync(join(tmp, 'copilot-created.txt'), 'utf-8').trim()).toBe('copilot ran');

    expect(out.output).toBe('All done');
    expect(out.tokens).toEqual({ input: 42, output: 3 });
    expect(out.cost).toBeCloseTo(0.005);
    expect(out.trace.map((t) => t.type)).toEqual(['tool_call', 'model_call']);
    expect(out.trace[0]).toMatchObject({ name: 'bash', type: 'tool_call' });
  });

  it('throws on non-zero exit', async () => {
    const bad = join(tmp, 'bad.sh');
    writeFileSync(bad, '#!/usr/bin/env bash\necho nope 1>&2\nexit 2\n', 'utf-8');
    chmodSync(bad, 0o755);
    const runner = new CopilotRunner({ executable: bad });
    await expect(runner.invoke('x', { cwd: tmp, timeout: 30 })).rejects.toThrow(/exited 2/);
  });
});
