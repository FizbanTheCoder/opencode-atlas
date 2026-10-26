import { RunsClient } from '../runs/RunsClient';

export const dynamic = 'force-dynamic';

/**
 * See app/runs/page.tsx — no <Suspense> boundary, because one above a
 * component that reads the query string never resolves and the page would
 * show its fallback forever.
 */
export default async function ArchivedRunsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) {
    flat[k] = Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  }
  return <RunsClient archived initialParams={flat} />;
}
