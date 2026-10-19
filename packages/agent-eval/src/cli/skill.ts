import { Command } from 'commander';
import { resolve } from 'node:path';
import { projectsFilePath, readProjectEntries } from '../addons/registry.js';
import { loadConfig } from '../config.js';
import {
  KINDS,
  TARGETS,
  autoTargets,
  checkPack,
  configRoot,
  installPack,
  itemState,
  loadPack,
  packDir,
  renderItem,
  scaffold,
  selectItems,
  uninstallPack,
  type InstallOptions,
  type Kind,
  type RenderContext,
  type Scope,
  type Target,
} from '../pack/pack.js';
import { resolveDbPath } from './db-path.js';
import { resolveEvalsDir, resolveProjectDir } from './run-paths.js';

/**
 * `agent-eval skill …`: the skills, agents and commands that help write, run and diagnose evals — one source (`pack/`), installed for
 * OpenCode and for Claude Code. Installing writes into a project (or the user's config folder) only when you ask for it, never into a
 * project marked read-only, and never over a file that is not from the pack unless you say `--force`.
 */

interface Common {
  projectDir?: string;
  evalsDir?: string;
}

interface Selection extends Common {
  target?: string;
  global?: boolean;
  dest?: string;
  only?: string[];
  kind?: string[];
  update?: boolean;
  force?: boolean;
  dryRun?: boolean;
  portable?: boolean;
}

const norm = (p: string): string => resolve(p).replace(/\\/g, '/').toLowerCase();

function isReadOnly(project: string, dbPath: string): boolean {
  const entries = readProjectEntries(projectsFilePath(dbPath));
  return entries.some((e) => typeof e.path === 'string' && norm(e.path) === norm(project) && e['readOnly'] === true);
}

/** The paths and the machine facts the skills are filled with. A user-level install bakes no project (it says "the current directory"). */
export function renderContext(opts: Common & { global?: boolean; dest?: string; portable?: boolean }, env: NodeJS.ProcessEnv = process.env): RenderContext {
  const config = loadConfig();
  const bakeProject = !opts.portable && (!opts.global || opts.projectDir !== undefined);
  const project = bakeProject ? resolveProjectDir(opts.projectDir ?? '.')! : undefined;
  return {
    cliPath: resolve(process.argv[1]!),
    project,
    evalsDir: project ? resolveEvalsDir(config.evals_dir, opts.evalsDir) : undefined,
    dbPath: resolveDbPath({ configStorage: config.storage }),
    platform: process.platform,
    ...(opts.portable ? { portable: true } : {}),
    ...(env['AGENT_EVAL_DASHBOARD'] ? { dashboard: env['AGENT_EVAL_DASHBOARD'] } : {}),
  };
}

function scopeOf(opts: Selection): Scope {
  if (opts.global && opts.dest) throw new Error('use --global or --dest, not both');
  return { global: opts.global === true, dest: opts.dest, project: opts.global || opts.dest ? undefined : resolveProjectDir(opts.projectDir ?? '.')! };
}

export function parseTargets(value: string | undefined, scope: Scope, env: NodeJS.ProcessEnv = process.env): Target[] {
  if (!value) return scope.dest ? ['opencode'] : autoTargets(scope, env);
  if (value === 'all') return [...TARGETS];
  if ((TARGETS as string[]).includes(value)) return [value as Target];
  throw new Error(`--target must be opencode, claude or all (not "${value}")`);
}

export function parseKinds(values?: string[]): Kind[] | undefined {
  if (!values || values.length === 0) return undefined;
  return values.map((v) => {
    const k = v.replace(/s$/, '') as Kind;
    if (!KINDS.includes(k)) throw new Error(`--kind must be skills, agents or commands (not "${v}")`);
    return k;
  });
}

function options(opts: Selection, env: NodeJS.ProcessEnv = process.env): InstallOptions {
  const scope = scopeOf(opts);
  return { ...scope, targets: parseTargets(opts.target, scope, env), only: opts.only, kinds: parseKinds(opts.kind), update: opts.update, force: opts.force, dryRun: opts.dryRun };
}

export function guardReadOnly(opts: Selection, ctx: RenderContext): void {
  if (opts.global || opts.dest || !ctx.project) return;
  if (isReadOnly(ctx.project, ctx.dbPath)) {
    throw new Error(`${ctx.project} is marked read-only in agent-eval.projects.json: nothing is written into it. Use --global (user-level) or --dest <folder>.`);
  }
}

export const skillCommand = new Command('skill').description(
  'Skills, agents and commands for writing, running and diagnosing evals, for OpenCode and Claude Code (one source: install, list, uninstall, check, new)',
);

const withPaths = (c: Command): Command => c
  .option('--project-dir <path>', 'Project the evals test (the folder with .opencode/); default: the current directory')
  .option('--evals-dir <path>', 'Directory with the *.eval.yaml files (overrides config evals_dir)');

const withSelection = (c: Command): Command => withPaths(c)
  .option('--target <tool>', 'opencode | claude | all (default: the tools whose folder already exists here, else opencode)')
  .option('--global', "User-level: the tool's own config folder (~/.config/opencode, ~/.claude), so it works in every project and nothing is written into one")
  .option('--dest <folder>', 'Install into this folder instead (gets skills/, agents/, commands/; with --target all: <folder>/opencode and <folder>/claude)')
  .option('--portable', 'No path of this machine in the text (the CLI is written as `agent-eval`): for files you commit into a repository')
  .option('--only <names...>', 'Only these items (skill / agent / command names)')
  .option('--kind <kinds...>', 'Only these kinds: skills, agents, commands');

withSelection(skillCommand.command('install').description('Install the pack for OpenCode and / or Claude Code (never over files that are not from the pack unless --force)'))
  .option('--update', 'Replace files of an older version of the pack (they carry its stamp and were not edited)')
  .option('--force', 'Replace anything that exists, including files edited by hand or not from the pack')
  .option('--dry-run', 'Show what would be written')
  .action((opts: Selection) => {
    try {
      const ctx = renderContext(opts);
      guardReadOnly(opts, ctx);
      const pack = loadPack();
      const io = options(opts);
      for (const line of installPack(pack, io, ctx)) console.log(line);
      const head = `\npack ${pack.name} ${pack.version}: ${selectItems(pack, io.only, io.kinds).length} item(s) for ${io.targets.join(' + ')}${io.dryRun ? ' (dry run)' : ''}.\nThe tools pick skills, agents and commands up in a NEW session.`;
      console.log(opts.portable
        ? `${head}\nPortable text: no path of this machine; the CLI is written as \`agent-eval\` (put it on PATH or define an alias, see docs/SETUP.md).`
        : `${head} The text has these paths filled in:
  agent-eval  ${ctx.cliPath}
  project     ${ctx.project ?? '(none: "the current directory" — a user-level install)'}
  evals       ${ctx.evalsDir ?? '(none: ./evals)'}
  database    ${ctx.dbPath}
Install again with --update after moving any of them or after \`git pull\`.`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

withSelection(skillCommand.command('list').description('What the pack contains and what is installed where (up to date, outdated, edited by hand)'))
  .action((opts: Selection) => {
    try {
      const pack = loadPack();
      const ctx = renderContext(opts);
      const base = options({ ...opts, target: opts.target ?? 'all' });
      const items = selectItems(pack, base.only, base.kinds);
      console.log(`pack ${pack.name} ${pack.version}: ${pack.items.filter((i) => i.kind === 'skill').length} skills, ${pack.items.filter((i) => i.kind === 'agent').length} agents, ${pack.items.filter((i) => i.kind === 'command').length} commands\n`);
      for (const i of items) console.log(`  ${i.kind.padEnd(8)} ${i.name.padEnd(24)} ${String(i.meta['description'] ?? '').replace(/\s+/g, ' ').slice(0, 90)}…`);
      const scopes: Array<{ label: string; scope: Scope }> = opts.dest
        ? [{ label: 'dest', scope: { dest: opts.dest } }]
        : opts.global
          ? [{ label: 'user', scope: { global: true } }]
          : [{ label: 'project', scope: { project: resolveProjectDir(opts.projectDir ?? '.')! } }, { label: 'user', scope: { global: true } }];
      for (const { label, scope } of scopes) {
        for (const target of base.targets) {
          const root = configRoot(target, scope, base.targets);
          const rows = items.map((i) => ({ i, state: itemState(root, pack, i, target, ctx) }));
          const installed = rows.filter((r) => r.state !== 'not installed');
          console.log(`\n${label} · ${target} · ${root}`);
          if (installed.length === 0) console.log('  nothing from the pack is installed here');
          for (const r of installed) console.log(`  ${r.state.padEnd(11)} ${r.i.kind.padEnd(8)} ${r.i.name}`);
        }
      }
      console.log('\nstates: up to date · outdated (an older pack or other paths: install --update) · edited (changed by hand: --force replaces) · foreign (a file of that name that is not from the pack)');
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

withSelection(skillCommand.command('uninstall').description('Remove what the pack installed (files that are not from the pack are kept unless --force)'))
  .option('--force', 'Also remove files that are not from the pack')
  .option('--dry-run', 'Show what would be removed')
  .action((opts: Selection) => {
    try {
      const ctx = renderContext(opts);
      guardReadOnly(opts, ctx);
      const lines = uninstallPack(loadPack(), options(opts), ctx);
      for (const l of lines) console.log(l);
      if (lines.length === 0) console.log('nothing from the pack is installed there');
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

skillCommand
  .command('check')
  .description('Check the pack against the code: front matter, placeholders, the commands and flags the skills name, the assertion types, the files they mention')
  .option('--json', 'Print the result as JSON')
  .action(async (opts: { json?: boolean }) => {
    try {
      const { buildProgram } = await import('./program.js'); // loaded here: program.ts imports this file
      const result = checkPack(loadPack(), buildProgram());
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const w of result.warnings) console.log(`warning  ${w}`);
        for (const e of result.errors) console.log(`error    ${e}`);
        console.log(result.errors.length === 0 ? `the pack is sound${result.warnings.length ? ` (${result.warnings.length} warning(s))` : ''}` : `${result.errors.length} problem(s)`);
      }
      if (result.errors.length > 0) process.exitCode = 1;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

skillCommand
  .command('new <name>')
  .description('Scaffold a new skill (or an agent / command) in the pack, from the template')
  .requiredOption('--description <text>', 'What it does and when to use it (this text decides whether the tool uses it)')
  .option('--agent', 'Scaffold an agent instead of a skill')
  .option('--command', 'Scaffold a command instead of a skill')
  .action((name: string, opts: { description: string; agent?: boolean; command?: boolean }) => {
    try {
      const kind: Kind = opts.agent ? 'agent' : opts.command ? 'command' : 'skill';
      const file = scaffold(packDir(), kind, name, opts.description);
      console.log(`written      ${file}\nEdit it, then: agent-eval skill check`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

withSelection(skillCommand.command('print <name>').description('Print one item as it would be installed on this machine (paths filled in)'))
  .action((name: string, opts: Selection) => {
    try {
      const pack = loadPack();
      const item = pack.items.find((i) => i.name === name);
      if (!item) throw new Error(`no item named "${name}" (${pack.items.map((i) => i.name).join(', ')})`);
      const io = options(opts);
      process.stdout.write(renderItem(pack, item, io.targets[0]!, renderContext(opts))[0]!.text);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });
