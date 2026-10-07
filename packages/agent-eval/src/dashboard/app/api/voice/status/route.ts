import { existsSync } from 'node:fs';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, listJobs, voiceScope } from '../../../../lib/voice-server';
import { listVoiceSpecs } from '../../../../../../dist/addons/voice/service.js';
import { pythonPath } from '../../../../../../dist/addons/voice/providers.js';
import { resolveForTool } from '../../settings/lib';

export const dynamic = 'force-dynamic';

/** GET /api/voice/status?project=<path> -> { enabled, provider, specsDir, specs, localStackReady, jobs } — 403 when the add-on is off */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const provider = scope.cfg.provider ?? 'local';
    // which LLM answers `llm_judge`: the add-on's own source, else the judge role of agent-eval
    let judge: { provider: string; model: string; own: boolean } | undefined;
    try {
      const role = resolveForTool('agent-eval', scope.project).roles.judge;
      judge = { provider: scope.cfg.judge?.provider ?? role?.provider ?? '?', model: scope.cfg.judge?.model ?? (scope.cfg.judge?.provider ? '(provider default)' : role?.model || '(provider default)'), own: !!(scope.cfg.judge?.provider || scope.cfg.judge?.model) };
    } catch {
      judge = undefined;
    }
    const key = process.env['OPENAI_API_KEY'] ?? '';
    const speechProblem = provider === 'openai' && (!key || (key.startsWith('sk-or-') && !process.env['OPENAI_BASE_URL'])) ? (key ? 'OPENAI_API_KEY holds an OpenRouter key (sk-or-…): OpenAI speech rejects it. Use local speech.' : 'OPENAI_API_KEY is not set.') : undefined;
    return NextResponse.json({ enabled: true, provider, judge, ...(speechProblem ? { speechProblem } : {}), specsDir: scope.specsDir, specs: listVoiceSpecs(scope.specsDir), localStackReady: provider !== 'local' || existsSync(pythonPath()), jobs: listJobs(scope.project) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}
