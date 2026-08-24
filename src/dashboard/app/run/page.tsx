'use client';

import { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { useRouter } from 'next/navigation';
import ProjectPicker from '../components/ProjectPicker';
import { getCurrentProject, getCurrentProjectName, isConcreteProject } from '../../lib/current-project';

interface Job {
  id: string;
  status: 'running' | 'done' | 'error';
  log: string;
  exitCode: number | null;
  runIds: string[];
  projectPath: string;
  evalsDir: string;
  error?: string;
}

const inputStyle: React.CSSProperties = {
  backgroundColor: '#0f172a',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
};

function statusColor(status: string): string {
  if (status === 'done') return '#22c55e';
  if (status === 'error') return '#ef4444';
  return '#f59e0b';
}

export default function RunPage() {
  const router = useRouter();
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [evalsDir, setEvalsDir] = useState('');
  const [agent, setAgent] = useState('');
  const [tag, setTag] = useState('');
  const [specName, setSpecName] = useState('');
  const [caseId, setCaseId] = useState('');
  const [specs, setSpecs] = useState<string[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom when log updates
  useLayoutEffect(() => {
    if (job?.status === 'running' && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [job?.log, job?.status]);

  useEffect(() => {
    const cur = getCurrentProject();
    setProjectPath(isConcreteProject(cur) ? cur : null);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  // Load the project's spec files so a single spec can be selected.
  useEffect(() => {
    if (!projectPath) { setSpecs([]); setSpecName(''); return; }
    void (async () => {
      try {
        const res = await fetch(`/api/specs?project=${encodeURIComponent(projectPath)}`);
        const data = await res.json();
        setSpecs(res.ok ? (data.specs as string[]) : []);
      } catch {
        setSpecs([]);
      }
    })();
  }, [projectPath]);

  const startRun = async () => {
    if (!projectPath) {
      setError('Select or add a project location first.');
      return;
    }
    setError(null);
    setStarting(true);
    setJob(null);
    try {
      const res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectPath,
          projectName: getCurrentProjectName() || undefined,
          evalsDir: evalsDir.trim() || undefined,
          agent: agent.trim() || undefined,
          tag: tag.trim() || undefined,
          spec: specName.trim() || undefined,
          case: caseId.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      poll(data.jobId as string);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const poll = (jobId: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    const tick = async () => {
      try {
        const res = await fetch(`/api/run?jobId=${encodeURIComponent(jobId)}`);
        const data = (await res.json()) as Job;
        if (!res.ok) throw new Error((data as unknown as { error?: string }).error ?? `HTTP ${res.status}`);
        setJob(data);
        if (data.status !== 'running' && pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
      }
    };
    void tick();
    pollRef.current = setInterval(() => void tick(), 1500);
  };

  const busy = starting || job?.status === 'running';

  return (
    <div suppressHydrationWarning>
      <h1 style={{ marginTop: 0 }}>Run Evals</h1>
      <p style={{ color: '#94a3b8', marginTop: 0 }}>
        Pick a project location (its <code>.opencode</code> agents are tested), then run its eval specs.
        Requires the OpenCode server to be running.
      </p>

      <ProjectPicker value={projectPath} onChange={setProjectPath} />

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '1 1 320px' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Evals dir (optional, defaults to &lt;project&gt;/evals)</span>
          <input value={evalsDir} onChange={(e) => setEvalsDir(e.target.value)} placeholder="/absolute/path/to/evals" style={{ ...inputStyle, fontFamily: 'monospace' }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Single spec (optional)</span>
          <select value={specName} onChange={(e) => setSpecName(e.target.value)} disabled={!projectPath} style={{ ...inputStyle, minWidth: '200px' }}>
            <option value="">All specs</option>
            {specs.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Single case id (optional)</span>
          <input value={caseId} onChange={(e) => setCaseId(e.target.value)} placeholder="e.g. tc001_add" style={inputStyle} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Filter by agent (optional)</span>
          <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="agent name" style={inputStyle} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Filter by tag (optional)</span>
          <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="tag" style={inputStyle} />
        </label>
      </div>

      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '1.5rem' }}>
        <button
          onClick={() => void startRun()}
          disabled={busy || !projectPath}
          style={{
            backgroundColor: busy || !projectPath ? '#334155' : '#16a34a',
            color: '#fff', border: 'none', borderRadius: '0.375rem',
            padding: '0.6rem 1.25rem', fontWeight: 600,
            cursor: busy || !projectPath ? 'default' : 'pointer',
          }}
        >
          {busy ? 'Running…' : 'Run evals'}
        </button>
        {projectPath && (
          <a href={`/map?cwd=${encodeURIComponent(projectPath)}`} style={{ color: '#38bdf8', fontSize: '0.9rem' }}>
            Inspect this project on the Map →
          </a>
        )}
      </div>

      {error && (
        <div style={{ backgroundColor: '#1e293b', border: '1px solid #ef4444', color: '#fecaca', borderRadius: '0.5rem', padding: '1rem', marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {job && (
        <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
            <span style={{
              display: 'inline-block', padding: '0.15rem 0.6rem', borderRadius: '9999px',
              fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase',
              backgroundColor: statusColor(job.status) + '20', color: statusColor(job.status),
            }}>
              {job.status}
            </span>
            {job.exitCode !== null && (
              <span style={{ color: '#94a3b8', fontSize: '0.85rem' }}>exit code {job.exitCode}</span>
            )}
            {job.runIds.length > 0 && (
              <button
                onClick={() => router.push('/runs')}
                style={{ marginLeft: 'auto', backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: 'pointer' }}
              >
                View {job.runIds.length} new run{job.runIds.length === 1 ? '' : 's'} →
              </button>
            )}
          </div>
          <pre style={{
            backgroundColor: '#0f172a', borderRadius: '0.375rem', padding: '1rem',
            color: '#cbd5e1', fontSize: '0.8rem', lineHeight: 1.5,
            maxHeight: '400px', overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0,
          }}>
            {job.log || 'Waiting for output…'}
            <div ref={logEndRef} />
          </pre>
        </div>
      )}
    </div>
  );
}
