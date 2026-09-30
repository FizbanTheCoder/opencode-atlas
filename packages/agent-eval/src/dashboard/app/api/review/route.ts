import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { openDashboardDb } from '../../../lib/db';
import { computeRunStatus, patchMetaCasesPassed, type ReviewCaseRow } from '../../../lib/review-meta';

export const dynamic = 'force-dynamic';

type ManualStatus = 'pass' | 'fail' | null;

/**
 * Apply (or clear) a human review override on a test case and recompute the
 * parent run's effective status plus `meta.casesPassed` at case granularity.
 * Body: { testCaseId, status: 'pass'|'fail'|null, note? }.
 */
export async function POST(request: NextRequest) {
  let body: { testCaseId?: string; status?: ManualStatus; note?: string | null };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const testCaseId = (body.testCaseId ?? '').trim();
  if (!testCaseId) {
    return NextResponse.json({ error: 'testCaseId is required' }, { status: 400 });
  }
  const status = body.status ?? null;
  if (status !== null && status !== 'pass' && status !== 'fail') {
    return NextResponse.json({ error: "status must be 'pass', 'fail', or null" }, { status: 400 });
  }

  try {
    const db = openDashboardDb({ readonly: false });
    try {
      const row = db.prepare('SELECT run_id FROM test_cases WHERE id = ?').get(testCaseId) as
        | { run_id: string }
        | undefined;
      if (!row) {
        return NextResponse.json({ error: 'Test case not found' }, { status: 404 });
      }

      db.prepare(
        'UPDATE test_cases SET manual_status = ?, manual_note = ?, reviewed_at = ? WHERE id = ?',
      ).run(status, body.note ?? null, status ? new Date().toISOString() : null, testCaseId);

      const caseRows = db
        .prepare('SELECT case_id, status, manual_status FROM test_cases WHERE run_id = ?')
        .all(row.run_id) as ReviewCaseRow[];
      const runStatus = computeRunStatus(caseRows.map((r) => r.manual_status ?? r.status));
      const metaRow = db.prepare('SELECT meta FROM runs WHERE run_id = ?').get(row.run_id) as
        | { meta: string | null }
        | undefined;
      const meta = patchMetaCasesPassed(metaRow?.meta, caseRows);
      db.prepare('UPDATE runs SET status = ?, meta = ? WHERE run_id = ?').run(
        runStatus,
        meta,
        row.run_id,
      );

      return NextResponse.json({
        runId: row.run_id,
        runStatus,
        manualStatus: status,
        reviewedAt: status ? new Date().toISOString() : null,
      });
    } finally {
      db.close();
    }
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
