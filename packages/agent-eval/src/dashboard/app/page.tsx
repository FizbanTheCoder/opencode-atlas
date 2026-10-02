'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentProject, isConcreteProject, scopeQuery } from '../lib/current-project';
import { ChipList, KindChip } from '../components/ChipList';
import { applyRuntimeLocally, coverageReport, type MapPayload } from '../lib/atlas-client';

/** Atlas coverage tile (S6/S10): % of agents/commands/skills with a spec of their own, plus the indirect-only and uncovered counts, from /api/map. */
interface AtlasTile {
  /** own specs / total, 0..100 */
  pct: number;
  /** no spec of its own, expected by another spec */
  indirect: number;
  /** only a smoke stub of its own (S22) */
  stub: number;
  uncovered: number;
  failing: number;
  errors: number;
  hasRuntime: boolean;
}

interface SuiteSummary {
  suite: string;
  agent: string;
  target: string;
  mode: string | null;
  usedAgents: string[];
  usedSkills: string[];
  usedCommands: string[];
  usedModels: string[];
  totalRuns: number;
  /** Share of test cases that met their pass_threshold. */
  passRate: number;
  /** Share of runs whose every case met the threshold (all-or-nothing). */
  runPassRate: number;
  totalCases: number;
  passedCases: number;
  avgCost: number;
  avgDuration: number;
  lastRunAt: string | null;
  lastStatus: string | null;
}

const cardStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  borderRadius: '0.5rem',
  padding: '1.5rem',
  flex: '1 1 200px',
};

const labelStyle: React.CSSProperties = {
  fontSize: '0.85rem',
  color: '#94a3b8',
  marginBottom: '0.5rem',
};

const valueStyle: React.CSSProperties = {
  fontSize: '2rem',
  fontWeight: 700,
  color: '#f1f5f9',
};

function passRateColor(rate: number): string {
  if (rate >= 0.8) return '#22c55e';
  if (rate >= 0.5) return '#f59e0b';
  return '#ef4444';
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function statusColor(status: string | null): string {
  if (status === 'pass') return '#22c55e';
  if (status === 'fail') return '#ef4444';
  return '#f59e0b';
}

function AtlasCoverageCard({ atlas, project }: { atlas: AtlasTile | 'none' | 'loading' | { error: string }; project: string }) {
  const href = project ? `/map?project=${encodeURIComponent(project)}` : '/map';
  const link: React.CSSProperties = { ...cardStyle, textDecoration: 'none', display: 'block', border: '1px solid transparent' };
  if (atlas === 'loading') {
    return (
      <a href={href} style={link}>
        <div style={labelStyle}>Atlas coverage</div>
        <div style={{ ...valueStyle, color: '#94a3b8' }}>…</div>
      </a>
    );
  }
  if (atlas === 'none') {
    return (
      <a href={href} style={link}>
        <div style={labelStyle}>Atlas coverage</div>
        <div style={{ color: '#94a3b8', fontSize: '0.9rem' }}>Select a project (top right) to see which agents, commands and skills have evals.</div>
      </a>
    );
  }
  if ('error' in atlas) {
    return (
      <a href={href} style={{ ...link, borderColor: '#ef4444' }}>
        <div style={labelStyle}>Atlas coverage</div>
        <div style={{ color: '#f87171', fontSize: '0.85rem' }}>{atlas.error}</div>
      </a>
    );
  }
  const color = passRateColor(atlas.pct / 100);
  return (
    <a href={href} style={{ ...link, borderColor: atlas.failing || atlas.errors ? '#ef4444' : 'transparent' }} title="Open the atlas map">
      <div style={labelStyle}>Atlas coverage</div>
      <div style={{ ...valueStyle, color }}>
        {atlas.pct}% <span style={{ fontSize: '0.8rem', color: '#94a3b8', fontWeight: 400 }}>own</span>
      </div>
      <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.35rem' }}>
        <span style={{ color: atlas.stub ? '#c084fc' : '#64748b' }} title="Only a smoke stub of its own (every case tagged stub) — not counted as covered">
          {atlas.stub} stub
        </span>
        {' · '}
        <span style={{ color: atlas.indirect ? '#fbbf24' : '#64748b' }} title="No spec of its own, expected by another spec (expect_* / parent) — not counted as covered">
          {atlas.indirect} indirect
        </span>
        {' · '}
        <span style={{ color: atlas.uncovered ? '#cbd5e1' : '#64748b' }}>{atlas.uncovered} uncovered</span>
        {' · '}
        <span style={{ color: atlas.failing ? '#ef4444' : '#64748b' }}>{atlas.failing} failing</span>
        {' · '}
        <span style={{ color: atlas.errors ? '#ef4444' : '#64748b' }}>{atlas.errors} lint errors</span>
        {!atlas.hasRuntime && <div style={{ color: '#fbbf24' }}>no runtime export yet (agent-eval export-atlas)</div>}
      </div>
    </a>
  );
}

/** LLM usage tile (S11): calls/tokens/cost from the shared usage log (`/api/usage`), split per tool; links to /settings/providers. */
interface UsageTile {
  days: number;
  calls: number;
  input: number;
  output: number;
  cost: number;
  unknownCostCalls: number;
  byTool: { tool: string; calls: number; cost: number }[];
}

function LlmUsageCard({ usage }: { usage: UsageTile | 'loading' | { error: string } }) {
  const link: React.CSSProperties = { ...cardStyle, textDecoration: 'none', display: 'block', border: '1px solid transparent' };
  if (usage === 'loading') {
    return (
      <a href="/settings/providers" style={link}>
        <div style={labelStyle}>LLM usage (7 days)</div>
        <div style={{ ...valueStyle, color: '#94a3b8' }}>…</div>
      </a>
    );
  }
  if ('error' in usage) {
    return (
      <a href="/settings/providers" style={{ ...link, borderColor: '#ef4444' }}>
        <div style={labelStyle}>LLM usage (7 days)</div>
        <div style={{ color: '#f87171', fontSize: '0.85rem' }}>{usage.error}</div>
      </a>
    );
  }
  return (
    <a href="/settings/providers" style={link} title="Open LLM provider & model settings">
      <div style={labelStyle}>LLM usage ({usage.days} days)</div>
      <div style={valueStyle}>${usage.cost.toFixed(2)}</div>
      <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.35rem' }}>
        {usage.calls.toLocaleString()} calls · in {usage.input.toLocaleString()} / out {usage.output.toLocaleString()} tokens
        {usage.unknownCostCalls > 0 && <span style={{ color: '#fbbf24' }}> · {usage.unknownCostCalls} without cost</span>}
        {usage.byTool.length > 0 && (
          <div>{usage.byTool.map((t) => `${t.tool}: ${t.calls} calls, $${t.cost.toFixed(2)}`).join(' · ')}</div>
        )}
        {usage.calls === 0 && <div>no LLM calls logged yet — providers &amp; models →</div>}
      </div>
    </a>
  );
}

export default function OverviewPage() {
  const router = useRouter();
  const [suites, setSuites] = useState<SuiteSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [atlas, setAtlas] = useState<AtlasTile | 'none' | 'loading' | { error: string }>('loading');
  const [atlasProject, setAtlasProject] = useState<string>('');
  const [usage, setUsage] = useState<UsageTile | 'loading' | { error: string }>('loading');

  useEffect(() => {
    fetch('/api/usage?days=7')
      .then(async (res) => {
        const data = (await res.json()) as { error?: string; days: number; total: { calls: number; usage: { input: number; output: number }; cost: number; unknownCostCalls: number }; byTool: { tool?: string; calls: number; cost: number }[] };
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
        setUsage({ days: data.days, calls: data.total.calls, input: data.total.usage.input, output: data.total.usage.output, cost: data.total.cost, unknownCostCalls: data.total.unknownCostCalls, byTool: data.byTool.map((t) => ({ tool: t.tool ?? '?', calls: t.calls, cost: t.cost })) });
      })
      .catch((err: Error) => setUsage({ error: err.message }));
  }, []);

  useEffect(() => {
    const project = getCurrentProject();
    if (!isConcreteProject(project)) {
      setAtlas('none');
      return;
    }
    setAtlasProject(project);
    fetch(`/api/map?project=${encodeURIComponent(project)}`)
      .then(async (res) => {
        const data = (await res.json()) as MapPayload & { error?: string };
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
        const graph = applyRuntimeLocally(data.graph, data.runtime);
        const cov = coverageReport(graph);
        setAtlas({
          pct: cov.totals.pct,
          indirect: cov.totals.indirect,
          stub: cov.totals.stub,
          uncovered: cov.totals.uncovered.length,
          failing: cov.totals.failing,
          errors: graph.issues.filter((i) => i.severity === 'error').length,
          hasRuntime: !!(data.runtime || data.overlayApplied),
        });
      })
      .catch((err: Error) => setAtlas({ error: err.message }));
  }, []);

  useEffect(() => {
    fetch(`/api/agents${scopeQuery()}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data.error) throw new Error(data.error);
        setSuites(data);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <h1 style={{ marginTop: 0 }}>agent-eval Dashboard</h1>
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} style={{ ...cardStyle, minHeight: '5rem' }}>
              <div style={{ backgroundColor: '#334155', borderRadius: '0.25rem', height: '0.85rem', width: '6rem', marginBottom: '0.75rem' }} />
              <div style={{ backgroundColor: '#334155', borderRadius: '0.25rem', height: '2rem', width: '4rem' }} />
            </div>
          ))}
        </div>
        <div style={{ color: '#94a3b8', marginTop: '1rem' }}>Loading suites…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>agent-eval Dashboard</h1>
        <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.5rem', border: '1px solid #ef4444' }}>
          <span style={{ color: '#ef4444', fontWeight: 600 }}>Error loading suites:</span>{' '}
          <span style={{ color: '#e2e8f0' }}>{error}</span>
        </div>
      </div>
    );
  }

  const totalSuites = suites.length;
  const totalRuns = suites.reduce((s, a) => s + a.totalRuns, 0);
  const totalCases = suites.reduce((s, a) => s + (a.totalCases ?? 0), 0);
  const passedCases = suites.reduce((s, a) => s + (a.passedCases ?? 0), 0);
  const overallPassRate = totalCases > 0 ? passedCases / totalCases : 0;
  const overallRunPassRate = totalRuns > 0
    ? suites.reduce((s, a) => s + a.runPassRate * a.totalRuns, 0) / totalRuns
    : 0;
  const totalCost = suites.reduce((s, a) => s + a.avgCost * a.totalRuns, 0);

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>agent-eval Dashboard</h1>

      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '2rem' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Eval suites</div>
          <div style={valueStyle}>{totalSuites}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Total Runs</div>
          <div style={valueStyle}>{totalRuns.toLocaleString()}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle} title="Test cases meeting their pass_threshold, across all runs">
            Overall Pass Rate
          </div>
          <div style={{ ...valueStyle, color: passRateColor(overallPassRate) }}>
            {(overallPassRate * 100).toFixed(1)}%
          </div>
          <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.35rem' }}>
            {passedCases.toLocaleString()}/{totalCases.toLocaleString()} cases ·{' '}
            {(overallRunPassRate * 100).toFixed(1)}% of runs fully green
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Total Cost</div>
          <div style={valueStyle}>${totalCost.toFixed(2)}</div>
        </div>
        <AtlasCoverageCard atlas={atlas} project={atlasProject} />
        <LlmUsageCard usage={usage} />
      </div>

      <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #334155' }}>
              {['Suite', 'Target', 'Used agents', 'Skills', 'Commands', 'Models', 'Runs', 'Pass Rate', 'Avg Cost', 'Last Run', 'Status'].map((h) => (
                <th key={h} style={{ textAlign: 'left', padding: '0.75rem 1rem', color: '#94a3b8', fontWeight: 500 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {suites.map((a) => (
              <tr
                key={a.suite}
                style={{ borderBottom: '1px solid #334155', cursor: 'pointer' }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLTableRowElement).style.backgroundColor = '#262f3d'; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLTableRowElement).style.backgroundColor = 'transparent'; }}
                onClick={() => router.push(`/runs?suite=${encodeURIComponent(a.suite)}`)}
              >
                <td style={{ padding: '0.75rem 1rem' }}>
                  <span style={{ color: '#38bdf8', fontWeight: 600 }}>
                    {a.suite}
                  </span>
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <KindChip label={a.target} />
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <ChipList items={a.usedAgents ?? []} kind="agent" />
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <ChipList items={a.usedSkills ?? []} kind="skill" />
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <ChipList items={a.usedCommands ?? []} kind="command" />
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <ChipList items={a.usedModels ?? []} kind="model" />
                </td>
                <td style={{ padding: '0.75rem 1rem', color: '#e2e8f0' }}>
                  {a.totalRuns.toLocaleString()}
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '0.15rem 0.5rem',
                      borderRadius: '9999px',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      backgroundColor: passRateColor(a.passRate) + '20',
                      color: passRateColor(a.passRate),
                    }}
                    title={`${a.passedCases ?? 0}/${a.totalCases ?? 0} cases · ${(a.runPassRate * 100).toFixed(1)}% of runs fully green`}
                  >
                    {(a.passRate * 100).toFixed(1)}%
                  </span>
                </td>
                <td style={{ padding: '0.75rem 1rem', color: '#e2e8f0' }}>
                  ${a.avgCost.toFixed(4)}
                </td>
                <td style={{ padding: '0.75rem 1rem', color: '#94a3b8' }}>
                  {formatDate(a.lastRunAt)}
                </td>
                <td style={{ padding: '0.75rem 1rem' }}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '0.15rem 0.5rem',
                      borderRadius: '9999px',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      backgroundColor: statusColor(a.lastStatus) + '20',
                      color: statusColor(a.lastStatus),
                      textTransform: 'uppercase',
                    }}
                  >
                    {a.lastStatus ?? '—'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
