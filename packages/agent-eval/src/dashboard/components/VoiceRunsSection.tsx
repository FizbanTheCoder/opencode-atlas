'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getCurrentProject } from '../lib/current-project';

interface VoiceRun {
  id: string;
  name: string;
  startedAt: string;
  provider: string;
  judge: boolean;
  summary: { cases: number; passed: number; failed: number; attempts: number };
}

/**
 * Runs of the optional voice add-on, shown among the runs of the current project — only while the add-on is on for it
 * (the API answers 403 otherwise and nothing is rendered). Voice runs live in their own store, so a row opens the Voice page.
 */
export default function VoiceRunsSection() {
  const [runs, setRuns] = useState<VoiceRun[] | null>(null);

  useEffect(() => {
    const project = getCurrentProject();
    if (!project.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(project)) return;
    fetch(`/api/voice/runs?project=${encodeURIComponent(project)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ runs: VoiceRun[] }>) : null))
      .then((d) => setRuns(d ? d.runs : null))
      .catch(() => setRuns(null));
  }, []);

  if (!runs || runs.length === 0) return null;
  const shown = runs.slice(0, 8);
  return (
    <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '0.85rem 1rem', marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', marginBottom: '0.5rem' }}>
        <strong style={{ fontSize: '0.95rem' }}>Voice runs</strong>
        <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}>from the Voice add-on · click a run to open it in Voice</span>
        <Link href="/voice" style={{ marginLeft: 'auto', color: '#38bdf8', textDecoration: 'none', fontSize: '0.85rem' }}>Open Voice →</Link>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} onClick={() => { window.location.href = `/voice?run=${encodeURIComponent(r.id)}`; }} style={{ cursor: 'pointer' }}>
              <td style={{ padding: '0.35rem 0.5rem', borderTop: '1px solid #243146', fontSize: '0.85rem' }}>
                <span style={{ backgroundColor: '#7c3aed', color: '#fff', borderRadius: '0.25rem', padding: '0 0.4rem', fontSize: '0.7rem', marginRight: '0.5rem' }}>voice</span>
                <Link href={`/voice?run=${encodeURIComponent(r.id)}`} style={{ color: '#e2e8f0', textDecoration: 'none' }}>{r.name}</Link>
              </td>
              <td style={{ padding: '0.35rem 0.5rem', borderTop: '1px solid #243146', fontSize: '0.8rem', color: '#94a3b8' }}>{new Date(r.startedAt).toLocaleString()}</td>
              <td style={{ padding: '0.35rem 0.5rem', borderTop: '1px solid #243146', fontSize: '0.85rem', color: r.summary.failed ? '#f87171' : '#4ade80' }}>{r.summary.passed}/{r.summary.cases} passed</td>
              <td style={{ padding: '0.35rem 0.5rem', borderTop: '1px solid #243146', fontSize: '0.78rem', color: '#94a3b8' }}>{r.provider}{r.judge ? ' + judge' : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {runs.length > shown.length && <div style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: '0.4rem' }}>+ {runs.length - shown.length} older voice runs in Voice</div>}
    </div>
  );
}
