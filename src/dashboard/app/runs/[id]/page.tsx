'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { formatDurationMs } from '../../../lib/format';

interface Assertion {
  id: number;
  test_case_id: string;
  type: string;
  expected: string | null;
  actual: string | null;
  passed: number;
  message: string | null;
}

interface TraceEntry {
  type: string;
  name: string;
  duration?: number;
  tokens?: number;
}

interface TestCase {
  id: string;
  run_id: string;
  case_id: string;
  status: string;
  output: string;
  duration: number;
  input_tokens: number;
  output_tokens: number;
  cost: number;
  assertions: Assertion[];
  trace: TraceEntry[];
}

interface RunDetail {
  run_id: string;
  agent: string;
  eval_spec: string;
  status: string;
  timestamp: string;
  project: string | null;
  project_path: string | null;
  git_branch: string | null;
  git_commit: string | null;
  git_dirty: number | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  testCases: TestCase[];
}

const statusColor: Record<string, string> = {
  pass: '#22c55e',
  fail: '#ef4444',
  error: '#f59e0b',
  timeout: '#f59e0b',
};

const badgeStyle = (status: string): React.CSSProperties => ({
  display: 'inline-block',
  padding: '0.15rem 0.6rem',
  borderRadius: '9999px',
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#0f172a',
  backgroundColor: statusColor[status] ?? '#94a3b8',
});

const cardStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  borderRadius: '0.5rem',
  padding: '1.25rem',
};

const labelStyle: React.CSSProperties = {
  fontSize: '0.75rem',
  color: '#94a3b8',
  marginBottom: '0.25rem',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  fontWeight: 600,
};

const valStyle: React.CSSProperties = {
  fontSize: '1.1rem',
  fontWeight: 700,
  color: '#f1f5f9',
};

const thStyle: React.CSSProperties = {
  padding: '0.6rem 0.75rem',
  textAlign: 'left',
  color: '#94a3b8',
  fontSize: '0.75rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  borderBottom: '1px solid #334155',
};

const tdStyle: React.CSSProperties = {
  padding: '0.6rem 0.75rem',
  borderBottom: '1px solid #1e293b',
  fontSize: '0.85rem',
};

export default function RunDetailPage() {
  const params = useParams();
  const id = params.id as string;

  const [run, setRun] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCases, setExpandedCases] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetch(`/api/runs/${id}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: RunDetail) => {
        setRun(data);
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message);
        setLoading(false);
      });
  }, [id]);

  const toggleCase = (caseId: string) => {
    setExpandedCases((prev) => {
      const next = new Set(prev);
      if (next.has(caseId)) next.delete(caseId);
      else next.add(caseId);
      return next;
    });
  };

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
        Loading run details…
      </div>
    );
  }

  if (error || !run) {
    return (
      <div
        style={{
          padding: '2rem',
          textAlign: 'center',
          color: '#ef4444',
          backgroundColor: '#1e293b',
          borderRadius: '0.5rem',
        }}
      >
        {error ? `Error loading run: ${error}` : 'Run not found'}
      </div>
    );
  }

  return (
    <div>
      {/* Back link */}
      <Link href="/runs" style={{ color: '#38bdf8', textDecoration: 'none', fontSize: '0.85rem' }}>
        ← Back to Runs
      </Link>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', margin: '1rem 0 1.5rem' }}>
        <h1 style={{ marginTop: 0, marginBottom: 0 }}>
          Run{' '}
          <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>
            {run.run_id.slice(0, 8)}
          </span>
        </h1>
        <span style={badgeStyle(run.status)}>{run.status}</span>
      </div>

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', marginBottom: '2rem' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Agent</div>
          <div style={valStyle}>{run.agent}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Project</div>
          <div style={{ ...valStyle, fontSize: '0.95rem' }} title={run.project_path ?? ''}>
            {run.project ?? 'Unassigned'}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Date</div>
          <div style={{ ...valStyle, fontSize: '0.95rem' }}>{new Date(run.timestamp).toLocaleString()}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Tokens (in / out)</div>
          <div style={{ ...valStyle, fontFamily: 'monospace' }}>
            {run.total_input_tokens.toLocaleString()} / {run.total_output_tokens.toLocaleString()}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Cost</div>
          <div style={{ ...valStyle, fontFamily: 'monospace' }}>${run.total_cost.toFixed(4)}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Duration</div>
          <div style={{ ...valStyle, fontFamily: 'monospace' }}>{formatDurationMs(run.total_duration)}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Git</div>
          <div style={{ ...valStyle, fontFamily: 'monospace', fontSize: '0.9rem' }}>
            {run.git_branch ?? '—'}
            {run.git_commit ? ` @ ${run.git_commit.slice(0, 7)}` : ''}
            {run.git_dirty ? ' (dirty)' : ''}
          </div>
        </div>
      </div>

      {/* Test Cases */}
      <h2 style={{ marginBottom: '0.75rem' }}>Test Cases ({run.testCases.length})</h2>

      {run.testCases.length === 0 ? (
        <div style={{ ...cardStyle, textAlign: 'center', color: '#64748b' }}>No test cases found.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#1e293b', borderRadius: '0.5rem' }}>
            <thead>
              <tr>
                <th style={thStyle}></th>
                <th style={thStyle}>Case ID</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Tokens (in/out)</th>
                <th style={thStyle}>Cost</th>
                <th style={thStyle}>Duration</th>
              </tr>
            </thead>
            <tbody>
              {run.testCases.map((tc) => {
                const expanded = expandedCases.has(tc.id);
                return (
                  <TestCaseRow key={tc.id} tc={tc} expanded={expanded} onToggle={() => toggleCase(tc.id)} />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TestCaseRow({ tc, expanded, onToggle }: { tc: TestCase; expanded: boolean; onToggle: () => void }) {
  return (
    <>
      <tr
        onClick={onToggle}
        style={{ cursor: 'pointer', transition: 'background 0.15s' }}
      >
        <td style={{ ...tdStyle, width: '1.5rem', textAlign: 'center', color: '#94a3b8' }}>
          {expanded ? '▼' : '▶'}
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>{tc.case_id}</td>
        <td style={tdStyle}>
          <span style={badgeStyle(tc.status)}>{tc.status}</span>
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
          {tc.input_tokens.toLocaleString()} / {tc.output_tokens.toLocaleString()}
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>${tc.cost.toFixed(4)}</td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>{formatDurationMs(tc.duration)}</td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={6} style={{ padding: '0 0.75rem 1rem', backgroundColor: '#0f172a' }}>
            {/* Assertions */}
            {tc.assertions.length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <h4 style={{ color: '#94a3b8', fontSize: '0.8rem', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Assertions ({tc.assertions.length})
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  {tc.assertions.map((a) => (
                    <div
                      key={a.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        padding: '0.35rem 0.5rem',
                        backgroundColor: '#1e293b',
                        borderRadius: '0.25rem',
                        fontSize: '0.8rem',
                      }}
                    >
                      <span style={badgeStyle(a.passed ? 'pass' : 'fail')}>
                        {a.passed ? 'PASS' : 'FAIL'}
                      </span>
                      <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{a.type}</span>
                      {a.message && <span style={{ color: '#e2e8f0' }}>{a.message}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Output */}
            {tc.output && (
              <details style={{ marginTop: '0.75rem' }}>
                <summary style={{ color: '#94a3b8', fontSize: '0.8rem', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>
                  Output
                </summary>
                <pre
                  style={{
                    marginTop: '0.5rem',
                    padding: '0.75rem',
                    backgroundColor: '#1e293b',
                    borderRadius: '0.25rem',
                    color: '#e2e8f0',
                    fontSize: '0.75rem',
                    overflow: 'auto',
                    maxHeight: '300px',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {tc.output}
                </pre>
              </details>
            )}

            {/* Trace */}
            {tc.trace.length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <h4 style={{ color: '#94a3b8', fontSize: '0.8rem', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Trace ({tc.trace.length})
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  {tc.trace.map((t, i) => (
                    <div
                      key={i}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.75rem',
                        padding: '0.35rem 0.5rem',
                        backgroundColor: '#1e293b',
                        borderRadius: '0.25rem',
                        fontSize: '0.8rem',
                      }}
                    >
                      <span style={{ color: '#38bdf8', fontFamily: 'monospace', minWidth: '5rem' }}>{t.type}</span>
                      <span style={{ color: '#e2e8f0', flex: 1 }}>{t.name}</span>
                      {t.duration != null && (
                        <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{formatDurationMs(t.duration)}</span>
                      )}
                      {t.tokens != null && (
                        <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{t.tokens.toLocaleString()} tok</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
