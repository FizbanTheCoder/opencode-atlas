'use client';

import { useMemo, useState } from 'react';
import type { AtlasGraph, AtlasNode } from 'opencode-atlas';
import { KIND_STYLE, STATUS_COLOR, coverageReport, displayLabel, vscodeLink } from '../../lib/atlas-client';
import { ActionStatus, Muted, Section, type ActionState } from './NodePanel';

interface Props {
  graph: AtlasGraph;
  projectRoot: string;
  hasRuntime: boolean;
  runtimeSource?: string;
  onSelect: (id: string) => void;
  onGenerateStub: (node: AtlasNode) => void;
  stubState: ActionState;
  stubTarget: string | null;
  /** False for the synthetic demo graph (no project on disk). */
  canGenerate: boolean;
}

/** Coverage table per group/kind + the list of uncovered elements with a "Generate eval stub" button. */
export default function CoveragePanel({ graph, projectRoot, hasRuntime, runtimeSource, onSelect, onGenerateStub, stubState, stubTarget, canGenerate }: Props) {
  const [by, setBy] = useState<'group' | 'kind'>('group');
  const report = useMemo(() => coverageReport(graph, by), [graph, by]);
  const t = report.totals;
  const pctColor = t.pct >= 80 ? STATUS_COLOR.covered : t.pct >= 50 ? STATUS_COLOR.warning : STATUS_COLOR.failing;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem', fontSize: '0.85rem' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.6rem', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '1.8rem', fontWeight: 700, color: pctColor }}>{t.pct}%</span>
        <span style={{ color: '#cbd5e1' }}>
          covered · {t.covered}/{t.total} agents, commands, skills
        </span>
        <span style={{ color: STATUS_COLOR.uncovered }}>{t.uncovered.length} uncovered</span>
        <span style={{ color: t.failing ? STATUS_COLOR.failing : '#64748b' }}>{t.failing} failing</span>
        <span style={{ color: t.neverInvoked ? STATUS_COLOR.warning : '#64748b' }}>{t.neverInvoked} never-invoked</span>
      </div>
      {!hasRuntime && (
        <div style={{ backgroundColor: '#1e293b', border: `1px solid ${STATUS_COLOR.warning}`, borderRadius: '0.375rem', padding: '0.5rem 0.7rem', color: '#fbbf24', fontSize: '0.78rem', lineHeight: 1.45 }}>
          No runtime / eval data for this project — every agent, command and skill counts as uncovered and no invocation counts are shown. Export it with
          <code style={{ display: 'block', color: '#e2e8f0', marginTop: '0.3rem' }}>agent-eval export-atlas --project &lt;path&gt; --out &lt;path&gt;/atlas-runtime.json</code>
          (S5a) and reload; the map also looks in <code>out/atlas-runtime.json</code>.
        </div>
      )}
      {hasRuntime && runtimeSource && <Muted>runtime: {runtimeSource}</Muted>}

      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
        <span style={{ color: '#64748b', fontSize: '0.75rem' }}>by</span>
        {(['group', 'kind'] as const).map((b) => (
          <button key={b} onClick={() => setBy(b)} style={{ background: by === b ? '#334155' : '#0f172a', color: '#e2e8f0', border: '1px solid #334155', borderRadius: '0.25rem', padding: '0.1rem 0.5rem', fontSize: '0.75rem', cursor: 'pointer' }}>
            {b}
          </button>
        ))}
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
        <thead>
          <tr style={{ color: '#94a3b8', textAlign: 'right' }}>
            <th style={{ ...th, textAlign: 'left' }}>{by}</th>
            <th style={th}>total</th>
            <th style={th}>covered</th>
            <th style={th}>%</th>
            <th style={th} title="last eval run not 100 % green">failing</th>
            <th style={th} title="declared-never-invoked issues">never-inv.</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r) => (
            <tr key={r.key} style={{ borderTop: '1px solid #1e293b', textAlign: 'right' }}>
              <td style={{ ...td, textAlign: 'left', color: '#38bdf8' }}>{r.key}</td>
              <td style={td}>{r.total}</td>
              <td style={td}>{r.covered}</td>
              <td style={{ ...td, color: r.pct >= 80 ? STATUS_COLOR.covered : r.pct >= 50 ? STATUS_COLOR.warning : STATUS_COLOR.failing, fontWeight: 600 }}>{r.pct}%</td>
              <td style={{ ...td, color: r.failing ? STATUS_COLOR.failing : '#64748b' }}>{r.failing}</td>
              <td style={{ ...td, color: r.neverInvoked ? STATUS_COLOR.warning : '#64748b' }}>{r.neverInvoked}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {t.failingNodes.length > 0 && (
        <Section title={`Failing (${t.failingNodes.length})`} accent={STATUS_COLOR.failing}>
          {t.failingNodes.map((n) => (
            <NodeLine key={n.id} node={n} projectRoot={projectRoot} onSelect={onSelect} />
          ))}
        </Section>
      )}

      <Section title={`Uncovered (${t.uncovered.length})`} accent={STATUS_COLOR.uncovered}>
        {t.uncovered.length === 0 ? (
          <Muted>Everything coverable has at least one eval spec.</Muted>
        ) : (
          t.uncovered.map((n) => (
            <NodeLine key={n.id} node={n} projectRoot={projectRoot} onSelect={onSelect}>
              {canGenerate && <button
                onClick={() => onGenerateStub(n)}
                disabled={stubState.status === 'busy'}
                style={{ backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '0.25rem', padding: '0.15rem 0.5rem', fontSize: '0.7rem', cursor: 'pointer', marginLeft: 'auto', flexShrink: 0 }}
                title="Write evals/<name>.eval.yaml (same stub as agent-eval init --from-opencode)"
              >
                Generate eval stub
              </button>}
            </NodeLine>
          ))
        )}
        {stubTarget && <ActionStatus state={stubState} />}
      </Section>
    </div>
  );
}

function NodeLine({ node, projectRoot, onSelect, children }: { node: AtlasNode; projectRoot: string; onSelect: (id: string) => void; children?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.2rem 0', borderBottom: '1px solid #1e293b' }}>
      <span style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: KIND_STYLE[node.kind].color, flexShrink: 0 }} />
      <button onClick={() => onSelect(node.id)} style={{ background: 'none', border: 'none', color: '#e2e8f0', cursor: 'pointer', padding: 0, fontSize: '0.8rem', textAlign: 'left' }} title={node.id}>
        {displayLabel(node)}
      </button>
      {node.path && (
        <a href={vscodeLink(projectRoot, node.path)} style={{ color: '#64748b', fontFamily: 'monospace', fontSize: '0.68rem', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={node.path}>
          {node.path}
        </a>
      )}
      {children}
    </div>
  );
}

const th: React.CSSProperties = { padding: '0.2rem 0.4rem', fontWeight: 500 };
const td: React.CSSProperties = { padding: '0.25rem 0.4rem', color: '#e2e8f0' };
