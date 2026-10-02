'use client';

import { useMemo, useState } from 'react';
import type { AtlasGraph, AtlasNode } from 'opencode-atlas';
import { KIND_STYLE, STATUS_COLOR, coverageReport, displayLabel, nodeEvals, vscodeLink } from '../../lib/atlas-client';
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

/**
 * Coverage table per group/kind (covered = own spec · indirect = only expected by another spec · uncovered) + the lists
 * of failing, uncovered and indirect-only elements, each with a "Generate eval stub" button where a spec is missing.
 */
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
          own specs · {t.covered}/{t.total} agents, commands, skills
        </span>
        <span style={{ color: t.stub ? STATUS_COLOR.stub : '#64748b' }} title="Only a smoke stub of its own (every case tagged stub) — proves invocation, not behaviour; not counted as covered">
          {t.stub} stub
        </span>
        <span style={{ color: t.indirect ? STATUS_COLOR.indirect : '#64748b' }} title="No spec of its own, expected by another spec (expect_* / parent) — not counted as covered">
          {t.indirect} indirect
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
            <th style={th} title="real spec of its own">covered</th>
            <th style={th} title="only a smoke stub of its own">stub</th>
            <th style={th} title="no spec of its own, expected by another spec">indirect</th>
            <th style={th}>uncovered</th>
            <th style={th} title="own specs / total">%</th>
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
              <td style={{ ...td, color: r.stub ? STATUS_COLOR.stub : '#64748b' }}>{r.stub}</td>
              <td style={{ ...td, color: r.indirect ? STATUS_COLOR.indirect : '#64748b' }}>{r.indirect}</td>
              <td style={{ ...td, color: r.uncovered.length ? '#e2e8f0' : '#64748b' }}>{r.uncovered.length}</td>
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
          <Muted>Everything coverable has at least one eval spec{t.indirect ? ` (${t.indirect} only indirectly — see below)` : ''}{t.stub ? ` (${t.stub} only a stub — see below)` : ''}.</Muted>
        ) : (
          t.uncovered.map((n) => (
            <NodeLine key={n.id} node={n} projectRoot={projectRoot} onSelect={onSelect}>
              {canGenerate && <StubButton onClick={() => onGenerateStub(n)} busy={stubState.status === 'busy'} />}
            </NodeLine>
          ))
        )}
        {stubTarget && !t.indirectNodes.some((n) => n.id === stubTarget) && <ActionStatus state={stubState} />}
      </Section>

      {t.indirectNodes.length > 0 && (
        <Section title={`Indirect only (${t.indirectNodes.length})`} accent={STATUS_COLOR.indirect}>
          <Muted>No spec of their own — another spec expects them (expect_subagents / expect_skills / expect_commands, parent). Tested only through the orchestrator; not counted as covered.</Muted>
          {t.indirectNodes.map((n) => (
            <NodeLine key={n.id} node={n} projectRoot={projectRoot} onSelect={onSelect}>
              <span style={{ color: STATUS_COLOR.indirect, fontSize: '0.68rem', whiteSpace: 'nowrap' }} title={(nodeEvals(n)?.indirectSpecs ?? []).join('\n')}>
                via {(nodeEvals(n)?.indirectSpecs ?? []).map((s) => s.replace(/^.*[\\/]/, '')).join(', ') || 'another spec'}
              </span>
              {canGenerate && <StubButton onClick={() => onGenerateStub(n)} busy={stubState.status === 'busy'} />}
            </NodeLine>
          ))}
          {stubTarget && t.indirectNodes.some((n) => n.id === stubTarget) && <ActionStatus state={stubState} />}
        </Section>
      )}

      {t.stubNodes.length > 0 && (
        <Section title={`Stub only (${t.stubNodes.length})`} accent={STATUS_COLOR.stub}>
          <Muted>Only a smoke stub (every test case tagged <code>stub</code>). A stub proves the element can be invoked, not that it behaves — replace the stub prompt with a real scenario. Not counted as covered; its declared calls stay unverified (info), not dead.</Muted>
          {t.stubNodes.map((n) => (
            <NodeLine key={n.id} node={n} projectRoot={projectRoot} onSelect={onSelect}>
              <span style={{ color: STATUS_COLOR.stub, fontSize: '0.68rem', whiteSpace: 'nowrap' }} title={(nodeEvals(n)?.specs ?? []).join('\n')}>
                stub {(nodeEvals(n)?.specs ?? []).map((s) => s.replace(/^.*[\\/]/, '')).join(', ')}
              </span>
            </NodeLine>
          ))}
        </Section>
      )}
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

function StubButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      style={{ backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '0.25rem', padding: '0.15rem 0.5rem', fontSize: '0.7rem', cursor: 'pointer', marginLeft: 'auto', flexShrink: 0 }}
      title="Write evals/<name>.eval.yaml (same stub as agent-eval init --from-opencode)"
    >
      Generate eval stub
    </button>
  );
}

const th: React.CSSProperties = { padding: '0.2rem 0.4rem', fontWeight: 500 };
const td: React.CSSProperties = { padding: '0.25rem 0.4rem', color: '#e2e8f0' };
