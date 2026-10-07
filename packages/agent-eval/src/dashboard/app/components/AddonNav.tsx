'use client';

import { useEffect, useState } from 'react';
import { getCurrentProject } from '../../lib/current-project';

/** Nav entries of optional add-ons: shown only for a project that switched the add-on on (Settings → Add-ons). */
export default function AddonNav() {
  const [voice, setVoice] = useState(false);
  useEffect(() => {
    const current = getCurrentProject();
    if (!current) return;
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : []))
      .then((projects: Array<{ path: string; addons?: { voice?: { enabled?: boolean } } }>) => {
        const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        setVoice(projects.some((p) => norm(p.path) === norm(current) && p.addons?.voice?.enabled === true));
      })
      .catch(() => setVoice(false));
  }, []);
  return voice ? <a href="/voice" style={{ color: '#94a3b8', textDecoration: 'none' }}>Voice</a> : null;
}
