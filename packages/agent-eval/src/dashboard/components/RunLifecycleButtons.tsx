'use client';

import type { CSSProperties } from 'react';
import { useState } from 'react';

const btn = (tone: 'archive' | 'restore' | 'delete'): CSSProperties => ({
  backgroundColor: 'transparent',
  border: `1px solid ${tone === 'delete' ? '#7f1d1d' : '#334155'}`,
  color: tone === 'delete' ? '#fca5a5' : tone === 'restore' ? '#86efac' : '#94a3b8',
  borderRadius: '0.375rem',
  padding: '0.2rem 0.5rem',
  fontSize: '0.75rem',
  cursor: 'pointer',
});

export function RunLifecycleButtons({
  id,
  archived,
  onDone,
}: {
  id: string;
  archived: boolean;
  onDone?: (kind: 'archive' | 'restore' | 'delete') => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function mutate(kind: 'archive' | 'restore' | 'delete') {
    if (kind === 'delete') {
      const ok = window.confirm('Permanently delete this run and its logs? This cannot be undone.');
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    try {
      const res =
        kind === 'delete'
          ? await fetch(`/api/runs/${encodeURIComponent(id)}`, { method: 'DELETE' })
          : await fetch(`/api/runs/${encodeURIComponent(id)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: kind }),
            });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      onDone?.(kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
      {archived ? (
        <button type="button" disabled={busy} style={btn('restore')} onClick={() => void mutate('restore')}>
          Restore
        </button>
      ) : (
        <button type="button" disabled={busy} style={btn('archive')} onClick={() => void mutate('archive')}>
          Archive
        </button>
      )}
      <button type="button" disabled={busy} style={btn('delete')} onClick={() => void mutate('delete')}>
        Delete
      </button>
      {error ? <span style={{ color: '#ef4444', fontSize: '0.7rem' }}>{error}</span> : null}
    </div>
  );
}
