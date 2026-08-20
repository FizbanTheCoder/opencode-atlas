export default function MapPage() {
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Project Map</h1>
      <p style={{ color: '#94a3b8' }}>
        Visual map of discovered agents, skills, and eval specs in the project.
      </p>
      <div
        style={{
          backgroundColor: '#1e293b',
          borderRadius: '0.5rem',
          padding: '2rem',
          textAlign: 'center',
          color: '#64748b',
        }}
      >
        Project map — run <code>agent-eval map</code> to discover agents
      </div>
    </div>
  );
}
