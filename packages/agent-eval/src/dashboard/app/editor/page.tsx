'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ProjectPicker from '../components/ProjectPicker';
import { getCurrentProject, getCurrentProjectName, isConcreteProject } from '../../lib/current-project';
import { JobMonitor, cancelEvalJob } from '../../components/JobMonitor';
import VoiceEditorLink from '../../components/VoiceEditorLink';
import type { EvalJob } from '../../lib/job-types';

const inputStyle: React.CSSProperties = {
  backgroundColor: '#0f172a',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
};

const TEMPLATE = `agent: your-agent-name
tags: [example]
test_cases:
  - id: example-case
    prompt: "Ask the agent to do something concrete."
    assert:
      - type: contains
        value: "expected substring"
`;

// Audio in evals belongs to the Voice add-on; this template talks to an agent by voice (see README: Audio in classic evals).
const AUDIO_TEMPLATE = `agent: my-voice-agent          # only a label
description: A customer speaks; the spoken answer is checked.

audio_agent:                       # where the recording goes and where the answer comes from
  type: http
  url: http://localhost:8080/chat
  requestAs: json                  # POST { "audio": "<base64 wav>", "language": "pl" }  (wav = raw audio/wav)
  replyAs: json                    # answer: { "audio": "<base64 wav>", "reply_text": "...", "heard": "...", "meta": {...} }
  replyAudioPath: audio
  replyTextPath: reply_text        # optional
  heardPath: heard                 # optional: what the agent understood
  # metaPath: meta                 # optional: enables meta_includes

test_cases:
  - id: pl-example
    audio: { say: "Dzień dobry, szukam promocji na buty sportowe.", lang: pl }
    assert:
      - { type: audio, audio_check: heard_wer, max: 0.4 }
      - { type: audio, audio_check: transcript_contains, any: ["buty", "promocj"] }
      - { type: audio, audio_check: same_language_as_input }
      - { type: audio, audio_check: latency_ms, max: 20000 }
`;

export default function EditorPage() {
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [specs, setSpecs] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [name, setName] = useState('');
  const [content, setContent] = useState(TEMPLATE);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [runMsg, setRunMsg] = useState<string | null>(null);
  const [runIds, setRunIds] = useState<string[]>([]);
  const [job, setJob] = useState<EvalJob | null>(null);
  const [voiceOn, setVoiceOn] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const cur = getCurrentProject();
    setProjectPath(isConcreteProject(cur) ? cur : null);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  const loadSpecs = useCallback(async (project: string) => {
    try {
      const res = await fetch(`/api/specs?project=${encodeURIComponent(project)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setSpecs(data.specs as string[]);
    } catch (e) {
      setStatus({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    if (projectPath) void loadSpecs(projectPath);
    else setSpecs([]);
  }, [projectPath, loadSpecs]);

  const loadSpec = async (file: string) => {
    setSelected(file);
    setErrors(null);
    setStatus(null);
    if (!file || !projectPath) return;
    try {
      const res = await fetch(`/api/specs?project=${encodeURIComponent(projectPath)}&name=${encodeURIComponent(file)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setContent(data.content as string);
      setName(file.replace(/\.eval\.ya?ml$/i, ''));
    } catch (e) {
      setStatus({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  // the Voice add-on switches audio in evals on: offer the audio template only where it is on
  useEffect(() => {
    setVoiceOn(false);
    if (!projectPath) return;
    fetch(`/api/voice/status?project=${encodeURIComponent(projectPath)}`)
      .then((r) => setVoiceOn(r.ok))
      .catch(() => setVoiceOn(false));
  }, [projectPath]);

  const newSpec = (audio = false) => {
    setSelected('');
    setName('');
    setContent(audio ? AUDIO_TEMPLATE : TEMPLATE);
    setErrors(null);
    setStatus(null);
  };

  const validate = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/specs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ validateOnly: true, content }),
      });
      const data = await res.json();
      setErrors(data.errors ?? []);
      setStatus(data.ok ? { kind: 'ok', text: 'Spec is valid.' } : { kind: 'err', text: 'Spec has errors.' });
    } catch (e) {
      setStatus({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!projectPath) {
      setStatus({ kind: 'err', text: 'Select a project location first.' });
      return;
    }
    if (!name.trim()) {
      setStatus({ kind: 'err', text: 'Enter a spec name.' });
      return;
    }
    setBusy(true);
    setStatus(null);
    setErrors(null);
    try {
      const res = await fetch('/api/specs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: projectPath, name, content }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrors(data.errors ?? null);
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setStatus({ kind: 'ok', text: `Saved ${data.name}` });
      setSelected(data.name as string);
      await loadSpecs(projectPath);
    } catch (e) {
      setStatus({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const runThisSpec = async () => {
    if (!projectPath || !selected) {
      setRunMsg('Save the spec first, then run it.');
      return;
    }
    if (pollRef.current) clearInterval(pollRef.current);
    setRunning(true);
    setRunIds([]);
    setJob(null);
    setRunMsg('Starting run…');
    try {
      const res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectPath,
          projectName: getCurrentProjectName() || undefined,
          spec: selected,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const jobId = data.jobId as string;
      pollRef.current = setInterval(() => {
        void (async () => {
          try {
            const r = await fetch(`/api/run?jobId=${encodeURIComponent(jobId)}`);
            const job = await r.json();
            if (!r.ok) throw new Error(job.error ?? `HTTP ${r.status}`);
            setJob(job as EvalJob);
            if (job.status !== 'running') {
              if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
              setRunning(false);
              setRunIds(job.runIds ?? []);
              setRunMsg(job.status === 'done' ? 'Run complete.' : `Run ${job.status} (exit ${job.exitCode}).`);
            }
          } catch (e) {
            if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
            setRunning(false);
            setRunMsg(e instanceof Error ? e.message : String(e));
          }
        })();
      }, 1500);
    } catch (e) {
      setRunning(false);
      setRunMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div suppressHydrationWarning>
      <h1 style={{ marginTop: 0 }}>Spec Editor</h1>
      <p style={{ color: '#94a3b8', marginTop: 0 }}>
        Author eval specs for a project directly in the browser. Saved files land in{' '}
        <code>&lt;project&gt;/evals/&lt;name&gt;.eval.yaml</code> and can be executed from the{' '}
        <a href="/run" style={{ color: '#38bdf8' }}>Run</a> page.
      </p>

      <VoiceEditorLink />

      <ProjectPicker value={projectPath} onChange={setProjectPath} />

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Open existing spec</span>
          <select
            value={selected}
            onChange={(e) => void loadSpec(e.target.value)}
            disabled={!projectPath}
            style={{ ...inputStyle, minWidth: '260px' }}
          >
            <option value="">— {specs.length} spec(s) —</option>
            {specs.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <button
          onClick={() => newSpec()}
          style={{ ...inputStyle, cursor: 'pointer', backgroundColor: '#334155' }}
        >
          + New spec
        </button>
        {voiceOn && (
          <button
            onClick={() => newSpec(true)}
            title="An eval where the agent is spoken to and answers by voice (audio_agent) — runs and is listed like any other eval"
            style={{ ...inputStyle, cursor: 'pointer', backgroundColor: '#334155' }}
          >
            + New audio spec
          </button>
        )}
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '1 1 260px' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>File name (saved as &lt;name&gt;.eval.yaml)</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-spec"
            style={{ ...inputStyle, fontFamily: 'monospace' }}
          />
        </label>
      </div>

      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        spellCheck={false}
        style={{
          width: '100%', minHeight: '360px', boxSizing: 'border-box',
          backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155',
          borderRadius: '0.5rem', padding: '1rem', fontFamily: 'monospace', fontSize: '0.85rem',
          lineHeight: 1.5, resize: 'vertical',
        }}
      />

      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', margin: '1rem 0' }}>
        <button
          onClick={() => void validate()}
          disabled={busy}
          style={{ backgroundColor: '#334155', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.6rem 1.1rem', cursor: busy ? 'default' : 'pointer' }}
        >
          Validate
        </button>
        <button
          onClick={() => void save()}
          disabled={busy || !projectPath || !name.trim()}
          style={{
            backgroundColor: busy || !projectPath || !name.trim() ? '#334155' : '#16a34a',
            color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.6rem 1.25rem',
            fontWeight: 600, cursor: busy || !projectPath || !name.trim() ? 'default' : 'pointer',
          }}
        >
          {busy ? 'Working…' : 'Save spec'}
        </button>
        <button
          onClick={() => void runThisSpec()}
          disabled={running || !projectPath || !selected}
          title={!selected ? 'Save the spec first, then run it' : 'Run this spec via the OpenCode runner'}
          style={{
            backgroundColor: running || !projectPath || !selected ? '#334155' : '#2563eb',
            color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.6rem 1.25rem',
            fontWeight: 600, cursor: running || !projectPath || !selected ? 'default' : 'pointer',
          }}
        >
          {running ? 'Running…' : 'Run this spec'}
        </button>
      </div>

      {job && (
        <div style={{ marginBottom: '1rem' }}>
          <JobMonitor
            job={job}
            cancelling={cancelling}
            showLog
            onCancel={(id) => {
              void (async () => {
                setCancelling(true);
                try {
                  const updated = await cancelEvalJob(id);
                  setJob(updated);
                  setRunMsg(`Run ${updated.status}`);
                } catch (e) {
                  setRunMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setCancelling(false);
                }
              })();
            }}
          />
        </div>
      )}

      {runMsg && (
        <div style={{ backgroundColor: '#1e293b', border: '1px solid #334155', color: '#cbd5e1', borderRadius: '0.5rem', padding: '0.75rem 1rem', marginBottom: '0.75rem', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          <span>{runMsg}</span>
          {runIds.length > 0 && (
            <a href="/runs" style={{ color: '#38bdf8', marginLeft: 'auto' }}>
              View {runIds.length} new run{runIds.length === 1 ? '' : 's'} →
            </a>
          )}
        </div>
      )}

      {status && (
        <div style={{
          backgroundColor: '#1e293b',
          border: `1px solid ${status.kind === 'ok' ? '#22c55e' : '#ef4444'}`,
          color: status.kind === 'ok' ? '#bbf7d0' : '#fecaca',
          borderRadius: '0.5rem', padding: '0.75rem 1rem', marginBottom: '0.75rem',
        }}>
          {status.text}
        </div>
      )}

      {errors && errors.length > 0 && (
        <ul style={{ color: '#fca5a5', backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '0.75rem 1.5rem', margin: 0 }}>
          {errors.map((e, i) => (
            <li key={i} style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>{e}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
