import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { openDashboardDb } from '../../../lib/db';
import { parseRunsListSearchParams, queryRunsList } from '../../../lib/runs-query';

export function GET(request: NextRequest) {
  try {
    const db = openDashboardDb({ readonly: true });
    const payload = queryRunsList(db, parseRunsListSearchParams(request.nextUrl.searchParams));
    db.close();
    return NextResponse.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
