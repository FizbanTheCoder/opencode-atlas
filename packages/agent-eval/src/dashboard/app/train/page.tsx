'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getCurrentProject } from '../../lib/current-project';
import ModelsPanel from './ModelsPanel';
import RunsPanel from './RunsPanel';
import StartPanel from './StartPanel';
import WizardPanel from './WizardPanel';
import { Status, btn, btnGhost, card, muted } from './ui';

/**
 * Train add-on (OPTIONAL, per project: Settings → Add-ons). A skill or agent definition is tuned for ONE model: the agent runs
 * eval cases, an optimizer model proposes small edits, and an edit is kept only when it scores better on cases it was not shown.
 * The result is a separate file (and a report); this page is where you review it and decide what goes into the project.
 */

type Tab = 'runs' | 'start' | 'wizard' | 'models';
const TABS: Array<[Tab, string]> = [['runs', 'Runs'], ['start', 'Start'], ['wizard', 'Tasks from sessions'], ['models', 'Models']];

export default function TrainPage() {
  const [project, setProject] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [disabled, setDisabled] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('runs');
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async (p: string) => {
    if (!p) return;
    const res = await fetch(`/api/train/status?project=${encodeURIComponent(p)}`);
    const data = (await res.json().catch(() => ({}))) as Status;
    if (res.status === 403 || data.enabled === false) {
      setStatus(null);
      setDisabled(data.error ?? 'The train add-on is not enabled for this project.');
      return;
    }
    if (!res.ok) {
      setStatus(null);
      setDisabled(data.error ?? `HTTP ${res.status}`);
      return;
    }
    setDisabled(null);
    setStatus(data);
  }, []);

  useEffect(() => {
    const p = getCurrentProject();
    setProject(p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : '');
  }, []);
  useEffect(() => {
    void load(project);
  }, [project, load]);

  const finished = useCallback(() => setRefreshKey((k) => k + 1), []);

  return (
    <div>
      <h1 style={{ marginTop: 0, fontSize: '1.4rem' }}>Train <span style={muted}>experimental</span></h1>
      <p style={muted}>Tunes a skill or agent text for one model. It never writes into the project on its own: the result is a separate file, and you decide what to adopt.</p>

      {!project && <div style={card}>Pick a project in the project switcher (top right) first.</div>}
      {disabled && <div style={{ ...card, borderLeft: '4px solid #f59e0b' }}>{disabled} <a href="/settings/addons" style={{ color: '#7dd3fc' }}>Settings → Add-ons</a></div>}

      {status && (
        <>
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }} role="tablist">
            {TABS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} style={tab === id ? btn : btnGhost} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
          {tab === 'runs' && <RunsPanel project={project} readOnly={status.projectReadOnly} refreshKey={refreshKey} />}
          {tab === 'start' && <StartPanel project={project} status={status} onFinished={finished} />}
          {tab === 'wizard' && <WizardPanel project={project} datasetsDir={status.datasetsDir} />}
          {tab === 'models' && <ModelsPanel project={project} status={status} reload={() => load(project)} />}
        </>
      )}
    </div>
  );
}
