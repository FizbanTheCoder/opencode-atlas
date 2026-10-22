'use client';

import { useCallback, useMemo, useState } from 'react';
import type { LintIssue } from 'opencode-atlas';
import { STATUS_COLOR, sortIssuesBySeverity } from '../../lib/atlas-client';
import { Chip } from './Filters';
import { IssueRow, Muted } from './NodePanel';

interface Props {
  issues: LintIssue[];
  projectRoot: string;
  /** Click on an issue → select + centre its node. */
  onSelect: (id: string) => void;
}

interface FixResp {
  text: string;
  problems: number;
  omitted: number;
  tokens: number;
  summary: Array<{ rule: string; count: number; severity: string }>;
  unknownRules: string[];
}

const BTN: React.CSSProperties = {
  background: '#1d4ed8',
  color: '#eff6ff',
  border: '1px solid #3b82f6',
  borderRadius: '0.25rem',
  padding: '0.25rem 0.6rem',
  fontSize: '0.78rem',
  cursor: 'pointer',
};

/**
 * All graph issues (lint + overlay), most severe first, filterable by rule — plus a button that turns the problems shown
 * here into a prompt to paste into Claude / OpenCode. The report is built by the atlas from a fresh scan, so it covers
 * the project as it is now, not only the filtered view; the active rule filter is applied.
 */
export default function IssuesPanel({ issues, projectRoot, onSelect }: Props) {
  const [rule, setRule] = useState<string | null>(null);
  const [severity, setSeverity] = useState<'error' | 'warning' | 'info' | null>(null);
  const [lang, setLang] = useState<'en' | 'pl'>('en');
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState<FixResp | null>(null);
  const [fixErr, setFixErr] = useState<string | null>(null);
  const counts = useMemo(() => {
    const bySev = { error: 0, warning: 0, info: 0 };
    const byRule = new Map<string, number>();
    for (const i of issues) {
      bySev[i.severity]++;
      byRule.set(i.rule, (byRule.get(i.rule) ?? 0) + 1);
    }
    return { bySev, byRule: [...byRule.entries()].sort((a, b) => b[1] - a[1]) };
  }, [issues]);
  const visible = useMemo(
    () => sortIssuesBySeverity(issues.filter((i) => (!rule || i.rule === rule) && (!severity || i.severity === severity))),
    [issues, rule, severity],
  );

  const makeFix = useCallback(async () => {
    setBusy(true);
    setFixErr(null);
    try {
      const r = await fetch('/api/map/fixprompt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: projectRoot, format: 'prompt', lang, ...(rule ? { rule } : {}), minSeverity: severity ?? 'warning' }),
      });
      const data = (await r.json()) as FixResp & { error?: string };
      if (!r.ok || data.error) setFixErr(data.error ?? `HTTP ${r.status}`);
      else setFix(data);
    } catch (e) {
      setFixErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [projectRoot, lang, rule, severity]);

  const copy = useCallback(() => {
    if (fix) void navigator.clipboard.writeText(fix.text);
  }, [fix]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', fontSize: '0.85rem' }}>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {(['error', 'warning', 'info'] as const).map((s) => (
          <Chip key={s} active={severity === s} color={STATUS_COLOR[s]} onClick={() => setSeverity(severity === s ? null : s)}>
            {s} {counts.bySev[s]}
          </Chip>
        ))}
        <span style={{ flex: 1 }} />
        <button onClick={() => setLang(lang === 'en' ? 'pl' : 'en')} style={{ ...BTN, background: '#0f172a', borderColor: '#334155' }}>
          {lang.toUpperCase()}
        </button>
        <button onClick={makeFix} disabled={busy || issues.length === 0} style={{ ...BTN, opacity: busy || issues.length === 0 ? 0.5 : 1 }}>
          {busy ? 'Building…' : 'Fix prompt'}
        </button>
      </div>

      {fixErr && (
        <div style={{ color: '#fca5a5', background: '#450a0a', border: '1px solid #7f1d1d', borderRadius: '0.25rem', padding: '0.4rem 0.6rem' }}>
          {fixErr}
        </div>
      )}

      {fix && (
        <div style={{ background: '#0b1220', border: '1px solid #1e3a8a', borderRadius: '0.3rem', padding: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.72rem' }}>
            <strong>{fix.problems} problems</strong>
            {fix.omitted > 0 && <span style={{ opacity: 0.7 }}>(+{fix.omitted} omitted)</span>}
            <span style={{ opacity: 0.7 }}>~{fix.tokens} tokens</span>
            <span style={{ flex: 1 }} />
            <button onClick={copy} style={{ ...BTN, fontSize: '0.72rem' }}>Copy</button>
            <button onClick={() => setFix(null)} style={{ ...BTN, background: '#0f172a', borderColor: '#334155', fontSize: '0.72rem' }}>Close</button>
          </div>
          {/* 26 identical signals read as one line, which is what makes the report usable at a glance. */}
          <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', fontSize: '0.68rem' }}>
            {fix.summary.map((s) => (
              <span key={s.rule} style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.2rem', padding: '0.05rem 0.35rem', fontFamily: 'monospace' }}>
                {s.rule} <span style={{ opacity: 0.7 }}>×{s.count}</span>
              </span>
            ))}
          </div>
          {fix.unknownRules.length > 0 && (
            <div style={{ color: '#fbbf24', fontSize: '0.7rem' }}>
              No specific direction for: {fix.unknownRules.join(', ')} — treated as “open and look”.
            </div>
          )}
          <textarea
            readOnly
            value={fix.text}
            rows={14}
            style={{ background: '#020617', color: '#cbd5e1', border: '1px solid #1e293b', borderRadius: '0.25rem', padding: '0.5rem', fontFamily: 'monospace', fontSize: '0.72rem', resize: 'vertical' }}
          />
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
        {counts.byRule.map(([r, n]) => (
          <button
            key={r}
            onClick={() => setRule(rule === r ? null : r)}
            style={{ background: rule === r ? '#334155' : '#0f172a', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '0.25rem', padding: '0.1rem 0.4rem', fontSize: '0.7rem', cursor: 'pointer', fontFamily: 'monospace' }}
          >
            {r} <span style={{ opacity: 0.7 }}>{n}</span>
          </button>
        ))}
      </div>
      {visible.length === 0 ? (
        <Muted>{issues.length === 0 ? 'No issues — the atlas is clean for this view.' : 'No issues match the filter.'}</Muted>
      ) : (
        <div>
          {visible.map((i, idx) => (
            <IssueRow key={idx} issue={i} projectRoot={projectRoot} onSelect={onSelect} />
          ))}
        </div>
      )}
    </div>
  );
}
