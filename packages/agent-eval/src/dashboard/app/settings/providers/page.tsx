'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getCurrentProject, isConcreteProject } from '../../../lib/current-project';

/* ---------- Types (mirror of llm-providers' publicView / DoctorFinding / ProviderTestResult) ---------- */
type Tool = 'atlas' | 'agent-eval';
type Layer = 'default' | 'user' | 'project' | 'env' | 'cli';
interface Origin { layer: Layer; source?: string }
interface ProviderView {
  id: string;
  type: string;
  baseUrl?: string;
  defaultModel?: string;
  credential: { kind: string; name?: string; path?: string; harness?: string; value?: string };
  credentialLabel: string;
  origin: Origin;
  credentialOrigin: Origin;
  status: { available: boolean; detail: string; masked?: string; warnings: string[] };
}
interface RoleView { role: string; provider: string; model: string; maxTokens?: number; temperature?: number; origin: Origin; modelOrigin: Origin }
interface SettingsFile { path: string; exists: boolean; error?: string }
interface Payload {
  tool: Tool;
  roles: string[];
  settings: {
    projectRoot: string;
    files: { user: SettingsFile; project: SettingsFile; extended: SettingsFile[] };
    usage: { logFile: string; origin: Origin };
    warnings: string[];
    providers: ProviderView[];
    roles: Record<string, RoleView>;
  };
  doctor: { level: 'ok' | 'warn' | 'error'; provider?: string; role?: string; message: string }[];
  projectReadOnly?: boolean;
  /** Neither the user nor the project settings file exists — the built-in defaults are used. */
  nothingConfigured?: boolean;
}
interface TestResult { provider: string; model: string; ok: boolean; latencyMs: number; text?: string; usage?: { input: number; output: number; cost?: number }; error?: string }

/* ---------- Styles (dashboard palette) ---------- */
const card: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem 1.5rem', marginBottom: '1.5rem' };
const h2: React.CSSProperties = { margin: '0 0 0.25rem 0', fontSize: '1.15rem', color: '#f1f5f9' };
const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };
const mono: React.CSSProperties = { fontFamily: 'monospace', fontSize: '0.8rem' };
const th: React.CSSProperties = { textAlign: 'left', padding: '0.5rem 0.75rem', color: '#94a3b8', fontWeight: 500, fontSize: '0.8rem', borderBottom: '1px solid #334155' };
const td: React.CSSProperties = { padding: '0.5rem 0.75rem', borderBottom: '1px solid #334155', fontSize: '0.85rem', verticalAlign: 'top' };
const input: React.CSSProperties = { backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.35rem 0.5rem', fontSize: '0.85rem', minWidth: '14rem' };
const select: React.CSSProperties = { ...input, cursor: 'pointer', minWidth: '9rem' };
const button: React.CSSProperties = { backgroundColor: '#334155', color: '#e2e8f0', border: 'none', borderRadius: '0.375rem', padding: '0.35rem 0.75rem', fontSize: '0.8rem', cursor: 'pointer' };
const primary: React.CSSProperties = { ...button, backgroundColor: '#0369a1' };

function layerColor(layer: Layer): string {
  return { default: '#64748b', user: '#38bdf8', project: '#22c55e', env: '#f59e0b', cli: '#f472b6' }[layer];
}

function OriginChip({ origin, title }: { origin: Origin; title?: string }) {
  return (
    <span title={title ?? origin.source} style={{ display: 'inline-block', padding: '0.05rem 0.4rem', borderRadius: '9999px', fontSize: '0.7rem', fontWeight: 600, backgroundColor: layerColor(origin.layer) + '25', color: layerColor(origin.layer) }}>
      {origin.layer}
    </span>
  );
}

function StatusChip({ ok, label }: { ok: boolean; label: string }) {
  const c = ok ? '#22c55e' : '#ef4444';
  return <span style={{ display: 'inline-block', padding: '0.05rem 0.45rem', borderRadius: '9999px', fontSize: '0.72rem', fontWeight: 600, backgroundColor: c + '25', color: c }}>{label}</span>;
}

/* ---------- One tool section ---------- */
function ToolSection({ tool, project }: { tool: Tool; project: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The user file is the default target: credentials are machine-local and the project directory
  // belongs to the client — a settings file written there shows up in the client's `git status`.
  // The project scope stays available as a deliberate override (#58).
  const [scope, setScope] = useState<'project' | 'user'>('user');
  const [edits, setEdits] = useState<Record<string, { provider: string; model: string }>>({});
  const [models, setModels] = useState<Record<string, { models: string[]; source: string; error?: string }>>({});
  const [tests, setTests] = useState<Record<string, TestResult | 'running' | { error: string }>>({});
  const [provModels, setProvModels] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newProvider, setNewProvider] = useState<{ id: string; type: string; credential: string; name: string; baseUrl: string; defaultModel: string } | null>(null);

  const query = `tool=${tool}${project ? `&project=${encodeURIComponent(project)}` : ''}`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/settings/providers?${query}`);
      const json = (await res.json()) as Payload & { error?: string };
      if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
      setEdits({});
      setError(null);
      if (json.projectReadOnly) setScope('user'); // a read-only project never gets a settings file written into it
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadModels = async (providerId: string) => {
    setModels((m) => ({ ...m, [providerId]: { models: [], source: 'loading' } }));
    try {
      const res = await fetch(`/api/settings/models?${query}&provider=${encodeURIComponent(providerId)}`);
      const json = (await res.json()) as { models?: string[]; source?: string; error?: string };
      if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
      setModels((m) => ({ ...m, [providerId]: { models: json.models ?? [], source: json.source ?? 'api' } }));
    } catch (err) {
      setModels((m) => ({ ...m, [providerId]: { models: [], source: 'error', error: err instanceof Error ? err.message : String(err) } }));
    }
  };

  const runTest = async (providerId: string, model?: string) => {
    setTests((t) => ({ ...t, [providerId]: 'running' }));
    try {
      const res = await fetch('/api/settings/providers/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool, project: project || undefined, provider: providerId, model }) });
      const json = (await res.json()) as TestResult & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setTests((t) => ({ ...t, [providerId]: json }));
    } catch (err) {
      setTests((t) => ({ ...t, [providerId]: { error: err instanceof Error ? err.message : String(err) } }));
    }
  };

  const save = async (body: Record<string, unknown>, what: string) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/settings/providers?${query}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, ...body }) });
      const json = (await res.json()) as Payload & { error?: string; file?: string; changed?: string[] };
      if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
      setEdits({});
      setProvModels({});
      setNotice(`${what} saved to ${json.file ?? 'settings file'}`);
    } catch (err) {
      setNotice(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const saveRole = (role: string) => {
    const e = edits[role];
    if (!e) return;
    void save({ roles: { [role]: { provider: e.provider, model: e.model } } }, `role ${role}`);
  };

  /** A provider's own default model (what its Test button and every role without a model use). Keys are never re-sent: only env / file / harness credentials can be edited here. */
  const saveProviderModel = (p: ProviderView) => {
    const c = p.credential;
    const cred = c.kind === 'env' ? { kind: 'env', name: c.name } : c.kind === 'file' ? { kind: 'file', path: c.path } : c.kind === 'harness' ? { kind: 'harness', harness: c.harness } : null;
    if (!cred) return;
    void save({ providers: [{ id: p.id, type: p.type, credential: cred, ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}), defaultModel: provModels[p.id] ?? '' }] }, `provider ${p.id} default model`);
  };

  const saveNewProvider = () => {
    if (!newProvider) return;
    const { id, type, credential, name, baseUrl, defaultModel } = newProvider;
    const cred = credential === 'env' ? { kind: 'env', name } : credential === 'file' ? { kind: 'file', path: name } : credential === 'harness' ? { kind: 'harness', harness: name || 'opencode' } : { kind: 'inline', value: name };
    void save({ providers: [{ id, type, credential: cred, ...(baseUrl ? { baseUrl } : {}), ...(defaultModel ? { defaultModel } : {}) }] }, `provider ${id}`);
    setNewProvider(null);
  };

  const title = tool === 'atlas' ? 'Atlas' : 'Agent-eval';
  if (error) {
    return (
      <section style={{ ...card, border: '1px solid #ef4444' }}>
        <h2 style={h2}>{title}</h2>
        <div style={{ color: '#f87171' }}>{error}</div>
      </section>
    );
  }
  if (!data) {
    return (
      <section style={card}>
        <h2 style={h2}>{title}</h2>
        <div style={muted}>Loading…</div>
      </section>
    );
  }
  const s = data.settings;
  const roleRows = data.roles.map((r) => s.roles[r]).filter((r): r is RoleView => !!r);
  const errors = data.doctor.filter((d) => d.level === 'error');
  const warns = data.doctor.filter((d) => d.level === 'warn');

  return (
    <section style={card}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '1rem', flexWrap: 'wrap' }}>
        <h2 style={h2}>{title}</h2>
        <span style={muted}>roles: {data.roles.join(', ')}</span>
        <span style={{ marginLeft: 'auto', ...muted }}>
          write to{' '}
          <select style={select} value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'user')} title={scope === 'project' ? s.files.project.path : s.files.user.path}>
            <option value="project" disabled={data.projectReadOnly}>project file{data.projectReadOnly ? ' (project is read-only)' : ''}</option>
            <option value="user">user file</option>
          </select>
          {scope === 'project' && !data.projectReadOnly && (
            <span style={{ color: '#fbbf24', fontSize: '0.75rem', marginLeft: '0.5rem' }}>
              writes into the client project — it is not gitignored there
            </span>
          )}
        </span>
      </div>
      <div style={{ ...muted, ...mono, marginTop: '0.4rem', lineHeight: 1.6 }}>
        <div>user: {s.files.user.path} {s.files.user.exists ? '' : '(missing)'} {s.files.user.error && <span style={{ color: '#f87171' }}>{s.files.user.error}</span>}</div>
        <div>project: {s.files.project.path} {s.files.project.exists ? '' : '(missing)'} {s.files.project.error && <span style={{ color: '#f87171' }}>{s.files.project.error}</span>}</div>
        {s.files.extended.map((f) => <div key={f.path}>extends: {f.path} {f.exists ? '' : '(missing)'}</div>)}
      </div>

      {data.nothingConfigured && (
        <div style={{ marginTop: '0.6rem', fontSize: '0.8rem', color: '#94a3b8' }}>
          Nothing configured — the built-in defaults are used (the OpenCode harness). Create a file only to change the
          provider or the model: <span style={mono}>{tool} providers set --role {data.roles[0]} --provider anthropic --scope user</span>
        </div>
      )}

      {(errors.length > 0 || warns.length > 0) && (
        <div style={{ marginTop: '0.75rem', padding: '0.6rem 0.9rem', borderRadius: '0.375rem', backgroundColor: '#0f172a', border: `1px solid ${errors.length ? '#ef4444' : '#f59e0b'}`, fontSize: '0.8rem' }}>
          {errors.map((d, i) => <div key={`e${i}`} style={{ color: '#f87171' }}>ERROR {d.provider ? `[${d.provider}] ` : d.role ? `[role ${d.role}] ` : ''}{d.message}</div>)}
          {warns.map((d, i) => <div key={`w${i}`} style={{ color: '#fbbf24' }}>WARN {d.provider ? `[${d.provider}] ` : d.role ? `[role ${d.role}] ` : ''}{d.message}</div>)}
        </div>
      )}

      <h3 style={{ margin: '1rem 0 0.4rem', fontSize: '0.95rem', color: '#cbd5e1' }}>Providers</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>{['Provider', 'Type', 'Credential', 'Status', 'Origin', 'Default model', 'Test'].map((x) => <th key={x} style={th}>{x}</th>)}</tr>
        </thead>
        <tbody>
          {s.providers.map((p) => {
            const t = tests[p.id];
            return (
              <tr key={p.id}>
                <td style={{ ...td, color: '#38bdf8', fontWeight: 600 }}>{p.id}</td>
                <td style={td}>{p.type}</td>
                <td style={td}>
                  <div style={mono}>{p.credentialLabel}{p.status.masked ? <span style={{ color: '#fbbf24' }}> {p.status.masked}</span> : null}</div>
                  <div style={muted}>{p.status.detail}</div>
                  {p.credentialOrigin.layer !== p.origin.layer && <div style={muted}>key from {p.credentialOrigin.source}</div>}
                </td>
                <td style={td}><StatusChip ok={p.status.available} label={p.status.available ? 'available' : 'missing'} /></td>
                <td style={td}><OriginChip origin={p.origin} /></td>
                <td style={{ ...td, ...mono }}>
                  {['env', 'file', 'harness'].includes(p.credential.kind) ? (
                    <>
                      <input style={{ ...input, minWidth: '11rem' }} list={`pmodels-${tool}-${p.id}`} placeholder="harness default" value={provModels[p.id] ?? p.defaultModel ?? ''} onChange={(ev) => setProvModels({ ...provModels, [p.id]: ev.target.value })} />
                      <datalist id={`pmodels-${tool}-${p.id}`}>{(models[p.id]?.models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
                      <div style={{ marginTop: '0.3rem' }}>
                        <button style={button} onClick={() => void loadModels(p.id)} title="Fetch the provider's model list into the dropdown">{models[p.id]?.source === 'loading' ? '…' : 'models'}</button>{' '}
                        <button style={(provModels[p.id] ?? p.defaultModel ?? '') !== (p.defaultModel ?? '') ? primary : button} disabled={saving || (provModels[p.id] ?? p.defaultModel ?? '') === (p.defaultModel ?? '')} onClick={() => saveProviderModel(p)}>Save</button>
                      </div>
                      {models[p.id]?.error && <div style={{ ...muted, color: '#f87171' }}>{models[p.id]!.error}</div>}
                    </>
                  ) : (p.defaultModel ?? <span style={muted}>harness default</span>)}
                </td>
                <td style={td}>
                  <button style={button} disabled={t === 'running'} onClick={() => void runTest(p.id, provModels[p.id] || undefined)}>{t === 'running' ? '…' : 'Test'}</button>
                  {t && t !== 'running' && 'ok' in t && (
                    <div style={{ ...muted, marginTop: '0.25rem', color: t.ok ? '#22c55e' : '#f87171' }}>
                      {t.ok ? `ok ${t.latencyMs}ms · ${t.model} · in ${t.usage?.input ?? 0}/out ${t.usage?.output ?? 0}${t.usage?.cost !== undefined ? ` · $${t.usage.cost.toFixed(5)}` : ''}` : `FAIL ${t.error ?? ''}`}
                    </div>
                  )}
                  {t && t !== 'running' && 'error' in t && !('ok' in t) && <div style={{ ...muted, color: '#f87171' }}>{t.error}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ marginTop: '0.5rem' }}>
        {newProvider ? (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input style={{ ...input, minWidth: '8rem' }} placeholder="id" value={newProvider.id} onChange={(e) => setNewProvider({ ...newProvider, id: e.target.value })} />
            <select style={select} value={newProvider.type} onChange={(e) => setNewProvider({ ...newProvider, type: e.target.value })}>
              {['anthropic', 'openrouter', 'opencode-zen', 'openai-compatible', 'harness'].map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select style={select} value={newProvider.credential} onChange={(e) => setNewProvider({ ...newProvider, credential: e.target.value })}>
              <option value="env">env var</option>
              <option value="file">key file</option>
              <option value="harness">harness</option>
              <option value="inline">inline key (not recommended)</option>
            </select>
            <input style={input} placeholder={newProvider.credential === 'env' ? 'ENV_NAME' : newProvider.credential === 'file' ? '~/.keys/x.key' : newProvider.credential === 'harness' ? 'opencode | claude-code' : 'sk-…'} value={newProvider.name} onChange={(e) => setNewProvider({ ...newProvider, name: e.target.value })} type={newProvider.credential === 'inline' ? 'password' : 'text'} />
            {newProvider.type === 'openai-compatible' && <input style={input} placeholder="https://host/v1" value={newProvider.baseUrl} onChange={(e) => setNewProvider({ ...newProvider, baseUrl: e.target.value })} />}
            <input style={input} placeholder="default model (optional)" value={newProvider.defaultModel} onChange={(e) => setNewProvider({ ...newProvider, defaultModel: e.target.value })} />
            <button style={primary} disabled={saving || !newProvider.id} onClick={saveNewProvider}>Save provider</button>
            <button style={button} onClick={() => setNewProvider(null)}>Cancel</button>
          </div>
        ) : (
          <button style={button} onClick={() => setNewProvider({ id: '', type: 'openai-compatible', credential: 'env', name: '', baseUrl: '', defaultModel: '' })}>+ Add provider</button>
        )}
      </div>

      <h3 style={{ margin: '1.25rem 0 0.4rem', fontSize: '0.95rem', color: '#cbd5e1' }}>Roles</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>{['Role', 'Provider', 'Model', 'Origin', ''].map((x, i) => <th key={i} style={th}>{x}</th>)}</tr>
        </thead>
        <tbody>
          {roleRows.map((r) => {
            const e = edits[r.role] ?? { provider: r.provider, model: r.model };
            const dirty = e.provider !== r.provider || e.model !== r.model;
            const list = models[e.provider];
            return (
              <tr key={r.role}>
                <td style={{ ...td, fontWeight: 600 }}>{r.role}</td>
                <td style={td}>
                  <select style={select} value={e.provider} onChange={(ev) => setEdits({ ...edits, [r.role]: { provider: ev.target.value, model: '' } })}>
                    {s.providers.map((p) => <option key={p.id} value={p.id}>{p.id}{p.status.available ? '' : ' (no credential)'}</option>)}
                  </select>
                </td>
                <td style={td}>
                  <input style={input} list={`models-${tool}-${e.provider}`} placeholder="provider default" value={e.model} onChange={(ev) => setEdits({ ...edits, [r.role]: { provider: e.provider, model: ev.target.value } })} />
                  <datalist id={`models-${tool}-${e.provider}`}>{(list?.models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
                  <button style={{ ...button, marginLeft: '0.4rem' }} onClick={() => void loadModels(e.provider)} title="Fetch the provider's model list into the dropdown">{list?.source === 'loading' ? '…' : 'models'}</button>
                  {list?.error && <div style={{ ...muted, color: '#f87171' }}>{list.error}</div>}
                  {list && !list.error && list.source !== 'loading' && <div style={muted}>{list.models.length} models ({list.source})</div>}
                </td>
                <td style={td}>
                  <OriginChip origin={r.origin} />{' '}
                  {r.modelOrigin.source && r.modelOrigin.source !== r.origin.source && <span style={muted}>model: {r.modelOrigin.layer} ({r.modelOrigin.source})</span>}
                </td>
                <td style={td}>
                  <button style={dirty ? primary : button} disabled={!dirty || saving} onClick={() => saveRole(r.role)}>Save</button>
                  {' '}
                  <button style={button} onClick={() => void runTest(e.provider, e.model || undefined)} title="Test this provider/model">Test</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {notice && <div style={{ ...muted, marginTop: '0.5rem', color: notice.startsWith('Save failed') ? '#f87171' : '#22c55e' }}>{notice}</div>}
      {s.warnings.length > 0 && <div style={{ ...muted, marginTop: '0.5rem' }}>{s.warnings.map((w, i) => <div key={i}>warning: {w}</div>)}</div>}
      <div style={{ ...muted, ...mono, marginTop: '0.5rem' }}>usage log: {s.usage.logFile}</div>
    </section>
  );
}

export default function ProvidersSettingsPage() {
  const [project, setProject] = useState('');
  useEffect(() => {
    const p = getCurrentProject();
    setProject(isConcreteProject(p) ? p : '');
  }, []);
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>LLM providers &amp; models</h1>
      <p style={{ ...muted, marginTop: '-0.5rem', marginBottom: '1.25rem' }}>
        Where every LLM call gets its credentials and which model it uses — separately for Atlas (enrich) and Agent-eval (runner, judge, generate).
        Layers: built-in → user file → project file → env → CLI; the origin chip shows which one won. Keys are never shown unmasked.
        {project ? <> Project: <span style={mono}>{project}</span>.</> : <> No project selected (top right) — showing the repo-root settings.</>}
        {' '}<a href="/" style={{ color: '#38bdf8' }}>LLM usage tile on the overview</a>.
      </p>
      <ToolSection tool="atlas" project={project} />
      <ToolSection tool="agent-eval" project={project} />
    </div>
  );
}
