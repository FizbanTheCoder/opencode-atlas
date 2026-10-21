'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { COLOR, Status, btn, btnGhost, card, h2, input, muted, td, th, when } from './ui';

interface Job { id: string; target: string; status: 'running' | 'done' | 'error'; startedAt: string; finishedAt: string | null; exitCode: number | null; log: string }

const roleText = (s: Status, role: string): string => {
  const r = s.settings.roles[role];
  return r ? `${r.provider}/${r.model || '(provider default)'}` : '—';
};

/** Start tab: pick what to train and on which cases, see what it will cost, confirm, and watch the log. */
export default function StartPanel({ project, status, onFinished }: { project: string; status: Status; onFinished: () => void }) {
  const q = encodeURIComponent(project);
  const [target, setTarget] = useState('skill:');
  const [dataset, setDataset] = useState(status.datasets[0] ?? '');
  const [steps, setSteps] = useState('5');
  const [batch, setBatch] = useState('6');
  const [repeats, setRepeats] = useState('2');
  const [maxRuns, setMaxRuns] = useState('300');
  const [parallel, setParallel] = useState('3');
  const [backend, setBackend] = useState('opencode');
  const [workspace, setWorkspace] = useState('auto');
  const [stratify, setStratify] = useState(true);
  const [strict, setStrict] = useState(false);
  const [lowMemory, setLowMemory] = useState(true);
  const [estimate, setEstimate] = useState('');
  const [error, setError] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);

  const body = (confirm: boolean) => JSON.stringify({ project, confirm, target: target.trim(), dataset, steps, batch, repeats, maxRuns, parallel, backend, workspace, stratify, strict, lowMemory });

  const loadJobs = useCallback(async () => {
    const res = await fetch(`/api/train/start?project=${q}`);
    if (res.ok) setJobs(((await res.json()) as { jobs: Job[] }).jobs);
  }, [q]);
  useEffect(() => { void loadJobs(); }, [loadJobs]);

  const running = jobs.some((j) => j.status === 'running');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void loadJobs(); }, 5000);
    return () => clearInterval(t);
  }, [running, loadJobs]);
  const wasRunning = React.useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) onFinished();
    wasRunning.current = running;
  }, [running, onFinished]);

  const post = async (confirm: boolean) => {
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/train/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body(confirm) });
      const data = (await res.json()) as { error?: string; estimate?: string };
      if (!res.ok) setError(data.error ?? `HTTP ${res.status}`);
      else if (!confirm) setEstimate(data.estimate ?? '');
      else {
        setEstimate('');
        await loadJobs();
      }
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    if (window.confirm('This starts a training run and spends tokens on the models shown above (the agent runs every task several times, and the optimizer and the judge are called too).\n\nStart now?')) void post(true);
  };

  return (
    <div>
      <div style={card}>
        <h2 style={h2}>What to train</h2>
        <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', alignItems: 'end' }}>
          <label style={muted}>Target<br /><input style={{ ...input, width: '16rem' }} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="skill:name or agent:name" /></label>
          <label style={muted}>Dataset<br />
            <select style={input} value={dataset} onChange={(e) => setDataset(e.target.value)}>
              {status.datasets.length === 0 && <option value="">(none in {status.datasetsDir})</option>}
              {status.datasets.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label style={muted}>Steps<br /><input style={{ ...input, width: '4rem' }} value={steps} onChange={(e) => setSteps(e.target.value)} /></label>
          <label style={muted}>Tasks per step<br /><input style={{ ...input, width: '4rem' }} value={batch} onChange={(e) => setBatch(e.target.value)} /></label>
          <label style={muted}>Repeats per task<br /><input style={{ ...input, width: '4rem' }} value={repeats} onChange={(e) => setRepeats(e.target.value)} /></label>
          <label style={muted}>Max agent runs<br /><input style={{ ...input, width: '5rem' }} value={maxRuns} onChange={(e) => setMaxRuns(e.target.value)} /></label>
          <label style={muted}>In parallel<br /><input style={{ ...input, width: '4rem' }} value={parallel} onChange={(e) => setParallel(e.target.value)} /></label>
        </div>
        <div style={{ display: 'flex', gap: '1.2rem', flexWrap: 'wrap', marginTop: '0.8rem' }}>
          <label style={muted}>Runner{' '}
            <select style={input} value={backend} onChange={(e) => setBackend(e.target.value)}>
              <option value="opencode">opencode</option><option value="claude">claude</option><option value="copilot">copilot</option>
            </select>
          </label>
          <label style={muted}>Copied into each run{' '}
            <select style={input} value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
              <option value="auto">only what the runner reads (no .env or keys)</option>
              <option value="full">the whole project</option>
            </select>
          </label>
          <label style={muted}><input type="checkbox" checked={stratify} onChange={(e) => setStratify(e.target.checked)} /> split by baseline (recommended: keeps tasks that can still improve in the gate set)</label>
          <label style={muted}><input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} /> refuse an edit that breaks a task that passed</label>
          <label style={muted}><input type="checkbox" checked={lowMemory} onChange={(e) => setLowMemory(e.target.checked)} /> save memory (one run at a time, waits while memory is low; slower)</label>
        </div>
        <p style={muted}>Progress is saved after every run: if a run is stopped (a closed window, a machine short of memory), start it again with the same settings and it continues, it does not start over. Before each run the trainer waits until enough memory is free, so with “save memory” a long run is possible on a small machine, just slower.</p>
        <p style={muted}>Models used (change them on the Models tab): target <strong>{roleText(status, 'runner')}</strong> · optimizer <strong>{roleText(status, 'optimize')}</strong> · judge <strong>{roleText(status, 'judge')}</strong>.</p>
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          <button style={btnGhost} disabled={busy || running || !dataset} onClick={() => { void post(false); }}>Show the cost first</button>
          <button style={btn} disabled={busy || running || !dataset || !estimate} onClick={start} title={estimate ? '' : 'Show the cost first'}>Start training</button>
          {running && <span style={{ color: COLOR.warn, fontSize: '0.82rem' }}>A run is in progress for this project.</span>}
        </div>
        {error && <p style={{ color: COLOR.bad, fontSize: '0.84rem', whiteSpace: 'pre-wrap' }}>{error}</p>}
        {estimate && <pre style={{ backgroundColor: '#0f172a', padding: '0.75rem', borderRadius: '0.375rem', fontSize: '0.8rem', whiteSpace: 'pre-wrap', marginBottom: 0 }}>{estimate}</pre>}
        <p style={muted}>A run starts only after the cost is shown and you confirm. It never writes into the project; the result appears on the Runs tab, where you review and adopt it.</p>
      </div>

      {jobs.length > 0 && (
        <div style={card}>
          <h2 style={h2}>Runs started here</h2>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Started</th><th style={th}>Target</th><th style={th}>Status</th><th style={th}>Log (tail)</th></tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td style={td}>{when(j.startedAt)}</td>
                  <td style={td}>{j.target}</td>
                  <td style={{ ...td, color: j.status === 'done' ? COLOR.good : j.status === 'error' ? COLOR.bad : COLOR.warn }}>{j.status}{j.exitCode ? ` (${j.exitCode})` : ''}</td>
                  <td style={td}><pre style={{ margin: 0, fontSize: '0.74rem', whiteSpace: 'pre-wrap', maxHeight: '12rem', overflow: 'auto', color: '#94a3b8' }}>{j.log.split('\n').slice(-14).join('\n')}</pre></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
