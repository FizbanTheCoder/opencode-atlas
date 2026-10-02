import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, basename, relative, isAbsolute } from 'node:path';
import { buildGraph, loadConfig } from 'opencode-atlas';
import { validateSpecContent, specFileName, isValidSpecName, knownTargetsFromGraph, type KnownTargets } from '../../../lib/spec-validate';
import { existingAllowedProject, projectAtlasConfig, projectEvalsDir } from '../../../lib/allowed-project';

export const dynamic = 'force-dynamic';

/** Resolve the evals directory for a project: `evalsDir` from agent-eval.projects.json, else <project>/evals. */
function evalsDirFor(project: string): string {
  return projectEvalsDir(project);
}

/** Agents / skills / commands the project declares (atlas graph) — lets the editor flag unknown targets. */
async function knownTargetsFor(project: string | null): Promise<KnownTargets | undefined> {
  if (!project) return undefined;
  try {
    return knownTargetsFromGraph(await buildGraph(project, await loadConfig(project, projectAtlasConfig(project))));
  } catch {
    return undefined;
  }
}

/** GET /api/specs?project=<path>            -> { specs: string[] }
 *  GET /api/specs?project=<path>&name=<f>   -> { name, content } */
export function GET(request: NextRequest) {
  const project = request.nextUrl.searchParams.get('project');
  const name = request.nextUrl.searchParams.get('name');
  if (!project) {
    return NextResponse.json({ error: 'project is required' }, { status: 400 });
  }
  const projAbs = existingAllowedProject(project);
  if (!projAbs) {
    return NextResponse.json({ error: 'Invalid project directory' }, { status: 400 });
  }
  const dir = evalsDirFor(projAbs);
  try {
    if (name) {
      const safeName = basename(name);
      if (
        !isValidSpecName(safeName) ||
        (!safeName.endsWith('.eval.yaml') && !safeName.endsWith('.eval.yml'))
      ) {
        return NextResponse.json({ error: 'Invalid spec name' }, { status: 400 });
      }
      const file = join(dir, safeName);
      if (!existsSync(file)) return NextResponse.json({ error: 'Spec not found' }, { status: 404 });
      return NextResponse.json({ name: safeName, content: readFileSync(file, 'utf-8') });
    }
    const specs = existsSync(dir)
      ? readdirSync(dir).filter((f) => f.endsWith('.eval.yaml') || f.endsWith('.eval.yml')).sort()
      : [];
    return NextResponse.json({ evalsDir: dir, specs });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

/** POST /api/specs  body { project, name, content } -> create/overwrite a spec. */
export async function POST(request: NextRequest) {
  let body: { project?: string; name?: string; content?: string; validateOnly?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const content = body.content ?? '';
  // Dry-run validation for the editor's "Validate" button (no file written).
  if (body.validateOnly) {
    const known = await knownTargetsFor(body.project ? existingAllowedProject(body.project.trim()) : null);
    const v = validateSpecContent(content, known);
    return NextResponse.json({ ok: v.ok, errors: v.errors, warnings: v.warnings });
  }

  const project = (body.project ?? '').trim();
  const rawName = (body.name ?? '').trim();
  if (!project) return NextResponse.json({ error: 'project is required' }, { status: 400 });
  if (!rawName) return NextResponse.json({ error: 'name is required' }, { status: 400 });

  const projAbs = existingAllowedProject(project);
  if (!projAbs) {
    return NextResponse.json({ error: 'Invalid project directory' }, { status: 400 });
  }

  const validation = validateSpecContent(content, await knownTargetsFor(projAbs));
  if (!validation.ok) {
    return NextResponse.json({ error: 'Invalid spec', errors: validation.errors, warnings: validation.warnings }, { status: 400 });
  }

  const fileName = specFileName(rawName);
  const dir = resolve(evalsDirFor(projAbs));
  const target = resolve(dir, fileName);
  // Guard against path traversal — the resolved target must stay in the evals dir.
  const rel = relative(dir, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return NextResponse.json({ error: 'Invalid spec name' }, { status: 400 });
  }

  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, content, 'utf-8');
    return NextResponse.json({ ok: true, name: fileName, path: target, warnings: validation.warnings }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
