import { RunsClient } from './RunsClient';

export const dynamic = 'force-dynamic';

/**
 * The Runs page renders a client component that reads the query string. There
 * is deliberately no <Suspense> boundary here and the client does not call
 * useSearchParams: with Next 15.5 + Turbopack, a <Suspense> boundary above a
 * component that calls useSearchParams never resolves, so the page showed the
 * "Loading runs…" fallback forever and the table never appeared.
 *
 * The query string arrives from the server component as a prop instead, and
 * the client keeps it in state, updating it on history navigation.
 */
export default async function RunsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) {
    flat[k] = Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  }
  return <RunsClient archived={false} initialParams={flat} />;
}
