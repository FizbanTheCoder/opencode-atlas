import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writableEvalsDir } from '../../../../lib/allowed-project';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { generateEvalDrafts } from '../../../../../../dist/sessions/evalgen.js';
import { analyzeStored } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/sessions/evals  body { project, ids?, write?: boolean }
 * Builds eval drafts from the findings. `write: true` saves them to `<evals>/drafts/<agent>.from-sessions.eval.yaml`
 * (the runner never reads drafts/; existing files are not overwritten). Read-only projects are refused unless their
 * `evalsDir` lies outside the repo (same rule as the map's stub generation).
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; ids?: string[]; write?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const { analysis, sessions } = await analyzeStored(scope.dir, scope.key, {
      project: scope.project,
      ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
      ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}),
      ...(scope.thresholds ? { thresholds: scope.thresholds } : {}),
      ...(scope.expect ? { expect: scope.expect } : {}),
    });
    const drafts = generateEvalDrafts(sessions, analysis.findings);
    const out = drafts.map((d) => ({ fileName: d.fileName, agent: d.agent, yaml: d.yaml, covers: d.covers, notCovered: d.notCovered, cases: d.spec.test_cases.length, written: false, skipped: undefined as string | undefined }));
    if (!body.write) return NextResponse.json({ drafts: out });
    const writable = writableEvalsDir(scope.project);
    if ('error' in writable) return NextResponse.json({ error: writable.error }, { status: writable.status });
    const draftsDir = join(writable.dir, 'drafts');
    for (const o of out) {
      const target = join(draftsDir, o.fileName);
      if (existsSync(target)) {
        o.skipped = 'already exists, review or delete it first';
        continue;
      }
      mkdirSync(draftsDir, { recursive: true });
      writeFileSync(target, o.yaml, 'utf-8');
      o.written = true;
    }
    return NextResponse.json({ drafts: out, directory: draftsDir.replace(/\\/g, '/') });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
