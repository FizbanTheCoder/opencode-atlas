'use client';

import { useEffect, useState } from 'react';
import { scopeQuery } from '../../lib/current-project';
import {
  normalizeRunDetail,
  normalizeRunSummary,
  unwrapRunsList,
  type CompareRunDetail,
  type CompareRunSummary,
  type CompareTestCase,
} from '../../lib/compare-runs';

type TestCase = CompareTestCase;
type RunSummary = CompareRunSummary;
type RunDetail = CompareRunDetail;

const cardStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  borderRadius: '0.5rem',
  padding: '1.5rem',
};

const selectStyle: React.CSSProperties = {
  backgroundColor: '#0f172a',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
  width: '100%',
};

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  padding: '0.75rem 1rem',
  borderBottom: '1px solid #334155',
  color: '#94a3b8',
  fontSize: '0.8rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
};

const tdStyle: React.CSSProperties = {
  padding: '0.75rem 1rem',
  borderBottom: '1px solid #1e293b',
  color: '#e2e8f0',
  fontSize: '0.9rem',
};

function formatRunLabel(run: RunSummary): string {
  const shortId = run.id.slice(0, 8);
  const date = new Date(run.timestamp).toLocaleDateString();
  const models = run.usedModels.length ? ` · ${run.usedModels.join(', ')}` : '';
  return `${shortId} — ${run.agent}${models} — ${date}`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatCost(n: number): string {
  return `$${n.toFixed(4)}`;
}

function formatDuration(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function passRate(testCases: TestCase[]): number {
  if (testCases.length === 0) return 0;
  const passed = testCases.filter((t) => t.status === 'pass').length;
  return (passed / testCases.length) * 100;
}

function deltaColor(delta: number, higherIsBetter: boolean): string {
  if (delta === 0) return '#94a3b8';
  const improved = higherIsBetter ? delta > 0 : delta < 0;
  return improved ? '#22c55e' : '#ef4444';
}

function formatDelta(delta: number, formatter: (n: number) => string, suffix?: string): string {
  const sign = delta > 0 ? '+' : '';
  return `${sign}${formatter(Math.abs(delta))}${suffix || ''}`;
}

export default function ComparePage() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [run1Id, setRun1Id] = useState('');
  const [run2Id, setRun2Id] = useState('');
  const [run1, setRun1] = useState<RunDetail | null>(null);
  const [run2, setRun2] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch recent runs for selectors
  useEffect(() => {
    fetch(`/api/runs${scopeQuery({ limit: '20' })}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
      .then((data: unknown) => {
        setRuns(unwrapRunsList(data).map(normalizeRunSummary));
        setLoading(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setLoading(false);
      });
  }, []);

  // Fetch both run details when both are selected
  useEffect(() => {
    if (!run1Id || !run2Id) {
      setRun1(null);
      setRun2(null);
      return;
    }
    setComparing(true);
    setError(null);
    Promise.all([
      fetch(`/api/runs/${run1Id}`).then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`Run 1: ${r.status}`))
      ),
      fetch(`/api/runs/${run2Id}`).then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`Run 2: ${r.status}`))
      ),
    ])
      .then(([d1, d2]: [Record<string, unknown>, Record<string, unknown>]) => {
        setRun1(normalizeRunDetail(d1));
        setRun2(normalizeRunDetail(d2));
        setComparing(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setComparing(false);
      });
  }, [run1Id, run2Id]);

  if (error && !runs.length) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Compare Runs</h1>
        <p style={{ color: '#ef4444' }}>Failed to load runs: {error}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Compare Runs</h1>
        <p style={{ color: '#94a3b8' }}>Loading...</p>
      </div>
    );
  }

  // Build metrics table rows
  const metrics =
    run1 && run2
      ? (() => {
          const r1Tokens = run1.total_input_tokens + run1.total_output_tokens;
          const r2Tokens = run2.total_input_tokens + run2.total_output_tokens;
          const r1Pass = passRate(run1.testCases);
          const r2Pass = passRate(run2.testCases);
          return [
            {
              label: 'Total Tokens',
              v1: formatTokens(r1Tokens),
              v2: formatTokens(r2Tokens),
              delta: r2Tokens - r1Tokens,
              deltaStr: formatDelta(r2Tokens - r1Tokens, formatTokens),
              color: deltaColor(r2Tokens - r1Tokens, false),
            },
            {
              label: 'Cost',
              v1: formatCost(run1.total_cost),
              v2: formatCost(run2.total_cost),
              delta: run2.total_cost - run1.total_cost,
              deltaStr: formatDelta(run2.total_cost - run1.total_cost, formatCost),
              color: deltaColor(run2.total_cost - run1.total_cost, false),
            },
            {
              label: 'Duration',
              v1: formatDuration(run1.total_duration),
              v2: formatDuration(run2.total_duration),
              delta: run2.total_duration - run1.total_duration,
              deltaStr: formatDelta(run2.total_duration - run1.total_duration, formatDuration),
              color: deltaColor(run2.total_duration - run1.total_duration, false),
            },
            {
              label: 'Pass Rate',
              v1: `${r1Pass.toFixed(1)}%`,
              v2: `${r2Pass.toFixed(1)}%`,
              delta: r2Pass - r1Pass,
              deltaStr: formatDelta(r2Pass - r1Pass, (n) => n.toFixed(1), '%'),
              color: deltaColor(r2Pass - r1Pass, true),
            },
            {
              label: 'Test Cases',
              v1: String(run1.testCases.length),
              v2: String(run2.testCases.length),
              delta: run2.testCases.length - run1.testCases.length,
              deltaStr: formatDelta(run2.testCases.length - run1.testCases.length, String),
              color: deltaColor(run2.testCases.length - run1.testCases.length, true),
            },
            {
              label: 'Model',
              v1: run1.usedModels.join(', ') || '—',
              v2: run2.usedModels.join(', ') || '—',
              delta: run1.usedModels.join('\0') === run2.usedModels.join('\0') ? 0 : 1,
              deltaStr: 'changed',
              color: '#f59e0b',
            },
          ];
        })()
      : [];

  // Build test case comparison
  const caseComparison =
    run1 && run2
      ? (() => {
          const map1 = new Map(run1.testCases.map((t) => [t.case_id, t]));
          const map2 = new Map(run2.testCases.map((t) => [t.case_id, t]));
          const allIds = Array.from(new Set([...map1.keys(), ...map2.keys()])).sort();
          return allIds.map((id) => {
            const s1 = map1.get(id)?.status ?? '—';
            const s2 = map2.get(id)?.status ?? '—';
            const regression = s1 === 'pass' && s2 === 'fail';
            return { case_id: id, status1: s1, status2: s2, regression };
          });
        })()
      : [];

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Compare Runs</h1>
      <p style={{ color: '#94a3b8', marginBottom: '1.5rem' }}>
        Side-by-side comparison of two evaluation runs.
      </p>

      {/* Run selectors */}
      <div style={{ display: 'flex', gap: '1.5rem', marginBottom: '2rem', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 300px' }}>
          <label
            style={{ display: 'block', color: '#94a3b8', fontSize: '0.85rem', marginBottom: '0.5rem' }}
          >
            Run 1
          </label>
          <select
            style={selectStyle}
            value={run1Id}
            onChange={(e) => setRun1Id(e.target.value)}
          >
            <option value="">Select a run…</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {formatRunLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: '1 1 300px' }}>
          <label
            style={{ display: 'block', color: '#94a3b8', fontSize: '0.85rem', marginBottom: '0.5rem' }}
          >
            Run 2
          </label>
          <select
            style={selectStyle}
            value={run2Id}
            onChange={(e) => setRun2Id(e.target.value)}
          >
            <option value="">Select a run…</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {formatRunLabel(r)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Error during comparison */}
      {error && (
        <div style={{ ...cardStyle, marginBottom: '1.5rem', border: '1px solid #ef4444' }}>
          <p style={{ color: '#ef4444', margin: 0 }}>Error loading comparison: {error}</p>
        </div>
      )}

      {/* Loading comparison */}
      {comparing && (
        <div style={{ ...cardStyle, textAlign: 'center' }}>
          <p style={{ color: '#94a3b8', margin: 0 }}>Loading comparison…</p>
        </div>
      )}

      {/* Prompt to select */}
      {!run1Id || !run2Id ? (
        <div style={{ ...cardStyle, textAlign: 'center', color: '#64748b' }}>
          Select two runs above to compare
        </div>
      ) : null}

      {/* Metrics comparison table */}
      {run1 && run2 && !comparing && (
        <>
          <div style={{ ...cardStyle, marginBottom: '1.5rem', overflowX: 'auto' }}>
            <h2 style={{ marginTop: 0, fontSize: '1.1rem', color: '#e2e8f0', marginBottom: '1rem' }}>
              Metrics Comparison
            </h2>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={thStyle}>Metric</th>
                  <th style={thStyle}>Run 1</th>
                  <th style={thStyle}>Run 2</th>
                  <th style={thStyle}>Delta</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((m) => (
                  <tr key={m.label}>
                    <td style={{ ...tdStyle, fontWeight: 600 }}>{m.label}</td>
                    <td style={tdStyle}>{m.v1}</td>
                    <td style={tdStyle}>{m.v2}</td>
                    <td style={{ ...tdStyle, color: m.color, fontWeight: 600 }}>
                      {m.delta === 0 ? '—' : m.deltaStr}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Test case comparison */}
          <div style={{ ...cardStyle, overflowX: 'auto' }}>
            <h2 style={{ marginTop: 0, fontSize: '1.1rem', color: '#e2e8f0', marginBottom: '1rem' }}>
              Test Case Comparison
            </h2>
            {caseComparison.length === 0 ? (
              <p style={{ color: '#64748b', margin: 0 }}>No test cases to compare.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Case ID</th>
                    <th style={thStyle}>Run 1</th>
                    <th style={thStyle}>Run 2</th>
                    <th style={thStyle}>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {caseComparison.map((c) => (
                    <tr
                      key={c.case_id}
                      style={c.regression ? { backgroundColor: 'rgba(239, 68, 68, 0.1)' } : undefined}
                    >
                      <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.85rem' }}>
                        {c.case_id}
                      </td>
                      <td style={{ ...tdStyle, color: c.status1 === 'pass' ? '#22c55e' : c.status1 === 'fail' ? '#ef4444' : '#94a3b8' }}>
                        {c.status1}
                      </td>
                      <td style={{ ...tdStyle, color: c.status2 === 'pass' ? '#22c55e' : c.status2 === 'fail' ? '#ef4444' : '#94a3b8' }}>
                        {c.status2}
                      </td>
                      <td style={tdStyle}>
                        {c.regression ? (
                          <span style={{ color: '#ef4444', fontWeight: 600 }}>⬇ Regression</span>
                        ) : c.status1 === 'fail' && c.status2 === 'pass' ? (
                          <span style={{ color: '#22c55e', fontWeight: 600 }}>⬆ Fixed</span>
                        ) : c.status1 === c.status2 ? (
                          <span style={{ color: '#94a3b8' }}>—</span>
                        ) : (
                          <span style={{ color: '#f59e0b' }}>Changed</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
