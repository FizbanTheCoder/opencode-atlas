'use client';

import type { AtlasGraph, AtlasNode, LintIssue } from 'opencode-atlas';
import {
  KIND_STYLE,
  STATUS_COLOR,
  coverageState,
  displayLabel,
  nodeEvals,
  nodeIsIndirect,
  nodeRuntime,
  parseEvidence,
  sortIssuesBySeverity,
  vscodeLink,
  type OverlayEdge,
} from '../../lib/atlas-client';

export type ActionState = { status: 'idle' } | { status: 'busy' } | { status: 'ok'; message: string; href?: string } | { status: 'error'; message: string };

interface Props {
  graph: AtlasGraph;
  node: AtlasNode;
  issues: LintIssue[];
  projectRoot: string;
  onSelect: (id: string) => void;
  onRunEvals: (node: AtlasNode) => void;
  runState: ActionState;
  onGenerateStub: (node: AtlasNode) => void;
  stubState: ActionState;
  /** False for the synthetic demo graph (no project on disk → no runs, no stubs). */
  canAct: boolean;
}

const META_KEYS = ['mode', 'model', 'temperature', 'hidden', 'shortName', 'language', 'hooks', 'exists', 'declared', 'nonStandardFields', 'unresolvedPaths', 'suggestedGroup', 'llmSummary'];

function formatMeta(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

/** Right-hand panel for the clicked node: frontmatter, relations with evidence, issues, runtime, evals, actions. */
export default function NodePanel({ graph, node, issues, projectRoot, onSelect, onRunEvals, runState, onGenerateStub, stubState, canAct }: Props) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = graph.edges as OverlayEdge[];
  const outgoing = edges.filter((e) => e.from === node.id);
  const incoming = edges.filter((e) => e.to === node.id);
  const cov = coverageState(node);
  const rt = nodeRuntime(node);
  const ev = nodeEvals(node);
  const indirect = nodeIsIndirect(node);
  /** No spec of its own (uncovered or indirect) → the useful action is a stub, not a run. */
  const needsSpec = cov === 'uncovered' || indirect;
  const permission = node.meta['permission'];
  const kindStyle = KIND_STYLE[node.kind];
  const coverable = cov !== 'n/a';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', fontSize: '0.85rem' }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span style={{ backgroundColor: kindStyle.color, color: '#fff', borderRadius: '0.25rem', padding: '0.1rem 0.45rem', fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase' }}>{kindStyle.label}</span>
          <strong style={{ fontSize: '1rem', color: '#f1f5f9', wordBreak: 'break-all' }}>{node.name}</strong>
          {coverable && <CoverageBadge state={cov} />}
        </div>
        {node.path && (
          <div style={{ marginTop: '0.3rem' }}>
            <a href={vscodeLink(projectRoot, node.path)} style={pathLink} title="Open in VS Code">
              {node.path}
            </a>
          </div>
        )}
        {node.group && <div style={{ color: '#94a3b8', marginTop: '0.2rem' }}>group: <span style={{ color: '#38bdf8' }}>{node.group}</span></div>}
        {node.summary && <p style={{ color: '#cbd5e1', margin: '0.5rem 0 0', lineHeight: 1.45 }}>{node.summary}</p>}
      </div>

      {/* Actions */}
      {coverable && canAct && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {needsSpec ? (
              <ActionButton color="#2563eb" busy={stubState.status === 'busy'} onClick={() => onGenerateStub(node)}>
                Generate eval stub
              </ActionButton>
            ) : (
              <ActionButton color="#16a34a" busy={runState.status === 'busy'} onClick={() => onRunEvals(node)}>
                Run evals for this node
              </ActionButton>
            )}
          </div>
          <ActionStatus state={needsSpec ? stubState : runState} />
        </div>
      )}

      {/* Issues */}
      <Section title={`Issues (${issues.length})`} accent={issues.length ? (issues.some((i) => i.severity === 'error') ? STATUS_COLOR.error : STATUS_COLOR.warning) : undefined}>
        {issues.length === 0 ? (
          <Muted>No lint or overlay issues on this node.</Muted>
        ) : (
          sortIssuesBySeverity(issues).map((i, idx) => <IssueRow key={idx} issue={i} projectRoot={projectRoot} />)
        )}
      </Section>

      {/* Frontmatter / meta */}
      <Section title="Frontmatter & meta">
        <dl style={dl}>
          {META_KEYS.filter((k) => node.meta[k] !== undefined).map((k) => (
            <Row key={k} k={k} v={formatMeta(node.meta[k])} />
          ))}
          {permission !== undefined && (
            <>
              <dt style={dt}>permission</dt>
              <dd style={dd}>
                <pre style={pre}>{JSON.stringify(permission, null, 1)}</pre>
              </dd>
            </>
          )}
          {Object.keys(node.meta).filter((k) => !META_KEYS.includes(k) && !['permission', 'runtime', 'evals'].includes(k)).map((k) => (
            <Row key={k} k={k} v={formatMeta(node.meta[k])} />
          ))}
        </dl>
      </Section>

      {/* Runtime */}
      <Section title="Runtime (agent-eval runs)">
        {rt ? (
          <dl style={dl}>
            <Row k="invocations" v={String(rt.invocations)} />
            {rt.lastSeen && <Row k="last seen" v={rt.lastSeen} />}
            {rt.runIds?.length ? (
              <>
                <dt style={dt}>runs</dt>
                <dd style={dd}>
                  {rt.runIds.slice(0, 8).map((id) => (
                    <a key={id} href={`/runs/${encodeURIComponent(id)}`} style={{ ...pathLink, display: 'inline-block', marginRight: '0.4rem' }}>
                      {id.slice(0, 8)}
                    </a>
                  ))}
                  {rt.runIds.length > 8 && <Muted>+{rt.runIds.length - 8} more</Muted>}
                </dd>
              </>
            ) : null}
          </dl>
        ) : (
          <Muted>Never observed in a run window (no runtime data or 0 invocations).</Muted>
        )}
      </Section>

      {/* Evals */}
      {coverable && (
        <Section title="Evals" accent={cov === 'failing' ? STATUS_COLOR.failing : cov === 'uncovered' ? STATUS_COLOR.uncovered : cov === 'indirect' ? STATUS_COLOR.indirect : cov === 'stub' ? STATUS_COLOR.stub : STATUS_COLOR.covered}>
          {cov === 'stub' && (
            <div style={{ color: STATUS_COLOR.stub, fontSize: '0.78rem', marginBottom: '0.4rem' }}>
              ◌ stub only — every test case is tagged <code>stub</code>: it proves this {node.kind} can be invoked, not that it behaves. Not counted as covered; replace the stub prompt with a real scenario.
            </div>
          )}
          {ev && indirect ? (
            <dl style={dl}>
              <dt style={dt}>state</dt>
              <dd style={{ ...dd, color: STATUS_COLOR.indirect }}>
                indirect only — no spec targets this {node.kind}; it is expected by the spec{(ev.indirectSpecs?.length ?? 0) === 1 ? '' : 's'} below (expect_* / parent), so its behaviour is tested only through the orchestrator.
              </dd>
              <dt style={dt}>expected by</dt>
              <dd style={dd}>
                {ev.indirectSpecs?.length ? (
                  ev.indirectSpecs.map((s) => (
                    <div key={s}>
                      <a href={vscodeLink(projectRoot, s)} style={pathLink}>{s}</a>
                    </div>
                  ))
                ) : (
                  <Muted>another spec (not named by the export)</Muted>
                )}
              </dd>
              {ev.lastRun ? (
                <>
                  <dt style={dt}>last run of that spec</dt>
                  <dd style={dd}>
                    <a href={`/runs/${encodeURIComponent(ev.lastRun.runId)}`} style={{ ...pathLink, color: ev.lastRun.status === 'pass' && ev.lastRun.passRate >= 1 ? STATUS_COLOR.covered : STATUS_COLOR.failing, fontWeight: 600 }}>
                      {ev.lastRun.status.toUpperCase()} · {Math.round(ev.lastRun.passRate * 100)}% cases
                    </a>
                    {ev.lastRun.timestamp && <div style={{ color: '#64748b', fontSize: '0.75rem' }}>{ev.lastRun.timestamp}</div>}
                  </dd>
                </>
              ) : (
                <Row k="last run" v="never run" />
              )}
            </dl>
          ) : ev && ev.specs.length ? (
            <dl style={dl}>
              <dt style={dt}>specs</dt>
              <dd style={dd}>
                {ev.specs.map((s) => (
                  <div key={s}>
                    <a href={vscodeLink(projectRoot, s)} style={pathLink}>{s}</a>
                  </div>
                ))}
              </dd>
              {ev.indirectSpecs && ev.indirectSpecs.length > 0 && (
                <>
                  <dt style={dt}>also expected by</dt>
                  <dd style={dd}>
                    {ev.indirectSpecs.map((s) => (
                      <div key={s}>
                        <a href={vscodeLink(projectRoot, s)} style={pathLink}>{s}</a>
                      </div>
                    ))}
                  </dd>
                </>
              )}
              <Row k="cases" v={String(ev.cases)} />
              {ev.lastRun ? (
                <>
                  <dt style={dt}>last run</dt>
                  <dd style={dd}>
                    <a href={`/runs/${encodeURIComponent(ev.lastRun.runId)}`} style={{ ...pathLink, color: ev.lastRun.status === 'pass' && ev.lastRun.passRate >= 1 ? STATUS_COLOR.covered : STATUS_COLOR.failing, fontWeight: 600 }}>
                      {ev.lastRun.status.toUpperCase()} · {Math.round(ev.lastRun.passRate * 100)}% cases
                    </a>
                    {ev.lastRun.timestamp && <div style={{ color: '#64748b', fontSize: '0.75rem' }}>{ev.lastRun.timestamp}</div>}
                  </dd>
                </>
              ) : (
                <Row k="last run" v="never run" />
              )}
            </dl>
          ) : (
            <Muted>No eval spec targets this {node.kind}. A prompt change here is unverified.</Muted>
          )}
        </Section>
      )}

      {/* Relations */}
      <Section title={`Outgoing (${outgoing.length})`}>
        {outgoing.length === 0 ? <Muted>none</Muted> : outgoing.map((e, i) => <EdgeRow key={i} edge={e} other={byId.get(e.to)} direction="out" projectRoot={projectRoot} onSelect={onSelect} />)}
      </Section>
      <Section title={`Incoming (${incoming.length})`}>
        {incoming.length === 0 ? <Muted>none</Muted> : incoming.map((e, i) => <EdgeRow key={i} edge={e} other={byId.get(e.from)} direction="in" projectRoot={projectRoot} onSelect={onSelect} />)}
      </Section>
    </div>
  );
}

export function CoverageBadge({ state }: { state: 'covered' | 'stub' | 'indirect' | 'uncovered' | 'failing' | 'n/a' }) {
  if (state === 'n/a') return null;
  const color = state === 'covered' ? STATUS_COLOR.covered : state === 'failing' ? STATUS_COLOR.failing : state === 'indirect' ? STATUS_COLOR.indirect : state === 'stub' ? STATUS_COLOR.stub : STATUS_COLOR.uncovered;
  const text = state === 'covered' ? '✓ covered' : state === 'failing' ? '✗ eval failing' : state === 'indirect' ? '◐ indirect only' : state === 'stub' ? '◌ stub only' : '○ no eval';
  return <span style={{ color, border: `1px solid ${color}`, borderRadius: '9999px', padding: '0.05rem 0.5rem', fontSize: '0.7rem', fontWeight: 600 }}>{text}</span>;
}

export function IssueRow({ issue, projectRoot, onSelect }: { issue: LintIssue; projectRoot: string; onSelect?: (id: string) => void }) {
  const color = issue.severity === 'error' ? STATUS_COLOR.error : issue.severity === 'warning' ? STATUS_COLOR.warning : STATUS_COLOR.info;
  return (
    <div
      style={{ borderLeft: `3px solid ${color}`, padding: '0.3rem 0.5rem', marginBottom: '0.35rem', backgroundColor: '#0f172a', borderRadius: '0 0.25rem 0.25rem 0', cursor: onSelect && issue.nodeId ? 'pointer' : 'default' }}
      onClick={() => onSelect && issue.nodeId && onSelect(issue.nodeId)}
      title={onSelect && issue.nodeId ? 'Click to centre the node' : undefined}
    >
      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ color, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase' }}>{issue.severity}</span>
        <code style={{ color: '#94a3b8', fontSize: '0.75rem' }}>{issue.rule}</code>
        {issue.nodeId && onSelect && <span style={{ color: '#38bdf8', fontSize: '0.75rem' }}>{issue.nodeId}</span>}
      </div>
      <div style={{ color: '#e2e8f0', lineHeight: 1.4 }}>{issue.message}</div>
      {issue.path && (
        <a href={vscodeLink(projectRoot, issue.path, issue.line)} style={{ ...pathLink, fontSize: '0.72rem' }} onClick={(e) => e.stopPropagation()}>
          {issue.path}
          {issue.line ? `:${issue.line}` : ''}
        </a>
      )}
    </div>
  );
}

function EdgeRow({ edge, other, direction, projectRoot, onSelect }: { edge: OverlayEdge; other: AtlasNode | undefined; direction: 'in' | 'out'; projectRoot: string; onSelect: (id: string) => void }) {
  const ev = parseEvidence(edge.evidence);
  const srcColor = edge.source === 'runtime' ? STATUS_COLOR.runtimeEdge : edge.source === 'llm' ? STATUS_COLOR.llmEdge : STATUS_COLOR.staticEdge;
  const never = !!edge.meta?.neverInvoked;
  const otherId = direction === 'out' ? edge.to : edge.from;
  return (
    <div style={{ padding: '0.3rem 0', borderBottom: '1px solid #1e293b' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
        <span style={{ color: '#64748b' }}>{direction === 'out' ? '→' : '←'}</span>
        <span style={{ color: '#94a3b8', fontSize: '0.75rem' }}>{edge.kind}</span>
        <button onClick={() => onSelect(otherId)} style={{ background: 'none', border: 'none', color: other ? KIND_STYLE[other.kind].color : '#94a3b8', cursor: 'pointer', padding: 0, fontSize: '0.85rem', fontWeight: 600, textAlign: 'left' }} title={otherId}>
          {other ? displayLabel(other) : otherId}
        </button>
        <span style={{ color: srcColor, fontSize: '0.68rem', border: `1px solid ${srcColor}`, borderRadius: '9999px', padding: '0 0.4rem' }}>{edge.source}</span>
        {edge.source !== 'static' && <span style={{ color: '#64748b', fontSize: '0.7rem' }}>conf {edge.confidence}</span>}
        {edge.meta?.runtime && <span style={{ color: STATUS_COLOR.runtimeEdge, fontSize: '0.7rem' }}>×{edge.meta.runtime.invocations} runs</span>}
        {never && <span style={{ color: STATUS_COLOR.warning, fontSize: '0.7rem' }}>never invoked</span>}
        {edge.rule && <span style={{ color: '#475569', fontSize: '0.68rem' }}>{edge.rules?.join('+') ?? edge.rule}</span>}
      </div>
      {ev && (
        <div style={{ marginLeft: '1rem', marginTop: '0.15rem', fontSize: '0.75rem' }}>
          {ev.path ? (
            <a href={vscodeLink(projectRoot, ev.path, ev.line)} style={pathLink} title="Open evidence in VS Code">
              {ev.path}:{ev.line}
            </a>
          ) : null}
          <div style={{ color: '#94a3b8', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{ev.text}</div>
        </div>
      )}
    </div>
  );
}

function ActionButton({ color, busy, onClick, children }: { color: string; busy: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} disabled={busy} style={{ backgroundColor: busy ? '#334155' : color, color: '#fff', border: 'none', borderRadius: '0.375rem', padding: '0.4rem 0.8rem', cursor: busy ? 'default' : 'pointer', fontWeight: 600, fontSize: '0.8rem' }}>
      {busy ? 'Working…' : children}
    </button>
  );
}

export function ActionStatus({ state }: { state: ActionState }) {
  if (state.status === 'idle' || state.status === 'busy') return null;
  const color = state.status === 'ok' ? STATUS_COLOR.covered : STATUS_COLOR.error;
  return (
    <div style={{ color, fontSize: '0.78rem' }}>
      {state.message}
      {state.status === 'ok' && state.href && (
        <>
          {' '}
          <a href={state.href} style={{ color: '#38bdf8' }}>open</a>
        </>
      )}
    </div>
  );
}

export function Section({ title, accent, children }: { title: string; accent?: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ color: '#94a3b8', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.3rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
        {accent && <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: accent }} />}
        {title}
      </div>
      {children}
    </div>
  );
}

export function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ color: '#64748b', fontSize: '0.8rem' }}>{children}</div>;
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt style={dt}>{k}</dt>
      <dd style={dd}>{v}</dd>
    </>
  );
}

const dl: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: '0.75rem', rowGap: '0.2rem', margin: 0 };
const dt: React.CSSProperties = { color: '#94a3b8', fontSize: '0.78rem' };
const dd: React.CSSProperties = { margin: 0, color: '#e2e8f0', wordBreak: 'break-word', fontSize: '0.8rem' };
const pre: React.CSSProperties = { margin: 0, fontSize: '0.72rem', color: '#cbd5e1', whiteSpace: 'pre-wrap', backgroundColor: '#0f172a', padding: '0.3rem 0.5rem', borderRadius: '0.25rem' };
const pathLink: React.CSSProperties = { color: '#38bdf8', fontFamily: 'monospace', fontSize: '0.75rem', textDecoration: 'none', wordBreak: 'break-all' };
