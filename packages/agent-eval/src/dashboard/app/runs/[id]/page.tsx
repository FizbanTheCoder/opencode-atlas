'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatDurationMs } from '../../../lib/format';
import { SessionLogsTable } from '../../../components/SessionLogsTable';
import { ModelUsageTable } from '../../../components/ModelUsageTable';
import { ChipList, KindChip } from '../../../components/ChipList';
import { RunLifecycleButtons } from '../../../components/RunLifecycleButtons';
import { EvalAudio } from '../../../components/EvalAudio';
import { CopyButton } from '../../../components/CopyButton';
import { formatTarget, parseStringList } from '../../../lib/suite';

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
  // Persisted as a TokenUsage object { input, output }; older traces may use a plain number.
  tokens?: number | { input: number; output: number };
  cost?: number;
  model?: string;
  agent?: string;
  sessionId?: string;
}

/** Total token count for a trace entry, handling both object and legacy numeric shapes. */
function traceTokenCount(tokens: TraceEntry['tokens']): number | null {
  if (tokens == null) return null;
  if (typeof tokens === 'number') return tokens;
  return (tokens.input ?? 0) + (tokens.output ?? 0);
}

interface TestCase {
  id: string;
  run_id: string;
  case_id: string;
  description: string | null;
  status: string;
  prompt: string | null;
  output: string;
  duration: number;
  input_tokens: number;
  output_tokens: number;
  cost: number;
  assertions: Assertion[];
  trace: TraceEntry[];
  manual_status: 'pass' | 'fail' | null;
  manual_note: string | null;
  reviewed_at: string | null;
}

/** The effective status = manual override when present, else automated. */
function effectiveStatus(tc: TestCase): string {
  return tc.manual_status ?? tc.status;
}

/** Per-case aggregate across repeats, as returned by the run detail API. */
interface RepeatSummary {
  caseId: string;
  repeats: number;
  passCount: number;
  failCount: number;
  passRate: number;
  passThreshold: number;
  status: 'pass' | 'fail' | 'unstable';
  failureBreakdown?: Record<string, number>;
}

interface RunDetail {
  run_id: string;
  agent: string;
  eval_spec: string;
  description: string | null;
  status: string;
  timestamp: string;
  project: string | null;
  project_path: string | null;
  runner: string | null;
  git_branch: string | null;
  git_commit: string | null;
  git_dirty: number | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  suite: string | null;
  skill: string | null;
  parent: string | null;
  mode: string | null;
  command: string | null;
  used_agents: string | null;
  used_skills: string | null;
  used_commands: string | null;
  used_models: string | null;
  /** Effective `pass_threshold` for the run (null when cases disagree). */
  passThreshold: number | null;
  /** Present only for cases that ran more than once. */
  repeatResults: RepeatSummary[];
  archived?: boolean;
  archived_at?: string | null;
  testCases: TestCase[];
}

const statusColor: Record<string, string> = {
  pass: '#22c55e',
  fail: '#ef4444',
  error: '#f59e0b',
  timeout: '#f59e0b',
  unstable: '#f59e0b',
};

/** Render a 0–1 rate as a whole-percent string. */
function pct(rate: number): string {
  return `${(rate * 100).toFixed(0)}%`;
}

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
  const router = useRouter();
  const id = params.id as string;

  const [run, setRun] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCases, setExpandedCases] = useState<Set<string>>(new Set());

  const reload = useCallback(() => {
    return fetch(`/api/runs/${id}`)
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

  useEffect(() => {
    void reload();
  }, [reload]);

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

  const repeats = run.repeatResults ?? [];
  // Threshold view of the run: cases, not individual repetitions. Cases without
  // repeats have no aggregate, so their single execution decides.
  const repeatedIds = new Set(repeats.map((r) => r.caseId));
  const singleCases = run.testCases.filter((tc) => !repeatedIds.has(tc.case_id));
  const caseCount = repeats.length + singleCases.length;
  const passedCases =
    repeats.filter((r) => r.status === 'pass').length +
    singleCases.filter((tc) => effectiveStatus(tc) === 'pass').length;

  return (
    <div>
      {/* Back link */}
      <Link
        href={run.archived ? '/archived' : '/runs'}
        style={{ color: '#38bdf8', textDecoration: 'none', fontSize: '0.85rem' }}
      >
        {run.archived ? '← Back to Archived' : '← Back to Runs'}
      </Link>

      {run.archived ? (
        <div
          style={{
            marginTop: '1rem',
            padding: '0.75rem 1rem',
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            color: '#fbbf24',
            fontSize: '0.85rem',
          }}
        >
          This run is archived. It is hidden from Overview, Trends, Compare, and the main Runs list.
        </div>
      ) : null}

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', margin: '1rem 0 1.5rem', flexWrap: 'wrap' }}>
        <h1 style={{ marginTop: 0, marginBottom: 0 }}>
          Run{' '}
          <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>
            {run.run_id.slice(0, 8)}
          </span>
        </h1>
        <span style={badgeStyle(run.status)}>{run.status}</span>
        <RunLifecycleButtons
          id={run.run_id}
          archived={!!run.archived}
          onDone={(kind) => {
            if (kind === 'delete') {
              router.push(run.archived ? '/archived' : '/runs');
              return;
            }
            void reload();
          }}
        />
      </div>

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', marginBottom: '2rem' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Suite</div>
          {/* #55: the spec name links to its history across recent runs, so a
              suspicious failure is one click from "was it ever green?". */}
          <Link
            href={`/runs/history/${encodeURIComponent(run.suite || run.eval_spec || '')}`}
            style={{ ...valStyle, fontFamily: 'monospace', color: '#38bdf8', textDecoration: 'none' }}
            title="View this spec's history across runs"
          >
            {run.suite || run.eval_spec || '—'}
          </Link>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Target</div>
          <div style={{ ...valStyle, fontSize: '0.95rem' }}>
            <KindChip label={formatTarget(run)} />
          </div>
        </div>
        <div style={{ ...cardStyle, gridColumn: 'span 2' }}>
          <div style={labelStyle}>Used agents / skills / commands / models</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            <ChipList items={parseStringList(run.used_agents)} kind="agent" empty="no agents recorded" />
            <ChipList items={parseStringList(run.used_skills)} kind="skill" empty="no skills recorded" />
            <ChipList items={parseStringList(run.used_commands)} kind="command" empty="no commands recorded" />
            <ChipList items={parseStringList(run.used_models)} kind="model" empty="no models recorded" />
          </div>
        </div>
        <div style={{ ...cardStyle, gridColumn: 'span 2' }}>
          <div style={labelStyle}>Description</div>
          <div style={{ ...valStyle, fontSize: '0.95rem', fontWeight: 500, color: '#e2e8f0' }}>
            {run.description?.trim() || '—'}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Runner</div>
          <div style={valStyle}>{run.runner ?? '—'}</div>
        </div>
        <div style={cardStyle}>
          <div
            style={labelStyle}
            title="pass_threshold from the eval spec (or --threshold): the share of repetitions a case must pass"
          >
            Pass threshold
          </div>
          <div style={valStyle}>
            {run.passThreshold != null ? pct(run.passThreshold) : 'mixed'}
            {caseCount > 0 && (
              <span style={{ marginLeft: '0.5rem', fontSize: '0.8rem', fontWeight: 500, color: passedCases === caseCount ? '#22c55e' : '#f59e0b' }}>
                {passedCases}/{caseCount} cases
              </span>
            )}
          </div>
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

      <div style={{ margin: '0 0 2rem' }}>
        <ModelUsageTable
          title="Models & cost"
          traces={run.testCases.map((tc) =>
            tc.trace.some((t) => t.type === 'model_call')
              ? tc.trace
              : [
                  {
                    type: 'model_call',
                    name: run.agent,
                    agent: run.agent,
                    tokens: { input: tc.input_tokens, output: tc.output_tokens },
                    cost: tc.cost,
                  },
                ],
          )}
        />
      </div>
      {repeats.length > 0 && (
        <>
          <h2 style={{ marginBottom: '0.25rem' }}>Repeats ({repeats.length})</h2>
          <p style={{ margin: '0 0 0.75rem', color: '#94a3b8', fontSize: '0.85rem' }}>
            A case passes when its pass rate reaches <code style={{ color: '#e2e8f0' }}>pass_threshold</code>.
            {' '}<span style={{ color: '#f59e0b' }}>unstable</span> = some repetitions passed, but below the threshold.
          </p>
          <div style={{ overflowX: 'auto', marginBottom: '2rem' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#1e293b', borderRadius: '0.5rem' }}>
              <thead>
                <tr>
                  <th style={thStyle}>Case ID</th>
                  <th style={thStyle}>Passed</th>
                  <th style={thStyle}>Pass rate</th>
                  <th style={thStyle}>Threshold</th>
                  <th style={thStyle}>Status</th>
                  <th style={thStyle}>Failed assertions</th>
                </tr>
              </thead>
              <tbody>
                {repeats.map((r) => {
                  const meets = r.passRate >= r.passThreshold;
                  const breakdown = Object.entries(r.failureBreakdown ?? {});
                  return (
                    <tr key={r.caseId}>
                      <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>{r.caseId}</td>
                      <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                        {r.passCount}/{r.repeats}
                      </td>
                      <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem', color: meets ? '#22c55e' : '#f59e0b', fontWeight: 700 }}>
                        {pct(r.passRate)}
                      </td>
                      <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem', color: '#94a3b8' }}>
                        ≥ {pct(r.passThreshold)}
                      </td>
                      <td style={tdStyle}>
                        <span style={badgeStyle(r.status)}>{r.status}</span>
                      </td>
                      <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                        {breakdown.length === 0
                          ? '—'
                          : breakdown.map(([type, n]) => `${type} ×${n}`).join(', ')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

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
                <th style={thStyle}>Description</th>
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
                  <TestCaseRow
                    key={tc.id}
                    tc={tc}
                    expanded={expanded}
                    onToggle={() => toggleCase(tc.id)}
                    onReviewed={reload}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Session Logs */}
      <SessionLogsTable runId={id} />
    </div>
  );
}

function TestCaseRow({
  tc,
  expanded,
  onToggle,
  onReviewed,
}: {
  tc: TestCase;
  expanded: boolean;
  onToggle: () => void;
  onReviewed: () => Promise<void> | void;
}) {
  const [note, setNote] = useState(tc.manual_note ?? '');
  const [saving, setSaving] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const eff = effectiveStatus(tc);
  const overridden = tc.manual_status != null;

  const submitReview = async (status: 'pass' | 'fail' | null) => {
    setSaving(true);
    setReviewError(null);
    try {
      const res = await fetch('/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testCaseId: tc.id, status, note: status ? note : null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await onReviewed();
    } catch (e) {
      setReviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <tr
        onClick={onToggle}
        style={{ cursor: 'pointer', transition: 'background 0.15s' }}
      >
        <td style={{ ...tdStyle, width: '1.5rem', textAlign: 'center', color: '#94a3b8' }}>
          {expanded ? '▼' : '▶'}
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            {tc.case_id}
            <CopyButton value={tc.case_id} label="case id" />
          </span>
        </td>
        <td style={{ ...tdStyle, color: '#cbd5e1', maxWidth: '22rem' }}>
          {tc.description?.trim() || '—'}
        </td>
        <td style={tdStyle}>
          <span style={badgeStyle(eff)}>{eff}</span>
          {overridden && (
            <span
              title={`Manually overridden (auto was "${tc.status}")`}
              style={{ marginLeft: '0.4rem', color: '#a78bfa', fontSize: '0.7rem', fontWeight: 700 }}
            >
              ● override
            </span>
          )}
          {(tc.status === 'error' || tc.status === 'timeout') && tc.output && (
            <div
              title={tc.output}
              style={{
                marginTop: '0.25rem',
                color: '#fbbf24',
                fontSize: '0.7rem',
                fontFamily: 'monospace',
                maxWidth: '28rem',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {tc.output.replace(/\s+/g, ' ').trim()}
            </div>
          )}
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
          {tc.input_tokens.toLocaleString()} / {tc.output_tokens.toLocaleString()}
        </td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>${tc.cost.toFixed(4)}</td>
        <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>{formatDurationMs(tc.duration)}</td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={7} style={{ padding: '0 0.75rem 1rem', backgroundColor: '#0f172a' }}>
            {/* Description */}
            {tc.description?.trim() && (
              <div style={{ marginTop: '0.75rem' }}>
                <h4 style={{ color: '#94a3b8', fontSize: '0.8rem', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Description
                </h4>
                <p style={{ margin: 0, color: '#e2e8f0', fontSize: '0.9rem' }}>{tc.description}</p>
              </div>
            )}

            {/* Input (prompt) */}
            <div style={{ marginTop: '0.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <h4 style={{ color: '#94a3b8', fontSize: '0.8rem', margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Input (prompt)
                </h4>
                {tc.prompt != null && tc.prompt !== '' && <CopyButton value={tc.prompt} label="input" />}
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '0.75rem',
                  backgroundColor: '#1e293b',
                  borderRadius: '0.25rem',
                  color: '#e2e8f0',
                  fontSize: '0.8rem',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: '200px',
                  overflow: 'auto',
                }}
              >
                {tc.prompt ?? '— (not recorded for this run)'}
              </pre>
            </div>

            {/* Audio of the case (spoken input / spoken answer), when it has any */}
            <EvalAudio testCaseId={tc.id} />

            {/* Review / override controls */}
            <div style={{ marginTop: '0.75rem', padding: '0.75rem', backgroundColor: '#131c31', borderRadius: '0.375rem', border: '1px solid #334155' }}>
              <h4 style={{ color: '#94a3b8', fontSize: '0.8rem', margin: '0 0 0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Human review
              </h4>
              <div style={{ color: '#94a3b8', fontSize: '0.8rem', marginBottom: '0.5rem' }}>
                Automated: <span style={badgeStyle(tc.status)}>{tc.status}</span>
                {overridden && (
                  <>
                    {'  →  Manual: '}
                    <span style={badgeStyle(tc.manual_status!)}>{tc.manual_status}</span>
                    {tc.reviewed_at ? <span style={{ marginLeft: '0.5rem', color: '#64748b' }}>({new Date(tc.reviewed_at).toLocaleString()})</span> : null}
                  </>
                )}
              </div>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note (why you overrode the verdict)"
                style={{ width: '100%', boxSizing: 'border-box', backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.5rem 0.75rem', fontSize: '0.85rem', marginBottom: '0.5rem' }}
              />
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  onClick={() => void submitReview('pass')}
                  disabled={saving}
                  style={{ backgroundColor: '#16a34a', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: saving ? 'default' : 'pointer', fontWeight: 600 }}
                >
                  Mark pass
                </button>
                <button
                  onClick={() => void submitReview('fail')}
                  disabled={saving}
                  style={{ backgroundColor: '#dc2626', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: saving ? 'default' : 'pointer', fontWeight: 600 }}
                >
                  Mark fail
                </button>
                <button
                  onClick={() => void submitReview(null)}
                  disabled={saving || !overridden}
                  style={{ backgroundColor: 'transparent', color: '#94a3b8', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: saving || !overridden ? 'default' : 'pointer' }}
                >
                  Clear override
                </button>
                {saving && <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Saving…</span>}
                {reviewError && <span style={{ color: '#f87171', fontSize: '0.8rem' }}>{reviewError}</span>}
              </div>
            </div>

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
              <details open={tc.status === 'error' || tc.status === 'timeout'} style={{ marginTop: '0.75rem' }}>
                <summary style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', color: '#94a3b8', fontSize: '0.8rem', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>
                  <span>
                    {tc.status === 'error' || tc.status === 'timeout' ? 'Error' : 'Output'}
                  </span>
                  <CopyButton value={tc.output} label="output" />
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

            <ModelUsageTable
              title="Models & cost (this case)"
              traces={tc.trace}
              fallback={{
                agent: tc.trace.find((t) => t.agent)?.agent,
                tokens: { input: tc.input_tokens, output: tc.output_tokens },
                cost: tc.cost,
              }}
            />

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
                      <span style={{ color: '#e2e8f0' }}>{t.name}</span>
                      {t.agent && t.agent !== t.name && (
                        <span style={{ color: '#a78bfa', fontFamily: 'monospace' }}>{t.agent}</span>
                      )}
                      {t.model && t.model !== t.name && (
                        <span style={{ color: '#7dd3fc', fontFamily: 'monospace' }}>{t.model}</span>
                      )}
                      <span style={{ flex: 1 }} />
                      {t.duration != null && (
                        <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{formatDurationMs(t.duration)}</span>
                      )}
                      {traceTokenCount(t.tokens) != null && (
                        <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{traceTokenCount(t.tokens)!.toLocaleString()} tok</span>
                      )}
                      {t.cost != null && t.cost > 0 && (
                        <span style={{ color: '#fbbf24', fontFamily: 'monospace' }}>${t.cost.toFixed(4)}</span>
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
