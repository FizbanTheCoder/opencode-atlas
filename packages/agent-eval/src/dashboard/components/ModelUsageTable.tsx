'use client';

import { aggregateModelUsage, type ModelUsageRow, type ModelUsageSource } from '../lib/model-usage';

const th: React.CSSProperties = {
  padding: '0.5rem 0.65rem',
  textAlign: 'left',
  color: '#94a3b8',
  fontSize: '0.72rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  borderBottom: '1px solid #334155',
};

const td: React.CSSProperties = {
  padding: '0.45rem 0.65rem',
  borderBottom: '1px solid #1e293b',
  fontSize: '0.8rem',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

function pct(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

function ShareBar({ share }: { share: number }) {
  const width = Math.max(0, Math.min(100, share * 100));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: '6.5rem' }}>
      <div
        style={{
          flex: 1,
          height: 6,
          backgroundColor: '#0f172a',
          borderRadius: 999,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${width}%`,
            height: '100%',
            backgroundColor: '#38bdf8',
          }}
        />
      </div>
      <span style={{ color: '#94a3b8', minWidth: '2.4rem' }}>{pct(share)}</span>
    </div>
  );
}

export function ModelUsageTable({
  traces,
  fallback,
  title = 'Models & cost',
}: {
  traces: ModelUsageSource[] | ModelUsageSource[][];
  fallback?: { agent?: string; model?: string; tokens?: { input: number; output: number }; cost?: number };
  title?: string;
}) {
  const rows: ModelUsageRow[] = aggregateModelUsage(traces, fallback);
  if (rows.length === 0) return null;

  return (
    <div style={{ marginTop: '0.75rem' }}>
      <h4
        style={{
          color: '#94a3b8',
          fontSize: '0.8rem',
          margin: '0 0 0.5rem',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        }}
      >
        {title}
      </h4>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#1e293b', borderRadius: '0.375rem' }}>
          <thead>
            <tr>
              <th style={th}>Agent</th>
              <th style={th}>Model</th>
              <th style={th}>Calls</th>
              <th style={th}>Tokens (in / out)</th>
              <th style={th}>Cost</th>
              <th style={th}>Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.agent}:${r.model}`}>
                <td style={{ ...td, color: '#e2e8f0' }}>{r.agent}</td>
                <td style={{ ...td, color: '#7dd3fc' }}>{r.model}</td>
                <td style={{ ...td, color: '#cbd5e1' }}>{r.calls}</td>
                <td style={{ ...td, color: '#cbd5e1' }}>
                  {r.inputTokens.toLocaleString()} / {r.outputTokens.toLocaleString()}
                </td>
                <td style={{ ...td, color: '#e2e8f0' }}>${r.cost.toFixed(4)}</td>
                <td style={td}>
                  <ShareBar share={r.share} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
