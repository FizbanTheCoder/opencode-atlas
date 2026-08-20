import { type NextRequest, NextResponse } from 'next/server';
import { initDatabase } from '../../../../storage/database.js';
import { listRuns } from '../../../../storage/runs.js';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? '.agent-eval/results.db';

export function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const agent = searchParams.get('agent') ?? undefined;
    const limitParam = searchParams.get('limit');
    const limit = limitParam ? parseInt(limitParam, 10) : undefined;

    const db = initDatabase(DB_PATH);
    const runs = listRuns(db, { agent, limit });
    db.close();
    return NextResponse.json(runs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
