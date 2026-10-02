import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { join } from 'node:path';
import { buildGraph, loadConfig, type AtlasGraph } from 'opencode-atlas';
import { existingAllowedProject, projectAtlasConfig, projectEvalsDir } from '../../../lib/allowed-project';
import { getRepoRoot } from '../../../lib/agent-eval-paths';
import { openDashboardDb } from '../../../lib/db';
// Compiled agent-eval modules (the dashboard runs against `dist/`, which `agent-eval dashboard` keeps fresh).
import {
  buildAtlasRuntime,
  findProject,
  loadEvalSpecEntries,
  loadRunsForProject,
  summarizeAtlasRuntime,
  type AtlasRuntime,
  type AtlasRuntimeSummary,
} from '../../../../../dist/instrument/atlas-runtime.js';

export const dynamic = 'force-dynamic';

export interface MapResponse {
  graph: AtlasGraph;
  runtime: AtlasRuntime;
  summary: AtlasRuntimeSummary;
  /** Problems while assembling the runtime (missing DB, invalid specs) — shown, not swallowed. */
  warnings: string[];
}

/**
 * GET /api/map?project=<path>[&branch=<name>|all]
 *
 * `graph`   — the static atlas graph of the project (`buildGraph`, same as `atlas scan`).
 * `runtime` — agent-eval's runtime + eval-coverage overlay (`atlas-runtime.json` contract),
 *             built from the eval DB and `<project>/evals/*.eval.yaml`. Default: all branches.
 * `cwd` is accepted as a legacy alias of `project`.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const projectParam = params.get('project') ?? params.get('cwd');
  const branchParam = params.get('branch');
  const project = projectParam ? existingAllowedProject(projectParam) : getRepoRoot();
  if (projectParam && !project) {
    return NextResponse.json({ error: 'Invalid project directory' }, { status: 400 });
  }
  const root = project ?? getRepoRoot();
  try {
    const graph = await buildGraph(root, await loadConfig(root, projectAtlasConfig(root)));
    const warnings: string[] = [];
    let runs: ReturnType<typeof loadRunsForProject> = [];
    let specs: ReturnType<typeof loadEvalSpecEntries> = { specs: [], invalid: [] };
    try {
      const db = openDashboardDb({ readonly: true });
      try {
        const match = findProject(db, root);
        const loadOpts: Parameters<typeof loadRunsForProject>[1] = { storedPaths: match?.storedPaths ?? [] };
        if (branchParam && branchParam !== 'all') loadOpts.branch = branchParam;
        runs = loadRunsForProject(db, loadOpts);
      } finally {
        db.close();
      }
    } catch (err) {
      warnings.push(`eval database unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
    specs = loadEvalSpecEntries(projectEvalsDir(root), root);
    for (const bad of specs.invalid) warnings.push(`invalid spec skipped: ${bad.file}: ${bad.error}`);

    const runtime = buildAtlasRuntime({
      graph,
      runs,
      specs: specs.specs,
      ...(branchParam && branchParam !== 'all' ? { branch: branchParam } : {}),
    });
    const body: MapResponse = { graph, runtime, summary: summarizeAtlasRuntime(graph, runtime), warnings };
    return NextResponse.json(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
