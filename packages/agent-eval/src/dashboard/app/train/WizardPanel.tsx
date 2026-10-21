'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { COLOR, btn, btnGhost, card, h2, input, muted } from './ui';

interface Signal { kind: string; detail?: string }
interface Candidate { id: string; sessionId: string; title: string; agent?: string; model?: string; prompt: string; finalReply: string; tools: string[]; skills: string[]; subagents: string[]; signals: Signal[]; warnings: string[]; priority: number; drafted: boolean }
interface Assertion { type: string; rubric?: string; [k: string]: unknown }
interface Draft { id: string; candidate: Candidate; prompt: string; assertions: Assertion[]; status: 'proposed' | 'accepted' | 'rejected'; note: string; proposalNote: string; confidence: string }
interface WillSend { provider: string; model: string; chars: number; prompt: string }

const STATUS_COLOR = { proposed: COLOR.warn, accepted: COLOR.good, rejected: '#94a3b8' } as const;
const chip: React.CSSProperties = { display: 'inline-block', border: '1px solid #475569', borderRadius: '0.75rem', padding: '0 0.5rem', fontSize: '0.72rem', color: '#cbd5e1', marginRight: '0.3rem' };
const area: React.CSSProperties = { ...input, width: '100%', boxSizing: 'border-box', fontFamily: 'inherit' };
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

async function call<T>(url: string, init?: RequestInit): Promise<T & { error?: string }> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok && !data.error) return { ...data, error: `HTTP ${res.status}` };
  return data;
}

/** One draft: the request as it will be sent, the checks (edit them), and the decision. Nothing is accepted without a person pressing Accept. */
function DraftEditor({ project, dataset, draft, onChange }: { project: string; dataset: string; draft: Draft; onChange: (d: Draft) => void }) {
  const [prompt, setPrompt] = useState(draft.prompt);
  const [asserts, setAsserts] = useState<Assertion[]>(draft.assertions);
  const [note, setNote] = useState(draft.note);
  const [knowingly, setKnowingly] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const c = draft.candidate;

  const save = async (status?: Draft['status']) => {
    setError('');
    setBusy(true);
    try {
      const r = await call<{ draft: Draft }>('/api/train/wizard/drafts', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, dataset, id: draft.id, prompt, assertions: asserts, note, ...(status ? { status } : {}), allowSurfaceOnly: knowingly }) });
      if (r.error) setError(r.error);
      else onChange(r.draft);
    } finally {
      setBusy(false);
    }
  };
  const setAt = (i: number, a: Assertion) => setAsserts(asserts.map((x, k) => (k === i ? a : x)));

  return (
    <div style={{ marginTop: '0.6rem', borderTop: '1px solid #334155', paddingTop: '0.6rem' }}>
      <div>
        <span style={{ color: STATUS_COLOR[draft.status], fontWeight: 600 }}>{draft.status}</span>
        {draft.confidence && <span style={muted}> · the model's confidence in this test: {draft.confidence}</span>}
      </div>
      {draft.proposalNote && <p style={{ color: COLOR.warn, fontSize: '0.82rem', margin: '0.3rem 0' }}>⚠ model's note: {draft.proposalNote}</p>}
      <label style={muted}>The request sent to the agent (shorten or fix it if needed)</label>
      <textarea style={{ ...area, minHeight: '4.5rem' }} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <div style={{ ...muted, marginTop: '0.5rem' }}>Checks: a task passes only if all of them pass</div>
      {asserts.length === 0 && <p style={{ color: COLOR.bad, fontSize: '0.82rem' }}>No check yet. Add one below, or reject this task.</p>}
      {asserts.map((a, i) => (
        <div key={i} style={{ margin: '0.4rem 0', padding: '0.5rem', backgroundColor: '#0f172a', borderRadius: '0.375rem' }}>
          <strong style={{ fontSize: '0.82rem' }}>{a.type}</strong>{' '}
          <button style={{ ...btnGhost, padding: '0 0.4rem' }} onClick={() => setAsserts(asserts.filter((_, k) => k !== i))} aria-label="remove check">remove</button>
          {a.type === 'llm-judge' ? (
            <textarea style={{ ...area, minHeight: '7rem', marginTop: '0.3rem' }} value={a.rubric ?? ''} onChange={(e) => setAt(i, { ...a, rubric: e.target.value })} />
          ) : (
            <textarea style={{ ...area, minHeight: '2.5rem', marginTop: '0.3rem', fontFamily: 'monospace' }} defaultValue={JSON.stringify(a)} onBlur={(e) => { try { setAt(i, JSON.parse(e.target.value) as Assertion); setError(''); } catch { setError('that check is not valid JSON'); } }} />
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0.4rem 0' }}>
        <button style={btnGhost} onClick={() => setAsserts([...asserts, { type: 'llm-judge', rubric: '' }])}>+ rubric check</button>
        {c.skills.length > 0 && <button style={btnGhost} onClick={() => setAsserts([...asserts, { type: 'invocation', expect_skills: c.skills }])}>+ it must load {c.skills.join(', ')}</button>}
        {c.subagents.length > 0 && <button style={btnGhost} onClick={() => setAsserts([...asserts, { type: 'invocation', expect_subagents: c.subagents }])}>+ it must delegate to {c.subagents.join(', ')}</button>}
      </div>
      <label style={muted}>Your note (kept with the task)</label>
      <input style={{ ...input, width: '100%', boxSizing: 'border-box' }} value={note} onChange={(e) => setNote(e.target.value)} />
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginTop: '0.6rem', flexWrap: 'wrap' }}>
        <button style={{ ...btn, backgroundColor: '#15803d' }} disabled={busy} onClick={() => { void save('accepted'); }}>Accept</button>
        <button style={btnGhost} disabled={busy} onClick={() => { void save('rejected'); }}>Reject</button>
        <button style={btnGhost} disabled={busy} onClick={() => { void save(); }}>Save changes</button>
        <label style={muted}><input type="checkbox" checked={knowingly} onChange={(e) => setKnowingly(e.target.checked)} /> accept even if checked only by text patterns</label>
      </div>
      {error && <p style={{ color: COLOR.bad, fontSize: '0.84rem', whiteSpace: 'pre-wrap' }}>{error}</p>}
    </div>
  );
}

/** Wizard tab: tasks from recorded sessions. A model proposes the checks, a person reads, edits and accepts; only accepted tasks become a dataset. */
export default function WizardPanel({ project, datasetsDir }: { project: string; datasetsDir: string }) {
  const q = encodeURIComponent(project);
  const [dataset, setDataset] = useState('from-sessions');
  const [target, setTarget] = useState('agent:');
  const [sessions, setSessions] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [willSend, setWillSend] = useState<Record<string, WillSend>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [published, setPublished] = useState('');
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    setError('');
    const r = await call<{ sessions: number; total: number; candidates: Candidate[]; drafts: Draft[] }>(`/api/train/wizard/candidates?project=${q}&dataset=${encodeURIComponent(dataset)}`);
    if (r.error) { setError(r.error); return; }
    setSessions(r.sessions);
    setTotal(r.total);
    setCands(r.candidates);
    setDrafts(Object.fromEntries(r.drafts.map((d) => [d.id, d])));
  }, [q, dataset]);
  useEffect(() => { void load(); }, [load]);

  const propose = async (c: Candidate, confirm: boolean) => {
    setBusyId(c.id);
    setMsg((m) => ({ ...m, [c.id]: '' }));
    try {
      const r = await call<{ confirm?: boolean; willSend?: WillSend; draft?: Draft }>('/api/train/wizard/propose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, dataset, candidateId: c.id, confirm }) });
      if (r.error) setMsg((m) => ({ ...m, [c.id]: r.error! }));
      else if (r.willSend) setWillSend((w) => ({ ...w, [c.id]: r.willSend! }));
      else if (r.draft) {
        setDrafts((d) => ({ ...d, [c.id]: r.draft! }));
        setWillSend((w) => { const n = { ...w }; delete n[c.id]; return n; });
      }
    } finally {
      setBusyId('');
    }
  };

  const accepted = Object.values(drafts).filter((d) => d.status === 'accepted').length;
  const proposed = Object.values(drafts).filter((d) => d.status === 'proposed').length;

  const publish = async () => {
    setError('');
    setPublished('');
    const [kind, name] = target.split(':');
    const r = await call<{ file: string; cases: number }>('/api/train/wizard/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, dataset, kind, name }) });
    if (r.error) setError(r.error);
    else setPublished(`Wrote ${r.cases} task(s) to ${r.file}`);
  };

  return (
    <div>
      <div style={card}>
        <h2 style={h2}>Tasks from recorded sessions</h2>
        <p style={muted}>A session is a real request without a known right answer, so nothing is trusted by default: a model <strong>proposes</strong> the checks, you read and edit them, and only the tasks you <strong>accept</strong> are published. Sessions come from the <a href="/sessions" style={{ color: '#7dd3fc' }}>Sessions</a> page (import them there first). A session does not record the state of the repository that day, so a task is replayed on the project as it is now: read each request with that in mind.</p>
        <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', alignItems: 'end' }}>
          <label style={muted}>Dataset name<br /><input style={{ ...input, width: '14rem' }} value={dataset} onChange={(e) => setDataset(e.target.value)} /></label>
          <label style={muted}>For<br /><input style={{ ...input, width: '16rem' }} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="agent:name or skill:name" /></label>
          <button style={btnGhost} onClick={() => { void load(); }}>Reload</button>
        </div>
        <p style={muted}>{sessions === null ? 'Loading…' : `${sessions} stored session(s) → ${total} possible task(s)${total > cands.length ? ` (the ${cands.length} most worth a look are shown)` : ''}. Drafts: ${proposed} to review, ${accepted} accepted.`}</p>
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          <button style={btn} disabled={accepted === 0 || !/^(agent|skill):\S+$/.test(target)} onClick={() => { void publish(); }}>Publish {accepted} accepted task(s)</button>
          <span style={muted}>to {datasetsDir}/{dataset}/from-sessions.eval.yaml</span>
        </div>
        {published && <p style={{ color: COLOR.good, fontSize: '0.84rem' }}>{published}. Train on it from the Start tab.</p>}
        {error && <p style={{ color: COLOR.bad, fontSize: '0.84rem', whiteSpace: 'pre-wrap' }}>{error}</p>}
      </div>

      {sessions === 0 && <div style={card}>No sessions are stored for this project yet. Import one on the <a href="/sessions" style={{ color: '#7dd3fc' }}>Sessions</a> page.</div>}

      {cands.map((c) => {
        const d = drafts[c.id];
        const w = willSend[c.id];
        return (
          <div key={c.id} style={{ ...card, opacity: d?.status === 'rejected' ? 0.6 : 1 }}>
            <div>
              <strong>{c.title || c.sessionId}</strong> <span style={muted}>· {c.agent ?? 'agent ?'} · {c.model ?? 'model ?'} · {c.sessionId}</span>
            </div>
            <div style={{ margin: '0.3rem 0' }}>
              {c.signals.map((s, i) => <span key={i} style={{ ...chip, borderColor: s.kind === 'user-corrected' ? COLOR.warn : '#475569' }} title={s.detail}>{s.kind}{s.detail && s.kind !== 'user-corrected' ? `: ${s.detail}` : ''}</span>)}
              {c.tools.length > 0 && <span style={muted}>tools: {c.tools.join(', ')}</span>}
            </div>
            {c.signals.find((s) => s.kind === 'user-corrected') && <p style={{ color: COLOR.warn, fontSize: '0.82rem', margin: '0.2rem 0' }}>The user corrected the result: “{clip(c.signals.find((s) => s.kind === 'user-corrected')!.detail ?? '', 160)}”. The agent's reply may have been wrong, do not take it as the right answer.</p>}
            {c.warnings.map((x, i) => <p key={i} style={{ color: COLOR.warn, fontSize: '0.82rem', margin: '0.2rem 0' }}>⚠ {x}</p>)}
            <pre style={{ backgroundColor: '#0f172a', padding: '0.6rem', borderRadius: '0.375rem', fontSize: '0.8rem', whiteSpace: 'pre-wrap', margin: '0.4rem 0', maxHeight: open[c.id] ? undefined : '8rem', overflow: 'hidden' }}>{c.prompt}</pre>
            <button style={btnGhost} onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })}>{open[c.id] ? 'Show less' : 'Show the whole request and the agent’s reply'}</button>
            {open[c.id] && <pre style={{ backgroundColor: '#0f172a', padding: '0.6rem', borderRadius: '0.375rem', fontSize: '0.78rem', whiteSpace: 'pre-wrap', color: '#94a3b8' }}>{c.finalReply || '(no reply)'}</pre>}

            {!d && !w && <div style={{ marginTop: '0.5rem' }}><button style={btn} disabled={busyId === c.id} onClick={() => { void propose(c, false); }}>Propose checks…</button></div>}
            {!d && w && (
              <div style={{ marginTop: '0.5rem', borderLeft: `4px solid ${COLOR.warn}`, paddingLeft: '0.8rem' }}>
                <p style={{ margin: '0 0 0.4rem' }}>This sends the text below ({w.chars} characters of your session) to <strong>{w.provider}/{w.model}</strong> (the <code>generate</code> role). Nothing is sent until you confirm.</p>
                <pre style={{ backgroundColor: '#0f172a', padding: '0.6rem', borderRadius: '0.375rem', fontSize: '0.74rem', whiteSpace: 'pre-wrap', maxHeight: '14rem', overflow: 'auto' }}>{w.prompt}</pre>
                <button style={btn} disabled={busyId === c.id} onClick={() => { void propose(c, true); }}>{busyId === c.id ? 'Asking the model…' : 'Send and propose'}</button>{' '}
                <button style={btnGhost} onClick={() => setWillSend((x) => { const n = { ...x }; delete n[c.id]; return n; })}>Cancel</button>
              </div>
            )}
            {msg[c.id] && <p style={{ color: COLOR.bad, fontSize: '0.84rem' }}>{msg[c.id]}</p>}
            {d && <DraftEditor key={d.id + d.status} project={project} dataset={dataset} draft={d} onChange={(nd) => setDrafts((x) => ({ ...x, [nd.id]: nd }))} />}
          </div>
        );
      })}
    </div>
  );
}
