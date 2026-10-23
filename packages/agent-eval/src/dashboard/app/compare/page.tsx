'use client';

import { useEffect, useState } from 'react';
import { scopeQuery } from '../../lib/current-project';
import {
  compareBatches,
  formatBatchLabel,
  MISSING_STATUS,
  type CaseComparisonRow,
  type CompareBatch,
  type CompareBatchDetail,
} from '../../lib/compare-batches';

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

/**
 * Unwraps `{ batches }` from /api/compare/batches, tolerating a bare array so a
 * proxy or a future shape change cannot blank the whole page.
 */
function unwrapBatches(data: unknown): CompareBatch[] {
  if (Array.isArray(data)) return data as CompareBatch[];
  if (data && typeof data === 'object' && Array.isArray((data as { batches?: unknown }).batches)) {
    return (data as { batches: CompareBatch[] }).batches;
  }
  return [];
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
  const [batches, setBatches] = useState<CompareBatch[]>([]);
  const [key1, setKey1] = useState('');
  const [key2, setKey2] = useState('');
  const [batch1, setBatch1] = useState<CompareBatchDetail | null>(null);
  const [batch2, setBatch2] = useState<CompareBatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch recent batches for the selectors.
  useEffect(() => {
    fetch(`/api/compare/batches${scopeQuery()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
      .then((data: unknown) => {
        setBatches(unwrapBatches(data));
        setLoading(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setLoading(false);
      });
  }, []);

  // Fetch both batch details when both are selected. One request per side,
  // regardless of how many specs the batch covers — previously this was one
  // request per run, so a 20-spec batch cost 20 round-trips.
  useEffect(() => {
    if (!key1 || !key2) {
      setBatch1(null);
      setBatch2(null);
      return;
    }
    setComparing(true);
    setError(null);
    Promise.all([
      fetch(`/api/compare/batches/${encodeURIComponent(key1)}`).then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`Batch 1: ${r.status}`))
      ),
      fetch(`/api/compare/batches/${encodeURIComponent(key2)}`).then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`Batch 2: ${r.status}`))
      ),
    ])
      .then(([d1, d2]: [Record<string, unknown>, Record<string, unknown>]) => {
        setBatch1(d1 as unknown as CompareBatchDetail);
        setBatch2(d2 as unknown as CompareBatchDetail);
        setComparing(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setComparing(false);
      });
  }, [key1, key2]);

  if (error && !batches.length) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Compare Batches</h1>
        <p style={{ color: '#ef4444' }}>Failed to load batches: {error}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Compare Batches</h1>
        <p style={{ color: '#94a3b8' }}>Loading...</p>
      </div>
    );
  }

  // Join on case_id over the union of both batches' case_ids. A case present in
  // one batch and absent from the other is reported with MISSING_STATUS on the
  // missing side, never dropped and never counted as a pass.
  const comparison = batch1 && batch2 ? compareBatches(key1, batch1.testCases, key2, batch2.testCases) : null;
  const caseComparison: CaseComparisonRow[] = comparison?.rows ?? [];
  const onlyOneSide = caseComparison.filter(
    (r) => r.status1 === MISSING_STATUS || r.status2 === MISSING_STATUS,
  ).length;

  // Build metrics table rows. Totals are per *batch*, i.e. summed over every run
  // the invocation produced, so they are comparable across batches of equal spec count.
  const metrics =
    batch1 && batch2 && comparison
      ? (() => {
          const r1Tokens = batch1.total_input_tokens + batch1.total_output_tokens;
          const r2Tokens = batch2.total_input_tokens + batch2.total_output_tokens;
          const r1Pass = comparison.passRates[1];
          const r2Pass = comparison.passRates[2];
          return [
            {
              label: 'Specs',
              v1: `${batch1.specCount} run${batch1.specCount === 1 ? '' : 's'}`,
              v2: `${batch2.specCount} run${batch2.specCount === 1 ? '' : 's'}`,
              delta: batch2.specCount - batch1.specCount,
              deltaStr: formatDelta(batch2.specCount - batch1.specCount, String),
              color: deltaColor(batch2.specCount - batch1.specCount, true),
            },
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
              v1: formatCost(batch1.total_cost),
              v2: formatCost(batch2.total_cost),
              delta: batch2.total_cost - batch1.total_cost,
              deltaStr: formatDelta(batch2.total_cost - batch1.total_cost, formatCost),
              color: deltaColor(batch2.total_cost - batch1.total_cost, false),
            },
            {
              label: 'Duration',
              v1: formatDuration(batch1.total_duration),
              v2: formatDuration(batch2.total_duration),
              delta: batch2.total_duration - batch1.total_duration,
              deltaStr: formatDelta(batch2.total_duration - batch1.total_duration, formatDuration),
              color: deltaColor(batch2.total_duration - batch1.total_duration, false),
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
              v1: String(comparison.totalTestCases[1]),
              v2: String(comparison.totalTestCases[2]),
              delta: comparison.totalTestCases[2] - comparison.totalTestCases[1],
              deltaStr: formatDelta(comparison.totalTestCases[2] - comparison.totalTestCases[1], String),
              color: deltaColor(comparison.totalTestCases[2] - comparison.totalTestCases[1], true),
            },
            {
              label: 'Models',
              v1: batch1.usedModels.join(', ') || '—',
              v2: batch2.usedModels.join(', ') || '—',
              delta: batch1.usedModels.join('\0') === batch2.usedModels.join('\0') ? 0 : 1,
              deltaStr: 'changed',
              color: '#f59e0b',
            },
          ];
        })()
      : [];

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Compare Batches</h1>
      <p style={{ color: '#94a3b8', marginBottom: '1.5rem' }}>
        Side-by-side comparison of two evaluation batches. One Run-tab invocation is one batch,
        whatever the spec count, so a batch compares as a whole rather than one spec at a time.
      </p>

      {/* Batch selectors */}
      <div style={{ display: 'flex', gap: '1.5rem', marginBottom: '2rem', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 300px' }}>
          <label
            style={{ display: 'block', color: '#94a3b8', fontSize: '0.85rem', marginBottom: '0.5rem' }}
          >
            Batch 1
          </label>
          <select style={selectStyle} value={key1} onChange={(e) => setKey1(e.target.value)}>
            <option value="">Select a batch…</option>
            {batches.map((b) => (
              <option key={b.key} value={b.key}>
                {formatBatchLabel(b)}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: '1 1 300px' }}>
          <label
            style={{ display: 'block', color: '#94a3b8', fontSize: '0.85rem', marginBottom: '0.5rem' }}
          >
            Batch 2
          </label>
          <select style={selectStyle} value={key2} onChange={(e) => setKey2(e.target.value)}>
            <option value="">Select a batch…</option>
            {batches.map((b) => (
              <option key={b.key} value={b.key}>
                {formatBatchLabel(b)}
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
      {!key1 || !key2 ? (
        <div style={{ ...cardStyle, textAlign: 'center', color: '#64748b' }}>
          Select two batches above to compare
        </div>
      ) : null}

      {/* Metrics comparison table */}
      {batch1 && batch2 && !comparing && (
        <>
          <div style={{ ...cardStyle, marginBottom: '1.5rem', overflowX: 'auto' }}>
            <h2 style={{ marginTop: 0, fontSize: '1.1rem', color: '#e2e8f0', marginBottom: '1rem' }}>
              Metrics Comparison
            </h2>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={thStyle}>Metric</th>
                  <th style={thStyle}>Batch 1</th>
                  <th style={thStyle}>Batch 2</th>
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
            <h2 style={{ marginTop: 0, fontSize: '1.1rem', color: '#e2e8f0', marginBottom: '0.5rem' }}>
              Test Case Comparison
            </h2>
            {onlyOneSide > 0 && (
              <p style={{ color: '#f59e0b', fontSize: '0.85rem', marginTop: 0 }}>
                {onlyOneSide} of {caseComparison.length} case
                {caseComparison.length === 1 ? '' : 's'} ran in only one batch — shown as{' '}
                <code>{MISSING_STATUS}</code> rather than counted as a pass.
              </p>
            )}
            {caseComparison.length === 0 ? (
              <p style={{ color: '#64748b', margin: 0 }}>No test cases to compare.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Case ID</th>
                    <th style={thStyle}>Batch 1</th>
                    <th style={thStyle}>Batch 2</th>
                    <th style={thStyle}>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {caseComparison.map((c) => {
                    const missing1 = c.status1 === MISSING_STATUS;
                    const missing2 = c.status2 === MISSING_STATUS;
                    const statusColor = (s: string): string =>
                      s === 'pass' ? '#22c55e' : s === 'fail' ? '#ef4444' : '#64748b';
                    return (
                      <tr
                        key={c.case_id}
                        style={c.regression ? { backgroundColor: 'rgba(239, 68, 68, 0.1)' } : undefined}
                      >
                        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.85rem' }}>
                          {c.case_id}
                        </td>
                        <td style={{ ...tdStyle, color: statusColor(c.status1), fontStyle: missing1 ? 'italic' : undefined }}>
                          {c.status1}
                        </td>
                        <td style={{ ...tdStyle, color: statusColor(c.status2), fontStyle: missing2 ? 'italic' : undefined }}>
                          {c.status2}
                        </td>
                        <td style={tdStyle}>
                          {c.regression ? (
                            <span style={{ color: '#ef4444', fontWeight: 600 }}>⬇ Regression</span>
                          ) : c.fixed ? (
                            <span style={{ color: '#22c55e', fontWeight: 600 }}>⬆ Fixed</span>
                          ) : missing1 || missing2 ? (
                            <span style={{ color: '#f59e0b' }}>{missing2 ? 'Only in 1' : 'Only in 2'}</span>
                          ) : c.status1 === c.status2 ? (
                            <span style={{ color: '#94a3b8' }}>—</span>
                          ) : (
                            <span style={{ color: '#f59e0b' }}>Changed</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
