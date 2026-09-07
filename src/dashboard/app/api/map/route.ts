import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { existingAllowedProject } from '../../../lib/allowed-project';
import { getRepoRoot } from '../../../lib/agent-eval-paths';

interface AgentInfo { name: string; description: string; subagents: string[]; skills: string[]; }
interface SkillInfo { name: string; description: string; }
interface Dependency { from: string; to: string; type: 'subagent' | 'skill'; }

function parseFrontmatter(raw: string): { frontmatter: Record<string, string>; body: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: raw };
  const fm: Record<string, string> = {};
  for (const line of match[1]!.split('\n')) {
    const kv = line.match(/^(\w+):\s*(.+)/);
    if (kv) fm[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, '');
  }
  return { frontmatter: fm, body: match[2]! };
}

function scanProjectInline(cwd: string) {
  const agents: AgentInfo[] = [];
  const skills: SkillInfo[] = [];
  const commands: { name: string }[] = [];
  const dependencies: Dependency[] = [];
  let agentsMd: { hardInvariants: string[] } | null = null;

  const agentsDir = join(cwd, '.opencode', 'agents');
  if (existsSync(agentsDir)) {
    for (const f of readdirSync(agentsDir).filter(f => f.endsWith('.md'))) {
      const raw = readFileSync(join(agentsDir, f), 'utf-8');
      const { frontmatter, body } = parseFrontmatter(raw);
      const name = basename(f, '.md');
      const subagents = [...body.matchAll(/@([\w-]+)/g)].map(m => m[1]!);
      const skillRefs = [...body.matchAll(/skill:\/\/([\w-]+)/g)].map(m => m[1]!);
      agents.push({ name, description: frontmatter['description'] ?? '', subagents, skills: skillRefs });
      for (const s of subagents) dependencies.push({ from: name, to: s, type: 'subagent' });
      for (const s of skillRefs) dependencies.push({ from: name, to: s, type: 'skill' });
    }
  }

  const skillsDir = join(cwd, '.opencode', 'skills');
  if (existsSync(skillsDir)) {
    for (const d of readdirSync(skillsDir, { withFileTypes: true }).filter(d => d.isDirectory())) {
      const skillFile = join(skillsDir, d.name, 'SKILL.md');
      if (existsSync(skillFile)) {
        const { frontmatter } = parseFrontmatter(readFileSync(skillFile, 'utf-8'));
        skills.push({ name: d.name, description: frontmatter['description'] ?? '' });
      }
    }
  }

  const cmdsDir = join(cwd, '.opencode', 'commands');
  if (existsSync(cmdsDir)) {
    for (const f of readdirSync(cmdsDir).filter(f => f.endsWith('.md'))) {
      commands.push({ name: basename(f, '.md') });
    }
  }

  const agentsMdPath = join(cwd, 'AGENTS.md');
  if (existsSync(agentsMdPath)) {
    const content = readFileSync(agentsMdPath, 'utf-8');
    const invariants: string[] = [];
    let inSection = false;
    for (const line of content.split('\n')) {
      if (/^##\s+hard invariant/i.test(line)) { inSection = true; continue; }
      if (inSection && /^##\s/.test(line)) { inSection = false; }
      if (inSection) {
        const m = line.match(/^\d+\.\s+(.+)/);
        if (m) invariants.push(m[1]!);
      }
    }
    agentsMd = { hardInvariants: invariants };
  }

  return { agents, skills, commands, agentsMd, dependencies };
}

export function GET(request: NextRequest) {
  const cwdParam = request.nextUrl.searchParams.get('cwd');
  const cwd = cwdParam ? existingAllowedProject(cwdParam) : getRepoRoot();
  if (cwdParam && !cwd) {
    return NextResponse.json({ error: 'Invalid project directory' }, { status: 400 });
  }
  try {
    return NextResponse.json(scanProjectInline(cwd ?? getRepoRoot()));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
