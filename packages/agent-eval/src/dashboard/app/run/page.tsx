'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import ProjectPicker from '../components/ProjectPicker';
import { getCurrentProject, getCurrentProjectName, isConcreteProject } from '../../lib/current-project';
import { summarizeJobOutcome } from '../../lib/job-outcome';
import type { EvalJob } from '../../lib/job-types';

const inputStyle: React.CSSProperties = {
  backgroundColor: '#0f172a',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
};

export default function RunPage() {
  const router = useRouter();
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [evalsDir, setEvalsDir] = useState('');
  const [agent, setAgent] = useState('');
  const [tag, setTag] = useState('');
  const [specName, setSpecName] = useState('');
  // The text typed in the spec picker. specName is only set when that text is a known spec, so free
  // text can never leak into --spec as a bogus spec name.
  const [specFilter, setSpecFilter] = useState('');
  const [caseId, setCaseId] = useState('');
  // Optional git ref (branch/tag/sha) to evaluate. The run happens in a throwaway worktree at this
  // ref, so the project's own checkout is never switched (#35).
  const [ref, setRef] = useState('');
  const [specs, setSpecs] = useState<string[]>([]);
  const [job, setJob] = useState<EvalJob | null>(null);
  // Spoken evals (*.voice.yaml of the Voice add-on) can be started from here too; they are listed only while the add-on is on.
  const [voiceSpecs, setVoiceSpecs] = useState<string[]>([]);
  const [voiceJudge, setVoiceJudge] = useState(false);
  const [voiceJob, setVoiceJob] = useState<{ id: string; spec: string; status: 'running' | 'done' | 'error'; log: string } | null>(null);
  const voicePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether the failure banner shows the raw run log (#57).
  const [showJobLog, setShowJobLog] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const cur = getCurrentProject();
    setProjectPath(isConcreteProject(cur) ? cur : null);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (voicePollRef.current) clearInterval(voicePollRef.current);
    };
  }, []);

  // A reload / another tab / coming back to this page must not lose the job: adopt the running one (else the latest) and keep polling.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch('/api/run');
        if (!res.ok) return;
        const data = (await res.json()) as { jobs?: EvalJob[] };
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        const adopted = jobs.find((j) => j.status === 'running') ?? [...jobs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
        if (!alive || !adopted) return;
        setJob((cur) => cur ?? adopted);
        if (adopted.status === 'running') poll(adopted.id);
      } catch {
        /* dashboard may be starting */
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Switching project invalidates the chosen spec: reset the text too, or the box would keep
    // showing a name that no longer exists in the new project's datalist.
    if (!projectPath) { setSpecs([]); setSpecName(''); setSpecFilter(''); return; }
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

  useEffect(() => {
    setVoiceSpecs([]);
    if (!projectPath) return;
    void (async () => {
      try {
        const res = await fetch(`/api/voice/status?project=${encodeURIComponent(projectPath)}`);
        const data = (await res.json()) as { specs?: string[] };
        setVoiceSpecs(res.ok ? (data.specs ?? []) : []);
      } catch {
        setVoiceSpecs([]);
      }
    })();
  }, [projectPath]);

  const pollVoice = (project: string, jobId: string) => {
    if (voicePollRef.current) clearInterval(voicePollRef.current);
    const tick = async () => {
      try {
        const res = await fetch(`/api/voice/status?project=${encodeURIComponent(project)}`);
        const data = (await res.json()) as { jobs?: Array<{ id: string; spec: string; status: 'running' | 'done' | 'error'; log: string }> };
        const j = data.jobs?.find((x) => x.id === jobId);
        if (j) setVoiceJob({ id: j.id, spec: j.spec, status: j.status, log: j.log });
        if (j && j.status !== 'running' && voicePollRef.current) {
          clearInterval(voicePollRef.current);
          voicePollRef.current = null;
        }
      } catch {
        /* keep polling */
      }
    };
    void tick();
    voicePollRef.current = setInterval(() => void tick(), 1500);
  };

  const startVoiceRun = async (spec: string) => {
    if (!projectPath) return;
    setError(null);
    setStarting(true);
    try {
      const res = await fetch('/api/voice/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: projectPath, spec, judge: voiceJudge, ...(caseId.trim() ? { only: [caseId.trim()] } : {}) }),
      });
      const data = (await res.json()) as { job?: { id: string; spec: string; status: 'running' | 'done' | 'error'; log: string }; error?: string };
      if (!res.ok || !data.job) throw new Error(data.error ?? `HTTP ${res.status}`);
      setVoiceJob({ id: data.job.id, spec: data.job.spec, status: data.job.status, log: data.job.log });
      pollVoice(projectPath, data.job.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const startRun = async () => {
    if (!projectPath) {
      setError('Select or add a project location first.');
      return;
    }
    if (specName.startsWith('voice:')) {
      void startVoiceRun(specName.slice('voice:'.length));
      return;
    }
    setError(null);
    setStarting(true);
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
          ref: ref.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const jobId = data.jobId as string;
      setJob({
        id: jobId,
        status: 'running',
        log: '',
        exitCode: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        projectPath,
        evalsDir: evalsDir.trim() || `${projectPath}/evals`,
        runIds: [],
        progress: data.progress ?? {
          total: 0,
          completed: 0,
          percent: 0,
          current: null,
          specs: [],
          cases: [],
        },
      });
      poll(jobId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const poll = (jobId: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    let failures = 0;
    const tick = async () => {
      try {
        const res = await fetch(`/api/run?jobId=${encodeURIComponent(jobId)}`);
        const data = (await res.json()) as EvalJob;
        if (!res.ok) throw new Error((data as unknown as { error?: string }).error ?? `HTTP ${res.status}`);
        failures = 0;
        setJob(data);
        if (data.status !== 'running' && pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch (e) {
        failures += 1;
        if (failures >= 8) {
          setError(e instanceof Error ? e.message : String(e));
          if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
        }
      }
    };
    void tick();
    pollRef.current = setInterval(() => void tick(), 1000);
  };

  // Voice specs keep their `voice:` prefix in the value so startRun() still routes them to the
  // Voice runner; the bare name is only the label shown in the suggestion dropdown.
  const allSpecOptions = [
    ...specs.map((s) => ({ value: s, label: s })),
    ...voiceSpecs.map((s) => ({ value: `voice:${s}`, label: `${s} (voice)` })),
  ];
  const needle = specFilter.trim().toLowerCase();
  const specOptions = needle
    ? allSpecOptions.filter((o) => o.label.toLowerCase().includes(needle))
    : allSpecOptions;

  // Only an exact hit (typed by hand or picked from the datalist) becomes the spec; anything else is
  // "All specs". An empty field also clears it.
  const onSpecFilterChange = (raw: string) => {
    setSpecFilter(raw);
    const typed = raw.trim();
    if (typed === '') { setSpecName(''); return; }
    const hit = allSpecOptions.find((o) => o.value === typed || o.label === typed);
    setSpecName(hit ? hit.value : '');
  };

  const busy = starting || job?.status === 'running' || voiceJob?.status === 'running';
  // What the last job actually means — a failed run has to say why (#57).
  const outcome = job ? summarizeJobOutcome(job) : null;

  return (
    <div suppressHydrationWarning>
      <h1 style={{ marginTop: 0 }}>Run Evals</h1>
      <p style={{ color: '#94a3b8', marginTop: 0 }}>
        Pick a project location (its <code>.opencode</code> agents are tested), then run its eval specs.
        Live progress, percent complete, and cancel are shown here and in the Live runs bar on every page.
        Requires OpenCode installed and logged in (no opencode serve needed).
      </p>

      {job && (
        <div style={{ marginBottom: '1.25rem' }}>
          {/* Progress/cancel live in the global LiveJobsStrip (mounted in the layout); rendering a
              JobMonitor here too showed the same running job twice (#49). This block stays for the
              "View N new runs" link. */}
          {job.runIds.length > 0 && (
            <button
              onClick={() => router.push('/runs')}
              style={{ marginTop: '0.75rem', backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: 'pointer' }}
            >
              View {job.runIds.length} new run{job.runIds.length === 1 ? '' : 's'} →
            </button>
          )}
        </div>
      )}

      {/* #57: the LiveJobsStrip only renders live jobs, so a run that failed left no trace here —
          the log vanished together with the progress bar. This banner is the place where the
          outcome is spelled out; the log is one click away. */}
      {job && outcome && outcome.level !== 'ok' && (
        <div
          style={{
            backgroundColor: '#1e293b',
            border: `1px solid ${outcome.level === 'error' ? '#ef4444' : '#f59e0b'}`,
            borderRadius: '0.5rem',
            padding: '0.9rem 1rem',
            marginBottom: '1.25rem',
          }}
        >
          <div style={{ fontWeight: 600, color: outcome.level === 'error' ? '#fecaca' : '#fde68a' }}>
            {outcome.title}
          </div>
          {outcome.detail && (
            <div style={{ marginTop: '0.4rem', fontSize: '0.85rem', color: '#cbd5e1', fontFamily: 'monospace' }}>
              {outcome.detail}
            </div>
          )}
          <button
            onClick={() => setShowJobLog((v) => !v)}
            style={{ marginTop: '0.6rem', background: 'none', border: 'none', color: '#38bdf8', cursor: 'pointer', padding: 0, fontSize: '0.85rem' }}
          >
            {showJobLog ? '▾ Hide the log' : '▸ Show the log'}
          </button>
          {showJobLog && (
            <pre style={{ margin: '0.6rem 0 0', maxHeight: '260px', overflow: 'auto', fontSize: '0.78rem', color: '#cbd5e1', whiteSpace: 'pre-wrap' }}>
              {job.log.slice(-2000) || '(the log is empty)'}
            </pre>
          )}
        </div>
      )}

      <ProjectPicker value={projectPath} onChange={setProjectPath} />

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '1 1 320px' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Evals dir (optional, defaults to &lt;project&gt;/evals)</span>
          <input value={evalsDir} onChange={(e) => setEvalsDir(e.target.value)} placeholder="/absolute/path/to/evals" style={{ ...inputStyle, fontFamily: 'monospace' }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Single spec (optional)</span>
          <input
            list="spec-options"
            value={specFilter}
            onChange={(e) => onSpecFilterChange(e.target.value)}
            disabled={!projectPath}
            placeholder="All specs — type to filter"
            style={{ ...inputStyle, minWidth: '200px' }}
          />
          <datalist id="spec-options">
            {specOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </datalist>
          {/*
            The match count is always shown, not only above 8 specs: when a filter matches
            nothing the user has to be told, and below that threshold there was previously
            no feedback at all. The "no match" case is spelled out rather than left to a
            count of 0, because "0 of 24" reads like a number of results to wait for.
            A placeholder cannot carry this message — a placeholder is only visible while the
            field is empty, and this message is needed exactly when the field is NOT empty.
          */}
          <span style={{ color: specFilter.trim() && specOptions.length === 0 ? '#f59e0b' : '#64748b', fontSize: '0.75rem' }}>
            {specFilter.trim()
              ? specOptions.length === 0
                ? `No spec matches "${specFilter.trim()}" — will run All specs`
                : `${specOptions.length} of ${allSpecOptions.length} matching spec${specOptions.length === 1 ? '' : 's'}`
              : `${allSpecOptions.length} spec${allSpecOptions.length === 1 ? '' : 's'}`}
          </span>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Ref / branch (optional)</span>
          <input
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            placeholder="leave empty to use the current checkout"
            style={{ ...inputStyle, minWidth: '220px' }}
          />
          <span style={{ color: '#64748b', fontSize: '0.75rem' }}>
            Runs in a temporary worktree — your checkout stays as it is
          </span>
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

      {specName.startsWith('voice:') && (
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0 0 1rem', color: '#94a3b8', fontSize: '0.85rem' }}>
          <input type="checkbox" checked={voiceJudge} onChange={(e) => setVoiceJudge(e.target.checked)} />
          Use the model judge for the content checks (spends tokens; off = exact checks only)
        </label>
      )}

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

      {voiceJob && (
        <div style={{ backgroundColor: '#1e293b', border: '1px solid #334155', borderRadius: '0.5rem', padding: '1rem', marginBottom: '1.25rem' }}>
          <div style={{ fontWeight: 600 }}>
            Voice spec {voiceJob.spec}: {voiceJob.status === 'running' ? 'running… (a spoken eval takes a while)' : voiceJob.status === 'done' ? 'finished' : 'failed'}
          </div>
          {voiceJob.log && (
            <pre style={{ margin: '0.5rem 0 0', maxHeight: '180px', overflow: 'auto', fontSize: '0.78rem', color: '#cbd5e1', whiteSpace: 'pre-wrap' }}>{voiceJob.log.slice(-1500)}</pre>
          )}
          {voiceJob.status !== 'running' && (
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button
                onClick={() => router.push('/runs')}
                style={{ backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.9rem', cursor: 'pointer' }}
              >
                View in Runs →
              </button>
              <a href="/voice" style={{ color: '#38bdf8', alignSelf: 'center', fontSize: '0.9rem' }}>Open the Voice page</a>
            </div>
          )}
        </div>
      )}

      {error && (
        <div style={{ backgroundColor: '#1e293b', border: '1px solid #ef4444', color: '#fecaca', borderRadius: '0.5rem', padding: '1rem', marginBottom: '1rem' }}>
          {error}
        </div>
      )}
    </div>
  );
}
