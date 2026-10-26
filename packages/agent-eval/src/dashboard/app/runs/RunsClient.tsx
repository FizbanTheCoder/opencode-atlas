'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RunsView } from '../../components/RunsView';

function readLocationParams(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const next: Record<string, string> = {};
  new URLSearchParams(window.location.search).forEach((v, k) => {
    next[k] = v;
  });
  return next;
}

function paramsFromHref(href: string): Record<string, string> {
  const next: Record<string, string> = {};
  const query = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
  new URLSearchParams(query).forEach((v, k) => {
    next[k] = v;
  });
  return next;
}

/**
 * Holds the query string for the Runs table.
 *
 * It starts from the value the server component rendered with and follows the
 * URL afterwards, so a filter change, a sort click or a page change is
 * reflected without this component ever calling useSearchParams — that hook
 * never resolves on this route when it sits above a <Suspense> boundary, and
 * without the boundary it forces the whole page to be client-rendered.
 */
export function RunsClient({
  archived,
  initialParams,
}: {
  archived: boolean;
  initialParams: Record<string, string>;
}) {
  const router = useRouter();
  const [params, setParams] = useState(initialParams);

  // The server component re-renders with a fresh `searchParams` when the route
  // is entered with a different query. Compare on the serialised form so the
  // effect only fires when the query really changed.
  const initialKey = useMemo(() => JSON.stringify(initialParams), [initialParams]);
  useEffect(() => {
    setParams((prev) => (JSON.stringify(prev) === initialKey ? prev : initialParams));
  }, [initialKey, initialParams]);

  // Back/forward navigation.
  useEffect(() => {
    const sync = () => setParams(readLocationParams());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const onNavigate = useCallback(
    (href: string, mode: 'push' | 'replace' = 'push') => {
      if (mode === 'replace') router.replace(href);
      else router.push(href);
      // The router updates the URL asynchronously, so reading
      // window.location here would still return the previous query and the
      // table would keep showing the old filter. The href already carries the
      // new query, so use it directly.
      setParams(paramsFromHref(href));
    },
    [router],
  );

  return (
    <RunsView
      archived={archived}
      searchParams={new URLSearchParams(params)}
      onNavigate={onNavigate}
    />
  );
}