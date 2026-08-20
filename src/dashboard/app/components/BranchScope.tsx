'use client';

import { useEffect, useState } from 'react';
import { getCurrentBranch, setCurrentBranch, getCurrentProject } from '../../lib/current-project';

/**
 * Global git-branch scope switcher shown in the nav next to the project
 * switcher. Populated from the branches that have runs (scoped to the current
 * project) plus the live current branch of that project's repo, so you can pick
 * "the branch you're on now". Changing it reloads so pages refetch scoped data.
 */
export default function BranchScope() {
  const [branches, setBranches] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    setValue(getCurrentBranch());
    const project = getCurrentProject();
    fetch(`/api/branches${project ? `?project=${encodeURIComponent(project)}` : ''}`)
      .then((r) => (r.ok ? r.json() : { branches: [], current: null }))
      .then((data: { branches?: string[]; current?: string | null }) => {
        setBranches(Array.isArray(data.branches) ? data.branches : []);
        setCurrent(data.current ?? null);
      })
      .catch(() => {});
  }, []);

  const onChange = (v: string) => {
    setCurrentBranch(v);
    setValue(v);
    window.location.reload();
  };

  // Offer the live current branch even if it has no runs yet.
  const options = [...branches];
  if (current && !options.includes(current)) options.unshift(current);

  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <span style={{ color: '#64748b', fontSize: '0.8rem' }}>Branch</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          backgroundColor: '#1e293b',
          color: '#e2e8f0',
          border: '1px solid #334155',
          borderRadius: '0.375rem',
          padding: '0.35rem 0.6rem',
          fontSize: '0.85rem',
          maxWidth: '220px',
        }}
      >
        <option value="">All branches</option>
        {options.map((b) => (
          <option key={b} value={b}>
            {b}
            {b === current ? '  (current)' : ''}
          </option>
        ))}
        <option value="none">No branch</option>
      </select>
    </label>
  );
}
