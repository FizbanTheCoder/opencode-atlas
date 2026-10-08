import { Command } from 'commander';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { projectsFilePath, readProjectEntries } from '../addons/registry.js';
import { loadConfig } from '../config.js';
import { COMMAND_NAME, SKILL_NAME, commandMarkdown, skillMarkdown, type SkillContext } from '../skill/skill-text.js';
import { resolveDbPath } from './db-path.js';
import { resolveEvalsDir, resolveProjectDir } from './run-paths.js';

/**
 * `agent-eval skill print | install`: the OpenCode skill (and an optional `/verify-evals` command) that let an agent run evals after
 * it has written one, and the regression check after a fix — see `agent-eval verify`.
 * Installing writes into the project's `.opencode/` only when you ask for it, and never into a project marked read-only.
 */

interface Common {
  projectDir?: string;
  evalsDir?: string;
}

function context(opts: Common): SkillContext {
  const config = loadConfig();
  return {
    cliPath: resolve(process.argv[1]!),
    project: resolveProjectDir(opts.projectDir ?? '.')!,
    evalsDir: resolveEvalsDir(config.evals_dir, opts.evalsDir),
    dbPath: resolveDbPath({ configStorage: config.storage }),
    platform: process.platform,
  };
}

const norm = (p: string): string => resolve(p).replace(/\\/g, '/').toLowerCase();

function isReadOnly(project: string, dbPath: string): boolean {
  const entries = readProjectEntries(projectsFilePath(dbPath));
  return entries.some((e) => typeof e.path === 'string' && norm(e.path) === norm(project) && e['readOnly'] === true);
}

function put(file: string, text: string, force: boolean): string {
  if (existsSync(file)) {
    if (readFileSync(file, 'utf-8') === text) return `up to date   ${file}`;
    if (!force) throw new Error(`${file} already exists and differs; use --force to replace it`);
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf-8');
  return `written      ${file}`;
}

export const skillCommand = new Command('skill').description('The OpenCode skill that lets an agent run evals after writing one and check for regressions after a fix');

const withPaths = (c: Command): Command => c
  .option('--project-dir <path>', 'Project the evals test (the folder with .opencode/); default: the current directory')
  .option('--evals-dir <path>', 'Directory with the *.eval.yaml files (overrides config evals_dir)');

withPaths(skillCommand.command('print').description('Print the skill text for this machine (paths filled in)'))
  .option('--command', 'Print the /verify-evals command instead')
  .action((opts: Common & { command?: boolean }) => {
    const c = context(opts);
    process.stdout.write(opts.command ? commandMarkdown(c) : skillMarkdown(c));
  });

export interface InstallOptions {
  global?: boolean;
  skillsDir?: string;
  withCommand?: boolean;
  force?: boolean;
}

/** Writes the skill (and the command) and returns what was done, one line per file. Throws with a plain reason when it must not write. */
export function installSkill(c: SkillContext, opts: InstallOptions, env: NodeJS.ProcessEnv = process.env): string[] {
  let skillsRoot: string;
  let commandsRoot: string | undefined;
  if (opts.skillsDir) {
    skillsRoot = resolve(opts.skillsDir);
  } else if (opts.global) {
    const base = join(env['XDG_CONFIG_HOME'] ? resolve(env['XDG_CONFIG_HOME']) : join(homedir(), '.config'), 'opencode');
    skillsRoot = join(base, 'skills');
    commandsRoot = join(base, 'commands');
  } else {
    if (isReadOnly(c.project, c.dbPath)) {
      throw new Error(`${c.project} is marked read-only in agent-eval.projects.json: nothing is written into it. Use --global (user-level) or --skills-dir <folder>.`);
    }
    skillsRoot = join(c.project, '.opencode', 'skills');
    commandsRoot = join(c.project, '.opencode', 'commands');
  }
  if (opts.withCommand && !commandsRoot) throw new Error('--with-command works with the project or --global install, not with --skills-dir');
  const done = [put(join(skillsRoot, SKILL_NAME, 'SKILL.md'), skillMarkdown(c), opts.force === true)];
  if (opts.withCommand && commandsRoot) done.push(put(join(commandsRoot, `${COMMAND_NAME}.md`), commandMarkdown(c), opts.force === true));
  return done;
}

withPaths(skillCommand.command('install').description(`Write ${SKILL_NAME}/SKILL.md for OpenCode: into the project's .opencode/skills (default), the user-level OpenCode folder (--global) or any skills folder (--skills-dir)`))
  .option('--global', 'Install for the user (~/.config/opencode), so it works in every project and nothing is written into a project')
  .option('--skills-dir <path>', 'Install into this skills folder (creates <path>/agent-eval/SKILL.md)')
  .option('--with-command', `Also write the /${COMMAND_NAME} command (project or --global only)`)
  .option('--force', 'Replace files that already exist and differ')
  .action((opts: Common & InstallOptions) => {
    try {
      const c = context(opts);
      for (const line of installSkill(c, opts)) console.log(line);
      console.log(`
OpenCode picks the skill up on the next session. The text has these paths baked in:
  project ${c.project}
  evals   ${c.evalsDir}
  db      ${c.dbPath}
Install again after moving any of them.`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });
