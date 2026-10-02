import { describe, it, expect } from 'vitest';
import { DEFAULT_FILTERS, applyFilters, applyRuntimeLocally, displayLabel, parseEvidence, toCytoscapeElements, vscodeLink } from '../../src/dashboard/lib/atlas-client.js';
import { loadSmall } from './map-fixtures.js';

describe('toCytoscapeElements', () => {
  const { graph, runtime } = loadSmall();
  const overlaid = applyRuntimeLocally(graph, runtime);
  const els = toCytoscapeElements(overlaid, applyFilters(overlaid, DEFAULT_FILTERS));
  const node = (id: string) => els.nodes.find((n) => n.data.id === id)!;

  it('creates one compound parent per group and assigns children', () => {
    const groups = els.nodes.filter((n) => n.data.isGroup).map((n) => n.data.id);
    expect(groups).toEqual(['group:test-summoner', 'group:test-wizard']);
    expect(node('agent:test-wizard').data.parent).toBe('group:test-wizard');
    expect(node('plugin:.opencode/plugins/notify.js').data.parent).toBeUndefined();
    expect(els.nodes.length).toBe(overlaid.nodes.length + 2);
  });

  it('encodes kind, coverage, severity, search match and invocations as classes / data', () => {
    const wizard = node('agent:test-wizard');
    expect(wizard.classes).toBe('agent cov-covered sev-warning invoked');
    expect(wizard.data.label).toBe('test-wizard ×12');
    expect(wizard.data.invocations).toBe(12);
    expect(wizard.data.issueCount).toBe(1); // runtime-undeclared-call
    const composer = node('agent:test-wizard/test-wizard-composer');
    expect(composer.classes).toContain('cov-failing');
    expect(composer.classes).toContain('sev-error');
    expect(composer.data.label).toBe('test-wizard-composer ×9'); // meta.shortName
    const summoner = node('agent:test-summoner');
    expect(summoner.classes).toContain('cov-stub'); // S22: only a smoke stub → its own class, never cov-covered / cov-uncovered
    expect(summoner.classes).toContain('sev-error'); // skill-unresolved-reference
    // indirect only → its own class (amber dashed border), never cov-uncovered / cov-covered
    const summon = node('command:summon');
    expect(summon.classes).toBe('command cov-indirect sev-warning');
    expect(summon.data.coverage).toBe('indirect');
    expect(node('plugin:.opencode/plugins/notify.js').classes).toBe('plugin cov-n/a sev-none');
  });

  it('every edge references nodes that exist in the element set', () => {
    const ids = new Set(els.nodes.map((n) => n.data.id));
    for (const e of els.edges) {
      expect(ids.has(e.data.source)).toBe(true);
      expect(ids.has(e.data.target)).toBe(true);
    }
    expect(els.edges).toHaveLength(overlaid.edges.length);
    expect(new Set(els.edges.map((e) => e.data.id)).size).toBe(els.edges.length);
  });

  it('edge classes: source, kind, never-invoked', () => {
    const runtimeEdge = els.edges.find((e) => e.data.edgeSource === 'runtime')!;
    expect(runtimeEdge.classes).toBe('src-runtime uses-skill');
    expect(runtimeEdge.data.invocations).toBe(2);
    const never = els.edges.find((e) => e.data.source === 'agent:test-summoner' && e.data.target === 'agent:test-wizard')!;
    expect(never.classes).toBe('src-static delegates-to never-invoked');
    expect(never.data.neverInvoked).toBe(true);
    const llm = els.edges.find((e) => e.data.edgeSource === 'llm')!;
    expect(llm.classes).toBe('src-llm writes');
  });

  it('search matches get the match class', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, search: 'summon' });
    const e = toCytoscapeElements(overlaid, v);
    expect(e.nodes.find((n) => n.data.id === 'command:summon')!.classes).toContain('match');
    expect(e.nodes.find((n) => n.data.id === 'agent:test-wizard')!.classes).not.toContain('match');
  });
});

describe('labels and evidence links', () => {
  it('displayLabel prefers meta.shortName, else the last path segment', () => {
    expect(displayLabel({ id: 'a', kind: 'agent', name: 'x/y/z', meta: {} })).toBe('z');
    expect(displayLabel({ id: 'a', kind: 'agent', name: 'x/y', meta: { shortName: 'alias' } })).toBe('alias');
    expect(displayLabel({ id: 's', kind: 'script', name: '.opencode/skills/g/scripts/check.js', meta: {} })).toBe('check.js');
  });

  it('parseEvidence splits "<path>:<line>: <text>" and keeps quotes as text', () => {
    expect(parseEvidence('.opencode/agents/a.md:12: Load `x` before writing.')).toEqual({ path: '.opencode/agents/a.md', line: 12, text: 'Load `x` before writing.' });
    expect(parseEvidence('"After each checkpoint, update the state file"')).toEqual({ text: '"After each checkpoint, update the state file"' });
    expect(parseEvidence('.opencode/agents/test-wizard.md: permission.task."x": allow')).toEqual({ text: '.opencode/agents/test-wizard.md: permission.task."x": allow' });
    expect(parseEvidence(undefined)).toBeUndefined();
  });

  it('vscodeLink uses forward slashes and works with Windows roots', () => {
    expect(vscodeLink('C:\\Users\\me\\proj\\', '.opencode/agents/a.md', 12)).toBe('vscode://file/C:/Users/me/proj/.opencode/agents/a.md:12');
    expect(vscodeLink('/home/me/proj', 'evals/a.eval.yaml')).toBe('vscode://file//home/me/proj/evals/a.eval.yaml');
  });
});
