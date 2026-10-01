import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import type { AtlasGraph } from 'opencode-atlas';
import {
  atlasToProjectMap,
  buildAtlasNameIndex,
  didYouMean,
  flattenPermissions,
  resolveAtlasNodeId,
  suggestAtlasNames,
} from '../../src/discovery/atlas-adapter.js';

/** Small hand-written graph (mirrors packages/atlas/tests/fixtures/graph.small.json in spirit). */
export function smallGraph(): AtlasGraph {
  return {
    version: 1,
    projectRoot: 'C:/proj',
    generatedAt: '2026-09-30T00:00:00.000Z',
    nodes: [
      { id: 'agent:test-wizard', kind: 'agent', name: 'test-wizard', path: '.opencode/agents/test-wizard.md', summary: 'Orchestrator', group: 'test-wizard', meta: { mode: 'primary', permission: { task: { 'test-wizard-qualify': 'allow' } } } },
      { id: 'agent:test-wizard/test-wizard-qualify', kind: 'agent', name: 'test-wizard/test-wizard-qualify', path: '.opencode/agents/test-wizard/test-wizard-qualify.md', summary: 'Qualify', group: 'test-wizard', meta: { mode: 'subagent', shortName: 'test-wizard-qualify' } },
      { id: 'agent:test-wizard/test-wizard-runner', kind: 'agent', name: 'test-wizard/test-wizard-runner', path: '.opencode/agents/test-wizard/test-wizard-runner.md', summary: 'Runner', group: 'test-wizard', meta: { mode: 'subagent', shortName: 'test-wizard-runner' } },
      { id: 'agent:a/dup', kind: 'agent', name: 'a/dup', path: '.opencode/agents/a/dup.md', summary: 'dup a', meta: { shortName: 'dup' } },
      { id: 'agent:b/dup', kind: 'agent', name: 'b/dup', path: '.opencode/agents/b/dup.md', summary: 'dup b', meta: { shortName: 'dup' } },
      { id: 'skill:gauge-spec-guard', kind: 'skill', name: 'gauge-spec-guard', path: '.opencode/skills/gauge-spec-guard/SKILL.md', summary: 'Guard', meta: { dirName: 'gauge-spec-guard' } },
      { id: 'skill:coding-conventions', kind: 'skill', name: 'coding-conventions', path: '.opencode/skills/dir-vs-name/SKILL.md', summary: 'Conv', meta: { dirName: 'dir-vs-name' } },
      { id: 'command:opsx-apply', kind: 'command', name: 'opsx-apply', path: '.opencode/commands/opsx-apply.md', summary: 'Apply', meta: { agent: 'test-wizard' } },
      { id: 'script:.opencode/scripts/check.js', kind: 'script', name: '.opencode/scripts/check.js', path: '.opencode/scripts/check.js', meta: { role: 'script', exists: true } },
      { id: 'external:agent:ghost', kind: 'external', name: 'ghost', meta: { expectedKind: 'agent' } },
    ],
    edges: [
      { from: 'agent:test-wizard', to: 'agent:test-wizard/test-wizard-qualify', kind: 'delegates-to', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:3: permission.task', rule: 'D1' },
      { from: 'agent:test-wizard', to: 'agent:test-wizard/test-wizard-runner', kind: 'delegates-to', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:9: @test-wizard-runner', rule: 'D2' },
      { from: 'agent:test-wizard', to: 'external:agent:ghost', kind: 'delegates-to', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:10: @ghost', rule: 'D2' },
      { from: 'agent:test-wizard', to: 'skill:gauge-spec-guard', kind: 'uses-skill', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:12: `gauge-spec-guard`', rule: 'D6' },
      { from: 'agent:test-wizard/test-wizard-qualify', to: 'skill:coding-conventions', kind: 'uses-skill', source: 'llm', confidence: 0.8, evidence: 'quote' },
      { from: 'agent:test-wizard', to: 'script:.opencode/scripts/check.js', kind: 'runs-script', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:14: node .opencode/scripts/check.js', rule: 'D7' },
      { from: 'command:opsx-apply', to: 'agent:test-wizard', kind: 'delegates-to', source: 'static', confidence: 1, evidence: '.opencode/commands/opsx-apply.md: agent: test-wizard', rule: 'D10' },
      { from: 'agent:test-wizard', to: 'command:opsx-apply', kind: 'invokes-command', source: 'static', confidence: 1, evidence: '.opencode/agents/test-wizard.md:20: /opsx-apply', rule: 'D9' },
      { from: 'agent:test-wizard/test-wizard-runner', to: 'agent:test-wizard', kind: 'mentions', source: 'static', confidence: 1, evidence: 'x', rule: 'D6' },
    ],
    issues: [
      { rule: 'orphan-skill', severity: 'warning', message: 'skill coding-conventions is not referenced', nodeId: 'skill:coding-conventions', path: '.opencode/skills/dir-vs-name/SKILL.md' },
      { rule: 'unresolved-reference', severity: 'error', message: 'agent ghost does not exist', nodeId: 'agent:test-wizard', path: '.opencode/agents/test-wizard.md', line: 10 },
    ],
    meta: { externalPlugins: [], externalTools: [], instructions: [] },
  };
}

describe('atlasToProjectMap', () => {
  const map = atlasToProjectMap(smallGraph());

  it('maps agents with canonical names, short names, subagents, skills and permissions', () => {
    const wizard = map.agents.find((a) => a.name === 'test-wizard')!;
    expect(wizard.id).toBe('agent:test-wizard');
    expect(wizard.mode).toBe('primary');
    expect(wizard.group).toBe('test-wizard');
    expect(wizard.subagents).toEqual(['test-wizard/test-wizard-qualify', 'test-wizard/test-wizard-runner', 'ghost']);
    expect(wizard.skills).toEqual(['gauge-spec-guard']);
    expect(wizard.permissions).toEqual({ task: '{"test-wizard-qualify":"allow"}' });
    const qualify = map.agents.find((a) => a.name === 'test-wizard/test-wizard-qualify')!;
    expect(qualify.shortName).toBe('test-wizard-qualify');
    expect(qualify.skills).toEqual(['coding-conventions']);
  });

  it('maps skills, commands (with agent) and scripts', () => {
    expect(map.skills.map((s) => s.name).sort()).toEqual(['coding-conventions', 'gauge-spec-guard']);
    expect(map.commands).toEqual([expect.objectContaining({ id: 'command:opsx-apply', name: 'opsx-apply', agent: 'test-wizard', description: 'Apply' })]);
    expect(map.scripts).toEqual([expect.objectContaining({ name: '.opencode/scripts/check.js', role: 'script', exists: true })]);
    // resolve() so the expectation holds on POSIX too, where 'C:/proj' is not absolute and gets the cwd prepended
    expect(map.commands[0]!.filepath.replace(/\\/g, '/')).toBe(resolve('C:/proj', '.opencode', 'commands', 'opsx-apply.md').replace(/\\/g, '/'));
  });

  it('turns delegates-to / uses-skill / invokes-command / runs-script edges into dependencies (mentions dropped)', () => {
    expect(map.dependencies).toEqual([
      expect.objectContaining({ from: 'test-wizard', to: 'test-wizard/test-wizard-qualify', type: 'subagent', rule: 'D1', source: 'static' }),
      expect.objectContaining({ from: 'test-wizard', to: 'test-wizard/test-wizard-runner', type: 'subagent' }),
      expect.objectContaining({ from: 'test-wizard', to: 'ghost', type: 'subagent' }),
      expect.objectContaining({ from: 'test-wizard', to: 'gauge-spec-guard', type: 'skill', evidence: expect.stringContaining('test-wizard.md:12') }),
      expect.objectContaining({ from: 'test-wizard/test-wizard-qualify', to: 'coding-conventions', type: 'skill', source: 'llm' }),
      expect.objectContaining({ from: 'test-wizard', to: '.opencode/scripts/check.js', type: 'script' }),
      expect.objectContaining({ from: 'opsx-apply', to: 'test-wizard', type: 'subagent', rule: 'D10' }),
      expect.objectContaining({ from: 'test-wizard', to: 'opsx-apply', type: 'command' }),
    ]);
  });

  it('keeps issues sorted errors-first and exposes the graph', () => {
    expect(map.issues.map((i) => i.severity)).toEqual(['error', 'warning']);
    expect(map.issues[0]).toMatchObject({ rule: 'unresolved-reference', line: 10 });
    expect((map.graph as AtlasGraph).nodes).toHaveLength(10);
    expect(map.agentsMd).toBeNull();
  });
});

describe('flattenPermissions', () => {
  it('stringifies scalars and JSON-encodes nested rules; arrays become true flags', () => {
    expect(flattenPermissions({ edit: 'allow', bash: { 'git *': 'ask' }, webfetch: true })).toEqual({ edit: 'allow', bash: '{"git *":"ask"}', webfetch: 'true' });
    expect(flattenPermissions(['edit', 'bash'])).toEqual({ edit: 'true', bash: 'true' });
    expect(flattenPermissions(undefined)).toEqual({});
  });
});

describe('name index', () => {
  const index = buildAtlasNameIndex(smallGraph());

  it('resolves canonical names, unambiguous short names (with or without @) and skill directory names', () => {
    expect(resolveAtlasNodeId(index, 'agent', 'test-wizard')).toBe('agent:test-wizard');
    expect(resolveAtlasNodeId(index, 'agent', 'test-wizard-qualify')).toBe('agent:test-wizard/test-wizard-qualify');
    expect(resolveAtlasNodeId(index, 'agent', '@test-wizard-qualify')).toBe('agent:test-wizard/test-wizard-qualify');
    expect(resolveAtlasNodeId(index, 'agent', 'test-wizard/test-wizard-qualify')).toBe('agent:test-wizard/test-wizard-qualify');
    expect(resolveAtlasNodeId(index, 'skill', 'dir-vs-name')).toBe('skill:coding-conventions');
    expect(resolveAtlasNodeId(index, 'command', 'opsx-apply')).toBe('command:opsx-apply');
  });

  it('does not resolve externals or ambiguous short names', () => {
    expect(resolveAtlasNodeId(index, 'agent', 'ghost')).toBeUndefined();
    expect(resolveAtlasNodeId(index, 'agent', 'dup')).toBeUndefined();
    expect(index.ambiguous.get('dup')).toEqual(['a/dup', 'b/dup']);
  });

  it('suggests close names', () => {
    expect(suggestAtlasNames(index, 'agent', 'dup')).toEqual(['a/dup', 'b/dup']);
    expect(suggestAtlasNames(index, 'agent', 'test-wizard-qualfy')).toEqual(['test-wizard/test-wizard-qualify']);
    expect(suggestAtlasNames(index, 'agent', 'other/test-wizard-runner')[0]).toBe('test-wizard/test-wizard-runner');
    expect(suggestAtlasNames(index, 'skill', 'gauge-guard')).toEqual(['gauge-spec-guard']);
    expect(suggestAtlasNames(index, 'skill', 'zzzzzzzz')).toEqual([]);
    expect(didYouMean(index, 'agent', 'test-wizard-qualfy')).toBe(' (did you mean "test-wizard/test-wizard-qualify"?)');
    expect(didYouMean(index, 'agent', 'zzzzzzzz')).toBe('');
  });
});
