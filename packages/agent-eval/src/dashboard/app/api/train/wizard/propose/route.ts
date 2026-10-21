import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createClient } from 'llm-providers';
import { errorText, storedRootSessions, trainScope, withTrainDb } from '../../../../../lib/train-server';
import { resolveForTool } from '../../../settings/lib';
import { addDraft, assertDatasetName, getDraft } from '../../../../../../../dist/train/drafts.js';
import { buildProposalPrompt, extractCandidates, proposeAssertions } from '../../../../../../../dist/train/wizard.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/train/wizard/propose  body { project, dataset, candidateId, confirm?: boolean }
 * Without `confirm: true` nothing is sent: the answer is the exact text that WOULD go to the model, and to which provider and model
 * (a session holds real requests; they leave the machine only when you say so). With it, the `generate` role writes a rubric, and the
 * result becomes a draft for you to review. A candidate that already is a draft costs nothing: the existing draft is returned.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; dataset?: string; candidateId?: string; confirm?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = trainScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const dataset = String(body.dataset ?? '');
    assertDatasetName(dataset);
    const candidate = extractCandidates(storedRootSessions(scope.project)).find((c) => c.id === body.candidateId);
    if (!candidate) return NextResponse.json({ error: 'Candidate not found (the session may have been deleted)' }, { status: 404 });
    const existing = withTrainDb((db) => getDraft(db, scope.project, dataset, candidate.id));
    if (existing) return NextResponse.json({ draft: existing, created: false, suggestions: [] });
    const settings = resolveForTool('agent-eval', scope.project);
    const binding = settings.roles.generate;
    const where = { provider: binding?.provider ?? '?', model: binding?.model || '(provider default)' };
    if (body.confirm !== true) {
      const prompt = buildProposalPrompt(candidate);
      return NextResponse.json({ confirm: false, willSend: { ...where, chars: prompt.length, prompt } });
    }
    const client = createClient('generate', settings, { usage: { caller: 'dashboard train wizard', project: scope.project } });
    const proposal = await proposeAssertions(candidate, client);
    const defaults = proposal.suggestions.filter((s) => s.defaultOn).map((s) => s.assertion);
    const { draft, created } = withTrainDb((db) => addDraft(db, { projectPath: scope.project, dataset, candidate, assertions: defaults, proposalNote: proposal.note, confidence: proposal.confidence }));
    return NextResponse.json({ draft, created, suggestions: proposal.suggestions, ...where });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}
