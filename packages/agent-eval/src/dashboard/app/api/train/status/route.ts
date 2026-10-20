import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { trainScope } from '../../../../lib/train-server';
import { settingsPayload } from '../../settings/lib';

export const dynamic = 'force-dynamic';

/** Datasets of the project: folders and `*.eval.yaml` files directly inside the datasets directory. */
function listDatasets(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((e) => /\.eval\.ya?ml$/i.test(e) || statSync(join(dir, e)).isDirectory())
    .sort();
}

/**
 * GET /api/train/status?project=<path> -> { enabled, datasetsDir, datasets, trainerRoles, ...settings } — 403 when the add-on is off.
 * The settings part is the same payload as /api/settings/providers?tool=agent-eval (keys masked), so the page shows which model
 * each trainer role uses; models of a provider come from /api/settings/models, and a change is saved with PUT /api/settings/providers.
 */
export function GET(request: NextRequest) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ enabled: true, datasetsDir: scope.datasetsDir, datasets: listDatasets(scope.datasetsDir), trainerRoles: ['runner', 'optimize', 'judge'], ...settingsPayload('agent-eval', scope.project) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
