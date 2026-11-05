'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AtlasGraph, AtlasNode } from 'opencode-atlas';
import ProjectPicker from '../components/ProjectPicker';
import { getCurrentProject, isConcreteProject, setCurrentProject } from '../../lib/current-project';
import {
  DEFAULT_FILTERS,
  NO_GROUP,
  STATUS_COLOR,
  applyFilters,
  applyRuntimeLocally,
  coverageReport,
  filtersToParams,
  hasOverlay,
  issuesByNode,
  mergeMapPayload,
  nodeEvals,
  parseFilters,
  toCytoscapeElements,
  type AtlasRuntime,
  type MapFilters,
  type MapPayload,
} from '../../lib/atlas-client';
import GraphCanvas, { type RenderStats } from '../../components/map/GraphCanvas';
import Legend from '../../components/map/Legend';
import Filters from '../../components/map/Filters';
import NodePanel, { type ActionState } from '../../components/map/NodePanel';
import IssuesPanel from '../../components/map/IssuesPanel';
import CoveragePanel from '../../components/map/CoveragePanel';

type Tab = 'node' | 'issues' | 'coverage';
type Live = 'off' | 'connecting' | 'live' | 'error';

interface SsePayload extends MapPayload {
  changedPaths?: string[];
}

/**
 * /map?project=<path>[&node=<id>][&kinds=..&groups=..&sources=..&problems=1&uncovered=1&q=..][&synthetic=300]
 * One page: cytoscape graph (static declarations + runtime overlay + eval coverage), filters in the URL,
 * node / issues / coverage panels, live updates over SSE.
 */
export default function MapPage() {
  const [project, setProject] = useState<string | null>(null);
  const [synthetic, setSynthetic] = useState<number | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [payload, setPayload] = useState<MapPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<MapFilters>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [centerNonce, setCenterNonce] = useState(0);
  const [tab, setTab] = useState<Tab>('coverage');
  const [live, setLive] = useState<Live>('off');
  const [lastUpdate, setLastUpdate] = useState<{ at: Date; paths: string[] } | null>(null);
  const [render, setRender] = useState<RenderStats | null>(null);
  const [rankDir, setRankDir] = useState<'LR' | 'TB'>('TB'); // TB spreads wide ranks (many skills/scripts) across the wide canvas
  const [runState, setRunState] = useState<ActionState>({ status: 'idle' });
  const [stubState, setStubState] = useState<ActionState>({ status: 'idle' });
  const [stubTarget, setStubTarget] = useState<string | null>(null);
  const [showLegend, setShowLegend] = useState(true);
  const [hydrated, setHydrated] = useState(false);

  // --- URL → state (once) -------------------------------------------------------------------------
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const syn = params.get('synthetic');
    if (syn) setSynthetic(Math.min(2000, Math.max(5, Number(syn) || 300)));
    const cur = getCurrentProject();
    const p = params.get('project') ?? (isConcreteProject(cur) ? cur : null);
    setProject(p);
    if (!p && !syn) setShowPicker(true);
    setFilters(parseFilters(params));
    const node = params.get('node');
    if (node) {
      setSelectedId(node);
      setTab('node');
    }
    setHydrated(true);
  }, []);

  // --- state → URL (replaceState; no navigation). Only after hydration, otherwise the first render
  // would wipe the query before the URL → state effect has applied it.
  useEffect(() => {
    if (!hydrated) return;
    const base = new URLSearchParams(window.location.search);
    const p = filtersToParams(filters, base);
    if (project) p.set('project', project);
    else p.delete('project');
    if (selectedId) p.set('node', selectedId);
    else p.delete('node');
    if (synthetic) p.set('synthetic', String(synthetic));
    const qs = p.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, '', next);
  }, [hydrated, filters, project, selectedId, synthetic]);

  // --- initial load + SSE -------------------------------------------------------------------------
  useEffect(() => {
    if (synthetic) {
      setLive('off');
      setPayload(null);
      setError(null);
      fetch(`/api/map?synthetic=${synthetic}`)
        .then((r) => r.json())
        .then((d: MapPayload & { error?: string }) => (d.error ? setError(d.error) : setPayload(d)))
        .catch((e: Error) => setError(e.message));
      return;
    }
    if (!project) return;
    setPayload(null);
    setError(null);
    setLive('connecting');
    let closed = false;
    fetch(`/api/map?project=${encodeURIComponent(project)}`)
      .then(async (r) => {
        const d = (await r.json()) as MapPayload & { error?: string };
        if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
        if (!closed) setPayload(d);
      })
      .catch((e: Error) => {
        if (!closed) setError(e.message);
      });
    const es = new EventSource(`/api/map/events?project=${encodeURIComponent(project)}`);
    es.addEventListener('graph', (evt) => {
      const d = JSON.parse((evt as MessageEvent).data) as SsePayload;
      // The live event carries no server warnings — merge instead of replacing, or the warnings
      // from the initial fetch would disappear on the first update (#57).
      setPayload((prev) =>
        mergeMapPayload(prev, {
          graph: d.graph,
          runtime: d.runtime,
          overlayApplied: d.overlayApplied,
          runtimeSource: d.runtimeSource,
        }),
      );
      setLive('live');
      if (d.changedPaths?.length) setLastUpdate({ at: new Date(), paths: d.changedPaths });
    });
    es.addEventListener('error', () => setLive(es.readyState === EventSource.CLOSED ? 'error' : 'connecting'));
    es.onopen = () => setLive('live');
    return () => {
      closed = true;
      es.close();
    };
  }, [project, synthetic]);

  // --- derived --------------------------------------------------------------------------------------
  const graph: AtlasGraph | null = useMemo(() => (payload ? applyRuntimeLocally(payload.graph, payload.runtime) : null), [payload]);
  const view = useMemo(() => (graph ? applyFilters(graph, filters) : null), [graph, filters]);
  const elements = useMemo(() => (graph && view ? toCytoscapeElements(graph, view) : { nodes: [], edges: [] }), [graph, view]);
  const issuesMap = useMemo(() => (graph ? issuesByNode(graph) : new Map()), [graph]);
  const coverage = useMemo(() => (graph ? coverageReport(graph) : null), [graph]);
  const groups = useMemo(() => {
    if (!graph) return [] as string[];
    const set = new Set<string>();
    for (const n of graph.nodes) set.add(n.group ?? NO_GROUP);
    return [...set].sort((a, b) => (a === NO_GROUP ? 1 : b === NO_GROUP ? -1 : a.localeCompare(b)));
  }, [graph]);
  const kindCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const n of graph?.nodes ?? []) c[n.kind] = (c[n.kind] ?? 0) + 1;
    return c;
  }, [graph]);
  const groupCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const n of graph?.nodes ?? []) c[n.group ?? NO_GROUP] = (c[n.group ?? NO_GROUP] ?? 0) + 1;
    return c;
  }, [graph]);
  const problemCount = useMemo(() => (graph ? graph.nodes.filter((n) => issuesMap.has(n.id)).length : 0), [graph, issuesMap]);
  const uncoveredCount = coverage?.totals.uncovered.length ?? 0;
  const indirectCount = (coverage?.totals.indirect ?? 0) + (coverage?.totals.stub ?? 0);
  const stubCount = coverage?.totals.stub ?? 0;
  const selected: AtlasNode | null = useMemo(() => (graph && selectedId ? graph.nodes.find((n) => n.id === selectedId) ?? null : null), [graph, selectedId]);
  const hasRuntime = !!(payload?.runtime || payload?.overlayApplied || (graph && hasOverlay(graph)));
  const projectRoot = graph?.projectRoot ?? project ?? '';
  const errorCount = graph?.issues.filter((i) => i.severity === 'error').length ?? 0;
  const warningCount = graph?.issues.filter((i) => i.severity === 'warning').length ?? 0;

  // --- actions ----------------------------------------------------------------------------------
  const select = useCallback((id: string | null, center = false) => {
    setSelectedId(id);
    if (id) setTab('node');
    if (center) setCenterNonce((n) => n + 1);
  }, []);

  const onSelectProject = (path: string | null) => {
    setProject(path);
    setSelectedId(null);
    setSynthetic(null);
    if (path) setShowPicker(false);
  };

  const runEvals = async (node: AtlasNode) => {
    if (!project) return;
    setRunState({ status: 'busy' });
    const ev = nodeEvals(node);
    const specName = ev?.specs?.[0]?.replace(/^.*[\\/]/, '').replace(/\.eval\.ya?ml$/, '');
    const body: Record<string, string> = { projectPath: project };
    if (specName) body['spec'] = specName;
    else body['agent'] = node.name.includes('/') ? node.name.slice(node.name.lastIndexOf('/') + 1) : node.name;
    try {
      const r = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = (await r.json()) as { jobId?: string; error?: string };
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setRunState({ status: 'ok', message: `Eval job started (${specName ? `--spec ${specName}` : `--agent ${body['agent']}`}).`, href: `/run?job=${encodeURIComponent(d.jobId ?? '')}` });
    } catch (e) {
      setRunState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const generateStub = async (node: AtlasNode) => {
    if (!project) return;
    setStubTarget(node.id);
    setStubState({ status: 'busy' });
    try {
      const r = await fetch('/api/map/stub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectPath: project, kind: node.kind, name: node.name }) });
      const d = (await r.json()) as { file?: string; error?: string };
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setStubState({ status: 'ok', message: `Created ${d.file}. It counts as covered once agent-eval export-atlas runs again; shown as covered (no run yet) meanwhile.` });
      // Optimistic: mark the node as covered-without-run until the next runtime export.
      setPayload((prev) => {
        if (!prev) return prev;
        const runtime: AtlasRuntime = prev.runtime ? { ...prev.runtime, nodes: { ...prev.runtime.nodes } } : { version: 1, source: 'dashboard (stub)', nodes: {} };
        runtime.nodes[node.id] = { ...(runtime.nodes[node.id] ?? {}), evals: { specs: [d.file ?? 'evals/'], cases: 1 } };
        const graphWithoutOverlay = { ...prev.graph, meta: { ...prev.graph.meta } } as AtlasGraph;
        delete (graphWithoutOverlay.meta as unknown as Record<string, unknown>)['runtime'];
        return { ...prev, graph: graphWithoutOverlay, runtime, overlayApplied: false };
      });
    } catch (e) {
      setStubState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  // --- render ----------------------------------------------------------------------------------
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', height: 'calc(100vh - 7.5rem)', minHeight: 560 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontSize: '1.3rem' }}>Atlas map</h1>
        {synthetic ? (
          <span style={{ color: '#fbbf24', fontSize: '0.8rem' }}>synthetic graph · {synthetic} nodes</span>
        ) : (
          <span style={{ color: '#94a3b8', fontFamily: 'monospace', fontSize: '0.8rem' }}>{project ?? 'no project selected'}</span>
        )}
        <button onClick={() => setShowPicker((v) => !v)} style={smallBtn}>
          {showPicker ? 'Hide projects' : 'Change project'}
        </button>
        <LiveBadge live={live} synthetic={!!synthetic} lastUpdate={lastUpdate} />
        {graph && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.8rem' }}>
            <Stat label="nodes" value={`${view?.nodes.length ?? 0}/${graph.nodes.length}`} />
            <Stat label="edges" value={`${view?.edges.length ?? 0}/${graph.edges.length}`} />
            <Stat label="errors" value={errorCount} color={errorCount ? STATUS_COLOR.error : undefined} onClick={() => setTab('issues')} />
            <Stat label="warnings" value={warningCount} color={warningCount ? STATUS_COLOR.warning : undefined} onClick={() => setTab('issues')} />
            {coverage && (
              <Stat
                label="coverage"
                value={`${coverage.totals.pct}% own · ${stubCount} stub · ${coverage.totals.indirect} indirect · ${uncoveredCount} uncovered · ${coverage.totals.failing} failing`}
                color={coverage.totals.pct >= 80 ? STATUS_COLOR.covered : coverage.totals.pct >= 50 ? STATUS_COLOR.warning : STATUS_COLOR.failing}
                onClick={() => setTab('coverage')}
              />
            )}
            {render && <Stat label="render" value={`${render.ms} ms${render.lowDetail ? ' · low detail' : ''}`} title={`add ${render.addMs} ms · dagre ${render.layoutMs} ms · paint ${render.paintMs} ms (current view)`} />}
          </div>
        )}
      </div>

      {showPicker && (
        <ProjectPicker
          value={project}
          onChange={(p) => {
            if (p) setCurrentProject(p);
            onSelectProject(p);
          }}
        />
      )}

      {error && (
        <div style={{ backgroundColor: '#1e293b', border: `1px solid ${STATUS_COLOR.error}`, borderRadius: '0.5rem', padding: '0.75rem 1rem', color: '#fca5a5' }}>
          Failed to load the atlas: {error}
        </div>
      )}

      {/* Server-side warnings the graph was built with — e.g. the spec files that had to be
          skipped. They used to be computed and then dropped on the floor (#57). */}
      {payload?.warnings && payload.warnings.length > 0 && (
        <div style={{ backgroundColor: '#1e293b', border: `1px solid ${STATUS_COLOR.warning}`, borderRadius: '0.5rem', padding: '0.75rem 1rem', color: '#fcd34d' }}>
          <div style={{ fontWeight: 600 }}>The atlas was built with warnings</div>
          <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.2rem', fontSize: '0.85rem' }}>
            {payload.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {graph && (
        <Filters filters={filters} groups={groups} kindCounts={kindCounts} groupCounts={groupCounts} problemCount={problemCount} uncoveredCount={uncoveredCount} indirectCount={indirectCount} onChange={setFilters} />
      )}

      <div style={{ display: 'flex', gap: '0.75rem', flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, position: 'relative', minWidth: 0, border: '1px solid #1e293b', borderRadius: '0.5rem', overflow: 'hidden' }}>
          {!graph && !error && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
              {project || synthetic ? 'Scanning project…' : 'Select a project location to draw its atlas.'}
            </div>
          )}
          {graph && <GraphCanvas elements={elements} selectedId={selectedId} centerNonce={centerNonce} onSelect={(id) => select(id)} onRendered={setRender} rankDir={rankDir} />}
          <div style={{ position: 'absolute', left: 8, bottom: 8, display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'flex-start' }}>
            <div style={{ display: 'flex', gap: '0.3rem' }}>
              <button onClick={() => setShowLegend((v) => !v)} style={smallBtn}>{showLegend ? 'Hide legend' : 'Legend'}</button>
              <button onClick={() => setRankDir((d) => (d === 'LR' ? 'TB' : 'LR'))} style={smallBtn} title="Layout direction">
                {rankDir === 'LR' ? '→ left-right' : '↓ top-bottom'}
              </button>
            </div>
            {showLegend && <Legend />}
          </div>
        </div>

        <aside style={{ width: 380, flexShrink: 0, backgroundColor: '#1e293b', borderRadius: '0.5rem', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', borderBottom: '1px solid #334155' }}>
            {(['node', 'issues', 'coverage'] as Tab[]).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                style={{ flex: 1, background: tab === t ? '#0f172a' : 'transparent', color: tab === t ? '#f1f5f9' : '#94a3b8', border: 'none', borderBottom: tab === t ? '2px solid #38bdf8' : '2px solid transparent', padding: '0.5rem', cursor: 'pointer', fontSize: '0.8rem', textTransform: 'capitalize' }}
              >
                {t}
                {t === 'issues' && graph ? ` (${graph.issues.length})` : ''}
                {t === 'coverage' && coverage ? ` ${coverage.totals.pct}%` : ''}
              </button>
            ))}
          </div>
          <div style={{ padding: '0.8rem', overflowY: 'auto', flex: 1 }}>
            {tab === 'node' &&
              (selected && graph ? (
                <NodePanel graph={graph} node={selected} issues={issuesMap.get(selected.id) ?? []} projectRoot={projectRoot} onSelect={(id) => select(id, true)} onRunEvals={runEvals} runState={runState} onGenerateStub={generateStub} stubState={stubState} canAct={!!project} />
              ) : (
                <div style={{ color: '#64748b', fontSize: '0.85rem' }}>
                  {selectedId ? `Node ${selectedId} is not in this graph (filtered out or removed).` : 'Click a node to see its frontmatter, relations with evidence, issues, runtime and evals.'}
                </div>
              ))}
            {tab === 'issues' && graph && <IssuesPanel issues={graph.issues} projectRoot={projectRoot} onSelect={(id) => select(id, true)} />}
            {tab === 'coverage' && graph && (
              <CoveragePanel graph={graph} projectRoot={projectRoot} hasRuntime={hasRuntime} runtimeSource={payload?.runtimeSource} onSelect={(id) => select(id, true)} onGenerateStub={generateStub} stubState={stubState} stubTarget={stubTarget} canGenerate={!!project} />
            )}
            {!graph && <div style={{ color: '#64748b', fontSize: '0.85rem' }}>No graph loaded.</div>}
          </div>
        </aside>
      </div>
    </div>
  );
}

function LiveBadge({ live, synthetic, lastUpdate }: { live: Live; synthetic: boolean; lastUpdate: { at: Date; paths: string[] } | null }) {
  if (synthetic) return null;
  const color = live === 'live' ? STATUS_COLOR.covered : live === 'connecting' ? STATUS_COLOR.warning : live === 'error' ? STATUS_COLOR.error : '#64748b';
  const text = live === 'live' ? 'live' : live === 'connecting' ? 'connecting…' : live === 'error' ? 'live updates lost' : 'static';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color }} title="Server-sent events from the atlas watcher: a prompt change re-scans the project and redraws the map">
      <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: color }} />
      {text}
      {lastUpdate && (
        <span style={{ color: '#94a3b8' }} title={lastUpdate.paths.join('\n')}>
          · updated {lastUpdate.at.toLocaleTimeString()} ({lastUpdate.paths.length} file{lastUpdate.paths.length === 1 ? '' : 's'})
        </span>
      )}
    </span>
  );
}

function Stat({ label, value, color, onClick, title }: { label: string; value: string | number; color?: string; onClick?: () => void; title?: string }) {
  return (
    <span
      onClick={onClick}
      title={title}
      style={{ backgroundColor: '#1e293b', borderRadius: '9999px', padding: '0.15rem 0.6rem', color: color ?? '#cbd5e1', cursor: onClick ? 'pointer' : 'default', border: `1px solid ${color ? `${color}66` : '#334155'}` }}
    >
      <span style={{ color: '#64748b', marginRight: '0.3rem' }}>{label}</span>
      {value}
    </span>
  );
}

const smallBtn: React.CSSProperties = { background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.2rem 0.55rem', cursor: 'pointer', fontSize: '0.75rem' };
