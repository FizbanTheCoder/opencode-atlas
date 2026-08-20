import { type NextRequest, NextResponse } from 'next/server';
import { initDatabase } from '../../../../storage/database.js';
import { getTrends } from '../../../../storage/queries.js';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? '.agent-eval/results.db';

export function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const agent = searchParams.get('agent') ?? undefined;

    const db = initDatabase(DB_PATH);
    const trends = getTrends(db, agent);
    db.close();
    return NextResponse.json(trends);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
