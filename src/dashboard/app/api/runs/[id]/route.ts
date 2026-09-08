import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../lib/db';
import { archiveRun, deleteRun, restoreRun } from '../../../../lib/run-lifecycle';

/** Repeat aggregate as persisted in `runs.meta`, minus the nested run copies. */
interface RepeatSummary {
  caseId: string;
  repeats: number;
  passCount: number;
  failCount: number;
  passRate: number;
  passThreshold: number;
  status: string;
  failureBreakdown?: Record<string, number>;
}

/**
 * Parse `runs.meta` (stored as a JSON string) into the pieces the detail view
 * needs. The persisted `repeatResults[].runs` array duplicates every test case
 * already returned separately, so it is dropped to keep the payload small.
 */
function parseMeta(raw: unknown): { passThreshold: number | null; repeatResults: RepeatSummary[] } {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { passThreshold: null, repeatResults: [] };
  }
  try {
    const meta = JSON.parse(raw) as {
      passThreshold?: number | null;
      repeatResults?: Array<RepeatSummary & { runs?: unknown }>;
    };
    const repeatResults = (meta.repeatResults ?? []).map(({ runs: _runs, ...rest }) => rest);
    const passThreshold =
      typeof meta.passThreshold === 'number'
        ? meta.passThreshold
        : repeatResults[0]?.passThreshold ?? null;
    return { passThreshold, repeatResults };
  } catch {
    return { passThreshold: null, repeatResults: [] };
  }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = openDashboardDb({ readonly: true });
    const run = db.prepare('SELECT * FROM runs WHERE run_id = ?').get(id) as Record<string, unknown> | undefined;
    if (!run) {
      db.close();
      return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    }

    const testCases = db.prepare(
      'SELECT * FROM test_cases WHERE run_id = ? ORDER BY case_id'
    ).all(run['run_id'] as string) as Array<Record<string, unknown>>;

    for (const tc of testCases) {
      const tcId = tc['test_case_id'] ?? tc['id'];
      if (tcId) {
        (tc as Record<string, unknown>)['assertions'] = db.prepare(
          'SELECT * FROM assertions WHERE test_case_id = ?'
        ).all(tcId as string);
      } else {
        (tc as Record<string, unknown>)['assertions'] = [];
      }
      (tc as Record<string, unknown>)['trace'] = tc['trace'] ? JSON.parse(tc['trace'] as string) : [];
    }

    db.close();
    const { passThreshold, repeatResults } = parseMeta(run['meta']);
    const { meta: _meta, ...rest } = run;
    return NextResponse.json({
      ...rest,
      archived: !!run['archived_at'],
      passThreshold,
      repeatResults,
      testCases,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = body.action;
    if (action !== 'archive' && action !== 'restore') {
      return NextResponse.json({ error: 'action must be archive or restore' }, { status: 400 });
    }
    const db = openDashboardDb({ readonly: false });
    const ok = action === 'archive' ? archiveRun(db, id) : restoreRun(db, id);
    db.close();
    if (!ok) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    return NextResponse.json({ id, action, archived: action === 'archive' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = openDashboardDb({ readonly: false });
    const ok = deleteRun(db, id);
    db.close();
    if (!ok) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    return NextResponse.json({ id, deleted: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
