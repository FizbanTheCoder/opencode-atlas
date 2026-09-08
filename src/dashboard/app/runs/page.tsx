'use client';

import { Suspense } from 'react';
import { RunsView } from '../../components/RunsView';

export default function RunsPage() {
  return (
    <Suspense fallback={<p style={{ color: '#94a3b8' }}>Loading runs…</p>}>
      <RunsView archived={false} />
    </Suspense>
  );
}
