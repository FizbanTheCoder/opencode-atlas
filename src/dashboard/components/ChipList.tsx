'use client';

import type { CSSProperties } from 'react';

const wrap: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '0.25rem',
  maxWidth: '22rem',
};

const chip = (color: string): CSSProperties => ({
  display: 'inline-block',
  padding: '0.1rem 0.4rem',
  borderRadius: '9999px',
  fontSize: '0.7rem',
  fontWeight: 600,
  backgroundColor: color + '22',
  color,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
});

const KIND_COLOR: Record<string, string> = {
  agent: '#38bdf8',
  skill: '#a78bfa',
  command: '#fb923c',
  model: '#34d399',
};

export function ChipList({
  items,
  kind,
  empty = '—',
}: {
  items: string[];
  kind: 'agent' | 'skill' | 'command' | 'model';
  empty?: string;
}) {
  if (!items.length) {
    return <span style={{ color: '#64748b' }}>{empty}</span>;
  }
  return (
    <span style={wrap}>
      {items.map((item) => (
        <span key={`${kind}-${item}`} style={chip(KIND_COLOR[kind] ?? '#94a3b8')} title={`${kind}: ${item}`}>
          {item}
        </span>
      ))}
    </span>
  );
}

export function KindChip({ label }: { label: string }) {
  const kind = label.startsWith('command:')
    ? 'command'
    : label.startsWith('skill:')
      ? 'skill'
      : 'agent';
  return <span style={chip(KIND_COLOR[kind] ?? '#94a3b8')}>{label}</span>;
}
