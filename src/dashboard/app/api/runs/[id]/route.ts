import { NextResponse } from 'next/server';
import Database from 'better-sqlite3';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

export function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(params.id) as Record<string, unknown> | undefined;
    if (!run) {
      db.close();
      return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    }

    const testCases = db.prepare('SELECT * FROM test_cases WHERE run_id = ? ORDER BY case_id').all(params.id) as Array<Record<string, unknown>>;

    for (const tc of testCases) {
      (tc as any).assertions = db.prepare('SELECT * FROM assertions WHERE test_case_id = ?').all(tc['id'] as string);
      (tc as any).trace = tc['trace'] ? JSON.parse(tc['trace'] as string) : [];
    }

    db.close();
    return NextResponse.json({ ...run, testCases });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
