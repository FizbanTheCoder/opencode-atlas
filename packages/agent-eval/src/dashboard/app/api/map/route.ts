import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existingAllowedProject } from '../../../lib/allowed-project';
import { loadMapPayload } from '../../../lib/atlas-server';
import { makeSyntheticGraph } from '../../../lib/atlas-client';

export const dynamic = 'force-dynamic';

/**
 * GET /api/map?project=<path>   → { graph: AtlasGraph, runtime?: AtlasRuntime, overlayApplied, runtimeSource }
 * GET /api/map?synthetic=300    → deterministic synthetic graph (performance measurement, demo)
 *
 * S6 interim implementation of the S5a contract (docs/tasks/dashboard-map.md): the graph comes straight from
 * `buildGraph` of `opencode-atlas`; the runtime comes from an `atlas-runtime.json` next to the project or in
 * `<agent-eval root>/out/` (S5a `export-atlas` output). S5a replaces this file with the adapter-based version.
 */
export async function GET(request: NextRequest) {
  const synthetic = request.nextUrl.searchParams.get('synthetic');
  if (synthetic) {
    const n = Math.min(2000, Math.max(5, Number(synthetic) || 300));
    return NextResponse.json({ graph: makeSyntheticGraph(n), overlayApplied: true, runtimeSource: 'synthetic' });
  }
  const rawProject = request.nextUrl.searchParams.get('project') ?? request.nextUrl.searchParams.get('cwd');
  if (!rawProject) {
    return NextResponse.json({ error: 'project is required (?project=<path saved in Project location>)' }, { status: 400 });
  }
  const project = existingAllowedProject(rawProject);
  if (!project) {
    return NextResponse.json({ error: 'Invalid project directory — add it under "Project location" first' }, { status: 400 });
  }
  try {
    return NextResponse.json(await loadMapPayload(project));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
