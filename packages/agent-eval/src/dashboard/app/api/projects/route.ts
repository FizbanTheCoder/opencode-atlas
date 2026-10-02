import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getProjectsFile } from '../../../lib/agent-eval-paths';

export const dynamic = 'force-dynamic';

interface Project {
  id: string;
  name: string;
  path: string;
  hasOpencode: boolean;
  readOnly?: boolean;
  evalsDir?: string;
  atlasConfig?: string;
}

interface StoredProject {
  id: string;
  name: string;
  path: string;
  /** Dashboard never writes into the project (stubs, configs). */
  readOnly?: boolean;
  /** Evals kept outside the repo (absolute or relative to `path`); default <path>/evals. */
  evalsDir?: string;
  /** Atlas config kept outside the repo (absolute or relative to `path`). */
  atlasConfig?: string;
}

function readProjects(): StoredProject[] {
  const file = getProjectsFile();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as StoredProject[]) : [];
  } catch {
    return [];
  }
}

function writeProjects(projects: StoredProject[]): void {
  writeFileSync(getProjectsFile(), JSON.stringify(projects, null, 2), 'utf-8');
}

function decorate(p: StoredProject): Project {
  return { ...p, hasOpencode: existsSync(join(p.path, '.opencode')) };
}

export function GET() {
  try {
    return NextResponse.json(readProjects().map(decorate));
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { name?: string; path?: string; readOnly?: boolean; evalsDir?: string; atlasConfig?: string };
    const rawPath = (body.path ?? '').trim();
    if (!rawPath) {
      return NextResponse.json({ error: 'path is required' }, { status: 400 });
    }
    const abs = resolve(rawPath);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      return NextResponse.json(
        { error: `Not a directory: ${abs}` },
        { status: 400 },
      );
    }

    const projects = readProjects();
    if (projects.some((p) => p.path === abs)) {
      return NextResponse.json(
        { error: `Project already added: ${abs}` },
        { status: 409 },
      );
    }

    const name = (body.name ?? '').trim() || abs.split('/').filter(Boolean).pop() || abs;
    const evalsDir = body.evalsDir?.trim();
    const project: StoredProject = { id: randomUUID(), name, path: abs, ...(body.readOnly ? { readOnly: true } : {}), ...(evalsDir ? { evalsDir } : {}), ...(body.atlasConfig?.trim() ? { atlasConfig: body.atlasConfig.trim() } : {}) };
    projects.push(project);
    writeProjects(projects);
    return NextResponse.json(decorate(project), { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export function DELETE(request: NextRequest) {
  try {
    const id = request.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }
    const projects = readProjects();
    const next = projects.filter((p) => p.id !== id);
    writeProjects(next);
    return NextResponse.json({ removed: projects.length - next.length });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
