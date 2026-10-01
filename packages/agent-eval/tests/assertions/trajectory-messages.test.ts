import { describe, it, expect } from 'vitest';
import { renderTrajectory, traceToMessages } from '../../src/assertions/trajectory-messages.js';
import type { TraceEntry } from '../../src/types.js';

function e(partial: Partial<TraceEntry> & Pick<TraceEntry, 'type' | 'name'>): TraceEntry {
  return { timestamp: 0, duration: 0, ...partial };
}

describe('traceToMessages', () => {
  it('turns steps into assistant tool_calls followed by tool results, skipping model_call', () => {
    const trace: TraceEntry[] = [
      e({ type: 'file_read', name: 'read', input: 'src/a.ts', output: 'content', agent: 'orchestrator' }),
      e({ type: 'model_call', name: 'gpt', tokens: { input: 1, output: 1 } }),
      e({ type: 'subagent', name: 'calc-helper', agent: 'calc-helper', parentAgent: 'orchestrator', input: '17 + 25', output: '42' }),
    ];
    const msgs = traceToMessages(trace);
    expect(msgs).toHaveLength(4);
    expect(msgs[0]).toMatchObject({ role: 'assistant', agent: 'orchestrator', tool_calls: [{ name: 'read', args: 'src/a.ts' }] });
    expect(msgs[1]).toMatchObject({ role: 'tool', name: 'read', content: 'content' });
    expect(msgs[2]).toMatchObject({ role: 'assistant', agent: 'orchestrator', tool_calls: [{ name: 'delegate:calc-helper', args: '17 + 25' }] });
    expect(msgs[3]).toMatchObject({ role: 'tool', agent: 'calc-helper', content: '42' });
  });
});

describe('renderTrajectory', () => {
  it('keeps full inputs when the transcript fits (no 200-char cut like guideline-check)', () => {
    const long = 'x'.repeat(1_000);
    const text = renderTrajectory([e({ type: 'tool_call', name: 'bash', input: long, output: 'ok' })], { rootAgent: 'orch' });
    expect(text).toContain(`1. [orch] tool bash`);
    expect(text).toContain(long);
  });

  it('labels delegations with the caller and the callee', () => {
    const text = renderTrajectory([
      e({ type: 'subagent', name: 'calc-helper', agent: 'calc-helper', parentAgent: 'orchestrator', input: 'compute', output: '42', duration: 3000 }),
      e({ type: 'file_write', name: 'write', agent: 'calc-helper', input: 'out.txt' }),
    ]);
    expect(text).toContain('1. [orchestrator] delegate → calc-helper (3000 ms)');
    expect(text).toContain('2. [calc-helper] write write');
  });

  it('prioritises subagent and file_write steps under a tight budget and marks omitted steps', () => {
    const trace: TraceEntry[] = [];
    for (let i = 0; i < 40; i++) {
      trace.push(e({ type: 'tool_call', name: `grep${i}`, input: 'q'.repeat(500), output: 'r'.repeat(500) }));
    }
    trace.push(e({ type: 'subagent', name: 'validator', parentAgent: 'root', input: 'V'.repeat(1_500), output: 'VERDICT' }));
    trace.push(e({ type: 'file_write', name: 'write', input: 'important.feature', output: 'W'.repeat(300) }));
    const text = renderTrajectory(trace, { maxChars: 6_000 });
    expect(text.length).toBeLessThanOrEqual(6_000);
    expect(text).toContain('delegate → validator');
    expect(text).toContain('VERDICT');
    expect(text).toContain('write write');
    expect(text).toContain('important.feature');
    expect(text).toMatch(/\d+ ordinary steps omitted/);
    // First and last ordinary steps stay for context.
    expect(text).toContain('tool grep0');
    expect(text).toContain('tool grep39');
  });

  it('describes an empty trajectory instead of returning an empty string', () => {
    expect(renderTrajectory([])).toMatch(/no tool calls/);
  });
});
