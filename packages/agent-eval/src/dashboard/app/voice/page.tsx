'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getCurrentProject } from '../../lib/current-project';
import VoiceSpecEditor from '../../components/VoiceSpecEditor';

/**
 * Voice add-on: evals for voice agents (a spoken question in, a spoken reply out; Polish and English). OPTIONAL — per project
 * (Settings → Add-ons). Everything shown here comes from a run: what was asked, what the agent understood, what a listener
 * would hear back (speech-to-text of the audio), measurements of the sound, and the verdict of each check, exact or by a model.
 */

interface Check { type: string; status: 'pass' | 'fail' | 'skip'; detail: string; score?: number }
interface Attempt { meta?: Record<string, unknown>; attempt: number; passed: boolean; error?: string; reply?: { path: string; transcript: string; durationMs: number; rmsDb: number; silenceRatio: number }; input?: { path: string }; checks: Check[]; heard?: string; responseLatencyMs?: number }
interface CaseRes extends Attempt { id: string; lang?: string; say?: string; tags: string[]; repeats: number; passRate: number; requiredPassRate: number; attempts?: Attempt[]; missed?: string[] }
interface Run { id: string; name: string; startedAt: string; provider: string; judge: boolean; agent: string; summary: { cases: number; passed: number; failed: number; attempts: number }; cases: CaseRes[] }
interface RunHeader { id: string; name: string; startedAt: string; provider: string; judge: boolean; agent: string; summary: Run['summary'] }
interface Job { id: string; spec: string; judge: boolean; status: 'running' | 'done' | 'error'; startedAt: string; finishedAt: string | null; exitCode: number | null; log: string }
interface Status { judge?: { provider: string; model: string; own: boolean }; speechProblem?: string; enabled: boolean; provider: string; specsDir: string; specs: string[]; localStackReady: boolean; jobs: Job[] }

const card: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem', marginBottom: '1.25rem' };
const h2: React.CSSProperties = { fontSize: '1rem', fontWeight: 600, margin: '0 0 0.75rem' };
const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };
const btn: React.CSSProperties = { backgroundColor: '#0369a1', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.45rem 0.9rem', cursor: 'pointer', fontSize: '0.85rem' };
const btnGhost: React.CSSProperties = { ...btn, backgroundColor: 'transparent', border: '1px solid #475569', color: '#cbd5e1' };
const th: React.CSSProperties = { textAlign: 'left', padding: '0.35rem 0.6rem', color: '#94a3b8', fontWeight: 500, fontSize: '0.78rem', borderBottom: '1px solid #334155' };
const td: React.CSSProperties = { padding: '0.35rem 0.6rem', fontSize: '0.82rem', borderBottom: '1px solid #243146', verticalAlign: 'top' };
const COLOR = { pass: '#4ade80', fail: '#f87171', skip: '#94a3b8' } as const;

async function api<T>(url: string, init?: RequestInit): Promise<T & { error?: string; enabled?: boolean }> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; enabled?: boolean };
  if (!res.ok && res.status !== 403) throw new Error(data.error ?? `HTTP ${res.status}`);
  return Object.assign(data, { _status: res.status });
}

const fmtMs = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

export default function VoicePage() {
  const [project, setProject] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [disabled, setDisabled] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunHeader[]>([]);
  const [open, setOpen] = useState<Run | null>(null);
  const [judge, setJudge] = useState(true);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'runs' | 'editor'>('runs');

  const q = encodeURIComponent(project);
  const hasProject = project.startsWith('/') || /^[A-Za-z]:[\\/]/.test(project);

  const refresh = useCallback(async (p: string) => {
    if (!p) return;
    try {
      const s = await api<Status>(`/api/voice/status?project=${encodeURIComponent(p)}`);
      if (s.enabled === false || s.error) {
        setStatus(null);
        setDisabled(s.error ?? 'The voice add-on is not enabled for this project.');
        setRuns([]);
        return;
      }
      setDisabled(null);
      setStatus(s);
      const r = await api<{ runs: RunHeader[] }>(`/api/voice/runs?project=${encodeURIComponent(p)}`);
      setRuns(r.runs ?? []);
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    const p = getCurrentProject();
    setProject(p);
    const concrete = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
    if (concrete) void refresh(p);
    // links from the Runs page (?run=<id>) and from the eval editor (?tab=editor)
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'editor') setTab('editor');
    const runId = params.get('run');
    if (runId && concrete) {
      fetch(`/api/voice/runs/${encodeURIComponent(runId)}?project=${encodeURIComponent(p)}`)
        .then((r) => (r.ok ? (r.json() as Promise<Run>) : null))
        .then((r) => {
          if (r) {
            setOpen(r);
            setTab('runs');
          }
        })
        .catch(() => undefined);
    }
  }, [refresh]);

  // while a run is going, look again every few seconds
  const running = status?.jobs.some((j) => j.status === 'running') ?? false;
  useEffect(() => {
    if (!running || !project) return;
    const t = setInterval(() => void refresh(project), 4000);
    return () => clearInterval(t);
  }, [running, project, refresh]);

  const enable = async (provider: string) => {
    setBusy(true);
    try {
      await api(`/api/addons`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, addon: 'voice', enabled: true, provider }) });
      window.location.reload();
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
      setBusy(false);
    }
  };

  const start = async (spec: string) => {
    setMessage(null);
    try {
      await api('/api/voice/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, spec, judge }) });
      setMessage({ kind: 'ok', text: `${spec} started — it takes a few minutes with local models; this page updates itself.` });
      await refresh(project);
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const view = async (id: string) => {
    try {
      setOpen(await api<Run>(`/api/voice/runs/${encodeURIComponent(id)}?project=${q}`));
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const remove = async (id: string) => {
    await api(`/api/voice/runs?project=${q}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (open?.id === id) setOpen(null);
    await refresh(project);
  };

  return (
    <div>
      <h1 style={{ marginTop: 0, fontSize: '1.4rem' }}>Voice <span style={{ ...muted, fontSize: '0.85rem' }}>add-on · experimental</span></h1>
      <p style={muted}>Evals for voice agents: a spoken question goes in, the spoken reply is listened to and judged — exact checks for the voice (language, speed, silence, nothing read out like data) and a model for the meaning, because the agent never words an answer the same way twice. Polish and English.</p>

      {!hasProject && <div style={{ ...card, color: '#fbbf24' }}>Pick a project in the selector at the top right.</div>}

      {hasProject && disabled && (
        <div style={card}>
          <h2 style={h2}>The voice add-on is off for this project</h2>
          <p style={muted}>{disabled}</p>
          <p style={muted}>It is optional and per project: switching it on only adds this page and the <code>agent-eval voice</code> commands for this project — nothing else changes. Local speech (Piper + Whisper) needs a one-time setup, see <code>docs/voice-addon.md</code>.</p>
          <div style={{ display: 'flex', gap: '0.6rem' }}>
            <button style={btn} disabled={busy} onClick={() => { void enable('local'); }}>Enable (local speech)</button>
            <button style={btnGhost} disabled={busy} onClick={() => { void enable('mock'); }}>Enable with fake speech (dry run)</button>
          </div>
        </div>
      )}

      {message && <div style={{ ...card, padding: '0.7rem 1rem', borderLeft: `4px solid ${message.kind === 'ok' ? '#22c55e' : '#ef4444'}` }}>{message.text}</div>}

      {status && (
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem' }}>
          <button style={tab === 'runs' ? btn : btnGhost} onClick={() => setTab('runs')}>Runs</button>
          <button style={tab === 'editor' ? btn : btnGhost} onClick={() => setTab('editor')}>Spec editor</button>
        </div>
      )}

      {status && tab === 'editor' && <VoiceSpecEditor project={project} onChanged={() => { void refresh(project); }} onRun={(spec) => { setTab('runs'); void start(spec); }} />}

      {status && tab === 'runs' && (
        <>
          <div style={card}>
            <h2 style={h2}>Specs <span style={muted}>({status.specsDir})</span></h2>
            <p style={muted}>Speech: <strong>{status.provider}</strong> · LLM judge: <strong>{status.judge ? `${status.judge.provider}${status.judge.model ? ` / ${status.judge.model}` : ''}` : '?'}</strong>{status.judge?.own ? ' (set for this project)' : ' (the judge role of agent-eval)'} · change in <a href="/settings/addons" style={{ color: '#7dd3fc' }}>Add-ons</a></p>
            {status.speechProblem && <p style={{ ...muted, color: '#f87171' }}>{status.speechProblem}</p>}
            {!status.localStackReady && <p style={{ ...muted, color: '#fbbf24' }}>The local speech environment was not found (python / voices). Run <code>agent-eval voice doctor</code>, or follow docs/voice-addon.md.</p>}
            {status.specs.length === 0 && <p style={muted}>No <code>*.voice.yaml</code> files in the specs directory yet.</p>}
            <label style={{ ...muted, display: 'block', marginBottom: '0.5rem' }}><input type="checkbox" checked={judge} onChange={(e) => setJudge(e.target.checked)} /> let a model judge the meaning of the replies (<code>llm_judge</code> — uses the <code>judge</code> role, costs tokens)</label>
            {status.specs.map((s) => (
              <div key={s} style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.4rem' }}>
                <code style={{ fontSize: '0.85rem' }}>{s}</code>
                <button style={btn} disabled={running} onClick={() => { void start(s); }}>Run</button>
                <span style={muted}>speech: {status.provider}</span>
              </div>
            ))}
            {status.jobs.slice(0, 3).map((j) => (
              <details key={j.id} open={j.status === 'running'} style={{ marginTop: '0.5rem' }}>
                <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: j.status === 'error' ? COLOR.fail : j.status === 'done' ? COLOR.pass : '#fbbf24' }}>{j.spec} — {j.status}{j.status === 'running' ? '…' : ''} <span style={muted}>{j.startedAt.slice(11, 19)}{j.judge ? ' · judge on' : ''}</span></summary>
                <pre style={{ margin: '0.3rem 0 0', padding: '0.5rem', backgroundColor: '#0f172a', borderRadius: '0.25rem', fontSize: '0.74rem', whiteSpace: 'pre-wrap', maxHeight: '10rem', overflow: 'auto' }}>{j.log || '(no output yet)'}</pre>
              </details>
            ))}
          </div>

          <div style={card}>
            <h2 style={h2}>Runs ({runs.length})</h2>
            {runs.length === 0 ? <p style={muted}>No runs yet. Press Run on a spec.</p> : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Run</th><th style={th}>Started</th><th style={th}>Result</th><th style={th}>Speech / judge</th><th style={th}></th></tr></thead>
                <tbody>{runs.map((r) => (
                  <tr key={r.id}>
                    <td style={td}>{r.name}<div style={muted}>{r.id}</div></td>
                    <td style={td}>{new Date(r.startedAt).toLocaleString()}</td>
                    <td style={{ ...td, color: r.summary.failed ? COLOR.fail : COLOR.pass }}>{r.summary.passed}/{r.summary.cases} passed</td>
                    <td style={td}>{r.provider}{r.judge ? ' + judge' : ' · no judge'}</td>
                    <td style={td}><button style={btnGhost} onClick={() => { void view(r.id); }}>Open</button>{' '}<button style={btnGhost} onClick={() => { void remove(r.id); }}>Delete</button></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </>
      )}

      {open && <RunView run={open} project={project} />}
    </div>
  );
}

function Player({ project, run, path, label }: { project: string; run: string; path?: string; label: string }) {
  if (!path) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
      <span style={{ ...muted, minWidth: '5.5rem' }}>{label}</span>
      <audio controls preload="none" style={{ height: 34, maxWidth: 320, width: '100%' }} src={`/api/voice/audio?project=${encodeURIComponent(project)}&run=${encodeURIComponent(run)}&path=${encodeURIComponent(path)}`} />
    </div>
  );
}

function RunView({ run, project }: { run: Run; project: string }) {
  return (
    <div style={card}>
      <h2 style={h2}>{run.name} — {run.summary.passed}/{run.summary.cases} passed <span style={muted}>({run.summary.attempts} attempts · speech {run.provider} · judge {run.judge ? 'on' : 'off'} · agent {run.agent})</span></h2>
      {run.cases.map((c) => {
        const a = c;
        return (
          <section key={c.id} style={{ borderLeft: `5px solid ${c.passed ? COLOR.pass : COLOR.fail}`, backgroundColor: '#0f172a', borderRadius: '0.5rem', padding: '0.9rem', margin: '0.8rem 0' }}>
            <div style={{ fontWeight: 600 }}>{c.id} <span style={muted}>{c.lang}</span> <span style={{ color: c.passed ? COLOR.pass : COLOR.fail }}>{c.passed ? 'PASS' : 'FAIL'}</span>{c.repeats > 1 && <span style={muted}> · {Math.round(c.passRate * c.repeats)}/{c.repeats} attempts passed (need {Math.round(c.requiredPassRate * 100)}%)</span>}</div>
            {a.error && <p style={{ color: COLOR.fail }}>error: {a.error}</p>}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginTop: '0.5rem' }}>
              <div>
                <div style={muted}>QUESTION</div>
                <p style={{ margin: '0.2rem 0 0.5rem' }}>{c.say ?? '(recording)'}</p>
                <Player project={project} run={run.id} path={a.input?.path} label="play question" />
                <p style={muted}>the agent understood: “{a.heard ?? '(not reported)'}”</p>
              </div>
              <div>
                <div style={muted}>REPLY (as heard)</div>
                <p style={{ margin: '0.2rem 0 0.5rem' }}>{a.reply?.transcript}</p>
                <Player project={project} run={run.id} path={a.reply?.path} label="play reply" />
                <p style={muted}>{a.responseLatencyMs !== undefined ? `first sound after ${fmtMs(a.responseLatencyMs)} · ` : ''}{a.reply ? `${(a.reply.durationMs / 1000).toFixed(1)} s · ${a.reply.rmsDb} dBFS · ${Math.round(a.reply.silenceRatio * 100)}% silence` : ''}</p>
              </div>
            </div>
            {a.meta && Object.keys(a.meta).length > 0 && <p style={muted}>agent reported: {Object.entries(a.meta).filter(([k]) => k !== 'rawOutput').map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(' · ')}</p>}
            {c.missed?.length ? <p style={{ color: COLOR.fail, fontSize: '0.82rem' }}>The evaluator did NOT catch the fault: expected failures of {c.missed.join(', ')}</p> : null}
            <ul style={{ listStyle: 'none', padding: 0, margin: '0.6rem 0 0', fontSize: '0.84rem' }}>
              {a.checks.map((k, i) => (
                <li key={i} style={{ color: COLOR[k.status], padding: '0.1rem 0' }}>{k.status === 'pass' ? '✓' : k.status === 'fail' ? '✗' : '–'} <b>{k.type}</b> <span style={{ color: '#cbd5e1' }}>{k.detail}</span></li>
              ))}
            </ul>
            {c.attempts && c.attempts.length > 1 && (
              <details style={{ marginTop: '0.5rem' }}>
                <summary style={{ cursor: 'pointer', ...muted }}>all {c.attempts.length} attempts</summary>
                {c.attempts.map((t) => (
                  <div key={t.attempt} style={{ margin: '0.5rem 0', paddingLeft: '0.6rem', borderLeft: `3px solid ${t.passed ? COLOR.pass : COLOR.fail}` }}>
                    <div style={{ fontSize: '0.82rem' }}>attempt {t.attempt}: {t.passed ? 'pass' : 'FAIL'} — “{t.reply?.transcript}”</div>
                    <Player project={project} run={run.id} path={t.reply?.path} label="play reply" />
                  </div>
                ))}
              </details>
            )}
          </section>
        );
      })}
      <p style={muted}>Transcripts come from a speech recogniser and can contain recognition errors; listen to the audio before trusting a verdict. Model verdicts are opinions of a model.</p>
    </div>
  );
}
