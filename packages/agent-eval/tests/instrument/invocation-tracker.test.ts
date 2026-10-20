import { describe, it, expect } from 'vitest';
import { buildInvocationReport } from '../../src/instrument/invocation-tracker.js';
import type { TraceEntry } from '../../src/types.js';

function entry(
  type: TraceEntry['type'],
  name: string,
  input?: string,
): TraceEntry {
  return { timestamp: Date.now(), type, name, input, duration: 50 };
}

describe('buildInvocationReport', () => {
  it('recognises the OpenCode 2 delegation tool (subagent with an agent key) like v1 task', () => {
    const trace: TraceEntry[] = [entry('tool_call', 'subagent', '{"agent":"test-summoner/test-summoner-composer","description":"composer-preview","prompt":"mode: preview"}')];
    const report = buildInvocationReport(trace, 'a', [], ['test-summoner/test-summoner-composer']);
    expect(report.subagentsMissing).toEqual([]);
  });

  it('counts the OpenCode skill tool (v1 {"name"}, v2 {"id"}) as a skill load', () => {
    const trace: TraceEntry[] = [
      entry('tool_call', 'skill', '{"id":"api-testing-patterns"}'),
      entry('tool_call', 'skill', '{"name":"graphify"}'),
      entry('tool_call', 'skill', 'not json'),
    ];
    const report = buildInvocationReport(trace, 'a', ['api-testing-patterns', 'graphify', 'other'], []);
    expect(report.skillsLoaded.sort()).toEqual(['api-testing-patterns', 'graphify']);
    expect(report.skillsMissing).toEqual(['other']);
  });

  it('detects skill loads from file_read of SKILL.md paths', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('file_read', 'read', '.opencode/skills/debugging/SKILL.md'),
      entry('tool_call', 'grep'),
    ];

    const report = buildInvocationReport(trace, 'test-agent', [], []);

    expect(report.skillsLoaded).toContain('typescript');
    expect(report.skillsLoaded).toContain('debugging');
    expect(report.skillsLoaded).toHaveLength(2);
  });

  it('detects OpenCode command loads from file_read of commands/*.md', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/commands/write-eval.md'),
      entry('file_read', 'read', '.opencode/commands/run-eval.md'),
    ];

    const report = buildInvocationReport(trace, 'eval-writer', [], [], ['write-eval']);

    expect(report.commandsLoaded).toContain('write-eval');
    expect(report.commandsLoaded).toContain('run-eval');
    expect(report.commandsMissing).toEqual([]);
  });

  it('detects hidden subagents from OpenCode task-tool payloads', () => {
    const trace: TraceEntry[] = [
      entry(
        'tool_call',
        'task',
        JSON.stringify({
          subagent_type: 'test-wizard-qualify',
          prompt: 'check coverage',
        }),
      ),
      entry('tool_call', 'task', 'delegate to @test-wizard-gauge-validator'),
    ];

    const report = buildInvocationReport(trace, 'test-wizard', [], []);

    expect(report.subagentsCalled).toContain('test-wizard-qualify');
    expect(report.subagentsCalled).toContain('test-wizard-gauge-validator');
  });

  it('detects subagent calls from subagent type entries', () => {
    const trace: TraceEntry[] = [
      entry('subagent', 'scout'),
      entry('subagent', 'reviewer'),
      entry('tool_call', 'edit'),
    ];

    const report = buildInvocationReport(trace, 'test-agent', [], []);

    expect(report.subagentsCalled).toContain('scout');
    expect(report.subagentsCalled).toContain('reviewer');
    expect(report.subagentsCalled).toHaveLength(2);
  });

  it('counts all entry types in toolCallCount', () => {
    const trace: TraceEntry[] = [
      entry('tool_call', 'edit'),
      entry('tool_call', 'grep'),
      entry('file_read', 'read', 'src/index.ts'),
      entry('subagent', 'scout'),
    ];

    const report = buildInvocationReport(trace, 'agent', [], []);

    expect(report.toolCallCount['tool_call']).toBe(2);
    expect(report.toolCallCount['file_read']).toBe(1);
    expect(report.toolCallCount['subagent']).toBe(1);
  });

  it('computes skillsMissing from expected minus loaded', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
    ];

    const report = buildInvocationReport(
      trace,
      'agent',
      ['typescript', 'debugging', 'testing'],
      [],
    );

    expect(report.skillsLoaded).toEqual(['typescript']);
    expect(report.skillsMissing).toEqual(['debugging', 'testing']);
    expect(report.skillsExpected).toEqual([
      'typescript',
      'debugging',
      'testing',
    ]);
  });

  it('computes subagentsMissing from expected minus called', () => {
    const trace: TraceEntry[] = [
      entry('subagent', 'scout'),
    ];

    const report = buildInvocationReport(
      trace,
      'agent',
      [],
      ['scout', 'reviewer'],
    );

    expect(report.subagentsCalled).toEqual(['scout']);
    expect(report.subagentsMissing).toEqual(['reviewer']);
    expect(report.subagentsExpected).toEqual(['scout', 'reviewer']);
  });

  it('deduplicates repeated skill loads and subagent calls', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('file_read', 'read', '.opencode/skills/typescript/SKILL.md'),
      entry('subagent', 'scout'),
      entry('subagent', 'scout'),
    ];

    const report = buildInvocationReport(trace, 'agent', [], []);

    expect(report.skillsLoaded).toEqual(['typescript']);
    expect(report.subagentsCalled).toEqual(['scout']);
  });

  it('ignores file_read entries that do not match SKILL.md pattern', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', 'src/index.ts'),
      entry('file_read', 'read', '.opencode/config.yaml'),
    ];

    const report = buildInvocationReport(trace, 'agent', ['typescript'], []);

    expect(report.skillsLoaded).toEqual([]);
    expect(report.skillsMissing).toEqual(['typescript']);
  });

  it('sets agentName from the provided argument', () => {
    const report = buildInvocationReport([], 'my-agent', [], []);
    expect(report.agentName).toBe('my-agent');
  });
});

describe('buildInvocationReport on Windows paths', () => {
  it('detects skill and command loads when the trace uses backslashes or absolute Windows paths', () => {
    const trace: TraceEntry[] = [
      entry('file_read', 'read', 'C:\\Users\\dev\\proj\\.opencode\\skills\\gauge-spec-guard\\SKILL.md'),
      entry('file_read', 'read', '.opencode\\commands\\opsx-apply.md'),
      entry('file_read', 'read', 'C:/Users/dev/proj/.opencode/skills/typescript/SKILL.md'),
    ];

    const report = buildInvocationReport(trace, 'test-wizard', ['gauge-spec-guard'], [], ['opsx-apply']);

    expect(report.skillsLoaded.sort()).toEqual(['gauge-spec-guard', 'typescript']);
    expect(report.commandsLoaded).toEqual(['opsx-apply']);
    expect(report.skillsMissing).toEqual([]);
    expect(report.commandsMissing).toEqual([]);
  });

  it('does not treat a nested path segment as the skill name', () => {
    const trace: TraceEntry[] = [entry('file_read', 'read', 'C:\\proj\\.opencode\\skills\\a\\b\\SKILL.md')];
    expect(buildInvocationReport(trace, 'x', [], []).skillsLoaded).toEqual([]);
  });
});
