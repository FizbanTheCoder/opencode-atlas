'use client';

import { useEffect, useState } from 'react';
import { getCurrentProject, setCurrentProject } from '../../lib/current-project';

interface Project {
  id: string;
  name: string;
  path: string;
  hasOpencode: boolean;
}

/**
 * Global project scope switcher shown in the nav. Selecting a value updates the
 * shared "current project" and reloads so every page re-reads the scope and
 * refetches its statistics for that project (or All / Unassigned).
 */
export default function ProjectScope() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [value, setValue] = useState('');

  useEffect(() => {
    setValue(getCurrentProject());
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setProjects(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, []);

  const onChange = (v: string) => {
    const name = v ? projects.find((p) => p.path === v)?.name ?? '' : '';
    setCurrentProject(v, name);
    setValue(v);
    // Reload so all pages re-read the scope and refetch.
    window.location.reload();
  };

  return (
    <label style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <span style={{ color: '#64748b', fontSize: '0.8rem' }}>Project</span>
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
          maxWidth: '260px',
        }}
      >
        <option value="">All projects</option>
        {projects.map((p) => (
          <option key={p.id} value={p.path}>
            {p.name}
          </option>
        ))}
        <option value="unassigned">Unassigned</option>
      </select>
    </label>
  );
}
