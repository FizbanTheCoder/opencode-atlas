'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { COLOR, CurvePoint, DiffItem, DiffView, ValCurve, btnDanger, btnGhost, card, h2, muted, pct, td, th, when } from './ui';

type RunState = 'running' | 'stalled' | 'finished' | 'error';
interface RunRow { id: string; state: RunState; phase?: string | null; runs_done?: number | null; runs_cap?: number | null; updated_at?: string | null; started_at: string; finished_at: string | null; target_kind: string; target_name: string; model: string | null; optimizer: string | null; status: string; stopped: string | null; val_baseline: number | null; val_best: number | null; test_baseline: number | null; test_final: number | null; runs_used: number | null; output_path: string | null }
interface Step { step: number; status: string; edits: Array<{ op: string; target?: string; content?: string }>; reports: Array<{ status: string }>; gate: { accept: boolean; reason: string; currentScore: number; candidateScore: number } | null; runsUsed: number }
interface EditChoice { id: string; step: number; index: number; op: string; target?: string; content?: string; selectable: boolean }
interface Detail { run: RunRow & { config: Record<string, unknown>; warnings: string[] }; steps: Step[]; edits: EditChoice[]; diff: DiffItem[]; stats: { added: number; removed: number }; report?: string; relPath: string; originalSource: 'run' | 'project-file' | 'missing'; hasOriginal: boolean; hasTrained: boolean }
interface Preview { applied: string[]; skipped: Array<{ id: string; why: string }>; stats: { added: number; removed: number }; diff: DiffItem[] }

const minutes = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Progress of a run that is going now: what it is doing, how many agent runs are done of the most it may need, and how long. */
function LiveRun({ run, now, onOpen }: { run: RunRow; now: number; onOpen: () => void }) {
  const done = run.runs_done ?? 0;
  const cap = run.runs_cap ?? 0;
  const share = cap > 0 ? Math.min(1, done / cap) : 0;
  const stalled = run.state === 'stalled';
  const beat = Date.parse(run.updated_at ?? run.started_at);
  return (
    <div style={{ borderLeft: `4px solid ${stalled ? COLOR.warn : COLOR.line}`, paddingLeft: '0.9rem', marginBottom: '0.9rem' }}>
      <div>
        <strong>{stalled ? '⚠ Stalled' : '● Running'}</strong> · {run.target_kind}: {run.target_name} <span style={muted}>· {run.model ?? '(default model)'} · started {when(run.started_at)} · {minutes(now - Date.parse(run.started_at))} ago</span>
        {' '}<button style={btnGhost} onClick={onOpen}>Open</button>
      </div>
      <div style={{ ...muted, margin: '0.25rem 0' }}>{run.phase ?? 'starting'}</div>
      <div style={{ backgroundColor: '#0f172a', borderRadius: '0.25rem', height: '0.6rem', overflow: 'hidden', maxWidth: '34rem' }} role="progressbar" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={done} aria-label="agent runs done">
        <div style={{ width: `${(share * 100).toFixed(1)}%`, height: '100%', backgroundColor: stalled ? COLOR.warn : COLOR.line }} />
      </div>
      <div style={muted}>{done} agent runs done{cap > 0 ? ` of at most ${cap}` : ''}{cap > 0 ? ` (${Math.round(share * 100)}%; it often stops earlier)` : ''} · last sign of life {minutes(now - beat)} ago</div>
      {stalled && <div style={{ color: COLOR.warn, fontSize: '0.82rem' }}>No sign of life for a long time: the process may have been closed. The steps it finished are kept below; start a new run to continue.</div>}
    </div>
  );
}

const clip = (s: string | undefined, n: number): string => (s ? (s.length > n ? `${s.slice(0, n)}…` : s) : '');

/** Runs tab: the history, then one run opened: val per step, the gate decisions, the edits (tick what to keep), the diff and adoption. */
export default function RunsPanel({ project, readOnly, refreshKey }: { project: string; readOnly: boolean; refreshKey: number }) {
  const q = encodeURIComponent(project);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [openId, setOpenId] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [force, setForce] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const previewSeq = useRef(0);
  const [now, setNow] = useState(() => Date.now());

  const loadRuns = useCallback(async () => {
    const res = await fetch(`/api/train/runs?project=${q}`);
    const data = (await res.json()) as { runs?: RunRow[]; error?: string };
    if (res.ok) setRuns(data.runs ?? []);
  }, [q]);
  useEffect(() => { void loadRuns(); }, [loadRuns, refreshKey]);

  const fetchDetail = useCallback(async (id: string): Promise<Detail | undefined> => {
    const res = await fetch(`/api/train/runs/${encodeURIComponent(id)}?project=${q}`);
    const data = (await res.json()) as Detail & { error?: string };
    if (!res.ok) {
      setMessage({ kind: 'err', text: data.error ?? `HTTP ${res.status}` });
      return undefined;
    }
    return data;
  }, [q]);

  const open = async (id: string) => {
    setOpenId(id);
    setDetail(null);
    setPreview(null);
    setMessage(null);
    setForce(false);
    setShowReport(false);
    const data = await fetchDetail(id);
    if (!data) return;
    setDetail(data);
    setPicked(new Set(data.edits.filter((e) => e.selectable).map((e) => e.id)));
  };

  // while something is running the screen keeps itself up to date (the list, and the open run's steps)
  const live = runs.filter((r) => r.state === 'running' || r.state === 'stalled');
  const anyRunning = runs.some((r) => r.state === 'running');
  const openRunning = detail?.run.state === 'running';
  useEffect(() => {
    setNow(Date.now());
    if (!anyRunning && !openRunning) return;
    const t = setInterval(() => {
      setNow(Date.now());
      void loadRuns();
      if (openId && openRunning) {
        void fetchDetail(openId).then((d) => {
          if (!d) return;
          setDetail((prev) => {
            // a run that just finished: its accepted edits become adoptable and start ticked
            if (prev && prev.run.state === 'running' && d.run.state !== 'running') setPicked(new Set(d.edits.filter((e) => e.selectable).map((e) => e.id)));
            return d;
          });
        });
      }
    }, 4000);
    return () => clearInterval(t);
  }, [anyRunning, openRunning, openId, loadRuns, fetchDetail]);

  // the diff follows the ticked edits: ask the server what the file would look like
  useEffect(() => {
    if (!detail || !detail.hasOriginal) return;
    const seq = ++previewSeq.current;
    if (picked.size === 0) { setPreview(null); return; }
    void (async () => {
      const res = await fetch('/api/train/adopt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, runId: detail.run.id, editIds: [...picked], preview: true }) });
      const data = (await res.json()) as Preview & { error?: string };
      if (seq !== previewSeq.current) return;
      if (res.ok) setPreview(data);
      else setMessage({ kind: 'err', text: data.error ?? `HTTP ${res.status}` });
    })();
  }, [detail, picked, project]);

  const adopt = async () => {
    if (!detail) return;
    const target = `${project}/${detail.relPath}`;
    if (!window.confirm(`Write ${picked.size} edit(s) into\n${target}\n\nThe previous file is kept as a backup outside the project.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/train/adopt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, runId: detail.run.id, editIds: [...picked], force }) });
      const data = (await res.json()) as { error?: string; file?: string; backup?: string; applied?: string[]; skipped?: Array<{ id: string; why: string }> };
      if (!res.ok) setMessage({ kind: 'err', text: data.error ?? `HTTP ${res.status}` });
      else setMessage({ kind: 'ok', text: `Adopted ${data.applied?.length ?? 0} edit(s) into ${data.file}. Backup: ${data.backup}.${data.skipped?.length ? ` Not applied: ${data.skipped.map((s) => `${s.id} (${s.why})`).join(', ')}.` : ''}` });
    } finally {
      setBusy(false);
    }
  };

  const points: CurvePoint[] = detail
    ? [
        { label: 'start', value: detail.steps.find((s) => s.gate)?.gate?.currentScore ?? detail.run.val_baseline ?? 0, kind: 'baseline' },
        ...detail.steps.filter((s) => s.gate).map((s): CurvePoint => ({ label: `#${s.step + 1}`, value: s.gate!.candidateScore, kind: s.gate!.accept ? 'accepted' : 'rejected' })),
      ]
    : [];
  const changedFromDefault = detail ? detail.edits.some((e) => e.selectable !== picked.has(e.id)) : false;

  return (
    <div>
      {live.length > 0 && (
        <div style={card}>
          <h2 style={h2}>Running now</h2>
          {live.map((r) => <LiveRun key={r.id} run={r} now={now} onOpen={() => { void open(r.id); }} />)}
        </div>
      )}

      <div style={card}>
        <h2 style={h2}>Training runs</h2>
        {runs.length === 0 ? <p style={muted}>No runs for this project yet. Start one on the Start tab.</p> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th}>Started</th><th style={th}>Target</th><th style={th}>Model</th><th style={th}>Val</th><th style={th}>Test (unseen)</th><th style={th}>Runs</th><th style={th}>Status</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} onClick={() => { void open(r.id); }} style={{ cursor: 'pointer', backgroundColor: r.id === openId ? '#0f2744' : undefined }}>
                  <td style={td}>{when(r.started_at)}</td>
                  <td style={td}>{r.target_kind}: {r.target_name}</td>
                  <td style={td}>{r.model ?? '(default)'}</td>
                  <td style={td}>{pct(r.val_baseline)} → <strong>{pct(r.val_best)}</strong></td>
                  <td style={td}>{pct(r.test_baseline)} → <strong>{pct(r.test_final)}</strong></td>
                  <td style={td}>{r.runs_used ?? '–'}</td>
                  <td style={{ ...td, color: r.state === 'finished' ? COLOR.good : r.state === 'error' ? COLOR.bad : r.state === 'stalled' ? COLOR.warn : COLOR.line }}>{r.state === 'running' ? `● running${r.runs_done != null ? ` (${r.runs_done}${r.runs_cap ? `/${r.runs_cap}` : ''})` : ''}` : r.state}{r.stopped && r.state === 'error' ? ` (${clip(r.stopped, 40)})` : r.stopped === 'budget' ? ' (run budget)' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {message && !detail && <div style={{ ...card, borderLeft: `4px solid ${COLOR.bad}` }}>{message.text}</div>}

      {detail && (
        <>
          <div style={card}>
            <h2 style={h2}>{detail.run.target_kind}: {detail.run.target_name} <span style={muted}>· {detail.run.model ?? '(default model)'} · optimizer {detail.run.optimizer ?? '–'}</span></h2>
            {(detail.run.state === 'running' || detail.run.state === 'stalled') && <LiveRun run={detail.run} now={now} onOpen={() => undefined} />}
            <p style={{ margin: '0 0 0.75rem' }}>
              Val <strong>{pct(detail.run.val_baseline)} → {pct(detail.run.val_best)}</strong>
              {detail.run.test_baseline !== null && <> · Test (not shown to the optimizer) <strong>{pct(detail.run.test_baseline)} → {pct(detail.run.test_final)}</strong></>}
              <span style={muted}> · {detail.run.runs_used} agent runs</span>
            </p>
            {detail.run.warnings.map((w, i) => <p key={i} style={{ color: COLOR.warn, fontSize: '0.82rem', margin: '0.2rem 0' }}>⚠ {w}</p>)}
            <p style={muted}>A few tasks are a coarse test: one task is worth several points. Read a gain with the diff below, not only with the numbers.</p>
            <ValCurve points={points} />
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.75rem' }}>
              <thead><tr><th style={th}>Step</th><th style={th}>Result</th><th style={th}>Val</th><th style={th}>Why</th><th style={th}>Edits applied</th></tr></thead>
              <tbody>
                {detail.steps.map((s) => (
                  <tr key={s.step}>
                    <td style={td}>{s.step + 1}</td>
                    <td style={{ ...td, color: s.status === 'accepted' ? COLOR.good : s.status === 'rejected' ? COLOR.bad : '#cbd5e1' }}>{s.status}</td>
                    <td style={td}>{s.gate ? `${pct(s.gate.currentScore)} → ${pct(s.gate.candidateScore)}` : '–'}</td>
                    <td style={{ ...td, ...muted }}>{s.gate?.reason ?? (s.status === 'no-failures' ? 'nothing failed in the batch, nothing to learn' : '')}</td>
                    <td style={td}>{s.reports.filter((r) => r.status === 'applied').length}/{s.edits.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {detail.report && <p><button style={btnGhost} onClick={() => setShowReport(!showReport)}>{showReport ? 'Hide report' : 'Show full report'}</button></p>}
            {showReport && <pre style={{ backgroundColor: '#0f172a', padding: '0.75rem', borderRadius: '0.375rem', fontSize: '0.78rem', whiteSpace: 'pre-wrap', maxHeight: '24rem', overflow: 'auto' }}>{detail.report}</pre>}
          </div>

          <div style={card}>
            <h2 style={h2}>Edits <span style={muted}>· tick what to keep</span></h2>
            {detail.edits.length === 0 ? <p style={muted}>The optimizer proposed no edits.</p> : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th} /><th style={th}>Step</th><th style={th}>Edit</th><th style={th}>Outcome</th></tr></thead>
                <tbody>
                  {detail.edits.map((e) => {
                    const step = detail.steps.find((s) => s.step === e.step);
                    const outcome = e.selectable ? 'accepted by the gate' : step?.status === 'accepted' ? `not applied (${step.reports[e.index]?.status})` : `step ${step?.status ?? '?'}: not adoptable`;
                    return (
                      <tr key={e.id} style={{ opacity: e.selectable ? 1 : 0.5 }}>
                        <td style={td}><input type="checkbox" disabled={!e.selectable} checked={picked.has(e.id)} onChange={(ev) => { const n = new Set(picked); if (ev.target.checked) n.add(e.id); else n.delete(e.id); setPicked(n); }} aria-label={`edit ${e.id}`} /></td>
                        <td style={td}>{e.step + 1}.{e.index + 1}</td>
                        <td style={td}><strong>{e.op}</strong>{e.target && <div style={muted}>at: “{clip(e.target, 140)}”</div>}{e.content && <div style={{ whiteSpace: 'pre-wrap' }}>{clip(e.content, 400)}</div>}</td>
                        <td style={{ ...td, ...muted }}>{outcome}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div style={card}>
            <h2 style={h2}>Change to <code>{detail.relPath}</code> {preview && <span style={muted}>· +{preview.stats.added} −{preview.stats.removed} lines{changedFromDefault ? ' (your selection)' : ''}</span>}</h2>
            {detail.originalSource === 'project-file' && <p style={{ color: COLOR.warn, fontSize: '0.82rem' }}>⚠ The original text was not stored with this run (older run): it is taken from the file in the project now. If the file changed after the run, the diff is not what the optimizer saw.</p>}
            {detail.originalSource === 'missing' && <p style={{ color: COLOR.bad, fontSize: '0.82rem' }}>The original text is not available, so a diff cannot be built. The trained file: {detail.run.output_path ?? '–'}</p>}
            {picked.size === 0 ? <p style={muted}>Nothing ticked: the file stays as it is.</p> : <DiffView diff={preview?.diff ?? detail.diff} />}
            {preview && preview.skipped.length > 0 && <p style={{ color: COLOR.warn, fontSize: '0.82rem' }}>Cannot be applied on their own: {preview.skipped.map((s) => `${s.id} (${s.why})`).join(', ')} — an edit may depend on an earlier one.</p>}

            <div style={{ marginTop: '0.9rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={muted}>Save a copy:</span>
              <a href={`/api/train/runs/${encodeURIComponent(detail.run.id)}/file?project=${q}&kind=trained`} download style={{ ...btnGhost, textDecoration: 'none', display: 'inline-block' }}>Download the trained file (.md)</a>
              <a href={`/api/train/runs/${encodeURIComponent(detail.run.id)}/file?project=${q}&kind=report`} download style={{ ...btnGhost, textDecoration: 'none', display: 'inline-block' }}>Download the report (.md)</a>
            </div>
            <div style={{ marginTop: '0.7rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <button style={btnDanger} disabled={busy || readOnly || picked.size === 0 || !detail.hasOriginal || detail.run.state !== 'finished'} onClick={() => { void adopt(); }}>Adopt {picked.size} edit(s) into the project</button>
              <label style={muted}><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> overwrite even if the file changed since the run</label>
            </div>
            {readOnly && <p style={{ color: COLOR.warn, fontSize: '0.82rem' }}>This project is read-only: nothing is written into it. Use “Download the trained file” above and put it where you want; its original copy is at <code>{detail.run.output_path ?? '–'}</code></p>}
            <p style={muted}>Adopting writes only the ticked edits, keeps the previous file as a backup outside the project, and refuses to run over a file that changed after the run. The trained file stays where it is: <code>{detail.run.output_path ?? '–'}</code></p>
            {message && <p style={{ color: message.kind === 'ok' ? COLOR.good : COLOR.bad, fontSize: '0.84rem', wordBreak: 'break-word' }}>{message.text}</p>}
          </div>
        </>
      )}
    </div>
  );
}
