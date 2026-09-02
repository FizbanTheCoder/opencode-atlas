'use client';

import { useLayoutEffect, useRef } from 'react';
import { formatDurationMs } from '../lib/format';
import {
  type EvalJob,
  jobStatusColor,
  formatCaseLabel,
} from '../lib/job-types';

const badgeStyle = (status: string): React.CSSProperties => ({
  display: 'inline-block',
  padding: '0.15rem 0.6rem',
  borderRadius: '9999px',
  fontSize: '0.75rem',
  fontWeight: 700,
  textTransform: 'uppercase',
  backgroundColor: jobStatusColor(status) + '20',
  color: jobStatusColor(status),
});

export async function cancelEvalJob(jobId: string): Promise<EvalJob> {
  const res = await fetch(`/api/run?jobId=${encodeURIComponent(jobId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as EvalJob;
}

export function ProgressBar({
  percent,
  color,
}: {
  percent: number;
  color: string;
}) {
  const width = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuenow={width}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ height: 8, backgroundColor: '#0f172a', borderRadius: 999, overflow: 'hidden' }}
    >
      <div
        style={{
          width: `${width}%`,
          height: '100%',
          backgroundColor: color,
          transition: 'width 0.35s ease',
        }}
      />
    </div>
  );
}

export function JobMonitor({
  job,
  onCancel,
  cancelling,
  showLog,
  compact,
}: {
  job: EvalJob;
  onCancel?: (jobId: string) => void;
  cancelling?: boolean;
  showLog?: boolean;
  compact?: boolean;
}) {
  const color = jobStatusColor(job.status);
  const progress = job.progress;
  const total = progress.total;
  const completed = progress.completed;
  const percent = total > 0 ? progress.percent : job.status === 'running' ? 0 : 100;
  const current = progress.current
    ? formatCaseLabel(progress.current)
    : job.status === 'running'
      ? 'Starting…'
      : null;

  const logEndRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (showLog && job.status === 'running' && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [showLog, job.log, job.status]);

  return (
    <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: compact ? '0.85rem 1rem' : '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <span style={badgeStyle(job.status)}>{job.status}</span>
        <span style={{ color: '#e2e8f0', fontWeight: 600, fontFamily: 'monospace', fontSize: '0.85rem' }}>
          {total > 0 ? `${completed}/${total} cases (${percent}%)` : 'Waiting for plan…'}
        </span>
        {job.exitCode !== null && (
          <span style={{ color: '#94a3b8', fontSize: '0.85rem' }}>exit {job.exitCode}</span>
        )}
        {job.status === 'running' && onCancel && (
          <button
            onClick={() => onCancel(job.id)}
            disabled={cancelling}
            style={{
              marginLeft: 'auto',
              backgroundColor: cancelling ? '#334155' : '#dc2626',
              color: '#fff',
              border: 'none',
              borderRadius: '0.375rem',
              padding: '0.4rem 0.9rem',
              cursor: cancelling ? 'default' : 'pointer',
              fontWeight: 600,
            }}
          >
            {cancelling ? 'Cancelling…' : 'Cancel run'}
          </button>
        )}
      </div>

      <ProgressBar percent={percent} color={color} />

      {current && job.status === 'running' && (
        <div style={{ marginTop: '0.6rem', color: '#cbd5e1', fontSize: '0.85rem' }}>
          Running <code style={{ color: '#38bdf8' }}>{current}</code>
        </div>
      )}
      {job.error && (
        <div style={{ marginTop: '0.6rem', color: '#fecaca', fontSize: '0.85rem' }}>{job.error}</div>
      )}

      {!compact && progress.cases.length > 0 && (
        <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {progress.cases.map((c, i) => (
            <div
              key={`${c.spec}:${c.caseId}:${c.repeat}:${i}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.6rem',
                fontSize: '0.8rem',
                color: '#cbd5e1',
              }}
            >
              <span style={badgeStyle(c.status)}>{c.status}</span>
              <span style={{ fontFamily: 'monospace', flex: 1 }}>{formatCaseLabel(c)}</span>
              {c.durationMs != null && (
                <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>
                  {formatDurationMs(c.durationMs)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {showLog && (
        <pre
          style={{
            backgroundColor: '#0f172a',
            borderRadius: '0.375rem',
            padding: '1rem',
            color: '#cbd5e1',
            fontSize: '0.8rem',
            lineHeight: 1.5,
            maxHeight: '320px',
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            margin: '0.9rem 0 0',
          }}
        >
          {job.log || 'Waiting for output…'}
          <div ref={logEndRef} />
        </pre>
      )}
    </div>
  );
}
