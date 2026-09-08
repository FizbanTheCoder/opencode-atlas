'use client';

import { Suspense } from 'react';
import { RunsView } from '../runs/page';

export default function ArchivedRunsPage() {
  return (
    <Suspense fallback={<p style={{ color: '#94a3b8' }}>Loading archived runs…</p>}>
      <RunsView archived />
    </Suspense>
  );
}
