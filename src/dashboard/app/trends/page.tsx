export default function TrendsPage() {
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Trends</h1>
      <p style={{ color: '#94a3b8' }}>
        Pass rate, cost, and duration trends over time. Powered by Chart.js.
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
        Trend charts — connect to <code>/api/trends</code> for data
      </div>
    </div>
  );
}
