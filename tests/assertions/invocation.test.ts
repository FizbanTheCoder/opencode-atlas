import { describe, it, expect } from 'vitest';
import { assertInvocation } from '../../src/assertions/invocation.js';
import type { TraceEntry } from '../../src/types.js';

function entry(
  type: TraceEntry['type'],
  name: string,
  input?: string,
): TraceEntry {
  return { timestamp: Date.now(), type, name, input, duration: 50 };
}

describe('assertInvocation', () => {
  it('passes when all expected skills are present', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('file_read', 'read', '.opencode/skills/debugging/SKILL.md'),
    ];

    const result = assertInvocation(trace, {
      expect_skills: ['typescript', 'debugging'],
    });

    expect(result.passed).toBe(true);
    expect(result.type).toBe('invocation');
    expect(result.message).toBeUndefined();
  });

  it('passes when all expected subagents are present', () => {
    const trace: TraceEntry[] = [
      entry('subagent', 'scout'),
      entry('subagent', 'reviewer'),
    ];

    const result = assertInvocation(trace, {
      expect_subagents: ['scout', 'reviewer'],
    });

    expect(result.passed).toBe(true);
  });

  it('fails when expected skills are missing', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
    ];

    const result = assertInvocation(trace, {
      expect_skills: ['typescript', 'debugging'],
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Missing skills');
    expect(result.message).toContain('debugging');
  });

  it('fails when expected subagents are missing', () => {
    const trace: TraceEntry[] = [
      entry('subagent', 'scout'),
    ];

    const result = assertInvocation(trace, {
      expect_subagents: ['scout', 'reviewer'],
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Missing subagents');
    expect(result.message).toContain('reviewer');
  });

  it('fails when forbidden skills are present', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('file_read', 'read', '.opencode/skills/dangerous/SKILL.md'),
    ];

    const result = assertInvocation(trace, {
      forbid_skills: ['dangerous'],
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Forbidden skills loaded');
    expect(result.message).toContain('dangerous');
  });

  it('fails when forbidden subagents are present', () => {
    const trace: TraceEntry[] = [
      entry('subagent', 'scout'),
      entry('subagent', 'destroyer'),
    ];

    const result = assertInvocation(trace, {
      forbid_subagents: ['destroyer'],
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Forbidden subagents called');
    expect(result.message).toContain('destroyer');
  });

  it('passes when forbidden items are not present', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('subagent', 'scout'),
    ];

    const result = assertInvocation(trace, {
      forbid_skills: ['dangerous'],
      forbid_subagents: ['destroyer'],
    });

    expect(result.passed).toBe(true);
  });

  it('reports multiple issues in a single message', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/dangerous/SKILL.md'),
      entry('subagent', 'destroyer'),
    ];

    const result = assertInvocation(trace, {
      expect_skills: ['typescript'],
      forbid_skills: ['dangerous'],
      expect_subagents: ['reviewer'],
      forbid_subagents: ['destroyer'],
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Missing skills: typescript');
    expect(result.message).toContain('Forbidden skills loaded: dangerous');
    expect(result.message).toContain('Missing subagents: reviewer');
    expect(result.message).toContain('Forbidden subagents called: destroyer');
  });

  it('passes with empty options', () => {
    const trace: TraceEntry[] = [entry('tool_call', 'edit')];
    const result = assertInvocation(trace, {});
    expect(result.passed).toBe(true);
  });

  it('passes when expected commands were loaded', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/commands/write-eval.md'),
    ];
    const result = assertInvocation(trace, { expect_commands: ['write-eval'] });
    expect(result.passed).toBe(true);
  });

  it('fails when expected commands are missing', () => {
    const result = assertInvocation([], { expect_commands: ['write-eval'] });
    expect(result.passed).toBe(false);
    expect(result.message).toContain('Missing commands');
  });
});
