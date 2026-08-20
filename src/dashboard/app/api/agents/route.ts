import { NextResponse } from 'next/server';
import { initDatabase } from '../../../../storage/database.js';
import { getAgentSummaries } from '../../../../storage/queries.js';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? '.agent-eval/results.db';

export function GET() {
  try {
    const db = initDatabase(DB_PATH);
    const summaries = getAgentSummaries(db);
    db.close();
    return NextResponse.json(summaries);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
