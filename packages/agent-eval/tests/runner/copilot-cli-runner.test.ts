import { describe, it, expect } from 'vitest';
import {
  parseCopilotEvents,
  buildCopilotCliArgs,
  prepareCopilotPrompt,
  formatCopilotFailure,
} from '../../src/runner/copilot-cli-runner.js';
import type { RunConfig } from '../../src/types.js';

describe('parseCopilotEvents', () => {
  it('extracts text and usage from JSONL events', () => {
    const stdout = [
      JSON.stringify({ type: 'assistant', text: 'Hello from Copilot' }),
      JSON.stringify({ usage: { input: 12, output: 4, cost: 0.001 } }),
      JSON.stringify({ type: 'tool_call', name: 'read_file', duration: 10 }),
    ].join('\n');

    const parsed = parseCopilotEvents(stdout);
    expect(parsed.output).toContain('Hello from Copilot');
    expect(parsed.tokens).toEqual({ input: 12, output: 4 });
    expect(parsed.cost).toBeCloseTo(0.001);
    expect(parsed.trace.some((t) => t.name === 'read_file')).toBe(true);
    expect(parsed.trace.some((t) => t.type === 'model_call' && t.cost === 0.001)).toBe(true);
  });

  it('emits a model_call for each usage line with a model id', () => {
    const stdout = [
      JSON.stringify({ type: 'usage', model: 'gpt-5', usage: { input: 8, output: 2, cost: 0.002 } }),
      JSON.stringify({ type: 'usage', model: 'gpt-4.1', usage: { input: 3, output: 1, cost: 0.001 } }),
    ].join('\n');
    const parsed = parseCopilotEvents(stdout);
    const calls = parsed.trace.filter((t) => t.type === 'model_call');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ name: 'gpt-5', model: 'gpt-5', cost: 0.002 });
    expect(calls[1]).toMatchObject({ name: 'gpt-4.1', model: 'gpt-4.1', cost: 0.001 });
  });

  it('falls back to plain text lines when JSON is absent', () => {
    const parsed = parseCopilotEvents('plain reply\nsecond line');
    expect(parsed.output).toBe('plain reply\nsecond line');
    expect(parsed.tokens).toEqual({ input: 0, output: 0 });
  });
});

describe('buildCopilotCliArgs', () => {
  it('builds non-interactive argv with cwd and model', () => {
    const config: RunConfig = {
      cwd: 'C:/tmp/ws',
      model: 'gpt-5',
      timeout: 60,
    };
    const args = buildCopilotCliArgs('Say hi', config);
    expect(args).toContain('--prompt');
    expect(args).toContain('Say hi');
    expect(args).toContain('--allow-all-tools');
    expect(args).toContain('--output-format');
    expect(args).toContain('json');
    expect(args).toContain('-C');
    expect(args).toContain('C:/tmp/ws');
    expect(args).toContain('--model');
    expect(args).toContain('gpt-5');
  });
});

describe('prepareCopilotPrompt', () => {
  it('returns the prompt unchanged for a bare config', () => {
    expect(prepareCopilotPrompt('hello', {})).toBe('hello');
  });
});

describe('formatCopilotFailure', () => {
  it('includes exit code and stderr snippet', () => {
    expect(formatCopilotFailure(1, 'auth required', '')).toContain('copilot exited 1');
    expect(formatCopilotFailure(1, 'auth required', '')).toContain('auth required');
  });
});
