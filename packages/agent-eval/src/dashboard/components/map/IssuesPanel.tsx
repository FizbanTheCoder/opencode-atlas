'use client';

import { useMemo, useState } from 'react';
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

/** All graph issues (lint + overlay), most severe first, filterable by rule. */
export default function IssuesPanel({ issues, projectRoot, onSelect }: Props) {
  const [rule, setRule] = useState<string | null>(null);
  const [severity, setSeverity] = useState<'error' | 'warning' | 'info' | null>(null);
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
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', fontSize: '0.85rem' }}>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {(['error', 'warning', 'info'] as const).map((s) => (
          <Chip key={s} active={severity === s} color={STATUS_COLOR[s]} onClick={() => setSeverity(severity === s ? null : s)}>
            {s} {counts.bySev[s]}
          </Chip>
        ))}
      </div>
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
