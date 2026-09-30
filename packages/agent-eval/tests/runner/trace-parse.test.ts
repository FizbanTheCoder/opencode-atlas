import { describe, it, expect } from 'vitest';
import { parseOpenCodeTrace } from '../../src/runner/trace-parse.js';
import { assertTrajectory } from '../../src/assertions/trajectory.js';
import { assertInvocation } from '../../src/assertions/invocation.js';
import { buildInvocationReport } from '../../src/instrument/invocation-tracker.js';

function toolPart(tool: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'prt',
    type: 'tool',
    callID: 'c1',
    tool,
    state: {
      status: 'completed',
      input: {},
      output: 'ok',
      time: { start: 1000, end: 1200 },
      ...extra,
    },
  };
}

describe('parseOpenCodeTrace', () => {
  it('A1: maps a completed tool part to a tool_call entry with duration/output', () => {
    const parts = [
      { type: 'step-start' },
      toolPart('bash', { input: { command: 'ls' }, output: 'a\nb' }),
      { type: 'text', text: 'done' },
      { type: 'step-finish' },
    ];
    const trace = parseOpenCodeTrace(parts);
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({ type: 'tool_call', name: 'bash', duration: 200, output: 'a\nb' });
    expect(trace[0]!.input).toContain('ls');
  });

  it('A2: maps a read tool on a SKILL.md path to file_read so skills are detected', () => {
    const parts = [toolPart('read', { input: { filePath: '.opencode/skills/typescript/SKILL.md' } })];
    const trace = parseOpenCodeTrace(parts);
    expect(trace[0]).toMatchObject({ type: 'file_read', name: 'read' });
    expect(trace[0]!.input).toBe('.opencode/skills/typescript/SKILL.md');

    const report = buildInvocationReport(trace, 'agent', ['typescript'], []);
    expect(report.skillsLoaded).toContain('typescript');
    expect(report.skillsMissing).toHaveLength(0);
  });

  it('maps write/edit tools to file_write', () => {
    const trace = parseOpenCodeTrace([toolPart('write'), toolPart('edit')]);
    expect(trace.map((t) => t.type)).toEqual(['file_write', 'file_write']);
    expect(trace.map((t) => t.name)).toEqual(['write', 'edit']);
  });

  it('A3: maps a subtask part to a subagent entry named after the agent', () => {
    const parts = [{ type: 'subtask', agent: 'reviewer', prompt: 'review this' }];
    const trace = parseOpenCodeTrace(parts);
    expect(trace[0]).toMatchObject({
      type: 'subagent',
      name: 'reviewer',
      agent: 'reviewer',
      input: 'review this',
    });
  });

  it('stamps the delegated subagent on a task tool call', () => {
    const trace = parseOpenCodeTrace([
      toolPart('task', { input: { subagent_type: 'explorer', prompt: 'scan' } }),
    ]);
    expect(trace[0]).toMatchObject({ type: 'tool_call', name: 'task', agent: 'explorer' });
  });

  it('captures an error tool state output from the error field', () => {
    const trace = parseOpenCodeTrace([
      { type: 'tool', tool: 'bash', state: { status: 'error', error: 'boom', time: { start: 0, end: 10 } } },
    ]);
    expect(trace[0]).toMatchObject({ type: 'tool_call', name: 'bash', output: 'boom', duration: 10 });
  });

  it('is defensive: ignores non-arrays, malformed parts, and unknown types', () => {
    expect(parseOpenCodeTrace(undefined)).toEqual([]);
    expect(parseOpenCodeTrace(null)).toEqual([]);
    expect(parseOpenCodeTrace('nope')).toEqual([]);
    expect(parseOpenCodeTrace([null, 42, { type: 'text' }, { type: 'tool' }])).toEqual([]);
  });

  it('preserves part order across tools and subtasks', () => {
    const trace = parseOpenCodeTrace([
      toolPart('grep'),
      { type: 'subtask', agent: 'reviewer', prompt: 'p' },
      toolPart('bash'),
    ]);
    expect(trace.map((t) => t.name)).toEqual(['grep', 'reviewer', 'bash']);
  });

  it('A5: parsed trace drives trajectory and invocation assertions', () => {
    const trace = parseOpenCodeTrace([
      toolPart('grep'),
      toolPart('bash'),
      { type: 'subtask', agent: 'reviewer', prompt: 'p' },
    ]);

    // trajectory: expected tool subsequence appears in order
    expect(assertTrajectory(trace, ['grep', 'bash']).passed).toBe(true);
    expect(assertTrajectory(trace, ['bash', 'grep']).passed).toBe(false);

    // invocation: expected subagent present; forbidden/missing fail
    expect(assertInvocation(trace, { expect_subagents: ['reviewer'] }).passed).toBe(true);
    expect(assertInvocation(trace, { forbid_subagents: ['reviewer'] }).passed).toBe(false);
    expect(assertInvocation(trace, { expect_subagents: ['nonexistent'] }).passed).toBe(false);
  });
});
