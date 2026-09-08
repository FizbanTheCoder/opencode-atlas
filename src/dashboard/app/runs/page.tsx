'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatDurationMs } from '../../lib/format';
import { scopeQuery } from '../../lib/current-project';
import { ChipList, KindChip } from '../../components/ChipList';

interface Run {
  id: string;
  agent: string;
  eval_spec: string;
  description: string | null;
  status: string;
  timestamp: string;
  runner: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  git_branch: string | null;
  git_commit: string | null;
  suite: string | null;
  target: string | null;
  usedAgents: string[];
  usedSkills: string[];
  usedCommands: string[];
  /** Effective `pass_threshold` (0–1), null when unknown or mixed per case. */
  pass_threshold: number | null;
  case_count: number | null;
  cases_passed: number | null;
}

interface SuiteSummary {
  suite: string;
}

const statusColor: Record<string, string> = {
  pass: '#22c55e',
  fail: '#ef4444',
  error: '#f59e0b',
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

/** "5/7 (71%)" against the run's threshold, or "—" when the run has no counts. */
function PassRateCell({ run }: { run: Run }) {
  if (!run.case_count) {
    return <span style={{ color: '#64748b' }}>—</span>;
  }
  const rate = (run.cases_passed ?? 0) / run.case_count;
  const threshold = run.pass_threshold;
  const meets = threshold == null ? rate === 1 : rate >= threshold;
  return (
    <span
      style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: meets ? '#22c55e' : '#f59e0b' }}
      title={
        threshold == null
          ? 'No pass_threshold recorded for this run'
          : `pass_threshold: ${(threshold * 100).toFixed(0)}%`
      }
    >
      {run.cases_passed ?? 0}/{run.case_count} ({(rate * 100).toFixed(0)}%)
      <span style={{ color: '#64748b' }}>
        {' '}≥ {threshold == null ? '—' : `${(threshold * 100).toFixed(0)}%`}
      </span>
    </span>
  );
}

export default function RunsPage() {
  return (
    <Suspense fallback={<p style={{ color: '#94a3b8' }}>Loading runs…</p>}>
      <RunsPageInner />
    </Suspense>
  );
}

function RunsPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const suiteFilter = searchParams.get('suite') ?? searchParams.get('agent') ?? '';

  const [runs, setRuns] = useState<Run[]>([]);
  const [suites, setSuites] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/agents${scopeQuery()}`)
      .then((r) => r.json())
      .then((data: SuiteSummary[]) => setSuites(data.map((a) => a.suite)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    const qs = scopeQuery({ limit: '50', suite: suiteFilter });
    fetch(`/api/runs${qs}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: Run[]) => {
        setRuns(data);
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message);
        setLoading(false);
      });
  }, [suiteFilter]);

  const handleFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    router.push(val ? `/runs?suite=${encodeURIComponent(val)}` : '/runs');
  };

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
        Loading runs…
      </div>
    );
  }

  if (error) {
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
        Error loading runs: {error}
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem' }}>
        <h1 style={{ marginTop: 0, marginBottom: 0 }}>Runs</h1>
        <select
          value={suiteFilter}
          onChange={handleFilterChange}
          style={{
            backgroundColor: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #334155',
            borderRadius: '0.375rem',
            padding: '0.4rem 0.75rem',
            fontSize: '0.85rem',
          }}
        >
          <option value="">All suites</option>
          {suites.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </div>

      {runs.length === 0 ? (
        <div
          style={{
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            padding: '2rem',
            textAlign: 'center',
            color: '#64748b',
          }}
        >
          No runs found{suiteFilter ? ` for suite "${suiteFilter}"` : ''}.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#1e293b', borderRadius: '0.5rem' }}>
            <thead>
              <tr>
                <th style={thStyle}>Run ID</th>
                <th style={thStyle}>Suite</th>
                <th style={thStyle}>Target</th>
                <th style={thStyle}>Agents</th>
                <th style={thStyle}>Skills</th>
                <th style={thStyle}>Commands</th>
                <th style={thStyle}>Runner</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle} title="Cases meeting pass_threshold / total cases">
                  Pass rate ≥ threshold
                </th>
                <th style={thStyle}>Tokens (in/out)</th>
                <th style={thStyle}>Cost</th>
                <th style={thStyle}>Duration</th>
                <th style={thStyle}>Branch</th>
                <th style={thStyle}>Date</th>
                <th style={thStyle}>Commit</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} style={{ transition: 'background 0.15s' }}>
                  <td style={tdStyle}>
                    <Link
                      href={`/runs/${run.id}`}
                      style={{ color: '#38bdf8', textDecoration: 'none', fontFamily: 'monospace', fontSize: '0.8rem' }}
                    >
                      {run.id.slice(0, 8)}
                    </Link>
                  </td>
                  <td style={tdStyle}>
                    <span style={{ color: '#e2e8f0', fontWeight: 600 }}>
                      {run.suite || run.eval_spec || '—'}
                    </span>
                    {run.description?.trim() ? (
                      <div style={{ color: '#64748b', fontSize: '0.75rem', marginTop: '0.15rem' }}>
                        {run.description}
                      </div>
                    ) : null}
                  </td>
                  <td style={tdStyle}>
                    <KindChip label={run.target || run.agent || 'unknown'} />
                  </td>
                  <td style={tdStyle}>
                    <ChipList items={run.usedAgents ?? []} kind="agent" />
                  </td>
                  <td style={tdStyle}>
                    <ChipList items={run.usedSkills ?? []} kind="skill" />
                  </td>
                  <td style={tdStyle}>
                    <ChipList items={run.usedCommands ?? []} kind="command" />
                  </td>
                  <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                    {run.runner ?? '—'}
                  </td>
                  <td style={tdStyle}>
                    <span style={badgeStyle(run.status)}>{run.status}</span>
                  </td>
                  <td style={tdStyle}>
                    <PassRateCell run={run} />
                  </td>
                  <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                    {run.total_input_tokens.toLocaleString()} / {run.total_output_tokens.toLocaleString()}
                  </td>
                  <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                    ${run.total_cost.toFixed(4)}
                  </td>
                  <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                    {formatDurationMs(run.total_duration)}
                  </td>
                  <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                    {run.git_branch ?? '—'}
                  </td>
                  <td style={{ ...tdStyle, color: '#94a3b8', fontSize: '0.8rem' }}>
                    {new Date(run.timestamp).toLocaleString()}
                  </td>
                  <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem', color: '#94a3b8' }}>
                    {run.git_commit ? run.git_commit.slice(0, 7) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
