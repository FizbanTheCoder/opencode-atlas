export default function ComparePage() {
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Compare</h1>
      <p style={{ color: '#94a3b8' }}>
        Side-by-side comparison of evaluation runs across agents or over time.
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
        Comparison view — select two or more runs to compare
      </div>
    </div>
  );
}
