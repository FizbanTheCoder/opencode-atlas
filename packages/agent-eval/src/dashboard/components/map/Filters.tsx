'use client';

import { ALL_KINDS, ALL_SOURCES, DEFAULT_FILTERS, KIND_STYLE, NO_GROUP, STATUS_COLOR, type EdgeSourceEx, type MapFilters } from '../../lib/atlas-client';
import type { NodeKind } from 'opencode-atlas';

interface Props {
  filters: MapFilters;
  groups: string[];
  /** Node counts per kind / group in the unfiltered graph (chip badges). */
  kindCounts: Record<string, number>;
  groupCounts: Record<string, number>;
  problemCount: number;
  uncoveredCount: number;
  /** Nodes that are only indirectly tested (S10) or only have a stub (S22) — shown on the "include indirect/stub" chip next to "only uncovered". */
  indirectCount: number;
  onChange: (next: MapFilters) => void;
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Filter bar; the state itself lives in the URL (see app/map/page.tsx). */
export default function Filters({ filters, groups, kindCounts, groupCounts, problemCount, uncoveredCount, indirectCount, onChange }: Props) {
  const isDefault = JSON.stringify(filters) === JSON.stringify(DEFAULT_FILTERS);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '0.6rem 0.9rem' }}>
      <div style={rowStyle}>
        <span style={labelStyle}>Kind</span>
        {ALL_KINDS.filter((k) => (kindCounts[k] ?? 0) > 0).map((k) => (
          <Chip key={k} active={filters.kinds.includes(k)} color={KIND_STYLE[k].color} onClick={() => onChange({ ...filters, kinds: toggle<NodeKind>(filters.kinds, k) })}>
            {KIND_STYLE[k].label} <Count n={kindCounts[k] ?? 0} />
          </Chip>
        ))}
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>Group</span>
        {groups.map((g) => (
          <Chip key={g} active={filters.groups.includes(g)} color="#38bdf8" onClick={() => onChange({ ...filters, groups: toggle(filters.groups, g) })}>
            {g === NO_GROUP ? <i>{g}</i> : g} <Count n={groupCounts[g] ?? 0} />
          </Chip>
        ))}
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>Edges</span>
        {ALL_SOURCES.map((s) => (
          <Chip
            key={s}
            active={filters.sources.includes(s)}
            color={s === 'runtime' ? STATUS_COLOR.runtimeEdge : s === 'llm' ? STATUS_COLOR.llmEdge : STATUS_COLOR.staticEdge}
            onClick={() => onChange({ ...filters, sources: toggle<EdgeSourceEx>(filters.sources, s) })}
          >
            {s}
          </Chip>
        ))}
        <span style={{ width: '1rem' }} />
        <Chip active={filters.onlyProblems} color={STATUS_COLOR.error} onClick={() => onChange({ ...filters, onlyProblems: !filters.onlyProblems })} title="Nodes with lint / overlay issues plus their direct neighbours">
          only problems <Count n={problemCount} />
        </Chip>
        <Chip active={filters.onlyUncovered} color={STATUS_COLOR.uncovered} onClick={() => onChange({ ...filters, onlyUncovered: !filters.onlyUncovered })} title="Agents, commands and skills without any eval spec">
          only uncovered <Count n={uncoveredCount} />
        </Chip>
        {filters.onlyUncovered && (
          <Chip active={filters.includeIndirect} color={STATUS_COLOR.indirect} onClick={() => onChange({ ...filters, includeIndirect: !filters.includeIndirect })} title="Also show nodes that have no real spec of their own: expected by another spec only (indirect) or covered by a smoke stub only (stub)">
            include indirect/stub <Count n={indirectCount} />
          </Chip>
        )}
        <input
          value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          placeholder="Search by name…"
          aria-label="Search nodes by name"
          style={{ marginLeft: 'auto', backgroundColor: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.3rem 0.6rem', fontSize: '0.85rem', minWidth: 200 }}
        />
        <button
          onClick={() => onChange(DEFAULT_FILTERS)}
          disabled={isDefault}
          style={{ background: 'transparent', color: isDefault ? '#475569' : '#94a3b8', border: '1px solid #334155', borderRadius: '0.375rem', padding: '0.25rem 0.6rem', cursor: isDefault ? 'default' : 'pointer', fontSize: '0.8rem' }}
        >
          Reset
        </button>
      </div>
    </div>
  );
}

const rowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem' };
const labelStyle: React.CSSProperties = { color: '#64748b', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', width: 44, flexShrink: 0 };

function Count({ n }: { n: number }) {
  return <span style={{ opacity: 0.7, fontSize: '0.7rem' }}>{n}</span>;
}

export function Chip({ active, color, onClick, children, title }: { active: boolean; color: string; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.3rem',
        padding: '0.15rem 0.55rem',
        borderRadius: '9999px',
        fontSize: '0.78rem',
        cursor: 'pointer',
        border: `1px solid ${active ? color : '#334155'}`,
        backgroundColor: active ? `${color}33` : '#0f172a',
        color: active ? '#f1f5f9' : '#cbd5e1',
      }}
    >
      <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: color, flexShrink: 0 }} />
      {children}
    </button>
  );
}
