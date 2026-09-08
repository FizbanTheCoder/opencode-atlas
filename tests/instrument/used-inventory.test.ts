import { describe, it, expect } from 'vitest';
import { collectUsedInventory } from '../../src/instrument/used-inventory.js';
import type { TraceEntry } from '../../src/types.js';

function entry(
  type: TraceEntry['type'],
  name: string,
  extra: Partial<TraceEntry> = {},
): TraceEntry {
  return { timestamp: 1, type, name, duration: 1, ...extra };
}

describe('collectUsedInventory', () => {
  it('counts an inlined skill as used even without a file_read', () => {
    const used = collectUsedInventory({ skill: 'gauge-code-guard', mode: 'skill' }, []);
    expect(used.skills).toEqual(['gauge-code-guard']);
    expect(used.agents).toEqual([]);
  });

  it('merges declared parent/agent with task-tool subagents and trace.agent', () => {
    const traces: TraceEntry[] = [
      entry('tool_call', 'task', {
        input: JSON.stringify({ subagent_type: 'test-wizard-qualify' }),
      }),
      entry('model_call', 'opencode/gpt', { agent: 'test-wizard' }),
    ];
    const used = collectUsedInventory(
      { agent: 'test-wizard-qualify', parent: 'test-wizard', mode: 'subagent' },
      traces,
    );
    expect(used.agents).toEqual(['test-wizard', 'test-wizard-qualify']);
  });

  it('detects commands from .opencode/commands/*.md reads plus declared command', () => {
    const traces: TraceEntry[] = [
      entry('file_read', 'read', { input: '.opencode/commands/write-eval.md' }),
    ];
    const used = collectUsedInventory({ command: 'greet', mode: 'command' }, traces);
    expect(used.commands).toEqual(['greet', 'write-eval']);
  });

  it('detects skills loaded at runtime via SKILL.md reads', () => {
    const traces: TraceEntry[] = [
      entry('file_read', 'read', { input: '.opencode/skills/typescript/SKILL.md' }),
    ];
    const used = collectUsedInventory({ agent: 'eval-writer', mode: 'standalone' }, traces);
    expect(used.agents).toEqual(['eval-writer']);
    expect(used.skills).toEqual(['typescript']);
  });
});
