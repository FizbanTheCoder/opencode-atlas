'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCurrentProject, setCurrentProject } from '../../lib/current-project';
import ProjectPicker from '../components/ProjectPicker';
import type { AnalysisResult, SessionReport, TimelineEvent } from '../../../../dist/sessions/analyze.js';
import type { Finding } from '../../../../dist/sessions/findings.js';
import type { CompareResult } from '../../../../dist/sessions/compare.js';

/**
 * Sessions (S24): add 1-10 recorded OpenCode sessions, see what happened at which stage and in which agent, find
 * problems (rule-based hypotheses with evidence), and turn them into eval drafts. Everything that comes from a session
 * is rendered as plain text (React escapes it) — a recorded session is untrusted input.
 */

interface Header {
  id: string;
  title: string;
  label?: string;
  tags?: string[];
  redactions?: number;
  importedAt?: number;
  agent?: string;
  root: boolean;
  turns: number;
  toolCalls: number;
  tokens: number;
  tokensEstimated: boolean;
  childIds: string[];
  parentId?: string;
  unreadable?: boolean;
}
interface TriageEntry { key: string; rule: string; agent?: string; tool?: string; status: 'dismissed' | 'accepted'; note?: string; at: string }
interface TreeNodeT { id: string; label: string; agent?: string; turns: number; tokens: number; tokensEstimated: boolean; children: TreeNodeT[] }
interface SetResult { imported: Array<{ id: string; title: string; file: string; replaced: boolean }>; failed: Array<{ file: string; error: string }>; tag?: string; link: { linked: Array<{ child: string; parent: string; how: string }>; ambiguous: Array<{ child: string; candidates: string[] }>; unmatched: string[] }; tree: TreeNodeT[]; loose: string[] }
interface FixText { text: string; problems: number; omitted: number; tokens: number }
interface FixOpts { format: 'prompt' | 'issue'; lang: 'en' | 'pl'; minSeverity: 'error' | 'warning' | 'info'; findingIds?: string[] }
interface ReviewPreviewT { items: Array<{ id: string; label: string; chars: number; text: string }>; totalChars: number; estTokens: number }
interface ReviewResultT { id: string; target: string; mode: 'verify' | 'opinion'; verdict: string; reason: string; clarity?: number; problems?: string[] }
interface ReviewResp { sent: boolean; preview: ReviewPreviewT; results?: ReviewResultT[]; errors?: Array<{ id: string; error: string }>; tokens?: { input: number; output: number }; provider: string; model: string }
interface Draft { fileName: string; agent: string; yaml: string; covers: string[]; notCovered: Array<{ rule: string }>; cases: number; written: boolean; skipped?: string }

// root flows analysed together; subagent sessions (any depth) never count
const MAX_SELECTED = 50;
const card: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem', marginBottom: '1.25rem' };
const h2: React.CSSProperties = { fontSize: '1rem', fontWeight: 600, margin: '0 0 0.75rem', color: '#e2e8f0' };
const input: React.CSSProperties = { backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.4rem 0.6rem', fontSize: '0.85rem' };
const btn: React.CSSProperties = { backgroundColor: '#0369a1', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.45rem 0.9rem', cursor: 'pointer', fontSize: '0.85rem' };
const btnGhost: React.CSSProperties = { ...btn, backgroundColor: 'transparent', border: '1px solid #475569', color: '#cbd5e1' };
const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };
const th: React.CSSProperties = { textAlign: 'left', padding: '0.35rem 0.6rem', color: '#94a3b8', fontWeight: 500, fontSize: '0.78rem', borderBottom: '1px solid #334155' };
const td: React.CSSProperties = { padding: '0.35rem 0.6rem', fontSize: '0.82rem', borderBottom: '1px solid #243146', verticalAlign: 'top' };
const pre: React.CSSProperties = { margin: '0.35rem 0 0', padding: '0.5rem', backgroundColor: '#0f172a', borderRadius: '0.25rem', fontSize: '0.75rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '14rem', overflow: 'auto', color: '#cbd5e1' };

const SEV_COLOR: Record<string, string> = { error: '#ef4444', warning: '#f59e0b', info: '#38bdf8' };
const fmtDate = (t?: number): string => (t ? new Date(t).toLocaleString() : '?');
const fmtMs = (ms: number): string => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
const fmtTok = (n: number): string => (n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : String(n));
const sumTok = (t: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }): number => t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;

function Badge({ sev }: { sev: string }) {
  return <span style={{ backgroundColor: SEV_COLOR[sev] ?? '#64748b', color: '#0f172a', borderRadius: '0.25rem', padding: '0 0.4rem', fontSize: '0.72rem', fontWeight: 700, marginRight: '0.4rem' }}>{sev}</span>;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export default function SessionsPage() {
  const [project, setProject] = useState('');
  const [headers, setHeaders] = useState<Header[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [paste, setPaste] = useState('');
  const [ocId, setOcId] = useState('');
  const [newName, setNewName] = useState('');
  const [newParent, setNewParent] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [warning, setWarning] = useState('');
  const [drafts, setDrafts] = useState<{ drafts: Draft[]; directory?: string } | null>(null);
  const [openSession, setOpenSession] = useState('');
  const [triage, setTriage] = useState<TriageEntry[]>([]);
  const [tagFilter, setTagFilter] = useState('');
  /** Folded / unfolded override per session id (a group of subagent sessions); remembered in this browser. */
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('atlas.sessions.open');
      if (raw) setOpenMap(JSON.parse(raw) as Record<string, boolean>);
    } catch { /* storage unavailable: folding just is not remembered */ }
  }, []);
  const setOpen = (next: Record<string, boolean>) => {
    setOpenMap(next);
    try { window.localStorage.setItem('atlas.sessions.open', JSON.stringify(next)); } catch { /* ignore */ }
  };
  const [fix, setFix] = useState<FixText | null>(null);
  const [setName, setSetName] = useState('');
  const [setResult, setSetResult] = useState<SetResult | null>(null);
  const [review, setReview] = useState<ReviewResp | null>(null);
  const [comparison, setComparison] = useState<CompareResult | null>(null);
  const [similar, setSimilar] = useState<Array<{ ids: string[]; title: string }> | null>(null);
  const [compareTags, setCompareTags] = useState<string[]>([]);

  const hasProject = project.startsWith('/') || /^[A-Za-z]:[\\/]/.test(project);
  const q = encodeURIComponent(project);

  const refresh = useCallback(async (p: string) => {
    if (!p) return;
    try {
      const r = await api<{ sessions: Header[] }>(`/api/sessions?project=${encodeURIComponent(p)}`);
      setHeaders(r.sessions);
      setSelected((cur) => cur.filter((id) => r.sessions.some((s) => s.id === id && s.root)));
      const t = await api<{ entries: TriageEntry[] }>(`/api/sessions/triage?project=${encodeURIComponent(p)}`);
      setTriage(t.entries);
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    const p = getCurrentProject();
    setProject(p);
    if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) void refresh(p);
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy('');
    }
  };

  const importTexts = (texts: Array<{ name: string; text: string }>) =>
    run('import', async () => {
      const done: string[] = [];
      const errors: string[] = [];
      for (const t of texts) {
        try {
          const r = await api<{ imported: Array<{ id: string; replaced: boolean }> }>('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, text: t.text, ...(newName.trim() && texts.length === 1 ? { name: newName.trim() } : {}), ...(newParent ? { parentId: newParent } : {}) }) });
          done.push(...r.imported.map((i) => i.id));
        } catch (e) {
          errors.push(`${t.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      await refresh(project);
      setNewName('');
      if (!newParent) setSelected((cur) => [...new Set([...cur, ...done])].slice(0, MAX_SELECTED));
      setMessage({ kind: errors.length ? 'err' : 'ok', text: `${done.length} session(s) imported${errors.length ? `; ${errors.join('; ')}` : ''}` });
    });

  /** A set of files (a main session and its subagent sessions, any order): imported together, the tree is rebuilt on its own. */
  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const wanted = [...files].filter((f) => /\.(jsonl?|md|markdown|txt)$/i.test(f.name));
    if (wanted.length === 0) return void setMessage({ kind: 'err', text: 'No .json / .jsonl / .md files in the selection.' });
    if (wanted.length === 1 && !newParent && !setName.trim()) return void (await importTexts([{ name: wanted[0]!.name, text: await wanted[0]!.text() }]));
    await run('import', async () => {
      const payload = await Promise.all(wanted.map(async (f) => ({ name: f.webkitRelativePath || f.name, text: await f.text() })));
      const r = await api<SetResult>('/api/sessions/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, files: payload, ...(setName.trim() ? { setName: setName.trim() } : {}) }) });
      setSetResult(r);
      await refresh(project);
      const roots = r.tree.map((t) => t.id);
      setSelected((cur) => [...new Set([...cur, ...roots])].slice(0, MAX_SELECTED));
      setMessage({ kind: r.failed.length ? 'err' : 'ok', text: `${r.imported.length} session(s) imported as ${r.tree.length} tree(s)${r.link.linked.length ? `, ${r.link.linked.length} linked automatically` : ''}${r.failed.length ? `; ${r.failed.length} file(s) failed` : ''}${r.loose.length ? `; ${r.loose.length} subagent session(s) could not be placed` : ''}` });
    });
  };

  const importById = () =>
    run('import', async () => {
      const r = await api<{ imported: Array<{ id: string }>; failed?: Array<{ id: string; error: string }> }>('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, openCodeId: ocId }) });
      await refresh(project);
      setOcId('');
      setMessage({ kind: r.failed?.length ? 'err' : 'ok', text: `${r.imported.length} session(s) imported via opencode export${r.failed?.length ? `; not imported: ${r.failed.map((f) => `${f.id} (${f.error})`).join(', ')}` : ''}` });
    });

  const patch = (body: { id: string; name?: string; parentId?: string | null; tags?: string[] }) =>
    run('update', async () => {
      await api('/api/sessions', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ...body }) });
      setAnalysis(null);
      await refresh(project);
    });

  const editTags = (h: Header) => {
    const text = window.prompt('Tags, separated by spaces (e.g. before-fix v2). Empty clears them:', (h.tags ?? []).join(' '));
    if (text !== null) void patch({ id: h.id, tags: text.split(/[\s,]+/).filter(Boolean) });
  };

  const decide = (f: Finding, status: 'dismissed' | 'accepted', scopeToAgent: boolean) =>
    run('triage', async () => {
      const note = window.prompt(status === 'dismissed' ? 'Why is this a false alarm? (optional)' : 'Note (optional):') ?? '';
      await api('/api/sessions/triage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, rule: f.rule, ...(scopeToAgent && f.agent ? { agent: f.agent } : {}), status, ...(note ? { note } : {}) }) });
      await refresh(project);
      await analyzeNow();
    });

  const clearDecision = (key: string) =>
    run('triage', async () => {
      await api(`/api/sessions/triage?project=${q}&key=${encodeURIComponent(key)}`, { method: 'DELETE' });
      await refresh(project);
      if (analysis) await analyzeNow();
    });

  const rename = (h: Header) => {
    const name = window.prompt('Name of this session / run (empty clears it):', h.label ?? '');
    if (name !== null) void patch({ id: h.id, name });
  };

  const remove = (id: string) =>
    run('delete', async () => {
      await api(`/api/sessions?project=${q}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      setAnalysis(null);
      await refresh(project);
    });

  const analyzeNow = async () => {
      const r = await api<{ analysis: AnalysisResult; warning?: string }>('/api/sessions/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ids: selected }) });
      setAnalysis(r.analysis);
      setComparison(null);
      setFix(null);
      setReview(null);
      setWarning(r.warning ?? '');
      setDrafts(null);
      setOpenSession((cur) => (r.analysis.sessions.some((s) => s.id === cur) ? cur : (r.analysis.sessions.find((s) => s.role === 'root')?.id ?? '')));
  };
  const analyze = () => run('analyze', analyzeNow);

  const compare = (body: { ids?: string[]; tags?: string[] }) =>
    run('compare', async () => {
      const r = await api<{ comparison: CompareResult; warning?: string }>('/api/sessions/compare', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ...body }) });
      setComparison(r.comparison);
      setAnalysis(null);
    });

  const suggest = () =>
    run('similar', async () => {
      const r = await api<{ groups: Array<{ ids: string[]; title: string }> }>(`/api/sessions/compare?project=${q}`);
      setSimilar(r.groups);
    });

  const autolink = () =>
    run('autolink', async () => {
      const r = await api<{ linked: Array<{ child: string; parent: string }>; ambiguous: Array<{ child: string }>; unmatched: string[] }>('/api/sessions/autolink', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project }) });
      await refresh(project);
      setAnalysis(null);
      setMessage({ kind: r.ambiguous.length || r.unmatched.length ? 'err' : 'ok', text: `${r.linked.length} subagent session(s) linked to the delegation that started them${r.ambiguous.length ? `; ${r.ambiguous.length} ambiguous (link by hand with “Make subagent of…”)` : ''}${r.unmatched.length ? `; ${r.unmatched.length} without a matching delegation` : ''}` });
    });

  const fetchMissing = (rootIds?: string[]) =>
    run('fetch-missing', async () => {
      const r = await api<{ fetched: Array<{ id: string }>; failed: Array<{ id: string; error: string }>; remaining: Array<{ id: string }> }>('/api/sessions/fetch-missing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ...(rootIds ? { rootIds } : {}) }) });
      await refresh(project);
      setAnalysis(null);
      setMessage({ kind: r.failed.length || r.remaining.length ? 'err' : 'ok', text: `${r.fetched.length} subagent session(s) fetched via opencode export${r.failed.length ? `; not fetched: ${r.failed.map((f) => `${f.id} (${f.error})`).join('; ')}` : ''}${r.remaining.length && !r.failed.length ? `; ${r.remaining.length} still missing (limit per run reached - click again)` : ''}` });
    });

  const exportZip = () => {
    window.location.href = `/api/sessions/export?project=${q}&ids=${encodeURIComponent(selected.join(','))}`;
  };

  const makeFix = (o: FixOpts) =>
    run('fix', async () => {
      const r = await api<FixText>('/api/sessions/fixprompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ids: selected, ...o }) });
      setFix(r);
      setTimeout(() => document.getElementById('fix-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    });

  const doReview = (mode: 'verify' | 'opinion', confirm: boolean, findingIds?: string[]) =>
    run('review', async () => {
      const r = await api<ReviewResp>('/api/sessions/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ids: selected, mode, confirm, ...(findingIds ? { findingIds } : {}) }) });
      setReview(r);
    });

  const genEvals = (write: boolean) =>
    run('evals', async () => {
      const r = await api<{ drafts: Draft[]; directory?: string }>('/api/sessions/evals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, ids: selected, write }) });
      setDrafts(r);
      if (write) setMessage({ kind: 'ok', text: `${r.drafts.filter((d) => d.written).length} draft(s) written to ${r.directory ?? 'drafts/'}` });
    });

  const toggle = (id: string) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= MAX_SELECTED ? cur : [...cur, id]));
  const allRoots = headers.filter((h) => h.root);
  const allTags = [...new Set(allRoots.flatMap((h) => h.tags ?? []))].sort();
  const roots = tagFilter ? allRoots.filter((h) => h.tags?.includes(tagFilter)) : allRoots;
  const childrenOf = (h: Header) => h.childIds.map((id) => headers.find((x) => x.id === id)).filter((x): x is Header => !!x);
  /** All stored descendants of a session with their depth (1 = direct subagent), parents before children. */
  const descendantsOf = (h: Header): Array<{ h: Header; depth: number }> => {
    const out: Array<{ h: Header; depth: number }> = [];
    const seen = new Set([h.id]);
    const walk = (x: Header, depth: number): void => {
      for (const c of childrenOf(x)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push({ h: c, depth });
        walk(c, depth + 1);
      }
    };
    walk(h, 1);
    return out;
  };
  /** Referenced subagent sessions of a main session (at any level) that are not stored. */
  const missingOf = (h: Header): string[] => [...new Set([h, ...descendantsOf(h).map((d) => d.h)].flatMap((x) => x.childIds).filter((id) => !headers.some((y) => y.id === id)))];
  const missingAll = [...new Set(allRoots.flatMap(missingOf))];
  /** Main sessions start folded when there are many of them, subagent groups start unfolded. */
  const isOpen = (id: string, isRoot: boolean): boolean => openMap[id] ?? (isRoot ? allRoots.length <= 3 : true);
  const toggleOpen = (id: string, isRoot: boolean) => setOpen({ ...openMap, [id]: !isOpen(id, isRoot) });
  const foldAll = (open: boolean) => setOpen(Object.fromEntries(headers.filter((h) => h.childIds.length > 0).map((h) => [h.id, open])));
  /** Descendants that are visible: nothing below a folded session. */
  const visibleDescendants = (h: Header): Array<{ h: Header; depth: number }> => {
    const out: Array<{ h: Header; depth: number }> = [];
    const seen = new Set([h.id]);
    const walk = (x: Header, depth: number, isRoot: boolean): void => {
      if (!isOpen(x.id, isRoot)) return;
      for (const c of childrenOf(x)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push({ h: c, depth });
        walk(c, depth + 1, false);
      }
    };
    walk(h, 1, true);
    return out;
  };
  const foldButton = (x: Header, isRoot: boolean, count: number) =>
    x.childIds.length > 0 ? (
      <button style={{ ...btnGhost, padding: '0 0.4rem', fontSize: '0.72rem', marginRight: '0.4rem' }} onClick={() => toggleOpen(x.id, isRoot)} title={isOpen(x.id, isRoot) ? 'Fold this group' : 'Unfold this group'}>
        {isOpen(x.id, isRoot) ? '▼' : '▶'}{isOpen(x.id, isRoot) ? '' : ` ${count}`}
      </button>
    ) : null;
  const maybeOrphans = allRoots.filter((h) => /\(@?[^()\s]+\s+subagent\)\s*$/i.test(h.title)).length;

  return (
    <div>
      <h1 style={{ marginTop: 0, fontSize: '1.4rem' }}>Sessions</h1>
      <p style={muted}>Add recorded OpenCode sessions (up to {MAX_SELECTED} analysed together) to find errors, wasted tokens, loops and unclear replies, see where in the structure they happened, and turn them into evals. Findings are hypotheses with evidence, not verdicts.</p>

      {!hasProject && (
        <div style={card}>
          <p style={{ color: '#fbbf24', marginTop: 0 }}>Sessions are kept per project. Add the folder that contains your <code>.opencode/</code> (or pick a saved project) to start.</p>
          <ProjectPicker value={null} onChange={(p) => { if (p) { setCurrentProject(p); setProject(p); void refresh(p); } }} />
        </div>
      )}

      {hasProject && (
        <>
          <div style={card}>
            <h2 style={h2}>Add sessions</h2>
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.75rem' }}>
              <input style={{ ...input, width: '16rem' }} placeholder="Name (optional, one file at a time)" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <label style={muted}>This is a subagent session of:{' '}
                <select style={input} value={newParent} onChange={(e) => setNewParent(e.target.value)}>
                  <option value="">none, a separate session</option>
                  {roots.map((h) => <option key={h.id} value={h.id}>{h.label || h.title || h.id}</option>)}
                </select>
              </label>
            </div>
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <label style={btnGhost}>
                Add a set of files (.json / .jsonl / .md — OpenCode, Claude Code, Pi)
                <input type="file" multiple accept=".json,.jsonl,.md,.markdown,.txt" style={{ display: 'none' }} onChange={(e) => { void onFiles(e.target.files); e.target.value = ''; }} />
              </label>
              <label style={btnGhost}>
                Add a folder
                <input type="file" multiple style={{ display: 'none' }} {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { void onFiles(e.target.files); e.target.value = ''; }} />
              </label>
              <input style={{ ...input, width: '12rem' }} placeholder="Set name (optional)" value={setName} onChange={(e) => setSetName(e.target.value)} />
              <span style={muted}>or by OpenCode session id (runs the local <code>opencode export</code>, subagent sessions included):</span>
              <input style={{ ...input, width: '16rem' }} placeholder="ses_…" value={ocId} onChange={(e) => setOcId(e.target.value)} />
              <button style={btn} disabled={!ocId.trim() || !!busy} onClick={importById}>Import by id</button>
            </div>
            <details style={{ marginTop: '0.75rem' }}>
              <summary style={{ ...muted, cursor: 'pointer' }}>Paste an export</summary>
              <textarea style={{ ...input, width: '100%', height: '8rem', marginTop: '0.5rem', boxSizing: 'border-box' }} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="opencode export JSON or the markdown from the TUI" />
              <button style={{ ...btn, marginTop: '0.4rem' }} disabled={!paste.trim() || !!busy} onClick={() => { void importTexts([{ name: 'pasted text', text: paste }]).then(() => setPaste('')); }}>Import pasted text</button>
            </details>
            <p style={muted}>Pick several files (or a whole folder) at once: the main session and its subagent sessions, in any order. The tree agent → subagents → their subagents is rebuilt automatically from the links in the exports, <code>parentID</code>, and the delegation time; a set name tags them all so you can compare sets later.</p>
            <p style={{ ...muted, marginBottom: 0 }}>Secrets (API keys, tokens) are masked on import. Markdown exports carry no token counts or tool timings, so those numbers are estimated and marked with “~”. Nothing is written into the project.</p>
          </div>

          {setResult && (
            <div style={card}>
              <h2 style={h2}>Imported set{setResult.tag ? ` (${setResult.tag})` : ''}: {setResult.imported.length} session(s) → {setResult.tree.length} tree(s)</h2>
              <TreeView nodes={setResult.tree} />
              {setResult.link.linked.length > 0 && <p style={muted}>Linked automatically: {setResult.link.linked.map((l) => `${l.child.slice(0, 14)}… → ${l.parent.slice(0, 14)}… (${l.how})`).join('; ')}</p>}
              {setResult.link.ambiguous.map((a) => <p key={a.child} style={{ ...muted, color: '#fbbf24' }}>Ambiguous: {a.child} could belong to {a.candidates.join(', ')} — use “Make subagent of…”.</p>)}
              {setResult.loose.length > 0 && <p style={{ ...muted, color: '#fbbf24' }}>Not placed (looks like a subagent session, no matching delegation found): {setResult.loose.join(', ')}. The parent session may be missing from the set.</p>}
              {setResult.failed.map((f) => <p key={f.file} style={{ ...muted, color: '#f87171' }}>{f.file}: {f.error}</p>)}
            </div>
          )}

          {message && <div style={{ ...card, padding: '0.7rem 1rem', borderLeft: `4px solid ${message.kind === 'ok' ? '#22c55e' : '#ef4444'}` }}>{message.text}</div>}

          <div style={card}>
            <h2 style={h2}>Stored sessions ({roots.length}{tagFilter ? ` of ${allRoots.length}` : ''}) — selected {selected.length}/{MAX_SELECTED}</h2>
            {roots.length === 0 ? <p style={muted}>None yet. Add a file above.</p> : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}></th><th style={th}>Session</th><th style={th}>Added</th><th style={th}>Agent</th><th style={th}>Turns</th><th style={th}>Tool calls</th><th style={th}>Tokens</th><th style={th}>Subagent sessions</th><th style={th}></th></tr></thead>
                <tbody>
                  {roots.map((h) => (
                    <React.Fragment key={h.id}>
                      <tr>
                        <td style={td}><input type="checkbox" checked={selected.includes(h.id)} disabled={h.unreadable || (!selected.includes(h.id) && selected.length >= MAX_SELECTED)} onChange={() => toggle(h.id)} /></td>
                        <td style={td}><div>{foldButton(h, true, descendantsOf(h).length)}{h.label ? <strong>{h.label}</strong> : h.title || h.id}</div><div style={muted}>{h.label ? `${h.title} · ` : ''}{h.id}{h.unreadable ? ' — UNREADABLE' : ''}</div>{(h.tags?.length ?? 0) > 0 && <div>{h.tags!.map((t) => <span key={t} style={{ ...muted, border: '1px solid #475569', borderRadius: '0.75rem', padding: '0 0.45rem', marginRight: '0.3rem' }}>{t}</span>)}</div>}{!!h.redactions && <div style={{ ...muted, color: '#fbbf24' }}>{h.redactions} secret-looking string(s) were masked on import</div>}</td>
                        <td style={td}>{fmtDate(h.importedAt)}</td>
                        <td style={td}>{h.agent ?? '?'}</td>
                        <td style={td}>{h.turns}</td>
                        <td style={td}>{h.toolCalls}</td>
                        <td style={td}>{h.tokensEstimated ? '~' : ''}{fmtTok(h.tokens)}</td>
                        <td style={td}>{descendantsOf(h).length} stored{missingOf(h).length > 0 && <> , <span style={{ color: '#fbbf24' }}>{missingOf(h).length} not imported</span> <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} disabled={!!busy} onClick={() => { void fetchMissing([h.id]); }}>fetch</button></>}</td>
                        <td style={td}>
                          <button style={btnGhost} disabled={!!busy} onClick={() => rename(h)}>Name</button>{' '}
                          <button style={btnGhost} disabled={!!busy} onClick={() => editTags(h)}>Tags</button>{' '}
                          <select style={input} value="" disabled={!!busy} onChange={(e) => { if (e.target.value) void patch({ id: h.id, parentId: e.target.value }); }}>
                            <option value="">Make subagent of…</option>
                            {roots.filter((x) => x.id !== h.id).map((x) => <option key={x.id} value={x.id}>{x.label || x.title || x.id}</option>)}
                          </select>{' '}
                          <button style={btnGhost} disabled={!!busy} onClick={() => { void remove(h.id); }}>Remove</button>
                        </td>
                      </tr>
                      {visibleDescendants(h).map(({ h: c, depth }) => (
                        <tr key={c.id}><td style={td}></td><td style={{ ...td, paddingLeft: `${0.6 + depth * 1.2}rem` }}>└ {foldButton(c, false, descendantsOf(c).length)}{c.label ? <strong>{c.label}</strong> : c.title || c.id}<div style={muted}>{c.id}</div></td><td style={td}>{fmtDate(c.importedAt)}</td><td style={td}>{c.agent ?? '?'}</td><td style={td}>{c.turns}</td><td style={td}>{c.toolCalls}</td><td style={td}>{c.tokensEstimated ? '~' : ''}{fmtTok(c.tokens)}</td><td style={td}></td><td style={td}><button style={btnGhost} disabled={!!busy} onClick={() => rename(c)}>Name</button>{' '}<button style={btnGhost} disabled={!!busy} onClick={() => { void patch({ id: c.id, parentId: null }); }}>Detach</button>{' '}<button style={btnGhost} disabled={!!busy} onClick={() => { void remove(c.id); }}>Remove</button></td></tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            )}
            {allTags.length > 1 && (
              <div style={{ margin: '0.5rem 0' }}>
                <span style={muted}>Compare tag groups (e.g. before / after): </span>
                {allTags.map((t) => <label key={t} style={{ ...muted, marginRight: '0.6rem' }}><input type="checkbox" checked={compareTags.includes(t)} onChange={() => setCompareTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]))} /> {t}</label>)}
                <button style={btnGhost} disabled={compareTags.length < 2 || !!busy} onClick={() => { void compare({ tags: compareTags }); }}>Compare tags</button>
              </div>
            )}
            {similar && (
              <div style={{ margin: '0.5rem 0' }}>
                <div style={muted}>{similar.length === 0 ? 'No similar sessions found.' : 'These look like the same task (first request, path, stages):'}</div>
                {similar.map((g) => (
                  <div key={g.ids.join(',')} style={{ fontSize: '0.82rem', margin: '0.25rem 0' }}>
                    {g.ids.length} sessions — <span style={muted}>{g.title}</span>{' '}
                    <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} onClick={() => { setTagFilter(''); setSelected(g.ids.slice(0, MAX_SELECTED)); }}>select{g.ids.length > MAX_SELECTED ? ` first ${MAX_SELECTED}` : ''}</button>
                  </div>
                ))}
              </div>
            )}
            {allTags.length > 0 && (
              <div style={{ margin: '0.5rem 0' }}>
                <span style={muted}>Filter by tag: </span>
                <button style={tagFilter === '' ? btn : btnGhost} onClick={() => setTagFilter('')}>all</button>{' '}
                {allTags.map((t) => <button key={t} style={tagFilter === t ? btn : btnGhost} onClick={() => setTagFilter(t)}>{t}</button>)}
              </div>
            )}
            <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
              <button style={btnGhost} disabled={selected.length < 2 || !!busy} onClick={() => { void compare({ ids: selected }); }}>{busy === 'compare' ? 'Comparing…' : `Compare ${selected.length >= 2 ? selected.length : ''} selected`}</button>
              <button style={btnGhost} disabled={allRoots.length < 2 || !!busy} onClick={() => { void suggest(); }}>Find similar sessions</button>
              <button style={btnGhost} disabled={roots.length === 0} onClick={() => foldAll(false)}>Fold all</button>
              <button style={btnGhost} disabled={roots.length === 0} onClick={() => foldAll(true)}>Unfold all</button>
              {missingAll.length > 0 && <button style={btnGhost} disabled={!!busy} onClick={() => { void fetchMissing(); }}>{busy === 'fetch-missing' ? 'Fetching…' : `Fetch ${missingAll.length} missing subagent session(s)`}</button>}
              <button style={btnGhost} disabled={selected.length === 0 || !!busy} onClick={exportZip} title="Markdown files, one per session, with the agent → subagent tree and the analysis">Export {selected.length || ''} as ZIP (md)</button>
              {maybeOrphans > 0 && <button style={btnGhost} disabled={!!busy} onClick={() => { void autolink(); }}>Link {maybeOrphans} loose subagent session(s)</button>}
              <button style={btn} disabled={selected.length === 0 || !!busy} onClick={analyze}>{busy === 'analyze' ? 'Analysing…' : `Analyse ${selected.length || ''} session(s)`}</button>
              <button style={btnGhost} disabled={roots.length === 0} onClick={() => setSelected(roots.filter((h) => !h.unreadable).slice(0, MAX_SELECTED).map((h) => h.id))}>Select newest {MAX_SELECTED}{tagFilter ? ` tagged ${tagFilter}` : ''}</button>
              {roots.length > MAX_SELECTED && <span style={muted}>You can store more; analyse up to {MAX_SELECTED} main sessions at a time. Subagent sessions, at any depth, are analysed together with the session that started them and never count towards the {MAX_SELECTED}.</span>}
            </div>
          </div>
        </>
      )}

      {hasProject && triage.length > 0 && (
        <div style={card}>
          <h2 style={h2}>Triage decisions ({triage.length})</h2>
          <p style={muted}>Dismissed kinds of finding are hidden and left out of eval drafts; accepted ones stay and are marked as known.</p>
          {triage.map((e) => (
            <div key={e.key} style={{ fontSize: '0.82rem', marginBottom: '0.3rem' }}>
              <Badge sev={e.status === 'dismissed' ? 'info' : 'warning'} />{e.status}: {e.rule}{e.agent ? ` · agent ${e.agent}` : ''}{e.tool ? ` · ${e.tool}` : ''}{e.note ? ` — ${e.note}` : ''}{' '}
              <button style={{ ...btnGhost, padding: '0 0.4rem', fontSize: '0.72rem' }} disabled={!!busy} onClick={() => { void clearDecision(e.key); }}>undo</button>
            </div>
          ))}
        </div>
      )}

      {comparison && <CompareView c={comparison} />}

      {analysis && <AnalysisView analysis={analysis} warning={warning} openSession={openSession} setOpenSession={setOpenSession} onEvals={genEvals} drafts={drafts} busy={busy} onDecide={decide} fix={fix} onFix={makeFix} review={review} onReview={doReview} onFetchMissing={() => { void fetchMissing(selected); }} />}
    </div>
  );
}

function AnalysisView({ analysis, warning, openSession, setOpenSession, onEvals, drafts, busy, onDecide, fix, onFix, review, onReview, onFetchMissing }: {
  analysis: AnalysisResult;
  onFetchMissing: () => void;
  warning: string;
  openSession: string;
  setOpenSession: (id: string) => void;
  onEvals: (write: boolean) => void;
  drafts: { drafts: Draft[]; directory?: string } | null;
  busy: string;
  onDecide: (f: Finding, status: 'dismissed' | 'accepted', scopeToAgent: boolean) => void;
  fix: FixText | null;
  onFix: (o: FixOpts) => void;
  review: ReviewResp | null;
  onReview: (mode: 'verify' | 'opinion', confirm: boolean, findingIds?: string[]) => void;
}) {
  const a = analysis;
  const est = a.aggregate.totals.tokensEstimated ? '~' : '';
  const byId = useMemo(() => new Map(a.findings.map((f) => [f.id, f])), [a.findings]);
  const [filter, setFilter] = useState<'all' | 'error' | 'warning' | 'info'>('all');
  const shown = a.findings.filter((f) => filter === 'all' || f.severity === filter);
  const report = a.sessions.find((s) => s.id === openSession);
  const [fixFormat, setFixFormat] = useState<'prompt' | 'issue'>('prompt');
  const [fixLang, setFixLang] = useState<'en' | 'pl'>('en');
  const [fixSev, setFixSev] = useState<'error' | 'warning' | 'info'>('warning');
  const [copied, setCopied] = useState(false);
  const [reviewMode, setReviewMode] = useState<'verify' | 'opinion'>('verify');
  const verdicts = new Map((review?.results ?? []).filter((x) => x.mode === 'verify').map((x) => [x.target, x]));

  return (
    <>
      <div style={card}>
        <h2 style={h2}>Summary</h2>
        <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>
          <Stat label="sessions" value={`${a.rootCount} (+${a.sessions.length - a.rootCount} subagent)`} />
          <Stat label="findings" value={String(a.findings.length)} />
          <Stat label="tokens" value={`${est}${fmtTok(sumTok(a.aggregate.totals.tokens))}`} sub={`fresh ${fmtTok(a.aggregate.totals.tokens.input + a.aggregate.totals.tokens.output + a.aggregate.totals.tokens.reasoning)}, cache read ${fmtTok(a.aggregate.totals.tokens.cacheRead)}`} />
          <Stat label="agents worked" value={fmtMs(a.aggregate.totals.agentMs)} sub={`of ${fmtMs(a.aggregate.totals.durationMs)} wall-clock`} />
        </div>
        {a.aggregate.totals.tokensEstimated && <p style={muted}>~ = estimated from text length (markdown exports carry no token counts).</p>}
        {!a.graphAvailable && <p style={{ ...muted, color: '#fbbf24' }}>No project graph, so structure links and structure rules are off.{warning ? ` ${warning}` : ''}</p>}
        {a.aggregate.coverage.childrenReferenced > a.aggregate.coverage.childrenLoaded && <p style={{ ...muted, color: '#fbbf24' }}>{a.aggregate.coverage.childrenReferenced - a.aggregate.coverage.childrenLoaded} of {a.aggregate.coverage.childrenReferenced} subagent session(s) are not imported; their tokens are missing from the numbers. <button style={btnGhost} disabled={!!busy} onClick={onFetchMissing}>Fetch them now</button></p>}
        {a.aggregate.outliers.length > 0 && <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.2rem', fontSize: '0.82rem' }}>{a.aggregate.outliers.map((o) => <li key={o}>{o}</li>)}</ul>}
      </div>

      {a.advice.items.length > 0 && <AdviceCard advice={a.advice} />}

      {a.aggregate.rules.length > 0 && (
        <div style={card}>
          <h2 style={h2}>Problem classes found</h2>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Rule</th><th style={th}>Severity</th><th style={th}>Occurrences</th><th style={th}>Sessions</th><th style={th}>Est. waste</th></tr></thead>
            <tbody>{a.aggregate.rules.map((r) => (
              <tr key={r.rule}><td style={td}>{r.rule}</td><td style={td}><Badge sev={r.severity} /></td><td style={td}>{r.count}</td><td style={td}>{r.sessions}</td><td style={td}>{[r.impactTokens ? `~${fmtTok(r.impactTokens)} tokens` : '', r.impactMs ? `~${fmtMs(r.impactMs)}` : ''].filter(Boolean).join(', ') || '—'}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}

      <div style={card}>
        <h2 style={h2}>Findings ({shown.length})</h2>
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
          {(['all', 'error', 'warning', 'info'] as const).map((s) => <button key={s} style={filter === s ? btn : btnGhost} onClick={() => setFilter(s)}>{s}</button>)}
        </div>
        {shown.length === 0 && <p style={muted}>No findings in this view.</p>}
        {a.suppressed > 0 && <p style={muted}>{a.suppressed} finding(s) hidden: those kinds were dismissed as false alarms (see Triage decisions above).</p>}
        {shown.map((f) => <FindingCard key={f.id} f={f} onOpen={f.sessionId !== '*' ? () => setOpenSession(f.sessionId) : undefined} onDecide={busy ? undefined : onDecide} onFix={busy ? undefined : () => onFix({ format: fixFormat, lang: fixLang, minSeverity: 'info', findingIds: [f.id] })} verdict={verdicts.get(f.id)} />)}
      </div>

      <div id="fix-card" style={card}>
        <h2 style={h2}>Prompt to fix / issue description</h2>
        <p style={muted}>A compact text for the warnings and errors above, to paste into Claude or OpenCode (prompt) or into a tracker such as Jira (issue). Nothing is sent anywhere; it is built from this analysis, without session dumps.</p>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select style={input} value={fixFormat} onChange={(e) => setFixFormat(e.target.value as 'prompt' | 'issue')}><option value="prompt">Prompt for an LLM</option><option value="issue">Issue description</option></select>
          <select style={input} value={fixSev} onChange={(e) => setFixSev(e.target.value as 'error' | 'warning' | 'info')}><option value="error">errors only</option><option value="warning">warnings and errors</option><option value="info">everything</option></select>
          <select style={input} value={fixLang} onChange={(e) => setFixLang(e.target.value as 'en' | 'pl')}><option value="en">English</option><option value="pl">Polski</option></select>
          <button style={btn} disabled={!!busy} onClick={() => onFix({ format: fixFormat, lang: fixLang, minSeverity: fixSev })}>Generate</button>
          {fix && <button style={btnGhost} onClick={() => { void navigator.clipboard.writeText(fix.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>{copied ? 'Copied' : 'Copy'}</button>}
        </div>
        {fix && (
          <>
            <p style={muted}>{fix.problems} problem(s){fix.omitted ? `, ${fix.omitted} more omitted` : ''} · ~{fix.tokens} tokens</p>
            <textarea readOnly value={fix.text} style={{ ...input, width: '100%', height: '18rem', boxSizing: 'border-box', fontFamily: 'ui-monospace, monospace', fontSize: '0.78rem' }} />
          </>
        )}
      </div>

      <div style={card}>
        <h2 style={h2}>Ask a model to double-check (optional)</h2>
        <p style={muted}>Off by default. “Preview” shows exactly what would be sent and to which model; nothing leaves this machine until you press “Send”. Uses the <code>judge</code> role of agent-eval (see Settings), costs tokens, and the answers are the opinion of a model — shown as such, they never change a finding.</p>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select style={input} value={reviewMode} onChange={(e) => setReviewMode(e.target.value as 'verify' | 'opinion')}><option value="verify">Verify warnings and errors (false alarm?)</option><option value="opinion">Opinion on the final reply of each session</option></select>
          <button style={btnGhost} disabled={!!busy} onClick={() => onReview(reviewMode, false)}>Preview what would be sent</button>
          {review && !review.sent && review.preview.items.length > 0 && <button style={btn} disabled={!!busy} onClick={() => onReview(reviewMode, true)}>Send {review.preview.items.length} item(s) to {review.provider}/{review.model}</button>}
        </div>
        {review && (
          <div style={{ marginTop: '0.6rem' }}>
            <p style={muted}>{review.sent ? 'Sent' : 'Would send'} {review.preview.items.length} item(s) · ~{review.preview.estTokens} input tokens · {review.provider}/{review.model}{review.tokens ? ` · used ${review.tokens.input} in / ${review.tokens.output} out` : ''}</p>
            {review.preview.items.length === 0 && <p style={muted}>Nothing to review for this mode.</p>}
            {!review.sent && review.preview.items.map((i) => <details key={i.id}><summary style={{ cursor: 'pointer', fontSize: '0.82rem' }}>{i.label} <span style={muted}>({i.chars} chars)</span></summary><pre style={pre}>{i.text}</pre></details>)}
            {review.results?.filter((x) => x.mode === 'opinion').map((x) => <div key={x.id} style={{ fontSize: '0.82rem', marginBottom: '0.3rem' }}><strong>{x.target}</strong>: served the request — {x.verdict}{x.clarity ? `, clarity ${x.clarity}/5` : ''} — {x.reason}{x.problems?.length ? ` (${x.problems.join('; ')})` : ''}</div>)}
            {review.results?.filter((x) => x.mode === 'verify').map((x) => <div key={x.id} style={{ fontSize: '0.82rem' }}>{x.id.replace('verify:', '')}: <strong>{x.verdict}</strong> — {x.reason}</div>)}
            {review.errors?.map((e) => <div key={e.id} style={{ ...muted, color: '#f87171' }}>failed {e.id}: {e.error}</div>)}
          </div>
        )}
      </div>

      {a.sessions.some((x) => x.depth > 0) && <HierarchyView a={a} onOpen={setOpenSession} />}

      <div style={card}>
        <h2 style={h2}>What happened, step by step</h2>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          {a.sessions.map((s) => <button key={s.id} style={openSession === s.id ? btn : btnGhost} onClick={() => setOpenSession(s.id)}>{s.depth > 0 ? `${'· '.repeat(s.depth - 1)}└ ` : ''}{s.label ?? s.agent ?? s.title ?? s.id} <span style={{ opacity: 0.7 }}>({s.findingIds.length})</span></button>)}
        </div>
        {report ? <Timeline report={report} findings={byId} /> : <p style={muted}>Choose a session above.</p>}
      </div>

      <div style={card}>
        <h2 style={h2}>Structure: agents, delegations, stages</h2>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
          <thead><tr><th style={th}>Agent</th><th style={th}>Turns</th><th style={th}>Own time</th><th style={th}>Tokens</th><th style={th}>Findings</th><th style={th}>In project graph</th></tr></thead>
          <tbody>{a.aggregate.agents.map((g) => (
            <tr key={g.agent}><td style={td}>{g.agent}</td><td style={td}>{g.turns}</td><td style={td}>{fmtMs(g.selfMs)}</td><td style={td}>{est}{fmtTok(sumTok(g.tokens))}</td><td style={td}>{g.findings}</td><td style={td}>{g.nodeId ? g.nodeId : a.graphAvailable ? 'not in graph' : 'n/a'}</td></tr>
          ))}</tbody>
        </table>
        {a.aggregate.delegations.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
            <thead><tr><th style={th}>Delegation</th><th style={th}>Count</th><th style={th}>Failed</th><th style={th}>Avg time</th><th style={th}>Subagent tokens</th><th style={th}>Declared in config</th></tr></thead>
            <tbody>{a.aggregate.delegations.map((d) => (
              <tr key={`${d.from}>${d.to}`}><td style={td}>{d.from} → {d.to}</td><td style={td}>{d.count}</td><td style={td}>{d.failed}</td><td style={td}>{fmtMs(d.avgMs)}</td><td style={td}>{d.measured ? fmtTok(d.tokens) : 'not imported'}</td><td style={td}>{d.unknown ? 'UNKNOWN AGENT' : d.declared === false ? 'not declared' : d.declared ? 'yes' : 'n/a'}</td></tr>
            ))}</tbody>
          </table>
        )}
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr><th style={th}>Stage</th><th style={th}>Turns</th><th style={th}>Time</th><th style={th}>Tokens</th></tr></thead>
          <tbody>{a.aggregate.stages.map((s) => (
            <tr key={s.stage}><td style={td}>{s.stage}</td><td style={td}>{s.turns}</td><td style={td}>{fmtMs(s.ms)}</td><td style={td}>{est}{fmtTok(sumTok(s.tokens))}</td></tr>
          ))}</tbody>
        </table>
        <p style={muted}>Stages come from markers in the replies (<code>phase: X</code>, <code>cycle n/m</code>); a subagent inherits the stage its parent was in when it delegated.</p>
      </div>

      <div style={card}>
        <h2 style={h2}>Evals from these findings</h2>
        <p style={muted}>Drafts are real scenarios with assertions derived from the findings; they are saved to <code>drafts/</code> inside the evals directory, which the runner ignores until you move a file up. Review every assertion first.</p>
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          <button style={btnGhost} disabled={!!busy} onClick={() => onEvals(false)}>Preview drafts</button>
          <button style={btn} disabled={!!busy} onClick={() => onEvals(true)}>Write drafts</button>
        </div>
        {drafts && drafts.drafts.length === 0 && <p style={muted}>No draft: the sessions have no root agent or user message to replay.</p>}
        {drafts?.drafts.map((d) => (
          <details key={d.fileName} style={{ marginTop: '0.75rem' }}>
            <summary style={{ cursor: 'pointer' }}>{d.fileName} — {d.cases} case(s){d.written ? ' — written' : ''}{d.skipped ? ` — skipped: ${d.skipped}` : ''}</summary>
            <p style={muted}>Covers: {d.covers.join(', ') || 'budgets and happy path only'}. {d.notCovered.length > 0 && `Not covered by an assertion: ${d.notCovered.map((n) => n.rule).join(', ')}.`}</p>
            <pre style={pre}>{d.yaml}</pre>
          </details>
        ))}
      </div>
    </>
  );
}


type AdviceT = AnalysisResult['advice'];

const fmtRange = (r: { min: number; max: number } | undefined, f: (n: number) => string, unit: string): string => (r && r.max > 0 ? `${f(r.min)}–${f(r.max)} ${unit}` : '');
const CONF: Record<string, string> = { measured: 'measured', estimated: 'estimated', hypothesis: 'hypothesis — check first' };

/** One suggestion as a short task text to paste into Claude / OpenCode or a tracker. */
function adviceText(a: AdviceT['items'][number]): string {
  return [
    `Task: ${a.title}`,
    `Why: ${a.why}`,
    ...(a.agent ? [`Agent: ${a.agent}`] : []),
    `Evidence: ${a.evidence.slice(0, 4).map((e) => `${e.sessionId}${e.turn !== undefined ? `#${e.turn}` : ''} ${e.note}`).join('; ')}`,
    `Expected gain (${a.confidence}): ${[fmtRange(a.saving.tokens, fmtTok, 'tokens'), fmtRange(a.saving.ms, fmtMs, 'faster')].filter(Boolean).join(', ')}`,
    ...a.caveats.map((c) => `Caution: ${c}`),
    `Check afterwards: ${a.verify}`,
  ].join('\n');
}

function AdviceCard({ advice }: { advice: AdviceT }) {
  const [copied, setCopied] = useState('');
  const t = advice.total;
  const total = [fmtRange(t.tokens, fmtTok, 'tokens'), fmtRange(t.ms, fmtMs, 'less waiting'), t.costUsd ? fmtRange(t.costUsd, (n) => n.toFixed(4), 'USD') : ''].filter(Boolean).join(' · ');
  const copy = (a: AdviceT['items'][number]) => {
    void navigator.clipboard?.writeText(adviceText(a)).then(() => { setCopied(a.id); setTimeout(() => setCopied(''), 1500); }, () => undefined);
  };
  return (
    <div style={card}>
      <h2 style={h2}>Savings &amp; speed ({advice.items.length})</h2>
      <p style={muted}>{total ? <>Counted together (nothing counted twice): <strong>{total}</strong>. </> : ''}Gains are ranges, not promises: each shows how sure it is and what could go wrong. Tokens are mostly cache reads, which cost much less than fresh input.</p>
      {advice.items.map((a) => (
        <details key={a.id} style={{ borderTop: '1px solid #334155', padding: '0.4rem 0', opacity: a.counted ? 1 : 0.65 }}>
          <summary style={{ cursor: 'pointer' }}>
            <strong>{a.title}</strong>{' '}
            <span style={muted}>— {[fmtRange(a.saving.tokens, fmtTok, 'tokens'), fmtRange(a.saving.ms, fmtMs, 'faster'), a.saving.costUsd ? fmtRange(a.saving.costUsd, (n) => n.toFixed(4), 'USD') : ''].filter(Boolean).join(', ') || 'not measurable'} · {CONF[a.confidence] ?? a.confidence}{a.counted ? '' : ' · alternative, not added to the total'}</span>
          </summary>
          <div style={{ fontSize: '0.85rem', margin: '0.4rem 0 0.2rem 1rem' }}>
            <div>{a.why}</div>
            {a.evidence.length > 0 && <ul style={{ margin: '0.3rem 0', paddingLeft: '1.2rem' }}>{a.evidence.slice(0, 5).map((e, i) => <li key={i}><span style={muted}>{e.sessionId}{e.turn !== undefined ? `#${e.turn}` : ''}</span> {e.note}</li>)}</ul>}
            {a.caveats.map((c, i) => <div key={i} style={{ ...muted, color: '#fbbf24' }}>Caution: {c}</div>)}
            <div style={muted}>Check afterwards: {a.verify}</div>
            <button style={{ ...btnGhost, marginTop: '0.3rem' }} onClick={() => copy(a)}>{copied === a.id ? 'Copied' : 'Copy as task'}</button>
          </div>
        </details>
      ))}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div><div style={{ fontSize: '1.3rem', fontWeight: 600 }}>{value}</div><div style={muted}>{label}</div>{sub && <div style={muted}>{sub}</div>}</div>;
}

function FindingCard({ f, onOpen, onDecide, onFix, verdict }: { f: Finding; onOpen?: () => void; onDecide?: (f: Finding, status: 'dismissed' | 'accepted', scopeToAgent: boolean) => void; onFix?: () => void; verdict?: ReviewResultT }) {
  return (
    <div style={{ borderLeft: `3px solid ${SEV_COLOR[f.severity] ?? '#64748b'}`, padding: '0.4rem 0.8rem', marginBottom: '0.8rem' }}>
      <div><Badge sev={f.severity} /><strong>{f.title}</strong> <span style={muted}>{f.rule}</span></div>
      <div style={muted}>
        {f.sessionId !== '*' && <>session {f.sessionId}{f.turnIndex !== undefined ? ` · turn ${f.turnIndex}` : ''} </>}
        {f.stage && <>· stage {f.stage} </>}{f.agent && <>· agent {f.agent} </>}{f.tool && <>· {f.tool} </>}
        {onOpen && <button style={{ ...btnGhost, padding: '0 0.4rem', fontSize: '0.72rem' }} onClick={onOpen}>show in timeline</button>}
      </div>
      <div style={{ fontSize: '0.85rem', marginTop: '0.25rem' }}>{f.detail}</div>
      {f.evidence && <pre style={pre}>{f.evidence}</pre>}
      {f.impact && <div style={muted}>Impact{f.impact.estimated ? ' (estimated)' : ''}: {[f.impact.tokens ? `~${fmtTok(f.impact.tokens)} tokens` : '', f.impact.ms ? `~${fmtMs(f.impact.ms)}` : ''].filter(Boolean).join(', ')}</div>}
      <div style={{ fontSize: '0.82rem', color: '#7dd3fc', marginTop: '0.25rem' }}>→ {f.recommendation}</div>
      {verdict && <div style={{ ...muted, color: verdict.verdict === 'false-alarm' ? '#4ade80' : verdict.verdict === 'real' ? '#f87171' : '#94a3b8' }}>Model opinion: {verdict.verdict}{verdict.reason ? ` — ${verdict.reason}` : ''}</div>}
      {f.triage && <div style={{ ...muted, color: '#fbbf24' }}>Known problem{f.triage.note ? `: ${f.triage.note}` : ''}</div>}
      {onDecide && !f.triage && (
        <div style={{ marginTop: '0.3rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} onClick={() => onDecide(f, 'dismissed', !!f.agent)}>False alarm{f.agent ? ` for ${f.agent}` : ''}</button>
          {f.agent && <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} onClick={() => onDecide(f, 'dismissed', false)}>False alarm everywhere</button>}
          <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} onClick={() => onDecide(f, 'accepted', !!f.agent)}>Known problem</button>
          {onFix && <button style={{ ...btnGhost, padding: '0 0.45rem', fontSize: '0.72rem' }} onClick={onFix}>Prompt / issue for this</button>}
        </div>
      )}
    </div>
  );
}

function Timeline({ report, findings }: { report: SessionReport; findings: Map<string, Finding> }) {
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  let lastStage: string | undefined;
  return (
    <div>
      <div style={muted}>{report.label ? `${report.label} · ` : ''}{report.title} · added {fmtDate(report.importedAt)} · {report.source === 'opencode-markdown' ? 'markdown export (estimated numbers)' : 'JSON export'} · {report.totals.turns} turns, {report.totals.toolCalls} tool calls, agents worked {fmtMs(report.agentMs)} of {fmtMs(report.totals.durationMs)}</div>
      {report.warnings.map((w) => <div key={w} style={{ ...muted, color: '#fbbf24' }}>note: {w}</div>)}
      <div style={{ marginTop: '0.6rem' }}>
        {report.timeline.map((e: TimelineEvent) => {
          const showStage = e.stage !== lastStage;
          lastStage = e.stage;
          const fs = e.findingIds.map((id) => findings.get(id)).filter((x): x is Finding => !!x);
          const worst = fs.reduce<string | undefined>((w, f) => (w === 'error' || f.severity === 'error' ? 'error' : w === 'warning' || f.severity === 'warning' ? 'warning' : 'info'), undefined);
          const open = openSeq === e.seq;
          return (
            <React.Fragment key={e.seq}>
              {showStage && <div style={{ margin: '0.6rem 0 0.2rem', fontSize: '0.75rem', letterSpacing: '0.05em', color: '#38bdf8' }}>STAGE: {e.stage ?? '(none yet)'}</div>}
              <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'baseline', padding: '0.2rem 0.4rem', marginLeft: e.kind === 'tool' ? '1.5rem' : 0, backgroundColor: worst ? '#2a1f24' : 'transparent', borderLeft: `3px solid ${worst ? SEV_COLOR[worst] : e.kind === 'user' ? '#22c55e' : e.kind === 'tool' ? '#475569' : '#0ea5e9'}`, cursor: e.preview || fs.length ? 'pointer' : 'default' }} onClick={() => setOpenSeq(open ? null : e.seq)}>
                <span style={{ ...muted, width: '3.2rem' }}>#{e.turnIndex}</span>
                <span style={{ fontSize: '0.82rem', flex: 1 }}>
                  {e.kind === 'user' ? 'User' : e.kind === 'tool' ? e.label : `${e.agent ?? 'agent'}`}
                  {e.kind !== 'tool' && e.preview && <span style={muted}> — {e.preview.slice(0, 100).replace(/\s+/g, ' ')}</span>}
                  {e.status && e.status !== 'completed' && <span style={{ color: '#ef4444' }}> [{e.status}]</span>}
                  {e.childSessionId && <span style={muted}> → session {e.childSessionId}</span>}
                </span>
                {e.durationMs !== undefined && <span style={muted}>{fmtMs(e.durationMs)}</span>}
                {e.tokens && <span style={muted}>{e.tokensEstimated ? '~' : ''}{fmtTok(sumTok(e.tokens))} tok</span>}
                {fs.length > 0 && <span style={{ color: SEV_COLOR[worst ?? 'info'], fontSize: '0.75rem' }}>● {fs.length}</span>}
              </div>
              {open && (
                <div style={{ marginLeft: '4rem', marginBottom: '0.4rem' }}>
                  {e.preview && <pre style={pre}>{e.preview}</pre>}
                  {fs.map((f) => <div key={f.id} style={{ fontSize: '0.8rem', marginTop: '0.3rem' }}><Badge sev={f.severity} />{f.title} <span style={{ color: '#7dd3fc' }}>→ {f.recommendation}</span></div>)}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

const SEL = '#0ea5e9';

function delta(v: number, base: number): string {
  if (base === 0 || v === base) return '';
  const pct = Math.round(((v - base) / base) * 100);
  return ` (${pct > 0 ? '+' : ''}${pct}%)`;
}

function CompareView({ c }: { c: CompareResult }) {
  const base = c.columns[0]!;
  const metricRows: Array<[string, (m: CompareResult['columns'][number]['metrics']) => number, (n: number) => string]> = [
    ['turns', (m) => m.turns, String],
    ['tool calls', (m) => m.toolCalls, String],
    ['tokens (all)', (m) => m.tokens, fmtTok],
    ['tokens (fresh)', (m) => m.freshTokens, fmtTok],
    ['agents worked', (m) => m.agentMs, fmtMs],
    ['wall-clock', (m) => m.wallMs, fmtMs],
    ['delegations', (m) => m.delegations, String],
    ['findings', (m) => m.findings, String],
  ];
  const keysOf = (f: (x: CompareResult['columns'][number]) => Record<string, number>): string[] => [...new Set(c.columns.flatMap((x) => Object.keys(f(x))))];
  const rules = keysOf((x) => x.rules).sort();
  const stages = keysOf((x) => x.stageTokens);
  const agents = keysOf((x) => x.agentTokens);
  const steps = keysOf((x) => x.stepShare).filter((k) => c.columns.some((x) => (x.stepShare[k] ?? 0) !== (base.stepShare[k] ?? 0)));
  const nameOf = (id: string): string => c.columns.find((x) => x.ids.includes(id))?.name ?? id;
  const cell = (hot: boolean): React.CSSProperties => ({ ...td, color: hot ? '#fbbf24' : undefined, fontWeight: hot ? 600 : 400 });
  const head = (
    <tr><th style={th}></th>{c.columns.map((x) => <th key={x.name} style={th}>{x.name}<div style={muted}>{x.ids.length > 1 ? `${x.ids.length} sessions, medians` : '1 session'}</div></th>)}</tr>
  );
  return (
    <div style={card}>
      <h2 style={h2}>Comparison</h2>
      <p style={muted}>Deltas are against the first column. A column with several sessions shows medians. Tokens only, no money.</p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
        <thead>{head}</thead>
        <tbody>
          {metricRows.map(([label, get, fmt]) => (
            <tr key={label}><td style={td}>{label}</td>{c.columns.map((x, i) => {
              const v = get(x.metrics);
              const b = get(base.metrics);
              return <td key={x.name} style={cell(i > 0 && b > 0 && Math.abs(v - b) / b >= 0.25)}>{fmt(v)}{i > 0 ? delta(v, b) : ''}</td>;
            })}</tr>
          ))}
        </tbody>
      </table>

      {rules.length > 0 && (
        <>
          <h3 style={{ ...h2, fontSize: '0.9rem' }}>Problems (sessions having the rule)</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
            <thead>{head}</thead>
            <tbody>{rules.map((rule) => (
              <tr key={rule}><td style={td}>{rule}</td>{c.columns.map((x) => <td key={x.name} style={cell((x.rules[rule] ?? 0) !== (base.rules[rule] ?? 0))}>{x.rules[rule] ?? 0}/{x.ids.length}</td>)}</tr>
            ))}</tbody>
          </table>
        </>
      )}

      {stages.length > 0 && (
        <>
          <h3 style={{ ...h2, fontSize: '0.9rem' }}>Tokens per stage</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
            <thead>{head}</thead>
            <tbody>{stages.map((st) => (
              <tr key={st}><td style={td}>{st}</td>{c.columns.map((x, i) => <td key={x.name} style={td}>{fmtTok(x.stageTokens[st] ?? 0)}{i > 0 ? delta(x.stageTokens[st] ?? 0, base.stageTokens[st] ?? 0) : ''}</td>)}</tr>
            ))}</tbody>
          </table>
        </>
      )}

      {agents.length > 0 && (
        <>
          <h3 style={{ ...h2, fontSize: '0.9rem' }}>Tokens per agent</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
            <thead>{head}</thead>
            <tbody>{agents.map((a) => (
              <tr key={a}><td style={td}>{a}</td>{c.columns.map((x, i) => <td key={x.name} style={td}>{fmtTok(x.agentTokens[a] ?? 0)}{i > 0 ? delta(x.agentTokens[a] ?? 0, base.agentTokens[a] ?? 0) : ''}</td>)}</tr>
            ))}</tbody>
          </table>
        </>
      )}

      {steps.length > 0 && (
        <>
          <h3 style={{ ...h2, fontSize: '0.9rem' }}>Steps that differ (share of the column's sessions that take the step)</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
            <thead>{head}</thead>
            <tbody>{steps.map((k) => (
              <tr key={k}><td style={td}>{k}</td>{c.columns.map((x) => <td key={x.name} style={cell((x.stepShare[k] ?? 0) !== (base.stepShare[k] ?? 0))}>{Math.round((x.stepShare[k] ?? 0) * 100)}%</td>)}</tr>
            ))}</tbody>
          </table>
        </>
      )}

      {c.pathDiffs.map((d) => (
        <details key={d.column} style={{ marginBottom: '0.75rem' }} open>
          <summary style={{ cursor: 'pointer' }}>Path: {base.name} vs {d.column} — {Math.round(d.sameShare * 100)}% in common{d.divergenceAt === undefined ? ', identical' : `, they part at step ${d.divergenceAt + 1}`}{d.truncated ? ' (long paths are cut)' : ''}</summary>
          <p style={muted}>Compared: {nameOf(d.a)} ({d.a}) and {nameOf(d.b)} ({d.b}). “−” only in {base.name}, “+” only in {d.column}.</p>
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: '0.78rem', lineHeight: 1.5 }}>
            {d.ops.map((o, i) => (
              <div key={i} style={{ color: o.op === 'same' ? '#94a3b8' : o.op === 'onlyA' ? '#f87171' : '#4ade80', borderLeft: i === d.divergenceAt ? `3px solid ${SEL}` : '3px solid transparent', paddingLeft: '0.4rem' }}>
                {o.op === 'same' ? '  ' : o.op === 'onlyA' ? '− ' : '+ '}{o.key}{o.op === 'same' ? (o.a !== o.b ? `  (×${o.a} vs ×${o.b})` : o.a > 1 ? `  ×${o.a}` : '') : (('a' in o ? o.a : o.b) > 1 ? `  ×${'a' in o ? o.a : o.b}` : '')}
              </div>
            ))}
          </div>
        </details>
      ))}

      {c.deviations.length > 0 && (
        <>
          <h3 style={{ ...h2, fontSize: '0.9rem' }}>Skipped what similar sessions do</h3>
          {c.deviations.map((d) => <div key={`${d.sessionId}${d.step}`} style={{ fontSize: '0.82rem' }}><Badge sev="warning" />{nameOf(d.sessionId)} skipped <strong>{d.step}</strong> — {Math.round(d.presence * 100)}% of its {d.group.length - 1} similar sessions have it</div>)}
        </>
      )}
      {c.note && <p style={muted}>{c.note}</p>}

      {c.roots.length > 2 && (
        <details style={{ marginTop: '0.75rem' }}>
          <summary style={{ cursor: 'pointer' }}>How alike the sessions are (0–100%)</summary>
          <table style={{ borderCollapse: 'collapse', marginTop: '0.5rem' }}>
            <thead><tr><th style={th}></th>{c.roots.map((id) => <th key={id} style={th}>{nameOf(id).slice(0, 14)}</th>)}</tr></thead>
            <tbody>{c.roots.map((id, i) => <tr key={id}><td style={td}>{nameOf(id).slice(0, 14)}</td>{c.matrix[i]!.map((v, j) => <td key={j} style={td}>{Math.round(v * 100)}</td>)}</tr>)}</tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function HierarchyView({ a, onOpen }: { a: AnalysisResult; onOpen: (id: string) => void }) {
  const kids = (id: string): SessionReport[] => a.sessions.filter((x) => x.parentId === id);
  const roots = a.sessions.filter((x) => x.depth === 0);
  const total = Math.max(1, a.aggregate.totals.tokens.input + a.aggregate.totals.tokens.output + a.aggregate.totals.tokens.reasoning + a.aggregate.totals.tokens.cacheRead + a.aggregate.totals.tokens.cacheWrite);
  const levels = Math.max(...a.sessions.map((x) => x.depth)) + 1;
  const est = a.aggregate.totals.tokensEstimated ? '~' : '';
  const rows: Array<{ s: SessionReport; depth: number }> = [];
  const walk = (s: SessionReport, depth: number): void => {
    rows.push({ s, depth });
    for (const k of kids(s.id)) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return (
    <div style={card}>
      <h2 style={h2}>Hierarchy ({levels} level{levels === 1 ? '' : 's'}, {a.sessions.length} sessions)</h2>
      <p style={muted}>Own = this session alone; subtree = it and every subagent below it. Share = of all tokens in the analysis.</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>Session</th><th style={th}>Own tokens</th><th style={th}>Subtree tokens</th><th style={th}>Share</th><th style={th}>Subtree time</th><th style={th}>Findings (own)</th></tr></thead>
        <tbody>
          {rows.map(({ s, depth }) => {
            const sub = sumTok(s.withChildren.tokens);
            return (
              <tr key={s.id}>
                <td style={{ ...td, paddingLeft: `${0.6 + depth * 1.4}rem` }}>{depth > 0 ? '└ ' : ''}<a style={{ color: '#7dd3fc', cursor: 'pointer' }} onClick={() => onOpen(s.id)}>{s.label ?? s.agent ?? s.title ?? s.id}</a>{depth > 0 && s.agent && s.label ? <span style={muted}> · {s.agent}</span> : null}</td>
                <td style={td}>{est}{fmtTok(sumTok(s.totals.tokens))}</td>
                <td style={td}>{est}{fmtTok(sub)}</td>
                <td style={td}>{Math.round((sub / total) * 100)}%</td>
                <td style={td}>{fmtMs(s.withChildren.durationMs)}</td>
                <td style={td}>{s.findingIds.length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TreeView({ nodes }: { nodes: TreeNodeT[] }) {
  const rows: Array<{ n: TreeNodeT; depth: number }> = [];
  const walk = (n: TreeNodeT, depth: number): void => {
    rows.push({ n, depth });
    n.children.forEach((c) => walk(c, depth + 1));
  };
  nodes.forEach((n) => walk(n, 0));
  return (
    <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: '0.8rem', lineHeight: 1.6 }}>
      {rows.map(({ n, depth }) => (
        <div key={n.id} style={{ paddingLeft: `${depth * 1.4}rem` }}>{depth > 0 ? '└ ' : ''}{n.label}{n.agent ? <span style={muted}> [{n.agent}]</span> : null} <span style={muted}>· {n.turns} turns · {n.tokensEstimated ? '~' : ''}{fmtTok(n.tokens)} tok</span></div>
      ))}
    </div>
  );
}
