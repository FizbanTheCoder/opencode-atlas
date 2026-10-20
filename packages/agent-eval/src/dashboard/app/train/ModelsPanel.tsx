'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { RoleView, Status, btn, btnGhost, card, h2, input, muted, td, th } from './ui';

interface Draft { provider: string; model: string }
interface ModelsState { models: string[]; source?: string; warning?: string; error?: string; loading?: boolean }

const ROLE_INFO: Record<'runner' | 'optimize' | 'judge', { title: string; text: string }> = {
  runner: { title: 'Target model', text: 'The model the skill or agent is tuned for. Every test run uses it (the `runner` role).' },
  optimize: { title: 'Optimizer', text: 'Reads the failures and proposes the edits. Pick a stronger model than the target (the `optimize` role).' },
  judge: { title: 'Judge', text: 'Grades the replies against each case’s rubric. Pick a different model than the target, or its grading is too kind (the `judge` role).' },
};

const origin = (o: RoleView['origin']): string => (!o ? '' : typeof o === 'string' ? o : `${o.layer ?? ''}${o.source ? `: ${o.source}` : ''}`);

/**
 * Models tab: which model is trained for (`runner`), which writes the edits (`optimize`), which judges the replies (`judge`).
 * The lists of models are read from the providers themselves; the choice is saved as agent-eval role bindings, so
 * `agent-eval train` on the command line uses the same models.
 */
export default function ModelsPanel({ project, status, reload }: { project: string; status: Status; reload: () => Promise<void> }) {
  const q = encodeURIComponent(project);
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  const [models, setModels] = useState<Record<string, ModelsState>>({});
  const [scope, setScope] = useState<'user' | 'project'>('user');
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const d: Record<string, Draft> = {};
    for (const role of status.trainerRoles) d[role] = { provider: status.settings.roles[role]?.provider ?? '', model: status.settings.roles[role]?.model ?? '' };
    setDraft(d);
  }, [status]);

  const loadModels = async (providerId: string) => {
    if (!providerId) return;
    setModels((m) => ({ ...m, [providerId]: { models: m[providerId]?.models ?? [], loading: true } }));
    try {
      const res = await fetch(`/api/settings/models?tool=agent-eval&provider=${encodeURIComponent(providerId)}&project=${q}`);
      const data = (await res.json()) as { models?: string[]; source?: string; warning?: string; error?: string };
      setModels((m) => ({ ...m, [providerId]: res.ok ? { models: data.models ?? [], ...(data.source ? { source: data.source } : {}), ...(data.warning ? { warning: data.warning } : {}) } : { models: [], error: data.error ?? `HTTP ${res.status}` } }));
    } catch (e) {
      setModels((m) => ({ ...m, [providerId]: { models: [], error: e instanceof Error ? e.message : String(e) } }));
    }
  };

  // read the models of every provider a role points at, once the settings are known
  const providersInUse = useMemo(() => [...new Set(Object.values(draft).map((d) => d.provider).filter(Boolean))], [draft]);
  useEffect(() => {
    for (const id of providersInUse) if (!models[id]) void loadModels(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providersInUse.join('|'), project]);

  const dirty = status.trainerRoles.some((r) => (draft[r]?.provider ?? '') !== (status.settings.roles[r]?.provider ?? '') || (draft[r]?.model ?? '') !== (status.settings.roles[r]?.model ?? ''));

  const save = async () => {
    setMessage(null);
    const roles: Record<string, { provider: string; model: string }> = {};
    for (const r of status.trainerRoles) if (draft[r]?.provider) roles[r] = { provider: draft[r].provider, model: draft[r].model };
    const res = await fetch(`/api/settings/providers?tool=agent-eval&project=${q}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope, roles }) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; file?: string };
    if (!res.ok) setMessage({ kind: 'err', text: data.error ?? `HTTP ${res.status}` });
    else {
      setMessage({ kind: 'ok', text: `Saved${data.file ? ` to ${data.file}` : ''}.` });
      await reload();
    }
  };

  const full = (role: string): string => `${draft[role]?.provider ?? ''}${draft[role]?.model ? `/${draft[role]!.model}` : ''}`;
  const same = (a: string, b: string): boolean => !!draft[a]?.model && draft[a]?.provider === draft[b]?.provider && draft[a]?.model === draft[b]?.model;

  return (
    <div style={card}>
      <h2 style={h2}>Models</h2>
      <p style={muted}>Choose from what each provider offers (read live from the provider) or type an id. Saved as agent-eval role settings, so the command line uses the same models.</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>Role</th><th style={th}>Provider</th><th style={th}>Model</th><th style={th}>Now</th></tr></thead>
        <tbody>
          {status.trainerRoles.map((role) => {
            const d = draft[role] ?? { provider: '', model: '' };
            const m = models[d.provider];
            const listId = `models-${role}`;
            return (
              <tr key={role}>
                <td style={td}><strong>{ROLE_INFO[role].title}</strong><div style={muted}>{ROLE_INFO[role].text}</div></td>
                <td style={td}>
                  <select style={input} value={d.provider} onChange={(e) => setDraft({ ...draft, [role]: { provider: e.target.value, model: '' } })}>
                    {status.settings.providers.map((p) => <option key={p.id} value={p.id}>{p.id} — {p.type}</option>)}
                  </select>
                </td>
                <td style={td}>
                  <input style={{ ...input, width: '18rem' }} list={listId} placeholder={m?.loading ? 'loading models…' : 'model id (empty = provider default)'} value={d.model} onChange={(e) => setDraft({ ...draft, [role]: { ...d, model: e.target.value } })} />
                  <datalist id={listId}>{(m?.models ?? []).map((id) => <option key={id} value={id} />)}</datalist>{' '}
                  <button style={btnGhost} onClick={() => { void loadModels(d.provider); }} disabled={!d.provider || m?.loading}>{m?.loading ? 'Loading…' : 'Reload'}</button>
                  <div style={muted}>{m?.error ? <span style={{ color: '#f87171' }}>cannot list models: {m.error}</span> : m ? `${m.models.length} model(s) from ${m.source ?? 'provider'}${m.warning ? ` — ${m.warning}` : ''}` : ''}</div>
                </td>
                <td style={td}><span style={muted}>{status.settings.roles[role] ? `${status.settings.roles[role]!.provider}/${status.settings.roles[role]!.model || '(provider default)'}` : '—'}<br />{origin(status.settings.roles[role]?.origin)}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {same('runner', 'judge') && <p style={{ color: '#fbbf24', fontSize: '0.82rem' }}>The judge ({full('judge')}) is the model being trained: it tends to grade its own replies too kindly. Pick another judge.</p>}
      {same('runner', 'optimize') && <p style={{ color: '#fbbf24', fontSize: '0.82rem' }}>The optimizer is the model being trained. A stronger model writes better edits.</p>}
      <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
        <label style={muted}>Save to{' '}
          <select style={input} value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
            <option value="user">my user settings</option>
            <option value="project" disabled={status.projectReadOnly}>this project{status.projectReadOnly ? ' (read-only)' : ''}</option>
          </select>
        </label>
        <button style={btn} onClick={() => { void save(); }} disabled={!dirty}>Save models</button>
        {message && <span style={{ color: message.kind === 'ok' ? '#4ade80' : '#f87171', fontSize: '0.82rem' }}>{message.text}</span>}
      </div>
    </div>
  );
}
