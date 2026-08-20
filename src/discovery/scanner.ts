import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { parse } from 'yaml';
import type {
  ProjectMap,
  AgentInfo,
  SkillInfo,
  CommandInfo,
  Dependency,
} from '../types.js';
import { parseAgentsMd } from './agents-md-parser.js';

/**
 * Scan a project's `.opencode/` directory to discover agents, skills, commands,
 * and build a dependency graph.
 */
export function scanProject(cwd: string): ProjectMap {
  const opencodePath = join(cwd, '.opencode');
  const agents = existsSync(join(opencodePath, 'agents'))
    ? scanAgents(join(opencodePath, 'agents'))
    : [];
  const skills = existsSync(join(opencodePath, 'skills'))
    ? scanSkills(join(opencodePath, 'skills'))
    : [];
  const commands = existsSync(join(opencodePath, 'commands'))
    ? scanCommands(join(opencodePath, 'commands'))
    : [];

  const agentsMdPath = join(cwd, 'AGENTS.md');
  const agentsMd = existsSync(agentsMdPath) ? parseAgentsMd(agentsMdPath) : null;

  const dependencies = buildDependencies(agents, skills);

  return { agents, skills, commands, agentsMd, dependencies };
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function scanAgents(dir: string): AgentInfo[] {
  const agents: AgentInfo[] = [];
  for (const file of readdirSync(dir)) {
    if (extname(file) !== '.md') continue;
    const filepath = join(dir, file);
    if (!statSync(filepath).isFile()) continue;
    agents.push(parseAgentMd(filepath));
  }
  return agents;
}

function parseAgentMd(filepath: string): AgentInfo {
  const raw = readFileSync(filepath, 'utf-8');
  const { frontmatter, body } = splitFrontmatter(raw);

  const name = basename(filepath, '.md');
  const description = typeof frontmatter['description'] === 'string'
    ? frontmatter['description']
    : '';

  // Subagents: @name references in the body
  const subagents = extractSubagentRefs(body);

  // Skills: skill://name URIs or plain skill name mentions
  const skills = extractSkillRefs(body);

  // Permissions from frontmatter
  const permissions = extractPermissions(frontmatter);

  return { name, filepath, description, subagents, skills, permissions };
}

/**
 * Extract `@name` references from markdown body (agent subagent mentions).
 */
function extractSubagentRefs(body: string): string[] {
  const refs = new Set<string>();
  const re = /@([a-zA-Z][\w-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m[1]) refs.add(m[1]);
  }
  return [...refs];
}

/**
 * Extract skill references from body text:
 *  - `skill://name` URIs
 *  - Inline mentions of skill names (handled later once skill list is known)
 */
function extractSkillRefs(body: string): string[] {
  const refs = new Set<string>();
  const re = /skill:\/\/([a-zA-Z][\w-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m[1]) refs.add(m[1]);
  }
  return [...refs];
}

/**
 * Extract permission entries from frontmatter. Looks for a `permissions` key
 * that is either a Record<string, string> or an array of strings.
 */
function extractPermissions(fm: Record<string, unknown>): Record<string, string> {
  const perms: Record<string, string> = {};
  const raw = fm['permissions'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      perms[k] = String(v);
    }
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string') {
        perms[entry] = 'true';
      }
    }
  }
  return perms;
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

function scanSkills(dir: string): SkillInfo[] {
  const skills: SkillInfo[] = [];
  for (const entry of readdirSync(dir)) {
    const skillDir = join(dir, entry);
    if (!statSync(skillDir).isDirectory()) continue;
    const skillMd = join(skillDir, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    skills.push(parseSkillMd(skillMd, entry));
  }
  return skills;
}

function parseSkillMd(filepath: string, dirName: string): SkillInfo {
  const raw = readFileSync(filepath, 'utf-8');
  const { frontmatter } = splitFrontmatter(raw);

  const name = typeof frontmatter['name'] === 'string'
    ? frontmatter['name']
    : dirName;
  const description = typeof frontmatter['description'] === 'string'
    ? frontmatter['description']
    : '';
  const triggers = Array.isArray(frontmatter['triggers'])
    ? (frontmatter['triggers'] as unknown[]).filter((t): t is string => typeof t === 'string')
    : [];

  return { name, filepath, description, triggers };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function scanCommands(dir: string): CommandInfo[] {
  const commands: CommandInfo[] = [];
  for (const file of readdirSync(dir)) {
    if (extname(file) !== '.md') continue;
    const filepath = join(dir, file);
    if (!statSync(filepath).isFile()) continue;
    commands.push({ name: basename(file, '.md'), filepath });
  }
  return commands;
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

function buildDependencies(agents: AgentInfo[], skills: SkillInfo[]): Dependency[] {
  const skillNames = new Set(skills.map((s) => s.name));
  const deps: Dependency[] = [];

  for (const agent of agents) {
    for (const sub of agent.subagents) {
      deps.push({ from: agent.name, to: sub, type: 'subagent' });
    }
    for (const sk of agent.skills) {
      deps.push({ from: agent.name, to: sk, type: 'skill' });
    }
    // Also check body for plain skill name mentions not caught by skill:// URIs
    // (already extracted during parsing into agent.skills)
  }

  return deps;
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

interface FrontmatterResult {
  frontmatter: Record<string, unknown>;
  body: string;
}

function splitFrontmatter(content: string): FrontmatterResult {
  const fmRe = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
  const match = fmRe.exec(content);
  if (!match?.[1]) {
    return { frontmatter: {}, body: content };
  }
  let parsed: unknown;
  try {
    parsed = parse(match[1]);
  } catch {
    parsed = {};
  }
  const frontmatter = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
    ? parsed as Record<string, unknown>
    : {};
  const body = content.slice(match[0].length);
  return { frontmatter, body };
}
