'use client';

import { useEffect, useState, useCallback } from 'react';
import ProjectPicker from '../components/ProjectPicker';
import { getCurrentProject, isConcreteProject } from '../../lib/current-project';

interface Dependency {
  from: string;
  to: string;
  type: 'subagent' | 'skill';
}

interface AgentInfo {
  name: string;
  description: string;
  subagents: string[];
  skills: string[];
}

interface SkillInfo {
  name: string;
  description: string;
}

interface AgentsMdInfo {
  hardInvariants: string[];
}

interface ProjectMap {
  agents: AgentInfo[];
  skills: SkillInfo[];
  commands: { name: string }[];
  agentsMd: AgentsMdInfo | null;
  dependencies: Dependency[];
}

export default function MapPage() {
  const [map, setMap] = useState<ProjectMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [projectPath, setProjectPath] = useState<string | null>(null);

  const loadMap = useCallback((cwd: string | null) => {
    setMap(null);
    setError(null);
    const apiUrl = cwd ? `/api/map?cwd=${encodeURIComponent(cwd)}` : '/api/map';
    fetch(apiUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
      .then(setMap)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const cur = getCurrentProject();
    const cwd = params.get('cwd') ?? (isConcreteProject(cur) ? cur : null);
    setProjectPath(cwd);
    loadMap(cwd);
  }, [loadMap]);

  const onSelectProject = (path: string | null) => {
    setProjectPath(path);
    loadMap(path);
  };

  const selectedAgent = map?.agents.find((a) => a.name === selected);
  const selectedSkill = map?.skills.find((s) => s.name === selected);

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Project Map</h1>

      <ProjectPicker value={projectPath} onChange={onSelectProject} />

      {error && (
        <p style={{ color: '#ef4444' }}>
          Failed to load project map: {error}. Run{' '}
          <code>agent-eval map</code> to verify your project structure.
        </p>
      )}

      {!map && !error && <p style={{ color: '#94a3b8' }}>Loading...</p>}

      {map && (
      <>

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem', marginBottom: '2rem' }}>
        <Card label="Agents" value={map.agents.length} />
        <Card label="Skills" value={map.skills.length} />
        <Card label="Commands" value={map.commands.length} />
        <Card label="AGENTS.md Invariants" value={map.agentsMd?.hardInvariants.length ?? 0} />
      </div>

      {/* Dependency graph (text representation) */}
      <h2>Dependency Graph</h2>
      <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1.5rem', fontFamily: 'monospace', fontSize: '0.85rem', lineHeight: 1.8 }}>
        {map.dependencies.length === 0 ? (
          <span style={{ color: '#64748b' }}>No dependencies found</span>
        ) : (
          map.dependencies.map((d, i) => (
            <div key={i}>
              <span
                style={{ color: '#60a5fa', cursor: 'pointer' }}
                onClick={() => setSelected(d.from)}
              >
                {d.from}
              </span>
              <span style={{ color: '#64748b' }}>
                {d.type === 'skill' ? ' ┄┄▸ ' : ' ───▸ '}
              </span>
              <span
                style={{ color: d.type === 'skill' ? '#a78bfa' : '#34d399', cursor: 'pointer' }}
                onClick={() => setSelected(d.to)}
              >
                {d.to}
              </span>
              <span style={{ color: '#475569', marginLeft: '0.5rem' }}>
                [{d.type}]
              </span>
            </div>
          ))
        )}
      </div>

      {/* Agents list */}
      <h2>Agents ({map.agents.length})</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1rem' }}>
        {map.agents.map((a) => (
          <div
            key={a.name}
            onClick={() => setSelected(a.name)}
            style={{
              backgroundColor: selected === a.name ? '#1e3a5f' : '#1e293b',
              borderRadius: '0.5rem',
              padding: '1rem',
              cursor: 'pointer',
              border: selected === a.name ? '1px solid #3b82f6' : '1px solid transparent',
            }}
          >
            <strong style={{ color: '#60a5fa' }}>{a.name}</strong>
            <p style={{ color: '#94a3b8', fontSize: '0.85rem', margin: '0.5rem 0 0' }}>
              {a.description || 'No description'}
            </p>
            {a.subagents.length > 0 && (
              <p style={{ color: '#64748b', fontSize: '0.75rem', margin: '0.25rem 0 0' }}>
                → {a.subagents.join(', ')}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Skills list */}
      <h2>Skills ({map.skills.length})</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1rem' }}>
        {map.skills.map((s) => (
          <div
            key={s.name}
            onClick={() => setSelected(s.name)}
            style={{
              backgroundColor: selected === s.name ? '#2d1b69' : '#1e293b',
              borderRadius: '0.5rem',
              padding: '1rem',
              cursor: 'pointer',
              border: selected === s.name ? '1px solid #8b5cf6' : '1px solid transparent',
            }}
          >
            <strong style={{ color: '#a78bfa' }}>{s.name}</strong>
            <p style={{ color: '#94a3b8', fontSize: '0.85rem', margin: '0.5rem 0 0' }}>
              {s.description || 'No description'}
            </p>
          </div>
        ))}
      </div>

      {/* Detail panel */}
      {(selectedAgent || selectedSkill) && (
        <div style={{ backgroundColor: '#0f172a', borderRadius: '0.5rem', padding: '1.5rem', marginTop: '2rem', border: '1px solid #334155' }}>
          <h3 style={{ marginTop: 0 }}>{selected}</h3>
          {selectedAgent && (
            <>
              <p>{selectedAgent.description}</p>
              {selectedAgent.subagents.length > 0 && <p><strong>Subagents:</strong> {selectedAgent.subagents.join(', ')}</p>}
              {selectedAgent.skills.length > 0 && <p><strong>Skills:</strong> {selectedAgent.skills.join(', ')}</p>}
            </>
          )}
          {selectedSkill && <p>{selectedSkill.description}</p>}
        </div>
      )}

      {/* AGENTS.md invariants */}
      {map.agentsMd && (
        <>
          <h2>AGENTS.md — Hard Invariants ({map.agentsMd.hardInvariants.length})</h2>
          <ol style={{ color: '#94a3b8' }}>
            {map.agentsMd.hardInvariants.map((inv, i) => (
              <li key={i} style={{ marginBottom: '0.5rem' }}>{inv}</li>
            ))}
          </ol>
        </>
      )}
      </>
      )}
    </div>
  );
}

function Card({ label, value }: { label: string; value: number }) {
  return (
    <div style={{ backgroundColor: '#1e293b', borderRadius: '0.5rem', padding: '1rem', textAlign: 'center' }}>
      <div style={{ fontSize: '2rem', fontWeight: 'bold', color: '#f1f5f9' }}>{value}</div>
      <div style={{ color: '#94a3b8', fontSize: '0.85rem' }}>{label}</div>
    </div>
  );
}
