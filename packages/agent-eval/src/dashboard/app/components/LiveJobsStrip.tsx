'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { JobMonitor, cancelEvalJob } from '../../components/JobMonitor';
import type { EvalJob } from '../../lib/job-types';

function isLive(job: EvalJob): boolean {
  return job.status === 'running' || (job.status === 'cancelled' && !job.finishedAt);
}

/** Global strip: live eval jobs with percent + cancel, visible on every page. */
export default function LiveJobsStrip() {
  const [jobs, setJobs] = useState<EvalJob[]>([]);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch('/api/run');
        if (!res.ok) return;
        const data = (await res.json()) as { jobs?: EvalJob[] };
        if (alive) setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      } catch {
        /* dashboard may be starting */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const shown = jobs.filter(isLive);
  if (shown.length === 0) return null;

  const onCancel = async (jobId: string) => {
    setCancelling(jobId);
    try {
      const updated = await cancelEvalJob(jobId);
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
    } catch {
      /* next poll will refresh */
    } finally {
      setCancelling(null);
    }
  };

  return (
    <div
      style={{
        padding: '0.75rem 2rem 0',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.75rem',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem' }}>
        <strong style={{ color: '#f59e0b', fontSize: '0.8rem', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
          Live runs
        </strong>
        <Link href="/run" style={{ color: '#38bdf8', fontSize: '0.8rem' }}>
          Open Run page →
        </Link>
      </div>
      {shown.map((job) => (
        <div key={job.id}>
          <JobMonitor
            job={job}
            onCancel={(id) => void onCancel(id)}
            cancelling={cancelling === job.id}
            compact={!open[job.id]}
            showLog={!!open[job.id]}
          />
          <button
            onClick={() => setOpen((o) => ({ ...o, [job.id]: !o[job.id] }))}
            style={{ marginTop: '0.35rem', background: 'none', border: 'none', color: '#38bdf8', fontSize: '0.8rem', cursor: 'pointer', padding: 0 }}
          >
            {open[job.id] ? '▾ Hide details' : '▸ Show details (cases and log)'}
          </button>
        </div>
      ))}
    </div>
  );
}
