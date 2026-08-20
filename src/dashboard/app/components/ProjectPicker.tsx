'use client';

import { useEffect, useState, useCallback } from 'react';

export interface Project {
  id: string;
  name: string;
  path: string;
  hasOpencode: boolean;
}

const STORAGE_KEY = 'agentEvalProjectPath';

/** Read the last-selected project path from localStorage (client only). */
export function getStoredProjectPath(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(STORAGE_KEY);
}

interface Props {
  value: string | null;
  onChange: (path: string | null) => void;
}

/**
 * Server-persisted list of testable `.opencode` project locations plus
 * add/remove controls. The current selection is mirrored to localStorage so
 * it is shared across dashboard pages.
 */
export default function ProjectPicker({ value, onChange }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [newPath, setNewPath] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/projects');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setProjects(data as Project[]);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const select = (path: string | null) => {
    if (typeof window !== 'undefined') {
      if (path) window.localStorage.setItem(STORAGE_KEY, path);
      else window.localStorage.removeItem(STORAGE_KEY);
    }
    onChange(path);
  };

  const add = async () => {
    setAdding(true);
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName, path: newPath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNewName('');
      setNewPath('');
      setError(null);
      await load();
      select((data as Project).path);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: string, path: string) => {
    try {
      const res = await fetch(`/api/projects?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      if (value === path) select(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1rem 1.25rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
        <strong style={{ color: '#e2e8f0' }}>Project location</strong>
        <span style={{ color: '#64748b', fontSize: '0.8rem' }}>(.opencode root to test against)</span>
      </div>

      {error && (
        <div style={{ color: '#f87171', fontSize: '0.85rem', marginBottom: '0.75rem' }}>{error}</div>
      )}

      {loading ? (
        <div style={{ color: '#94a3b8' }}>Loading projects…</div>
      ) : projects.length === 0 ? (
        <div style={{ color: '#94a3b8', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
          No project locations saved yet. Add one below.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.75rem' }}>
          {projects.map((p) => (
            <div
              key={p.id}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.75rem',
                padding: '0.5rem 0.75rem', borderRadius: '0.375rem',
                backgroundColor: value === p.path ? '#1e3a5f' : '#0f172a',
                border: value === p.path ? '1px solid #3b82f6' : '1px solid #334155',
                cursor: 'pointer',
              }}
              onClick={() => select(p.path)}
            >
              <input
                type="radio"
                readOnly
                checked={value === p.path}
                aria-label={`Select ${p.name}`}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ color: '#60a5fa', fontWeight: 600 }}>{p.name}</div>
                <div style={{ color: '#94a3b8', fontSize: '0.8rem', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {p.path}
                </div>
              </div>
              {!p.hasOpencode && (
                <span style={{ color: '#fbbf24', fontSize: '0.75rem' }} title="No .opencode directory found here">
                  no .opencode
                </span>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); void remove(p.id, p.path); }}
                style={{ background: 'transparent', color: '#94a3b8', border: '1px solid #334155', borderRadius: '0.25rem', padding: '0.15rem 0.5rem', cursor: 'pointer' }}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Name (optional)"
          style={inputStyle}
        />
        <input
          value={newPath}
          onChange={(e) => setNewPath(e.target.value)}
          placeholder="/absolute/path/to/project"
          style={{ ...inputStyle, flex: '1 1 320px', fontFamily: 'monospace' }}
        />
        <button
          onClick={() => void add()}
          disabled={adding || !newPath.trim()}
          style={{
            backgroundColor: adding || !newPath.trim() ? '#334155' : '#2563eb',
            color: '#fff', border: 'none', borderRadius: '0.375rem',
            padding: '0.5rem 1rem', cursor: adding || !newPath.trim() ? 'default' : 'pointer',
          }}
        >
          {adding ? 'Adding…' : 'Add location'}
        </button>
      </div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  backgroundColor: '#0f172a',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
};
