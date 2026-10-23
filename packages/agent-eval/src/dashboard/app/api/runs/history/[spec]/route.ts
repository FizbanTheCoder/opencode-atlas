import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
// Five levels up from app/api/runs/history/[spec]: [spec] -> history -> runs ->
// api -> app, landing in dashboard/, then lib/. tsc does NOT catch a wrong
// relative depth — it type-checks and then 500s at runtime.
import { openDashboardDb } from '../../../../../lib/db';
import {
  parseRunsHistorySearchParams,
  querySpecHistory,
} from '../../../../../lib/runs-history';

/**
 * #55: history for a single eval spec. `spec` comes from the path segment and
 * is bound as a parameter, never interpolated into SQL.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ spec: string }> },
) {
  try {
    const { spec } = await params;
    const db = openDashboardDb({ readonly: true });
    const payload = querySpecHistory(
      db,
      parseRunsHistorySearchParams(decodeURIComponent(spec ?? ''), request.nextUrl.searchParams),
    );
    db.close();
    return NextResponse.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}