import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isInsideProject, writableEvalsDir } from '../../../../lib/allowed-project';

export const dynamic = 'force-dynamic';

/**
 * POST /api/map/stub  body { projectPath, kind: 'agent'|'skill'|'command', name }
 * Writes one eval stub `<evalsDir>/<name>.eval.yaml` (default `<project>/evals`, or `evalsDir` from agent-eval.projects.json) for an uncovered node — the per-node variant of
 * `agent-eval init --from-opencode` (same YAML shape as src/cli/init.ts, but only for the clicked element and
 * without touching agent-eval.config.yaml / example.eval.yaml). 409 when the file already exists.
 */
export async function POST(request: NextRequest) {
  let body: { projectPath?: string; kind?: string; name?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const writable = body.projectPath ? writableEvalsDir(body.projectPath) : { error: 'Missing projectPath', status: 400 as const };
  if ('error' in writable) return NextResponse.json({ error: writable.error }, { status: writable.status });
  const project = resolve(body.projectPath!);
  const kind = body.kind ?? '';
  const name = (body.name ?? '').trim();
  if (!['agent', 'skill', 'command'].includes(kind)) return NextResponse.json({ error: `Cannot generate a stub for kind "${kind}"` }, { status: 400 });
  if (!name || !/^[\w./-]+$/.test(name) || name.includes('..')) return NextResponse.json({ error: 'Invalid node name' }, { status: 400 });

  // S17: the project's evals directory may live outside a read-only client repo (`evalsDir` in agent-eval.projects.json).
  const evalsDir = writable.dir;
  const fileName = `${name.replace(/[\\/]/g, '-')}.eval.yaml`;
  const dest = join(evalsDir, fileName);
  const label = isInsideProject(evalsDir, project) ? relative(project, dest).replace(/\\/g, '/') : dest.replace(/\\/g, '/');
  if (existsSync(dest)) return NextResponse.json({ error: `Spec already exists: ${label}`, file: label }, { status: 409 });
  try {
    mkdirSync(evalsDir, { recursive: true });
    writeFileSync(dest, stubYaml(kind, name), 'utf-8');
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
  return NextResponse.json({ file: label }, { status: 201 });
}

function stubYaml(kind: string, name: string): string {
  const short = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  if (kind === 'skill') {
    return `skill: ${short}
mode: skill
description: "Auto-generated eval stub for skill ${short} (from the atlas map)"
level: e2e
runner:
  timeout: 120
test_cases:
  - id: tc001_basic
    description: "Skill handles a basic prompt"
    prompt: "Follow the ${short} skill."
    assert:
      - type: contains
        value: "."
    tags: [smoke, auto-generated]
`;
  }
  if (kind === 'command') {
    return `command: ${short}
mode: command
description: "Auto-generated eval stub for command /${short} (from the atlas map)"
level: e2e
runner:
  timeout: 120
test_cases:
  - id: tc001_basic
    description: "Command produces output"
    prompt: "Run the command with a minimal input."
    assert:
      - type: contains
        value: "."
    tags: [smoke, auto-generated]
`;
  }
  // Agents keep their full OpenCode name (`folder/name`): spec-filter resolves `.opencode/agents/<agent>.md`.
  return `agent: ${name}
description: "Auto-generated eval stub for ${name} (from the atlas map)"
level: e2e
mode: standalone
runner:
  timeout: 120
test_cases:
  - id: tc001_basic
    description: "Agent handles a basic prompt"
    prompt: "List the files in the current directory."
    assert:
      - type: contains
        value: "."
    tags: [smoke, auto-generated]
`;
}
