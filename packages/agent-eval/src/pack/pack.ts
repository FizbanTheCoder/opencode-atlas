import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { ASSERTION_TYPE_NAMES } from '../eval/spec-loader.js';

/**
 * The agent-eval pack: skills, agents and commands for writing, running and diagnosing evals, kept as ONE source (`packages/agent-eval/pack/`)
 * and installed for OpenCode and for Claude Code. Skills are the same format in both tools; agents and commands differ in their front matter,
 * so they are written neutrally and rendered per tool. Placeholders (`{{CLI}}`, `{{PROJECT}}` …) are filled at install, and every installed
 * file carries a stamp so `skill list` can say whether it is up to date, outdated or edited by hand.
 */

export type Target = 'opencode' | 'claude';
export const TARGETS: Target[] = ['opencode', 'claude'];
export type Kind = 'skill' | 'agent' | 'command';
export const KINDS: Kind[] = ['skill', 'agent', 'command'];

export interface PackFile {
  /** Path inside the item: `SKILL.md`, `references/x.md`, or `<name>.md` for an agent / command. */
  rel: string;
  text: string;
}

export interface PackItem {
  kind: Kind;
  name: string;
  /** The front matter of the primary file (`SKILL.md` / `<name>.md`). */
  meta: Record<string, unknown>;
  /** The primary file is `files[0]`. */
  files: PackFile[];
}

export interface Pack {
  dir: string;
  name: string;
  version: string;
  description: string;
  items: PackItem[];
  /** Problems found while loading (a missing include, unreadable front matter): `skill check` reports them. */
  problems: string[];
}

const lf = (t: string): string => t.replace(/\r\n/g, '\n');

export function splitFrontMatter(text: string): { meta: Record<string, unknown>; raw: string; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(lf(text));
  if (!m) return { meta: {}, raw: '', body: lf(text) };
  let meta: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(m[1]!) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
  } catch {
    meta = { __invalid: true };
  }
  return { meta, raw: m[1]!, body: lf(text).slice(m[0].length) };
}

/** The pack that ships with this package: `<package>/pack`, from both `src/pack` and `dist/pack`. */
export function packDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'pack');
}

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else out.push(p.slice(base.length + 1).replace(/\\/g, '/'));
  }
  return out.sort();
}

export function loadPack(dir: string = packDir()): Pack {
  const problems: string[] = [];
  const manifestFile = join(dir, 'pack.json');
  let manifest: { name?: string; version?: string; description?: string; include?: Record<string, string> } = {};
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf-8')) as typeof manifest;
  } catch (err) {
    problems.push(`pack.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  const include = manifest.include ?? {};
  const items: PackItem[] = [];

  const skillsDir = join(dir, 'skills');
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir).sort()) {
      const sd = join(skillsDir, name);
      if (!statSync(sd).isDirectory()) continue;
      const files = walk(sd).map((rel): PackFile => ({ rel, text: lf(readFileSync(join(sd, rel), 'utf-8')) }));
      for (const [dest, source] of Object.entries(include)) {
        if (!dest.startsWith(`skills/${name}/`)) continue;
        const rel = dest.slice(`skills/${name}/`.length);
        const src = resolve(dir, source);
        if (!existsSync(src)) {
          problems.push(`include ${dest}: the source ${source} does not exist`);
          continue;
        }
        const text = lf(readFileSync(src, 'utf-8'));
        const at = files.findIndex((f) => f.rel === rel);
        if (at >= 0) files[at] = { rel, text };
        else files.push({ rel, text });
      }
      const primary = files.find((f) => f.rel === 'SKILL.md');
      if (!primary) {
        problems.push(`skills/${name}: no SKILL.md`);
        continue;
      }
      files.splice(files.indexOf(primary), 1);
      files.unshift(primary);
      items.push({ kind: 'skill', name, meta: splitFrontMatter(primary.text).meta, files });
    }
  }
  for (const [kind, folder] of [['agent', 'agents'], ['command', 'commands']] as const) {
    const d = join(dir, folder);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.md')).sort()) {
      const text = lf(readFileSync(join(d, f), 'utf-8'));
      const name = f.slice(0, -3);
      items.push({ kind, name, meta: splitFrontMatter(text).meta, files: [{ rel: f, text }] });
    }
  }
  return { dir, name: manifest.name ?? 'agent-eval-pack', version: manifest.version ?? '0.0.0', description: manifest.description ?? '', items, problems };
}

// ---------- placeholders ----------

export interface RenderContext {
  /** Absolute path of `bin/agent-eval.js`. */
  cliPath: string;
  /** Absolute project directory; absent for a user-level install (the skill then says "the current directory"). */
  project?: string | undefined;
  evalsDir?: string | undefined;
  dbPath: string;
  platform: NodeJS.Platform;
  dashboard?: string | undefined;
  /** No path of this machine in the text (for files committed into a repository): the CLI is `agent-eval`, the database `./agent-eval.db`. */
  portable?: boolean | undefined;
}

export const PLACEHOLDERS = ['CLI', 'PROJECT', 'EVALS', 'PROJECT_PATH', 'EVALS_PATH', 'DB', 'DB_ENV', 'DASHBOARD'] as const;
/** Variables only the scaffold template uses (`skill new`). */
export const TEMPLATE_VARIABLES = ['NAME', 'DESCRIPTION', 'TITLE'] as const;

const fwd = (p: string): string => p.replace(/\\/g, '/');
const quoted = (p: string): string => `"${fwd(p)}"`;

function values(ctx: RenderContext): Record<string, string> {
  const db = ctx.portable ? './agent-eval.db' : fwd(ctx.dbPath);
  return {
    CLI: ctx.portable ? 'agent-eval' : `node ${quoted(ctx.cliPath)}`,
    PROJECT: ctx.project ? quoted(ctx.project) : '.',
    EVALS: ctx.evalsDir ? quoted(ctx.evalsDir) : './evals',
    PROJECT_PATH: ctx.project ? fwd(ctx.project) : 'the current directory',
    EVALS_PATH: ctx.evalsDir ? fwd(ctx.evalsDir) : './evals',
    DB: db,
    DB_ENV: ctx.portable
      ? 'set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)'
      : ctx.platform === 'win32'
      ? `PowerShell: \`$env:AGENT_EVAL_DB = "${db}"\` once per shell, bash: \`export AGENT_EVAL_DB="${db}"\``
      : `\`export AGENT_EVAL_DB="${db}"\``,
    DASHBOARD: ctx.dashboard ?? 'http://127.0.0.1:3003',
  };
}

/** Fills `{{NAME}}`; `{{!NAME}}` prints `{{NAME}}` itself; an unknown name is left as it is (`skill check` reports it). */
export function fill(text: string, ctx: RenderContext): string {
  const v = values(ctx);
  return text.replace(/\{\{(!?)([A-Z_]+)\}\}/g, (m, bang: string, name: string) => (bang ? `{{${name}}}` : name in v ? v[name]! : m));
}

// ---------- rendering for a tool ----------

const CLAUDE_TOOLS: Record<string, string[]> = {
  read: ['Read', 'Grep', 'Glob'],
  write: ['Write', 'Edit'],
  shell: ['Bash'],
  delegate: ['Task'],
};
export const CAPABILITIES = Object.keys(CLAUDE_TOOLS);

const yamlBlock = (o: Record<string, unknown>): string => stringifyYaml(o, { lineWidth: 0 }).trimEnd();

function frontMatterFor(item: PackItem, target: Target, rawOriginal: string): string {
  if (item.kind === 'skill') return rawOriginal; // the same format in both tools
  const m = item.meta;
  const description = String(m['description'] ?? '');
  if (item.kind === 'agent') {
    if (target === 'opencode') {
      return yamlBlock({ description, mode: m['role'] === 'subagent' ? 'subagent' : 'primary', ...(m['temperature'] !== undefined ? { temperature: m['temperature'] } : {}) });
    }
    const caps = Array.isArray(m['capabilities']) ? (m['capabilities'] as string[]) : [];
    const tools = [...new Set(caps.flatMap((c) => CLAUDE_TOOLS[c] ?? []))];
    return yamlBlock({ name: item.name, description, ...(tools.length ? { tools: tools.join(', ') } : {}) });
  }
  // command
  return target === 'opencode'
    ? yamlBlock({ description, ...(m['agent'] ? { agent: m['agent'] } : {}) })
    : yamlBlock({ description, ...(m['argument-hint'] ? { 'argument-hint': m['argument-hint'] } : {}) });
}

export interface RenderedFile {
  rel: string;
  /** What is written, stamp included. */
  text: string;
  /** What the stamp hash covers: every file of the item, without stamps. */
  primary: boolean;
}

const STAMP_RE = /^<!-- agent-eval-pack (\S+) ([0-9a-f]{12}) ([0-9a-f]{8}) -->\r?\n?/;

export function itemHash(files: Array<{ rel: string; text: string }>): string {
  const h = createHash('sha256');
  for (const f of files) h.update(`${f.rel}\0${f.text}\0`);
  return h.digest('hex').slice(0, 12);
}

/** A short hash of one file's own content (front matter + body), used to tell "edited by hand" from "an older version of the pack". */
const selfHash = (raw: string, body: string): string => createHash('sha256').update(`${raw}\0${body.replace(/^\n+/, '')}`).digest('hex').slice(0, 8);

export function renderItem(pack: Pack, item: PackItem, target: Target, ctx: RenderContext): RenderedFile[] {
  const plain = item.files.map((f, i) => {
    const text = fill(f.text, ctx);
    if (i !== 0) return { rel: f.rel, text };
    const { meta, raw, body } = splitFrontMatter(text);
    return { rel: f.rel, text: `---\n${frontMatterFor({ ...item, meta: { ...item.meta, ...meta } }, target, raw)}\n---\n${body}` };
  });
  const hash = itemHash(plain);
  return plain.map((f, i) => {
    if (i !== 0) return { rel: f.rel, text: f.text, primary: false };
    const { raw, body } = splitFrontMatter(f.text);
    return { rel: f.rel, text: `---\n${raw}\n---\n<!-- agent-eval-pack ${pack.version} ${hash} ${selfHash(raw, body)} -->\n${body.replace(/^\n+/, '\n')}`, primary: true };
  });
}

/** The stamp of an installed primary file, and whether the file still has the content it was written with. */
export function stampOf(text: string): { version: string; hash: string; untouched: boolean } | undefined {
  const { raw, body } = splitFrontMatter(text);
  const m = STAMP_RE.exec(body);
  if (!m) return undefined;
  return { version: m[1]!, hash: m[2]!, untouched: selfHash(raw, body.slice(m[0].length)) === m[3] };
}

// ---------- where things are installed ----------

export interface Scope {
  /** `global`: the user's config folder of each tool. Otherwise the project (or `dest`). */
  global?: boolean;
  /** Install into this folder instead (a config root: it gets `skills/`, `agents/`, `commands/`; with two targets `<dest>/<target>/`). */
  dest?: string | undefined;
  project?: string | undefined;
}

export function configRoot(target: Target, scope: Scope, targets: Target[], env: NodeJS.ProcessEnv = process.env): string {
  if (scope.dest) return targets.length > 1 ? join(resolve(scope.dest), target) : resolve(scope.dest);
  if (scope.global) {
    if (target === 'opencode') return join(env['XDG_CONFIG_HOME'] ? resolve(env['XDG_CONFIG_HOME']) : join(homedir(), '.config'), 'opencode');
    return env['CLAUDE_CONFIG_DIR'] ? resolve(env['CLAUDE_CONFIG_DIR']) : join(homedir(), '.claude');
  }
  if (!scope.project) throw new Error('a project install needs a project directory');
  return join(scope.project, target === 'opencode' ? '.opencode' : '.claude');
}

const FOLDER: Record<Kind, string> = { skill: 'skills', agent: 'agents', command: 'commands' };

export function itemPaths(root: string, item: PackItem): Array<{ rel: string; abs: string }> {
  return item.files.map((f) => ({ rel: f.rel, abs: item.kind === 'skill' ? join(root, FOLDER.skill, item.name, f.rel) : join(root, FOLDER[item.kind], f.rel) }));
}

/** Which tools to install for when `--target` is not given: the ones whose folder already exists here; else OpenCode. */
export function autoTargets(scope: Scope, env: NodeJS.ProcessEnv = process.env): Target[] {
  const found = TARGETS.filter((t) => existsSync(configRoot(t, scope, [t], env)));
  return found.length > 0 ? found : ['opencode'];
}

// ---------- state, install, uninstall ----------

export type State = 'not installed' | 'up to date' | 'outdated' | 'edited' | 'foreign';

/** Compares the installed files of one item with what the pack renders now. */
export function itemState(root: string, pack: Pack, item: PackItem, target: Target, ctx: RenderContext): State {
  const rendered = renderItem(pack, item, target, ctx);
  const paths = itemPaths(root, item);
  const primaryAbs = paths[0]!.abs;
  if (!existsSync(primaryAbs)) return 'not installed';
  const installed = lf(readFileSync(primaryAbs, 'utf-8'));
  const same = rendered.every((f, i) => existsSync(paths[i]!.abs) && lf(readFileSync(paths[i]!.abs, 'utf-8')) === f.text);
  if (same) return 'up to date';
  const stamp = stampOf(installed);
  if (!stamp) return 'foreign';
  if (!stamp.untouched) return 'edited';
  return stamp.hash === stampOf(rendered[0]!.text)!.hash ? 'edited' : 'outdated';
}

export interface InstallOptions extends Scope {
  targets: Target[];
  only?: string[] | undefined;
  kinds?: Kind[] | undefined;
  /** Replace files of an older pack version (they carry our stamp). */
  update?: boolean | undefined;
  /** Replace anything, including files edited by hand or not from the pack. */
  force?: boolean | undefined;
  dryRun?: boolean | undefined;
}

export function selectItems(pack: Pack, only?: string[], kinds?: Kind[]): PackItem[] {
  const names = new Set(pack.items.map((i) => i.name));
  for (const n of only ?? []) if (!names.has(n)) throw new Error(`no item named "${n}" in the pack (${[...names].join(', ')})`);
  return pack.items.filter((i) => (!only || only.length === 0 || only.includes(i.name)) && (!kinds || kinds.length === 0 || kinds.includes(i.kind)));
}

export function installPack(pack: Pack, opts: InstallOptions, ctx: RenderContext, env: NodeJS.ProcessEnv = process.env): string[] {
  const items = selectItems(pack, opts.only, opts.kinds);
  if (items.length === 0) throw new Error('nothing selected to install');
  const plan: Array<{ target: Target; item: PackItem; state: State; root: string }> = [];
  for (const target of opts.targets) {
    const root = configRoot(target, opts, opts.targets, env);
    for (const item of items) plan.push({ target, item, root, state: itemState(root, pack, item, target, ctx) });
  }
  const blocked = plan.filter((p) => (p.state === 'outdated' && !opts.update && !opts.force) || ((p.state === 'edited' || p.state === 'foreign') && !opts.force));
  if (blocked.length > 0) {
    const lines = blocked.map((p) => `  ${p.target} ${p.item.kind} ${p.item.name}: ${p.state === 'outdated' ? 'an older version of the pack is installed' : p.state === 'edited' ? 'edited by hand' : 'not from the pack'}`);
    const how = blocked.every((p) => p.state === 'outdated') ? 'use --update to replace them' : 'use --force to replace them (--update replaces only the outdated ones)';
    throw new Error(`nothing was written; these already exist:\n${lines.join('\n')}\n${how}`);
  }
  const out: string[] = [];
  for (const p of plan) {
    const rendered = renderItem(pack, p.item, p.target, ctx);
    const paths = itemPaths(p.root, p.item);
    if (p.state === 'up to date') {
      out.push(`up to date   ${paths[0]!.abs}`);
      continue;
    }
    for (let i = 0; i < rendered.length; i++) {
      const abs = paths[i]!.abs;
      if (!opts.dryRun) {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, rendered[i]!.text, 'utf-8');
      }
      out.push(`${opts.dryRun ? 'would write ' : p.state === 'not installed' ? 'written      ' : 'updated      '}${abs}`);
    }
  }
  return out;
}

export function uninstallPack(pack: Pack, opts: InstallOptions, ctx: RenderContext, env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const target of opts.targets) {
    const root = configRoot(target, opts, opts.targets, env);
    for (const item of selectItems(pack, opts.only, opts.kinds)) {
      const state = itemState(root, pack, item, target, ctx);
      if (state === 'not installed') continue;
      if (state === 'foreign' && !opts.force) {
        out.push(`kept         ${itemPaths(root, item)[0]!.abs} (not from the pack; --force removes it)`);
        continue;
      }
      for (const f of itemPaths(root, item)) {
        if (!opts.dryRun) rmSync(f.abs, { force: true });
        out.push(`${opts.dryRun ? 'would remove ' : 'removed      '}${f.abs}`);
      }
      if (item.kind === 'skill' && !opts.dryRun) {
        const dir = dirname(itemPaths(root, item)[0]!.abs);
        for (const sub of ['references', '']) {
          const d = sub ? join(dir, sub) : dir;
          if (existsSync(d) && readdirSync(d).length === 0) rmSync(d, { recursive: true, force: true });
        }
      }
    }
  }
  return out;
}

// ---------- scaffolding ----------

export const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function scaffold(dir: string, kind: Kind, name: string, description: string): string {
  if (!NAME_RE.test(name) || name.length > 64) throw new Error(`"${name}": use lowercase letters, digits and single hyphens, at most 64 characters`);
  const title = name.replace(/^agent-eval-/, '').split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
  if (kind === 'skill') {
    const target = join(dir, 'skills', name, 'SKILL.md');
    if (existsSync(target)) throw new Error(`${target} already exists`);
    const templateFile = join(dir, 'skills', 'agent-eval-skill-kit', 'references', 'skill-template.md');
    const fallback = ['---', 'name: {{NAME}}', 'description: >-', '  {{DESCRIPTION}}', '---', '', '# {{TITLE}}', ''].join('\n');
    const template = existsSync(templateFile) ? lf(readFileSync(templateFile, 'utf-8')) : fallback;
    const text = template.replace(/\{\{NAME\}\}/g, name).replace(/\{\{TITLE\}\}/g, title).replace(/\{\{DESCRIPTION\}\}/g, description.replace(/\n/g, ' '));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, 'utf-8');
    return target;
  }
  const folder = kind === 'agent' ? 'agents' : 'commands';
  const target = join(dir, folder, `${name}.md`);
  if (existsSync(target)) throw new Error(`${target} already exists`);
  const oneLine = description.replace(/\s+/g, ' ').trim();
  const text = (kind === 'agent'
    ? ['---', 'description: >-', `  ${oneLine}`, 'role: subagent', 'capabilities: [read]', '---', '', `# ${name}`, '', 'What this agent does, what it must never do, and the format of its answer.', '']
    : ['---', 'description: >-', `  ${oneLine}`, 'argument-hint: "<what the user types after the command>"', '---', '', 'Task: $ARGUMENTS', '', 'Load the `agent-eval-…` skill and follow it.', '']
  ).join('\n');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, 'utf-8');
  return target;
}

// ---------- check ----------

export interface CheckResult {
  errors: string[];
  warnings: string[];
}

function cliTree(program: Command): Map<string, Command> {
  const map = new Map<string, Command>();
  const visit = (cmd: Command, path: string): void => {
    map.set(path, cmd);
    for (const c of cmd.commands) visit(c, `${path} ${c.name()}`.trim());
  };
  visit(program, '');
  return map;
}

const flagsOf = (cmd: Command): Set<string> => new Set([...cmd.options.map((o) => o.long ?? ''), '--help', '-h']);

/** Validates the pack against the real code: front matter, placeholders, the commands and flags the skills name, the assertion types. */
export function checkPack(pack: Pack, program: Command, opts: { packageRoot?: string } = {}): CheckResult {
  const errors: string[] = [...pack.problems];
  const warnings: string[] = [];
  const tree = cliTree(program);
  const packageRoot = opts.packageRoot ?? resolve(pack.dir, '..');
  if (!/^\d+\.\d+\.\d+$/.test(pack.version)) errors.push(`pack.json: version "${pack.version}" is not x.y.z`);
  const names = new Set<string>();
  const agentNames = new Set(pack.items.filter((i) => i.kind === 'agent').map((i) => i.name));

  for (const item of pack.items) {
    const label = `${item.kind} ${item.name}`;
    const key = `${item.kind}:${item.name}`;
    if (names.has(key)) errors.push(`${label}: duplicate`);
    names.add(key);
    const m = item.meta;
    if (m['__invalid']) errors.push(`${label}: the front matter is not valid YAML`);
    const description = typeof m['description'] === 'string' ? (m['description'] as string).trim() : '';
    if (!description) errors.push(`${label}: description is missing`);
    if (description.length > 1024) errors.push(`${label}: description is ${description.length} characters (maximum 1024)`);
    if (item.kind === 'skill') {
      if (m['name'] !== item.name) errors.push(`${label}: front matter name "${String(m['name'])}" must equal the folder name`);
      if (!NAME_RE.test(item.name) || item.name.length > 64) errors.push(`${label}: name must be lowercase letters, digits and single hyphens, at most 64`);
      if (description && description.length < 60) warnings.push(`${label}: the description is very short; say what it does and when to use it`);
      const lines = item.files[0]!.text.split('\n').length;
      if (lines > 600) errors.push(`${label}: SKILL.md has ${lines} lines (maximum 600; move detail into references/)`);
      else if (lines > 400) warnings.push(`${label}: SKILL.md has ${lines} lines; consider moving detail into references/`);
    } else if (item.kind === 'agent') {
      if (m['role'] !== 'primary' && m['role'] !== 'subagent') errors.push(`${label}: role must be primary or subagent`);
      for (const c of Array.isArray(m['capabilities']) ? (m['capabilities'] as unknown[]) : []) if (typeof c !== 'string' || !CAPABILITIES.includes(c)) errors.push(`${label}: unknown capability "${String(c)}" (${CAPABILITIES.join(', ')})`);
    } else {
      if (typeof m['agent'] === 'string' && !agentNames.has(m['agent'])) errors.push(`${label}: agent "${m['agent']}" is not in the pack`);
      if (m['argument-hint'] !== undefined && typeof m['argument-hint'] !== 'string') errors.push(`${label}: argument-hint must be text (quote it: "[project-dir]" is a list in YAML)`);
    }
    for (const f of item.files) {
      const where = `${label}${f.rel === item.files[0]!.rel ? '' : ` (${f.rel})`}`;
      const allowed = new Set<string>([...PLACEHOLDERS, ...(f.rel.endsWith('skill-template.md') ? TEMPLATE_VARIABLES : [])]);
      for (const mm of f.text.matchAll(/\{\{(!?)([A-Za-z_]+)\}\}/g)) {
        if (mm[1] === '!') continue;
        if (!allowed.has(mm[2]!)) {
          // text copied in from elsewhere (the cookbook) may contain its own `{{transcript}}`-style templates in lower case: not ours
          if (mm[2] === mm[2]!.toLowerCase()) continue;
          errors.push(`${where}: unknown placeholder {{${mm[2]}}}`);
        }
      }
      // commands and flags named after {{CLI}}
      for (const line of f.text.split('\n')) {
        let at = line.indexOf('{{CLI}}');
        while (at >= 0) {
          // one command: it ends at the closing backtick of an inline span and at the next {{CLI}} on the same line
          const rest = line.slice(at + '{{CLI}}'.length).split('`')[0]!.split('{{CLI}}')[0]!;
          const tokens = rest.split(/\s+/).filter(Boolean).map((t) => t.replace(/^["'(]+/, ''));
          if (tokens[0]?.startsWith('<')) {
            at = line.indexOf('{{CLI}}', at + 1); // `{{CLI}} <command> --flag`: a pattern, not a command
            continue;
          }
          let path = '';
          let cmd = tree.get('')!;
          let i = 0;
          for (; i < tokens.length; i++) {
            const t = tokens[i]!;
            if (!/^[a-z][a-z-]*$/.test(t)) break;
            const next = tree.get(`${path} ${t}`.trim());
            if (!next) {
              if (path === '') errors.push(`${where}: "{{CLI}} ${t}" is not a command of agent-eval`);
              break;
            }
            path = `${path} ${t}`.trim();
            cmd = next;
          }
          const known = flagsOf(cmd);
          known.add('--version');
          for (const t of tokens.slice(i)) {
            const flag = /^(--[a-z][a-z-]*)/.exec(t)?.[1];
            if (!flag) continue;
            if (!known.has(flag)) errors.push(`${where}: "{{CLI}} ${path}" has no option ${flag}`);
          }
          at = line.indexOf('{{CLI}}', at + 1);
        }
      }
      // files named in the text exist
      for (const mm of f.text.matchAll(/`((?:examples|src|docs)\/[A-Za-z0-9_./-]+\.[a-z]+)`/g)) {
        const rel = mm[1]!;
        if (rel.includes('<') || rel.includes('*')) continue;
        if (!existsSync(join(packageRoot, rel)) && !existsSync(join(resolve(packageRoot, '..', '..'), rel))) errors.push(`${where}: names ${rel}, which does not exist`);
      }
    }
  }

  // every list of assertion types in the pack (the contract skill, the writer's cheat sheet) must be exactly what the schema accepts
  const real = new Set<string>(ASSERTION_TYPE_NAMES);
  let lists = 0;
  for (const it of pack.items) {
    for (const f of it.files) {
      const sec = /^## Assertion (?:types|cheat sheet) \((\d+)\)\n([\s\S]*?)(?=\n## |$(?![\s\S]))/m.exec(f.text);
      if (!sec) continue;
      lists += 1;
      const where = `${it.kind} ${it.name}`;
      const listed = new Set([...sec[2]!.matchAll(/`([a-z_-]+)`/g)].map((x) => x[1]!).filter((x) => real.has(x) || /^[a-z]+([_-][a-z]+)*$/.test(x)));
      const typeCells = new Set([...sec[2]!.matchAll(/^\| `([a-z_-]+)`(?: \/ `([a-z_-]+)`)? \|/gm)].flatMap((m) => [m[1]!, m[2]].filter((x): x is string => !!x)));
      const names = it.kind === 'skill' && it.name === 'agent-eval-spec' ? listed : typeCells;
      for (const t of real) if (!names.has(t)) errors.push(`${where}: assertion type ${t} exists in the schema but is not listed in "Assertion types / cheat sheet (${sec[1]})"`);
      if (it.kind === 'skill' && it.name === 'agent-eval-spec') for (const t of listed) if (/^[a-z]+([_-][a-z]+)*$/.test(t) && !real.has(t) && t !== 'type') errors.push(`${where}: lists "${t}", which is not an assertion type`);
      if (Number(sec[1]) !== real.size) errors.push(`${where}: says ${sec[1]} assertion types, the schema has ${real.size}`);
    }
  }
  if (!pack.items.some((i) => i.name === 'agent-eval-spec')) warnings.push('the pack has no agent-eval-spec skill');
  else if (lists === 0) errors.push('no "## Assertion types (N)" section found');
  return { errors, warnings };
}
