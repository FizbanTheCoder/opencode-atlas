import React from 'react';

/** Shared styles, types and small widgets of the Train page. */

export const card: React.CSSProperties = { backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.25rem', marginBottom: '1.25rem' };
export const h2: React.CSSProperties = { fontSize: '1rem', fontWeight: 600, margin: '0 0 0.75rem' };
export const muted: React.CSSProperties = { color: '#94a3b8', fontSize: '0.8rem' };
export const btn: React.CSSProperties = { backgroundColor: '#0369a1', color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.8rem', cursor: 'pointer', fontSize: '0.82rem' };
export const btnGhost: React.CSSProperties = { ...btn, backgroundColor: 'transparent', border: '1px solid #475569', color: '#cbd5e1' };
export const btnDanger: React.CSSProperties = { ...btn, backgroundColor: '#b91c1c' };
export const input: React.CSSProperties = { backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.35rem 0.5rem', fontSize: '0.82rem' };
export const th: React.CSSProperties = { textAlign: 'left', padding: '0.35rem 0.6rem', color: '#94a3b8', fontWeight: 500, fontSize: '0.78rem', borderBottom: '1px solid #334155' };
export const td: React.CSSProperties = { padding: '0.45rem 0.6rem', fontSize: '0.84rem', borderBottom: '1px solid #243146', verticalAlign: 'top' };
export const COLOR = { good: '#4ade80', bad: '#f87171', warn: '#fbbf24', line: '#38bdf8' } as const;

export interface RoleView { provider: string; model?: string; origin?: { layer?: string; source?: string } | string }
export interface ProviderView { id: string; type: string; defaultModel?: string }
export interface Status {
  enabled?: boolean;
  error?: string;
  datasetsDir: string;
  datasets: string[];
  trainerRoles: Array<'runner' | 'optimize' | 'judge'>;
  projectReadOnly: boolean;
  settings: { providers: ProviderView[]; roles: Record<string, RoleView> };
}

export const pct = (x: number | null | undefined): string => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(0)}%`);
export const when = (iso: string): string => iso.slice(0, 16).replace('T', ' ');

export interface DiffItem { kind: 'same' | 'add' | 'del' | 'gap'; text?: string; hidden?: number }

/** A diff as the review screen shows it: green added, red removed, long unchanged stretches folded. */
export function DiffView({ diff, empty = 'No difference.' }: { diff: DiffItem[]; empty?: string }) {
  if (!diff.some((l) => l.kind === 'add' || l.kind === 'del')) return <p style={muted}>{empty}</p>;
  return (
    <pre style={{ backgroundColor: '#0f172a', borderRadius: '0.375rem', padding: '0.5rem 0', margin: 0, fontSize: '0.78rem', lineHeight: 1.45, overflowX: 'auto', maxHeight: '28rem' }}>
      {diff.map((l, i) =>
        l.kind === 'gap' ? (
          <div key={i} style={{ color: '#64748b', padding: '0 0.75rem', fontStyle: 'italic' }}>… {l.hidden} unchanged line(s)</div>
        ) : (
          <div key={i} style={{ padding: '0 0.75rem', backgroundColor: l.kind === 'add' ? 'rgba(74,222,128,0.12)' : l.kind === 'del' ? 'rgba(248,113,113,0.14)' : 'transparent', color: l.kind === 'add' ? '#bbf7d0' : l.kind === 'del' ? '#fecaca' : '#94a3b8', whiteSpace: 'pre-wrap' }}>
            {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}
            {l.text}
          </div>
        ),
      )}
    </pre>
  );
}

export interface CurvePoint { label: string; value: number; kind: 'baseline' | 'accepted' | 'rejected' }

/** Val score per step: the line follows the best document so far, a dot is a candidate (green accepted, red rejected). */
export function ValCurve({ points }: { points: CurvePoint[] }) {
  const W = 520;
  const H = 150;
  const pad = { l: 36, r: 12, t: 12, b: 26 };
  const x = (i: number): number => pad.l + (points.length <= 1 ? 0 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (v: number): number => pad.t + (1 - v) * (H - pad.t - pad.b);
  let best = points[0]?.value ?? 0;
  const line = points.map((p, i) => {
    if (p.kind !== 'rejected') best = p.value;
    return `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(best).toFixed(1)}`;
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Validation score per step" style={{ width: '100%', maxWidth: W, height: 'auto' }}>
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#334155" strokeWidth={1} />
          <text x={pad.l - 6} y={y(v) + 4} fill="#94a3b8" fontSize={10} textAnchor="end">{Math.round(v * 100)}%</text>
        </g>
      ))}
      <path d={line.join(' ')} fill="none" stroke={COLOR.line} strokeWidth={2} />
      {points.map((p, i) => (
        <g key={i}>
          <circle cx={x(i)} cy={y(p.value)} r={4} fill={p.kind === 'rejected' ? COLOR.bad : p.kind === 'accepted' ? COLOR.good : COLOR.line}><title>{`${p.label}: ${pct(p.value)} (${p.kind})`}</title></circle>
          <text x={x(i)} y={H - 8} fill="#94a3b8" fontSize={10} textAnchor="middle">{p.label}</text>
        </g>
      ))}
    </svg>
  );
}
