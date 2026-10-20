import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { existsSync } from 'node:fs';
import { getProjectsFile } from '../../../lib/agent-eval-paths';
import { existingAllowedProject } from '../../../lib/allowed-project';
import { findProject, readProjectEntries, setAddon, type TrainAddonConfig, type VoiceAddonConfig } from '../../../../../dist/addons/registry.js';

export const dynamic = 'force-dynamic';

/** GET /api/addons -> { addons: ['voice', 'train'], projects: [{ name, path, voice: config | null, train: config | null }] } */
export function GET() {
  const file = getProjectsFile();
  const projects = readProjectEntries(file)
    .filter((p) => typeof p.path === 'string')
    .map((p) => ({ name: String(p['name'] ?? p.path), path: String(p.path), exists: existsSync(String(p.path)), voice: p.addons?.voice ?? null, train: p.addons?.train ?? null }));
  return NextResponse.json({ addons: ['voice', 'train'], projects });
}

/**
 * POST /api/addons  body { project, addon: 'voice', enabled: boolean, provider?: 'local' | 'mock' | 'openai', specsDir?: string }
 * Switches an add-on on or off for ONE allowlisted project (writes agent-eval.projects.json). Off removes the setting; stored runs stay.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; addon?: string; enabled?: boolean; provider?: string; specsDir?: string; datasetsDir?: string; judge?: { provider?: string; model?: string } | null };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const project = body.project ? existingAllowedProject(body.project) : null;
  if (!project) return NextResponse.json({ error: 'Not an allowlisted project directory' }, { status: 400 });
  if (body.addon === 'train') {
    try {
      const before = findProject(getProjectsFile(), project)?.addons?.train;
      const datasetsDir = body.datasetsDir ?? before?.datasetsDir;
      const config: TrainAddonConfig | null = body.enabled === true ? { enabled: true, ...(datasetsDir ? { datasetsDir } : {}) } : null;
      setAddon(getProjectsFile(), project, 'train', config);
      return NextResponse.json({ project, addon: 'train', enabled: body.enabled === true });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
    }
  }
  if (body.addon !== 'voice') return NextResponse.json({ error: 'Unknown add-on (voice | train)' }, { status: 400 });
  try {
    // changing the speech provider must not drop what was configured before (e.g. a specsDir outside the project)
    const before = findProject(getProjectsFile(), project)?.addons?.voice;
    // `judge: null` clears the LLM source (back to the judge role); absent keeps what was set
    const judge = body.judge === null ? undefined : (body.judge ?? before?.judge);
    const provider = (body.provider ?? before?.provider) as VoiceAddonConfig['provider'] | undefined;
    const specsDir = body.specsDir ?? before?.specsDir;
    const config: VoiceAddonConfig | null = body.enabled === true ? { enabled: true, ...(provider ? { provider } : {}), ...(specsDir ? { specsDir } : {}), ...(judge ? { judge } : {}) } : null;
    setAddon(getProjectsFile(), project, 'voice', config);
    return NextResponse.json({ project, addon: 'voice', enabled: body.enabled === true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
