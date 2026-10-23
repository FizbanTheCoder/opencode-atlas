import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../../lib/db';
import { findCompareBatch } from '../../../../../lib/compare-batches';

/**
 * GET /api/compare/batches/[id] -> one batch plus every test_case across every
 * run in it, flattened.
 *
 * `id` is a `job_id` (a real invocation) or a `run_id` (predates batching) —
 * the two spaces never collide. Resolving both in one request is what keeps a
 * 20-spec batch at a single round-trip instead of 20.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = openDashboardDb({ readonly: true });
    const batch = findCompareBatch(db, id);
    db.close();
    if (!batch) return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
    return NextResponse.json(batch);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}