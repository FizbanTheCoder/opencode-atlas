import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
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
    expect(r.trace.map((t) => t.type)).toEqual(['tool_call', 'model_call']);
    expect(r.trace[0]).toMatchObject({ type: 'tool_call', name: 'bash', duration: 150 });
    expect(r.trace[1]).toMatchObject({
      type: 'model_call',
      tokens: { input: 120, output: 8 },
      cost: 0.02,
    });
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
    expect(r.trace.filter((t) => t.type === 'model_call')).toHaveLength(2);
  });

  it('attributes each step_finish to its model and agent', () => {
    const stream = [
      JSON.stringify({
        type: 'step_finish',
        sessionID: 'ses_parent',
        providerID: 'opencode',
        modelID: 'gpt-5.5',
        agent: 'test-wizard',
        part: { type: 'step-finish', tokens: { input: 80, output: 12 }, cost: 0.09 },
      }),
      JSON.stringify({
        type: 'step_finish',
        sessionID: 'ses_child',
        providerID: 'anthropic',
        modelID: 'claude-haiku-4',
        agent: 'explorer',
        part: { type: 'step-finish', tokens: { input: 30, output: 6 }, cost: 0.01 },
      }),
    ].join('\n');
    const r = parseRunEvents(stream);
    expect(r.tokens).toEqual({ input: 110, output: 18 });
    expect(r.cost).toBeCloseTo(0.1);
    expect(r.sessionId).toBe('ses_parent');
    const calls = r.trace.filter((t) => t.type === 'model_call');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      name: 'opencode/gpt-5.5',
      model: 'opencode/gpt-5.5',
      agent: 'test-wizard',
      sessionId: 'ses_parent',
      tokens: { input: 80, output: 12 },
      cost: 0.09,
    });
    expect(calls[1]).toMatchObject({
      name: 'anthropic/claude-haiku-4',
      model: 'anthropic/claude-haiku-4',
      agent: 'explorer',
      sessionId: 'ses_child',
      tokens: { input: 30, output: 6 },
      cost: 0.01,
    });
  });

  it('maps a task tool child session to the subagent for later step_finish events', () => {
    const stream = [
      JSON.stringify({
        type: 'tool_use',
        sessionID: 'ses_parent',
        agent: 'test-wizard',
        part: {
          type: 'tool',
          tool: 'task',
          state: {
            status: 'completed',
            input: { subagent_type: 'explorer', prompt: 'look around' },
            output: 'ok',
            metadata: {
              sessionId: 'ses_child',
              model: { providerID: 'opencode', modelID: 'haiku' },
            },
            time: { start: 0, end: 40 },
          },
        },
      }),
      JSON.stringify({
        type: 'step_finish',
        sessionID: 'ses_child',
        part: { type: 'step-finish', tokens: { input: 40, output: 9 }, cost: 0.004 },
      }),
      JSON.stringify({
        type: 'step_finish',
        sessionID: 'ses_parent',
        providerID: 'opencode',
        modelID: 'gpt-5.5',
        part: { type: 'step-finish', tokens: { input: 70, output: 5 }, cost: 0.08 },
      }),
    ].join('\n');
    const r = parseRunEvents(stream);
    expect(r.sessionId).toBe('ses_parent');
    const task = r.trace.find((t) => t.name === 'task');
    expect(task).toMatchObject({
      type: 'tool_call',
      agent: 'explorer',
      model: 'opencode/haiku',
      sessionId: 'ses_child',
    });
    const child = r.trace.find((t) => t.type === 'model_call' && t.sessionId === 'ses_child');
    expect(child).toMatchObject({
      agent: 'explorer',
      model: 'opencode/haiku',
      tokens: { input: 40, output: 9 },
      cost: 0.004,
    });
    const parent = r.trace.find((t) => t.type === 'model_call' && t.sessionId === 'ses_parent');
    expect(parent).toMatchObject({
      agent: 'test-wizard',
      model: 'opencode/gpt-5.5',
      cost: 0.08,
    });
  });

  it('is defensive against blank / non-JSON lines', () => {
    const r = parseRunEvents('\nnot json\n{"type":"text","part":{"type":"text","text":"ok"}}\n');
    expect(r.output).toBe('ok');
  });

  it('keeps incremental STATE text and records sessionID for --session continue', () => {
    const stream = [
      '{"type":"text","sessionID":"ses_abc","part":{"type":"text","text":"STATE  cycle: 1/3 | scenario: not created"}}',
      '{"type":"tool_use","sessionID":"ses_abc","part":{"type":"tool","tool":"task","state":{"status":"completed","input":{"subagent_type":"test-wizard-qualify"},"output":"ok","time":{"start":0,"end":10}}}}',
      '{"type":"text","sessionID":"ses_abc","part":{"type":"text","text":"STATE  cycle: 1/3 | C gaps: 2 | scenario: not created"}}',
    ].join('\n');
    const r = parseRunEvents(stream);
    expect(r.sessionId).toBe('ses_abc');
    expect(r.output).toContain('scenario: not created');
    expect(r.output).toContain('C gaps: 2');
    expect(r.trace.some((t) => t.name === 'task')).toBe(true);
  });
});

describe('OpenCodeCliRunner (stub executable)', () => {
  let tmp: string;
  let stub: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'occli-'));
    stub = join(tmp, 'opencode-stub.mjs');
    writeFileSync(
      stub,
      [
        'import { writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'const args = process.argv.slice(2);',
        'if (args[0] === "--version") process.exit(0);', // the version probe must not run the stub body
        'let dir = ".";',
        'for (let i = 0; i < args.length; i++) {',
        '  if (args[i] === "--dir") dir = args[i + 1] ?? dir;',
        '}',
        'writeFileSync(join(dir, "stub-created.txt"), "created\\n");',
        'console.log(JSON.stringify({type:"tool_use",part:{type:"tool",tool:"bash",state:{status:"completed",input:{command:"echo"},output:"ok",time:{start:0,end:5}}}}));',
        'console.log(JSON.stringify({type:"text",part:{type:"text",text:"DONE"}}));',
        'console.log(JSON.stringify({type:"step_finish",part:{type:"step-finish",tokens:{input:10,output:2},cost:0.01}}));',
      ].join('\n'),
      'utf-8',
    );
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
    const bad = join(tmp, 'bad.mjs');
    writeFileSync(bad, 'console.error("boom"); process.exit(3);\n', 'utf-8');
    const runner = new OpenCodeCliRunner({ executable: bad });
    await expect(runner.invoke('x', { cwd: tmp, timeout: 30 })).rejects.toThrow(/exited 3/);
  });
});
