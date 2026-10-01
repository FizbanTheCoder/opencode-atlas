import { describe, it, expect } from 'vitest';
import { DEFAULT_FILTERS, applyFilters, applyRuntimeLocally, filtersToParams, parseFilters, type MapFilters } from '../../src/dashboard/lib/atlas-client.js';
import { loadSmall } from './map-fixtures.js';

describe('filters ↔ URL', () => {
  it('parses only known values and round-trips non-default state', () => {
    const f = parseFilters(new URLSearchParams('kinds=agent,bogus,skill&groups=test-wizard&sources=runtime,static&problems=1&uncovered=1&indirect=1&q=wiz'));
    expect(f).toEqual<MapFilters>({ kinds: ['agent', 'skill'], groups: ['test-wizard'], sources: ['runtime', 'static'], onlyProblems: true, onlyUncovered: true, includeIndirect: true, search: 'wiz' });
    const p = filtersToParams(f, new URLSearchParams('project=C:/x&node=agent:a&kinds=old'));
    expect(p.get('project')).toBe('C:/x');
    expect(p.get('node')).toBe('agent:a');
    expect(p.get('kinds')).toBe('agent,skill');
    expect(parseFilters(p)).toEqual(f);
  });

  it('serializes defaults to nothing', () => {
    expect(filtersToParams(DEFAULT_FILTERS).toString()).toBe('');
    expect(parseFilters(new URLSearchParams(''))).toEqual(DEFAULT_FILTERS);
  });
});

describe('applyFilters', () => {
  const { graph, runtime } = loadSmall();
  const overlaid = applyRuntimeLocally(graph, runtime);
  const ids = (v: { nodes: { id: string }[] }) => v.nodes.map((n) => n.id).sort();

  it('no filters → whole graph', () => {
    const v = applyFilters(overlaid, DEFAULT_FILTERS);
    expect(v.nodes).toHaveLength(overlaid.nodes.length);
    expect(v.edges).toHaveLength(overlaid.edges.length);
    expect(v.matches.size).toBe(0);
  });

  it('kind + group select nodes and drop dangling edges', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, kinds: ['agent'], groups: ['test-wizard'] });
    expect(ids(v)).toEqual(['agent:test-wizard', 'agent:test-wizard/test-wizard-composer']);
    expect(v.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['agent:test-wizard>agent:test-wizard/test-wizard-composer']);
  });

  it('group filter knows the "(no group)" bucket', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, groups: ['(no group)'] });
    expect(ids(v)).toEqual(['external:skill:code-review', 'instruction-file:AGENTS.md', 'mcp-server:context7', 'plugin:.opencode/plugins/notify.js']);
  });

  it('only uncovered keeps agent/command/skill without any spec; "include indirect" adds the indirect-only ones', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, onlyUncovered: true });
    expect(ids(v)).toEqual(['agent:test-summoner', 'skill:gauge-spec-guard']);
    const withIndirect = applyFilters(overlaid, { ...DEFAULT_FILTERS, onlyUncovered: true, includeIndirect: true });
    expect(ids(withIndirect)).toEqual(['agent:test-summoner', 'command:summon', 'skill:gauge-spec-guard']);
    // include indirect alone (without only uncovered) changes nothing
    expect(applyFilters(overlaid, { ...DEFAULT_FILTERS, includeIndirect: true }).nodes).toHaveLength(overlaid.nodes.length);
  });

  it('only problems keeps nodes with issues plus their neighbours, respecting kind filters', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, onlyProblems: true });
    // every node with an issue is present …
    for (const i of overlaid.issues) if (i.nodeId) expect(ids(v)).toContain(i.nodeId);
    // … and a clean neighbour too (state file's neighbour is test-wizard, which has issues anyway; AGENTS.md is a neighbour of the skill)
    expect(ids(v)).toContain('instruction-file:AGENTS.md');
    expect(ids(v)).not.toContain('plugin:.opencode/plugins/notify.js');
    const onlyAgents = applyFilters(overlaid, { ...DEFAULT_FILTERS, onlyProblems: true, kinds: ['agent'] });
    expect(onlyAgents.nodes.every((n) => n.kind === 'agent')).toBe(true);
  });

  it('search keeps matches + neighbours and reports the matches', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, search: 'SUMMON' });
    expect([...v.matches].sort()).toEqual(['agent:test-summoner', 'command:summon']);
    expect(ids(v)).toEqual(['agent:test-summoner', 'agent:test-wizard', 'command:summon', 'external:skill:code-review']);
  });

  it('edge source filter drops edges only', () => {
    const v = applyFilters(overlaid, { ...DEFAULT_FILTERS, sources: ['runtime'] });
    expect(v.nodes).toHaveLength(overlaid.nodes.length);
    expect(v.edges).toHaveLength(1);
    expect(v.edges[0]!.source).toBe('runtime');
    const llm = applyFilters(overlaid, { ...DEFAULT_FILTERS, sources: ['llm'] });
    expect(llm.edges.map((e) => e.kind)).toEqual(['writes']);
  });
});
