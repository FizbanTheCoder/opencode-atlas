import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildGraph, loadConfig, type LintIssue } from 'opencode-atlas';
import { existingAllowedProject, projectAtlasConfig } from '../../../../lib/allowed-project';
import { errorMessage } from '../../../../lib/sessions-server';
// Compiled agent-eval modules (the dashboard runs against `dist/`).
import { buildMapFixText, lintIssuesToFindings, summariseByRule, unknownRules } from '../../../../../../dist/sessions/mapfixprompt.js';

export const dynamic = 'force-dynamic';

export interface MapFixResponse {
  /** Paste-ready text for Claude / OpenCode, in the same shape as the Sessions tab's fix prompt. */
  text: string;
  /** Problems that made it into the text (after grouping and the cap). */
  problems: number;
  /** Problems left out by the cap or by severity. */
  omitted: number;
  /** Rough token count of the text. */
  tokens: number;
  /** How many signals each rule contributes, so 26 identical signals read as one line. */
  summary: Array<{ rule: string; count: number; severity: string }>;
  /** Findings of unknown rule (not one the atlas emits) — reported, never silently given a made-up fix. */
  unknownRules: string[];
}

/**
 * POST /api/map/fixprompt  body { project, format: 'prompt' | 'issue', lang?, minSeverity?, rule?, maxProblems? }
 * -> { text, problems, omitted, tokens, summary, unknownRules }
 *
 * The problems the atlas found for a project (lint + the runtime/coverage overlay) turned into a prompt to paste into
 * Claude / OpenCode — the same output shape as /api/sessions/fixprompt, fed by the atlas instead of recorded sessions.
 * Read-only: nothing is written anywhere, and the text is built here from a fresh scan of the allowlisted project.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; format?: string; lang?: string; minSeverity?: string; rule?: string; maxProblems?: number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.project) return NextResponse.json({ error: 'project is required' }, { status: 400 });
  const project = existingAllowedProject(body.project);
  if (!project) return NextResponse.json({ error: 'Not an allowlisted project directory' }, { status: 400 });

  const lang = body.lang === 'pl' ? 'pl' : 'en';
  const sev = body.minSeverity === 'error' || body.minSeverity === 'info' ? body.minSeverity : 'warning';
  const format = body.format === 'issue' ? 'issue' : 'prompt';
  const maxProblems = Number.isFinite(body.maxProblems) ? Math.min(60, Math.max(1, Math.floor(body.maxProblems as number))) : 15;

  try {
    const graph = await buildGraph(project, await loadConfig(project, projectAtlasConfig(project)));
    let issues: LintIssue[] = graph.issues;
    if (body.rule) issues = issues.filter((i) => i.rule === body.rule);
    const findings = lintIssuesToFindings(issues, lang);
    const out = buildMapFixText(findings, {
      format,
      lang,
      minSeverity: sev,
      maxProblems,
      ...(project ? { project: project.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '' } : {}),
    });
    const body_: MapFixResponse = {
      ...out,
      tokens: Math.ceil(out.text.length / 4),
      summary: summariseByRule(issues),
      unknownRules: unknownRules(findings, lang),
    };
    return NextResponse.json(body_);
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}