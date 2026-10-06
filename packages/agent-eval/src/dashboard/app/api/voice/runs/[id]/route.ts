import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, voiceScope } from '../../../../../lib/voice-server';
import { readRun } from '../../../../../../../dist/addons/voice/store.js';

export const dynamic = 'force-dynamic';

/** GET /api/voice/runs/<id>?project=<path> -> the run report (audio paths are made relative to the run; fetch them from /api/voice/audio) */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const { id } = await ctx.params;
    const run = readRun(scope.env.voiceDir, scope.project, id);
    if (!run) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    const root = run.outDir.length + 1;
    const relative = (p: string | undefined): string | undefined => (p ? p.slice(root).replace(/\\/g, '/') : undefined);
    const cases = run.cases.map((c) => ({
      ...c,
      input: c.input ? { ...c.input, path: relative(c.input.path) } : undefined,
      reply: c.reply ? { ...c.reply, path: relative(c.reply.path) } : undefined,
      attempts: c.attempts?.map((a) => ({ ...a, input: a.input ? { ...a.input, path: relative(a.input.path) } : undefined, reply: a.reply ? { ...a.reply, path: relative(a.reply.path) } : undefined })),
    }));
    return NextResponse.json({ ...run, outDir: undefined, cases });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
