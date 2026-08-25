import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../../lib/db';
import { getSessionLogsForRun } from '../../../../../../storage/session-logs';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const db = openDashboardDb({ readonly: true });
    const logs = getSessionLogsForRun(db, id);
    db.close();

    return NextResponse.json({ logs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Error fetching session logs for run:', message);
    return NextResponse.json(
      { error: 'Failed to fetch session logs' },
      { status: 500 },
    );
  }
}
