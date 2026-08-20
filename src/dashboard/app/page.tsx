const cardStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  borderRadius: '0.5rem',
  padding: '1.5rem',
  flex: '1 1 200px',
};

const labelStyle: React.CSSProperties = {
  fontSize: '0.85rem',
  color: '#94a3b8',
  marginBottom: '0.5rem',
};

const valueStyle: React.CSSProperties = {
  fontSize: '2rem',
  fontWeight: 700,
  color: '#f1f5f9',
};

export default function OverviewPage() {
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>agent-eval Dashboard</h1>

      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '2rem' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Total Agents</div>
          <div style={valueStyle}>—</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Total Runs</div>
          <div style={valueStyle}>—</div>
        </div>
        <div style={cardStyle}>
          <div style={labelStyle}>Overall Pass Rate</div>
          <div style={valueStyle}>—</div>
        </div>
      </div>

      <p style={{ color: '#64748b', fontStyle: 'italic' }}>
        Connect to SQLite via API routes for real data
      </p>
    </div>
  );
}
