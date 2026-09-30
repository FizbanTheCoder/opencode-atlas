'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { scopeQuery } from '../lib/current-project';
import { ChipList, KindChip } from '../components/ChipList';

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

export default function OverviewPage() {
  const router = useRouter();
  const [suites, setSuites] = useState<SuiteSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
