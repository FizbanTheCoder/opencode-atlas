'use client';

import React, { useCallback, useEffect, useState } from 'react';

/** Editor of voice specs (`*.voice.yaml`). Rendered only by the Voice page, which exists only while the add-on is on for the project. */

interface Meta { specs: string[]; template: string; assertionTypes: string[]; specsDir: string; writable: boolean }
interface Check { ok: boolean; error?: string; warnings: string[]; name?: string; cases?: number; saved?: boolean }

const box: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem', marginBottom: '1.25rem' };
const input: React.CSSProperties = { backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.4rem 0.6rem', fontSize: '0.85rem' };
const btn: React.CSSProperties = { backgroundColor: '#0369a1', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.45rem 0.9rem', cursor: 'pointer', fontSize: '0.85rem' };
const ghost: React.CSSProperties = { ...btn, backgroundColor: 'transparent', border: '1px solid #475569', color: '#cbd5e1' };
const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };

const HINTS: Record<string, string> = {
  transcript_contains: 'what was heard contains a word / phrase (value | any | all)',
  transcript_not_contains: 'what was heard contains none of these',
  transcript_regex: 'what was heard matches a pattern',
  language: 'the reply is in a language (is: pl | en)',
  same_language_as_input: 'the reply is in the language of the question',
  heard_wer: 'what the agent says it understood vs. what was said (max WER)',
  input_intelligible: 'the generated question is itself recognisable (max WER)',
  text_audio_wer: 'the agent text vs. what the audio really says (max WER)',
  latency_ms: 'time to the first sound (max)',
  duration_s: 'length of the reply (min / max)',
  max_words: 'brevity of the spoken reply (max)',
  silence_ratio: 'share of dead air (max, 0..1)',
  longest_pause_ms: 'longest pause inside the reply (max)',
  audible: 'there is sound at a sensible level (minRmsDb)',
  no_clipping: 'no clipped / distorted samples',
  no_machine_speech: 'JSON, URLs, identifiers are not read aloud',
  meta_includes: 'what the agent reports about its own work includes a value (path, value)',
  llm_judge: 'a model grades the MEANING against a rubric / preset (relevance | grounded | concise | polite) and facts',
};

export default function VoiceSpecEditor({ project, onChanged, onRun }: { project: string; onChanged: () => void; onRun: (spec: string) => void }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [existing, setExisting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [result, setResult] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const q = encodeURIComponent(project);

  const load = useCallback(async () => {
    const r = await fetch(`/api/voice/specs?project=${q}`);
    if (r.ok) setMeta((await r.json()) as Meta);
  }, [q]);
  useEffect(() => { void load(); }, [load]);

  const open = async (file: string) => {
    if (!file) return;
    if (dirty && !window.confirm('Discard the unsaved changes?')) return;
    const r = await fetch(`/api/voice/specs?project=${q}&name=${encodeURIComponent(file)}`);
    const j = (await r.json()) as { content?: string; error?: string };
    if (!r.ok) return void setResult({ ok: false, error: j.error ?? `HTTP ${r.status}`, warnings: [] });
    setName(file);
    setContent(j.content ?? '');
    setExisting(true);
    setDirty(false);
    setResult(null);
  };

  const startNew = () => {
    if (dirty && !window.confirm('Discard the unsaved changes?')) return;
    setName('my-agent.voice.yaml');
    setContent(meta?.template ?? '');
    setExisting(false);
    setDirty(false);
    setResult(null);
  };

  const post = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const r = await fetch('/api/voice/specs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, name, content, dryRun, overwrite: existing }) });
      const j = (await r.json()) as Check & { error?: string };
      setResult({ ok: j.ok ?? false, ...(j.error ? { error: j.error } : {}), warnings: j.warnings ?? [], ...(j.name ? { name: j.name } : {}), ...(j.cases !== undefined ? { cases: j.cases } : {}), saved: j.saved === true });
      if (j.saved) {
        setExisting(true);
        setDirty(false);
        await load();
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!existing || !window.confirm(`Delete ${name}?`)) return;
    await fetch(`/api/voice/specs?project=${q}&name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    setName('');
    setContent('');
    setExisting(false);
    setDirty(false);
    await load();
    onChanged();
  };

  return (
    <div style={box}>
      <h2 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>Voice spec editor <span style={muted}>({meta?.specsDir ?? '…'})</span></h2>
      {meta && !meta.writable && <p style={{ ...muted, color: '#fbbf24' }}>This project is read-only for the dashboard: specs can be validated here but not saved. Set the add-on&apos;s <code>specsDir</code> to a folder outside the repository to edit them.</p>}
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem' }}>
        <select style={{ ...input, minWidth: '16rem' }} value={existing ? name : ''} onChange={(e) => { void open(e.target.value); }}>
          <option value="">— {meta?.specs.length ?? 0} spec(s) —</option>
          {meta?.specs.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button style={ghost} onClick={startNew}>New from template</button>
        <input style={{ ...input, width: '17rem' }} placeholder="file name, e.g. my-agent.voice.yaml" value={name} onChange={(e) => { setName(e.target.value); setExisting(false); }} />
      </div>
      <textarea
        value={content}
        onChange={(e) => { setContent(e.target.value); setDirty(true); }}
        spellCheck={false}
        placeholder="Open a spec, or start from the template."
        style={{ ...input, width: '100%', height: '26rem', boxSizing: 'border-box', fontFamily: 'ui-monospace, monospace', fontSize: '0.8rem', lineHeight: 1.45, tabSize: 2 }}
      />
      <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <button style={ghost} disabled={busy || !content} onClick={() => { void post(true); }}>Validate</button>
        <button style={btn} disabled={busy || !content || !name || meta?.writable === false} onClick={() => { void post(false); }}>{existing ? 'Save' : 'Create'}</button>
        <button style={ghost} disabled={!existing || busy} onClick={() => onRun(name)}>Run this spec</button>
        <button style={ghost} disabled={!existing || busy || meta?.writable === false} onClick={() => { void remove(); }}>Delete</button>
        {dirty && <span style={{ ...muted, color: '#fbbf24' }}>unsaved changes</span>}
      </div>
      {result && (
        <div style={{ marginTop: '0.7rem', fontSize: '0.84rem' }}>
          {result.ok ? <div style={{ color: '#4ade80' }}>{result.saved ? 'Saved. ' : 'Valid. '}{result.cases} case(s){result.name ? `, spec “${result.name}”` : ''}.</div> : <div style={{ color: '#f87171' }}>✗ {result.error}</div>}
          {result.warnings.map((w) => <div key={w} style={{ color: '#fbbf24' }}>⚠ {w}</div>)}
        </div>
      )}
      <details style={{ marginTop: '0.8rem' }}>
        <summary style={{ cursor: 'pointer', ...muted }}>Checks you can use ({meta?.assertionTypes.length ?? 0})</summary>
        <table style={{ borderCollapse: 'collapse', marginTop: '0.4rem' }}>
          <tbody>{(meta?.assertionTypes ?? []).map((t) => (
            <tr key={t}><td style={{ padding: '0.15rem 0.8rem 0.15rem 0', fontFamily: 'ui-monospace, monospace', fontSize: '0.78rem' }}>{t}</td><td style={{ ...muted, padding: '0.15rem 0' }}>{HINTS[t] ?? ''}</td></tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}
