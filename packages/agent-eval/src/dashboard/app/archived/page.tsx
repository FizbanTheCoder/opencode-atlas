'use client';

import { Suspense } from 'react';
import { RunsView } from '../../components/RunsView';

export default function ArchivedRunsPage() {
  return (
    <Suspense fallback={<p style={{ color: '#94a3b8' }}>Loading archived runs…</p>}>
      <RunsView archived />
    </Suspense>
  );
}
