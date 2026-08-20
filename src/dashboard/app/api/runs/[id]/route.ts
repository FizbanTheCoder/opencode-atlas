import { NextResponse } from 'next/server';
import { initDatabase } from '../../../../../storage/database.js';
import { getRun } from '../../../../../storage/runs.js';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? '.agent-eval/results.db';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const db = initDatabase(DB_PATH);
    const run = getRun(db, id);
    db.close();

    if (!run) {
      return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    }

    return NextResponse.json(run);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
