'use client';

import { useEffect, useState } from 'react';
import { getCurrentProject } from '../../lib/current-project';

/** Nav entries of optional add-ons: shown only for a project that switched the add-on on (Settings → Add-ons). */
export default function AddonNav() {
  const [voice, setVoice] = useState(false);
  const [train, setTrain] = useState(false);
  const [trainRunning, setTrainRunning] = useState(0);
  useEffect(() => {
    const current = getCurrentProject();
    if (!current) return;
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : []))
      .then((projects: Array<{ path: string; addons?: { voice?: { enabled?: boolean }; train?: { enabled?: boolean } } }>) => {
        const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        setVoice(projects.some((p) => norm(p.path) === norm(current) && p.addons?.voice?.enabled === true));
        setTrain(projects.some((p) => norm(p.path) === norm(current) && p.addons?.train?.enabled === true));
      })
      .catch(() => {
        setVoice(false);
        setTrain(false);
      });
  }, []);
  // a small dot on "Train" while a training run is going (any project that has the add-on on)
  useEffect(() => {
    const current = getCurrentProject();
    if (!train || !current) return;
    let alive = true;
    const poll = (): void => {
      fetch(`/api/train/runs?project=${encodeURIComponent(current)}`)
        .then((r) => (r.ok ? r.json() : { runs: [] }))
        .then((d: { runs?: Array<{ state?: string }> }) => {
          if (alive) setTrainRunning((d.runs ?? []).filter((r) => r.state === 'running').length);
        })
        .catch(() => undefined);
    };
    poll();
    const t = setInterval(poll, 10000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [train]);
  return (
    <>
      {voice && <a href="/voice" style={{ color: '#94a3b8', textDecoration: 'none' }}>Voice</a>}
      {train && <a href="/train" title={trainRunning ? `${trainRunning} training run(s) in progress` : 'Train'} style={{ color: '#94a3b8', textDecoration: 'none' }}>Train{trainRunning > 0 && <span style={{ color: '#38bdf8' }} aria-label="training in progress"> ●</span>}</a>}
    </>
  );
}
