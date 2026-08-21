import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../lib/db';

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
    return NextResponse.json({ ...run, testCases });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
