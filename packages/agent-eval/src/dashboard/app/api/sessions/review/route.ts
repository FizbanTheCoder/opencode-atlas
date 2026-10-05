import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createClient } from 'llm-providers';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { resolveForTool } from '../../settings/lib';
import { reviewStored } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/sessions/review  body { project, ids?, mode: 'verify' | 'opinion', findingIds?, confirm?: boolean }
 * Optional model review. Without `confirm: true` it only returns what WOULD be sent (and to which provider / model) —
 * nothing leaves the machine. With it, the `judge` role of agent-eval is called once per item (at most 10), usage is logged.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; ids?: string[]; mode?: string; findingIds?: string[]; confirm?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const settings = resolveForTool('agent-eval', scope.project);
    const binding = settings.roles.judge;
    const confirm = body.confirm === true;
    const client = confirm ? createClient('judge', settings, { usage: { caller: 'dashboard sessions review', project: scope.project } }) : undefined;
    const r = await reviewStored(
      scope.dir,
      scope.key,
      {
        ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
        mode: body.mode === 'opinion' ? 'opinion' : 'verify',
        ...(Array.isArray(body.findingIds) ? { findingIds: body.findingIds.map(String).slice(0, 50) } : {}),
        confirm,
      },
      { project: scope.project, ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}), ...(scope.thresholds ? { thresholds: scope.thresholds } : {}), ...(scope.expect ? { expect: scope.expect } : {}), ...(client ? { client } : {}) },
    );
    return NextResponse.json({ ...r, provider: binding?.provider ?? '?', model: binding?.model || '(provider default)' });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
