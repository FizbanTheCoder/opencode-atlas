export default function RunsPage() {
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Runs</h1>
      <p style={{ color: '#94a3b8' }}>
        Lists all evaluation runs. Filter by agent, sort by date, status, or cost.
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
        Run table — connect to <code>/api/runs</code> for data
      </div>
    </div>
  );
}
