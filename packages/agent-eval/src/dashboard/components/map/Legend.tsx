'use client';

import { ALL_KINDS, KIND_STYLE, STATUS_COLOR } from '../../lib/atlas-client';

/** Always-visible legend: node kind (colour + shape), coverage border, edge source, size = invocations. */
export default function Legend({ compact = false }: { compact?: boolean }) {
  return (
    <div
      style={{
        backgroundColor: 'rgba(15, 23, 42, 0.92)',
        border: '1px solid #334155',
        borderRadius: '0.5rem',
        padding: '0.6rem 0.75rem',
        fontSize: '0.72rem',
        color: '#cbd5e1',
        display: 'grid',
        gridTemplateColumns: compact ? '1fr' : 'auto auto',
        columnGap: '1.25rem',
        rowGap: '0.35rem',
        maxWidth: compact ? 220 : 460,
      }}
    >
      <div>
        <div style={sectionTitle}>Node kind (colour + shape)</div>
        {ALL_KINDS.map((k) => (
          <div key={k} style={row}>
            <ShapeSwatch shape={KIND_STYLE[k].shape} color={KIND_STYLE[k].color} outline={k === 'external'} />
            <span>{KIND_STYLE[k].label}</span>
          </div>
        ))}
      </div>
      <div>
        <div style={sectionTitle}>Eval coverage (border)</div>
        <div style={row}><Border color={STATUS_COLOR.covered} /><span>covered — own spec, last run green</span></div>
        <div style={row}><Border color={STATUS_COLOR.indirect} dashed width={3} /><span>indirect only — expected by another spec, no spec of its own</span></div>
        <div style={row}><Border color={STATUS_COLOR.stub} dashed width={2} /><span>stub only — smoke stub (every case tagged <code>stub</code>), proves invocation, not behaviour</span></div>
        <div style={row}><Border color={STATUS_COLOR.uncovered} dashed /><span>no eval spec</span></div>
        <div style={row}><Border color={STATUS_COLOR.failing} width={3} /><span>eval failing (last run not 100 %)</span></div>
        <div style={row}><Halo color={STATUS_COLOR.error} /><span>lint error on node</span></div>
        <div style={row}><Halo color={STATUS_COLOR.warning} /><span>lint warning on node</span></div>
        <div style={{ ...sectionTitle, marginTop: '0.5rem' }}>Edges</div>
        <div style={row}><Line color={STATUS_COLOR.staticEdge} /><span>static (prompt / config, with evidence)</span></div>
        <div style={row}><Line color={STATUS_COLOR.llmEdge} dash="4 3" /><span>llm (enrich, confidence &lt; 1)</span></div>
        <div style={row}><Line color={STATUS_COLOR.runtimeEdge} dash="1.5 3" width={2} /><span>runtime only — undeclared call</span></div>
        <div style={row}><Line color={STATUS_COLOR.neverInvokedEdge} /><span>declared, never invoked in runs</span></div>
        <div style={{ ...sectionTitle, marginTop: '0.5rem' }}>Size / label ×N</div>
        <div style={row}><ShapeSwatch shape="round-rectangle" color="#3987e5" size={14} /><span>bigger = more runtime invocations</span></div>
      </div>
    </div>
  );
}

const sectionTitle: React.CSSProperties = { color: '#94a3b8', fontWeight: 600, marginBottom: '0.25rem', textTransform: 'uppercase', fontSize: '0.65rem', letterSpacing: '0.04em' };
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '0.45rem', lineHeight: 1.5 };

function ShapeSwatch({ shape, color, outline = false, size = 12 }: { shape: string; color: string; outline?: boolean; size?: number }) {
  const s = size;
  const fill = outline ? 'transparent' : color;
  const stroke = outline ? '#94a3b8' : color;
  let el: React.ReactNode;
  switch (shape) {
    case 'ellipse':
      el = <circle cx={s / 2} cy={s / 2} r={s / 2 - 1} fill={fill} stroke={stroke} strokeDasharray={outline ? '2 2' : undefined} />;
      break;
    case 'hexagon':
      el = <polygon points={`${s * 0.25},1 ${s * 0.75},1 ${s - 1},${s / 2} ${s * 0.75},${s - 1} ${s * 0.25},${s - 1} 1,${s / 2}`} fill={fill} stroke={stroke} />;
      break;
    case 'diamond':
      el = <polygon points={`${s / 2},1 ${s - 1},${s / 2} ${s / 2},${s - 1} 1,${s / 2}`} fill={fill} stroke={stroke} />;
      break;
    case 'pentagon':
      el = <polygon points={`${s / 2},1 ${s - 1},${s * 0.4} ${s * 0.8},${s - 1} ${s * 0.2},${s - 1} 1,${s * 0.4}`} fill={fill} stroke={stroke} />;
      break;
    case 'octagon':
      el = <polygon points={`${s * 0.3},1 ${s * 0.7},1 ${s - 1},${s * 0.3} ${s - 1},${s * 0.7} ${s * 0.7},${s - 1} ${s * 0.3},${s - 1} 1,${s * 0.7} 1,${s * 0.3}`} fill={fill} stroke={stroke} />;
      break;
    case 'barrel':
      el = <rect x={1} y={1} width={s - 2} height={s - 2} rx={s / 3} fill={fill} stroke={stroke} />;
      break;
    case 'tag':
      el = <polygon points={`1,1 ${s * 0.7},1 ${s - 1},${s / 2} ${s * 0.7},${s - 1} 1,${s - 1}`} fill={fill} stroke={stroke} />;
      break;
    case 'rectangle':
      el = <rect x={1} y={1} width={s - 2} height={s - 2} fill={fill} stroke={stroke} />;
      break;
    default:
      el = <rect x={1} y={1} width={s - 2} height={s - 2} rx={3} fill={fill} stroke={stroke} strokeDasharray={outline ? '2 2' : undefined} />;
  }
  return (
    <svg width={s} height={s} style={{ flexShrink: 0 }} aria-hidden>
      {el}
    </svg>
  );
}

function Border({ color, dashed = false, width = 2 }: { color: string; dashed?: boolean; width?: number }) {
  return <span style={{ width: 12, height: 12, borderRadius: 3, border: `${width}px ${dashed ? 'dashed' : 'solid'} ${color}`, boxSizing: 'border-box', flexShrink: 0 }} />;
}

function Halo({ color }: { color: string }) {
  return <span style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: '#3987e5', boxShadow: `0 0 0 3px ${color}66`, flexShrink: 0 }} />;
}

function Line({ color, dash, width = 1.5 }: { color: string; dash?: string; width?: number }) {
  return (
    <svg width={22} height={8} style={{ flexShrink: 0 }} aria-hidden>
      <line x1={0} y1={4} x2={18} y2={4} stroke={color} strokeWidth={width} strokeDasharray={dash} />
      <polygon points="16,1 22,4 16,7" fill={color} />
    </svg>
  );
}
