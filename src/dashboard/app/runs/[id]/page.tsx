interface RunDetailProps {
  params: Promise<{ id: string }>;
}

export default async function RunDetailPage({ params }: RunDetailProps) {
  const { id } = await params;

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Run: {id}</h1>
      <p style={{ color: '#94a3b8' }}>
        Detailed view of a single evaluation run including test cases and assertions.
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
        Run detail — connect to <code>/api/runs/{id}</code> for data
      </div>
    </div>
  );
}
