'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
// Four levels up from app/runs/history/[spec]: [spec] -> history -> runs -> app,
// landing in dashboard/, then lib/. tsc does not catch a wrong relative depth.
import { formatDurationMs } from '../../../../lib/format';

type Outcome = 'pass' | 'fail' | 'error' | 'unknown';

interface HistoryEntry {
  runId: string;
  status: string;
  outcome: Outcome;
  timestamp: string;
  agent: string | null;
  runner: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  totalCost: number;
  totalDuration: number;
  totalTokens: number;
  caseCount: number;
  casesPassed: number;
  archived: boolean;
}

interface SpecHistory {
  spec: string;
  entries: HistoryEntry[];
  summary: {
    total: number;
    pass: number;
    fail: number;
    error: number;
    unknown: number;
    passRate: number;
  };
  total: number;
  limit: number;
  page: number;
  pageCount: number;
  error?: string;
}

const outcomeColor: Record<Outcome, string> = {
  pass: '#22c55e',
  fail: '#ef4444',
  error: '#f59e0b',
  // Grey, never green. "We don't know" must not read as "it passed".
  unknown: '#64748b',
};

const outcomeLabel: Record<Outcome, string> = {
  pass: 'pass',
  fail: 'fail',
  error: 'error',
  unknown: 'no result',
};

const badgeStyle = (outcome: Outcome): React.CSSProperties => ({
  display: 'inline-block',
  padding: '0.15rem 0.6rem',
  borderRadius: '9999px',
  fontSize: '0.75rem',
  fontWeight: 600,
  color: outcome === 'unknown' ? '#e2e8f0' : '#0f172a',
  backgroundColor: outcomeColor[outcome],
  border: outcome === 'unknown' ? '1px solid #475569' : 'none',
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

/** Sort keys allowed by the shared runs-query allow-list. */
const SORT_KEYS = ['timestamp', 'duration', 'cost', 'status', 'tokens'] as const;
type SortKey = (typeof SORT_KEYS)[number];

function SpecHistoryView() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const spec = decodeURIComponent((params.spec as string) ?? '');

  const sort = (searchParams.get('sort') ?? '') as SortKey;
  const dir = searchParams.get('dir') === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const archived = searchParams.get('archived') === '1';

  const [data, setData] = useState<SpecHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const query = new URLSearchParams();
  if (sort) query.set('sort', sort);
  if (dir) query.set('dir', dir);
  if (page > 1) query.set('page', String(page));
  if (archived) query.set('archived', '1');

  const reload = useCallback(() => {
    if (!spec) {
      setError('No eval spec in the URL.');
      setLoading(false);
      return;
    }
    setLoading(true);
    fetch(`/api/runs/history/${encodeURIComponent(spec)}?${query.toString()}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((payload: SpecHistory) => {
        setData(payload);
        setError(null);
        setLoading(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setLoading(false);
      });
  }, [spec, query.toString()]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    router.push(`/runs/history/${encodeURIComponent(spec)}?${next.toString()}`);
  };

  /**
   * Clicking the active column flips direction; a new column starts descending.
   * Built as one URL — two setParam calls would each read the same stale
   * searchParams and the second would overwrite the first.
   */
  const toggleSort = (key: SortKey) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('sort', key);
    next.set('dir', sort === key && dir === 'desc' ? 'asc' : 'desc');
    next.delete('page');
    router.push(`/runs/history/${encodeURIComponent(spec)}?${next.toString()}`);
  };

  const sortIndicator = (key: SortKey) =>
    sort === key ? (dir === 'asc' ? ' ▲' : ' ▼') : '';

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
        Loading history…
      </div>
    );
  }

  if (error || !data) {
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
        {error ? `Error loading history: ${error}` : 'No history found.'}
      </div>
    );
  }

  const { summary } = data;

  return (
    <div>
      <Link href="/runs" style={{ color: '#38bdf8', textDecoration: 'none', fontSize: '0.85rem' }}>
        ← Back to Runs
      </Link>

      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: '0.75rem',
          margin: '1rem 0 1.5rem',
          flexWrap: 'wrap',
        }}
      >
        <h1 style={{ margin: 0 }}>
          History:{' '}
          <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>{data.spec}</span>
        </h1>
      </div>

      {/* Summary: the flakiness answer before you read a single row. */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          gap: '0.75rem',
          marginBottom: '1.5rem',
        }}
      >
        <div style={cardStyle}>
          <div style={labelStyle}>Pass rate</div>
          <div
            style={{
              ...valStyle,
              color:
                summary.pass === 0 ? outcomeColor.unknown : summary.fail > 0 ? '#fbbf24' : '#22c55e',
            }}
          >
            {summary.total === 0 ? '—' : `${(summary.passRate * 100).toFixed(0)}%`}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Runs</div>
          <div style={valStyle}>{summary.total}</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Passed</div>
          <div style={{ ...valStyle, color: summary.pass ? outcomeColor.pass : undefined }}>
            {summary.pass}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Failed</div>
          <div style={{ ...valStyle, color: summary.fail ? outcomeColor.fail : undefined }}>
            {summary.fail}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>No result</div>
          <div style={{ ...valStyle, color: summary.unknown ? '#cbd5e1' : undefined }}>
            {summary.unknown}
          </div>
        </div>
      </div>

      {/* A run that carried this spec but recorded no cases is neither pass nor
          fail. Say so instead of leaving a hole that reads as green. */}
      {summary.unknown > 0 ? (
        <div
          style={{
            marginBottom: '1rem',
            padding: '0.75rem 1rem',
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            color: '#cbd5e1',
            fontSize: '0.85rem',
          }}
        >
          {summary.unknown} run{summary.unknown === 1 ? '' : 's'} included this spec but recorded no
          case results. They are excluded from the pass rate rather than counted as passes.
        </div>
      ) : null}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {(
                [
                  ['timestamp', 'When'],
                  ['status', 'Result'],
                  [null, 'Cases'],
                  ['duration', 'Duration'],
                  ['cost', 'Cost'],
                  ['tokens', 'Tokens'],
                  [null, 'Branch'],
                  [null, 'Run'],
                ] as Array<[SortKey | null, string]>
              ).map(([key, label]) => (
                <th
                  key={label}
                  style={{ ...thStyle, cursor: key ? 'pointer' : 'default' }}
                  onClick={key ? () => toggleSort(key) : undefined}
                  aria-sort={
                    key && sort === key ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                  }
                >
                  {label}
                  {key ? sortIndicator(key) : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.entries.map((entry) => (
              <tr key={entry.runId}>
                <td style={{ ...tdStyle, color: '#94a3b8', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                  {new Date(entry.timestamp).toLocaleString()}
                </td>
                <td style={tdStyle}>
                  <span style={badgeStyle(entry.outcome)} title={entry.outcome === 'unknown' ? 'This run included the spec but recorded no case results' : entry.status}>
                    {outcomeLabel[entry.outcome]}
                  </span>
                </td>
                <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  {entry.caseCount === 0 ? '—' : `${entry.casesPassed}/${entry.caseCount}`}
                </td>
                <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  {formatDurationMs(entry.totalDuration)}
                </td>
                <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  ${entry.totalCost.toFixed(4)}
                </td>
                <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  {entry.totalTokens.toLocaleString()}
                </td>
                <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                  {entry.gitBranch ?? '—'}
                </td>
                <td style={tdStyle}>
                  <Link
                    href={`/runs/${entry.runId}`}
                    style={{ color: '#38bdf8', textDecoration: 'none', fontFamily: 'monospace', fontSize: '0.8rem' }}
                  >
                    {entry.runId.slice(0, 8)}
                  </Link>
                </td>
              </tr>
            ))}
            {data.entries.length === 0 ? (
              <tr>
                <td style={{ ...tdStyle, textAlign: 'center', color: '#94a3b8' }} colSpan={8}>
                  No runs recorded this spec yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {data.pageCount > 1 ? (
        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem', alignItems: 'center' }}>
          <button
            onClick={() => setParam('page', String(page - 1))}
            disabled={page <= 1}
            style={{ opacity: page <= 1 ? 0.5 : 1 }}
          >
            ← Prev
          </button>
          <span style={{ color: '#94a3b8', fontSize: '0.85rem' }}>
            Page {data.page} of {data.pageCount}
          </span>
          <button
            onClick={() => setParam('page', String(page + 1))}
            disabled={page >= data.pageCount}
            style={{ opacity: page >= data.pageCount ? 0.5 : 1 }}
          >
            Next →
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function SpecHistoryPage() {
  return (
    <Suspense fallback={<p style={{ color: '#94a3b8' }}>Loading history…</p>}>
      <SpecHistoryView />
    </Suspense>
  );
}