'use client';

import React, { useCallback, useEffect, useState } from 'react';

/** Settings → Add-ons: switch optional features on or off per project. Everything is off until you turn it on here. */

interface Row { name: string; path: string; exists: boolean; train?: { enabled: boolean; datasetsDir?: string } | null; voice: { enabled: boolean; provider?: string; specsDir?: string; judge?: { provider?: string; model?: string } } | null }
interface Prov { id: string; type: string; status: { state?: string; ok?: boolean } | string; defaultModel?: string }

const card: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem', marginBottom: '1.25rem' };
const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };
const btn: React.CSSProperties = { backgroundColor: '#0369a1', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.8rem', cursor: 'pointer', fontSize: '0.82rem' };
const input: React.CSSProperties = { backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.35rem 0.5rem', fontSize: '0.82rem' };
const th: React.CSSProperties = { textAlign: 'left', padding: '0.35rem 0.6rem', color: '#94a3b8', fontWeight: 500, fontSize: '0.78rem', borderBottom: '1px solid #334155' };
const td: React.CSSProperties = { padding: '0.4rem 0.6rem', fontSize: '0.84rem', borderBottom: '1px solid #243146', verticalAlign: 'middle' };

export default function AddonsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [provider, setProvider] = useState<Record<string, string>>({});
  const [judgeProv, setJudgeProv] = useState<Record<string, string>>({});
  const [judgeModel, setJudgeModel] = useState<Record<string, string>>({});
  const [providers, setProviders] = useState<Prov[]>([]);
  const [judgeRole, setJudgeRole] = useState('');

  const load = useCallback(async () => {
    try {
      const r = (await (await fetch('/api/addons')).json()) as { projects: Row[] };
      setRows(r.projects);
      const first = r.projects[0]?.path;
      if (first) {
        const sp = await fetch(`/api/settings/providers?tool=agent-eval&project=${encodeURIComponent(first)}`);
        if (sp.ok) {
          const j = (await sp.json()) as { settings: { providers: Prov[]; roles: Record<string, { provider: string; model?: string }> } };
          setProviders(j.settings.providers);
          const role = j.settings.roles['judge'];
          setJudgeRole(role ? `${role.provider}${role.model ? `/${role.model}` : ''}` : '');
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (row: Row, enabled: boolean) => {
    setError('');
    const res = await fetch('/api/addons', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: row.path, addon: 'voice', enabled, provider: provider[row.path] ?? row.voice?.provider ?? 'local', judge: (judgeProv[row.path] ?? row.voice?.judge?.provider ?? '') || (judgeModel[row.path] ?? row.voice?.judge?.model ?? '') ? { ...((judgeProv[row.path] ?? row.voice?.judge?.provider) ? { provider: judgeProv[row.path] ?? row.voice?.judge?.provider } : {}), ...((judgeModel[row.path] ?? row.voice?.judge?.model) ? { model: judgeModel[row.path] ?? row.voice?.judge?.model } : {}) } : null }) });
    const j = (await res.json()) as { error?: string };
    if (!res.ok) setError(j.error ?? `HTTP ${res.status}`);
    await load();
  };

  const toggleTrain = async (row: Row, enabled: boolean) => {
    setError('');
    const res = await fetch('/api/addons', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: row.path, addon: 'train', enabled }) });
    const j = (await res.json()) as { error?: string };
    if (!res.ok) setError(j.error ?? `HTTP ${res.status}`);
    await load();
  };

  return (
    <div>
      <h1 style={{ marginTop: 0, fontSize: '1.4rem' }}>Add-ons</h1>
      <p style={muted}>Optional features, switched on per project. Off by default; turning one on adds its page and commands for that project only and changes nothing else. <a href="/settings/providers" style={{ color: '#7dd3fc' }}>LLM providers →</a></p>
      {error && <div style={{ ...card, borderLeft: '4px solid #ef4444' }}>{error}</div>}
      <div style={card}>
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.4rem' }}>Voice <span style={muted}>experimental</span></h2>
        <p style={muted}>Evals for voice agents: spoken questions in, spoken replies out, Polish and English. Two separate things are configured here: <strong>speech</strong> (turning text into voice and voice into text — needs a speech model; text LLMs such as Claude or DeepSeek cannot do it) and the <strong>LLM source of the judge</strong> (a text model that grades the meaning of the replies: any provider from <a href="/settings/providers" style={{ color: '#7dd3fc' }}>LLM providers</a>, e.g. the Claude Code harness). Local speech (Piper + Whisper) needs a one-time setup — <code>docs/voice-addon.md</code>. “Fake speech” is for dry runs without models.</p>
        {rows.length === 0 ? <p style={muted}>No projects yet — add one from the Map, Editor or Sessions page.</p> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Project</th><th style={th}>Speech (voice in / out)</th><th style={th}>LLM source of the judge</th><th style={th}>Voice add-on</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.path}>
                <td style={td}>{r.name}<div style={muted}>{r.path}{r.exists ? '' : ' — folder not found'}</div></td>
                <td style={td}>
                  <select style={input} value={provider[r.path] ?? r.voice?.provider ?? 'local'} onChange={(e) => setProvider({ ...provider, [r.path]: e.target.value })}>
                    <option value="local">local (Piper + Whisper)</option>
                    <option value="mock">fake speech (dry run)</option>
                    <option value="openai">OpenAI (sends audio, costs money)</option>
                  </select>
                </td>
                <td style={td}>
                  <select style={input} value={judgeProv[r.path] ?? r.voice?.judge?.provider ?? ''} onChange={(e) => setJudgeProv({ ...judgeProv, [r.path]: e.target.value })}>
                    <option value="">default: judge role{judgeRole ? ` (${judgeRole})` : ''}</option>
                    {providers.map((p) => <option key={p.id} value={p.id}>{p.id} — {p.type}</option>)}
                  </select>{' '}
                  <input style={{ ...input, width: '10rem' }} placeholder="model (optional)" value={judgeModel[r.path] ?? r.voice?.judge?.model ?? ''} onChange={(e) => setJudgeModel({ ...judgeModel, [r.path]: e.target.value })} />
                </td>
                <td style={td}>
                  {r.voice?.enabled ? <><span style={{ color: '#4ade80' }}>on</span>{' '}<button style={{ ...btn, backgroundColor: 'transparent', border: '1px solid #475569' }} onClick={() => { void toggle(r, false); }}>Turn off</button>{' '}<button style={btn} onClick={() => { void toggle(r, true); }}>Save speech</button>{' '}<a href="/voice" style={{ color: '#7dd3fc' }}>open</a></> : <button style={btn} onClick={() => { void toggle(r, true); }}>Turn on</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <div style={card}>
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.4rem' }}>Train <span style={muted}>experimental</span></h2>
        <p style={muted}>Tunes a skill or an agent definition for one model, SkillOpt-style: the agent runs your eval cases, an optimizer model proposes small edits to the text, and an edit is kept only if it scores better on cases it was not shown. It spends tokens (a run starts only after you confirm the estimate) and never writes into the project: the result is a separate file you adopt yourself. Which models are used (target, optimizer, judge) is set on the Train page.</p>
        {rows.length === 0 ? <p style={muted}>No projects yet — add one from the Map, Editor or Sessions page.</p> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Project</th><th style={th}>Train add-on</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.path}>
                <td style={td}>{r.name}<div style={muted}>{r.path}{r.exists ? '' : ' — folder not found'}</div></td>
                <td style={td}>
                  {r.train?.enabled ? <><span style={{ color: '#4ade80' }}>on</span>{' '}<button style={{ ...btn, backgroundColor: 'transparent', border: '1px solid #475569' }} onClick={() => { void toggleTrain(r, false); }}>Turn off</button>{' '}<a href="/train" style={{ color: '#7dd3fc' }}>open</a></> : <button style={btn} onClick={() => { void toggleTrain(r, true); }}>Turn on</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
