import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { guardReadOnly, parseKinds, parseTargets, renderContext } from '../../src/cli/skill.js';
import {
  checkPack,
  configRoot,
  fill,
  installPack,
  itemState,
  loadPack,
  renderItem,
  scaffold,
  splitFrontMatter,
  stampOf,
  uninstallPack,
  type RenderContext,
} from '../../src/pack/pack.js';

const ctx: RenderContext = { cliPath: 'C:\\tools\\agent-eval\\bin\\agent-eval.js', project: 'C:/work/proj', evalsDir: 'C:/work/evals', dbPath: 'C:/work/agent-eval.db', platform: 'win32' };
const pack = loadPack();
const item = (name: string) => pack.items.find((i) => i.name === name)!;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-eval-pack-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('the shipped pack', () => {
  it('has the skills, agents and commands the guides promise, and passes `skill check` against the real CLI', () => {
    const names = pack.items.map((i) => `${i.kind}:${i.name}`);
    for (const n of ['skill:agent-eval-spec', 'skill:agent-eval-author', 'skill:agent-eval-verify', 'skill:agent-eval-diagnose', 'skill:agent-eval-sessions', 'skill:agent-eval-voice', 'skill:agent-eval-skill-kit', 'agent:eval-writer', 'agent:eval-critic', 'command:write-eval', 'command:verify-evals', 'command:diagnose-run', 'command:eval-doctor']) {
      expect(names).toContain(n);
    }
    const result = checkPack(pack, buildProgram());
    expect(result.errors).toEqual([]);
  });

  it('every skill front matter is valid YAML with a name equal to the folder and a description that fits', () => {
    for (const s of pack.items.filter((i) => i.kind === 'skill')) {
      expect(s.meta['name'], s.name).toBe(s.name);
      expect(typeof s.meta['description'], s.name).toBe('string');
      expect((s.meta['description'] as string).length, s.name).toBeLessThanOrEqual(1024);
    }
  });

  it('the spec skill carries the cookbook (copied from README2, never a second hand-written copy)', () => {
    const cookbook = item('agent-eval-spec').files.find((f) => f.rel === 'references/cookbook.md');
    expect(cookbook?.text).toContain('## 5. Assertion types (all 17)');
    expect(cookbook?.text).toContain('audio_agent');
  });
});

describe('placeholders', () => {
  it('fills the machine facts, prints an escaped placeholder literally, and leaves an unknown one alone', () => {
    expect(fill('{{CLI}} run --project-dir {{PROJECT}}', ctx)).toBe('node "C:/tools/agent-eval/bin/agent-eval.js" run --project-dir "C:/work/proj"');
    expect(fill('`{{PROJECT_PATH}}` and `{{EVALS_PATH}}`', ctx)).toBe('`C:/work/proj` and `C:/work/evals`');
    expect(fill('write {{!CLI}} to print it', ctx)).toBe('write {{CLI}} to print it');
    expect(fill('{{UNKNOWN}}', ctx)).toBe('{{UNKNOWN}}');
    expect(fill('{{DB_ENV}}', ctx)).toContain('PowerShell');
    expect(fill('{{DB_ENV}}', { ...ctx, platform: 'linux' })).not.toContain('PowerShell');
  });

  it('a user-level install bakes no project: "." and ./evals', () => {
    const user = { ...ctx, project: undefined, evalsDir: undefined };
    expect(fill('--project-dir {{PROJECT}} --evals-dir {{EVALS}}', user)).toBe('--project-dir . --evals-dir ./evals');
  });
});

describe('rendering for each tool', () => {
  it('a skill is the same text for OpenCode and Claude Code (name + description, then the stamp)', () => {
    const o = renderItem(pack, item('agent-eval-verify'), 'opencode', ctx)[0]!.text;
    const c = renderItem(pack, item('agent-eval-verify'), 'claude', ctx)[0]!.text;
    expect(o).toBe(c);
    const fm = splitFrontMatter(o);
    expect(fm.meta['name']).toBe('agent-eval-verify');
    expect(o).toContain('node "C:/tools/agent-eval/bin/agent-eval.js" verify --project-dir "C:/work/proj" --evals-dir "C:/work/evals" --json --changed');
    expect(o).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(stampOf(o)?.untouched).toBe(true);
  });

  it('an agent is rendered per tool: mode / temperature for OpenCode, name / tools for Claude Code', () => {
    const o = splitFrontMatter(renderItem(pack, item('eval-writer'), 'opencode', ctx)[0]!.text).meta;
    expect(o['mode']).toBe('primary');
    expect(o['temperature']).toBe(0.1);
    expect(o['name']).toBeUndefined();
    const c = splitFrontMatter(renderItem(pack, item('eval-writer'), 'claude', ctx)[0]!.text).meta;
    expect(c['name']).toBe('eval-writer');
    expect(String(c['tools']).split(', ')).toEqual(expect.arrayContaining(['Read', 'Write', 'Edit', 'Bash', 'Task']));
    expect(c['mode']).toBeUndefined();
    expect(splitFrontMatter(renderItem(pack, item('eval-critic'), 'opencode', ctx)[0]!.text).meta['mode']).toBe('subagent');
    expect(String(splitFrontMatter(renderItem(pack, item('eval-critic'), 'claude', ctx)[0]!.text).meta['tools'])).toBe('Read, Grep, Glob'); // a reviewer cannot write
  });

  it('a command keeps `agent` for OpenCode and `argument-hint` (as text) for Claude Code', () => {
    const o = splitFrontMatter(renderItem(pack, item('write-eval'), 'opencode', ctx)[0]!.text).meta;
    expect(o['agent']).toBe('eval-writer');
    const c = splitFrontMatter(renderItem(pack, item('write-eval'), 'claude', ctx)[0]!.text).meta;
    expect(typeof c['argument-hint']).toBe('string');
    expect(c['agent']).toBeUndefined();
    expect(typeof splitFrontMatter(renderItem(pack, item('eval-doctor'), 'claude', ctx)[0]!.text).meta['argument-hint']).toBe('string'); // "[project-dir]" would be a YAML list unquoted
  });
});

describe('install', () => {
  const opts = (extra: Record<string, unknown> = {}) => ({ targets: ['opencode', 'claude'] as Array<'opencode' | 'claude'>, ...extra });

  it('writes every item for both tools into a folder, then reports "up to date" and writes nothing', () => {
    const first = installPack(pack, opts({ dest: dir }), ctx);
    expect(first.every((l) => l.startsWith('written'))).toBe(true);
    for (const t of ['opencode', 'claude']) {
      expect(existsSync(join(dir, t, 'skills', 'agent-eval-spec', 'SKILL.md'))).toBe(true);
      expect(existsSync(join(dir, t, 'skills', 'agent-eval-spec', 'references', 'cookbook.md'))).toBe(true);
      expect(existsSync(join(dir, t, 'agents', 'eval-writer.md'))).toBe(true);
      expect(existsSync(join(dir, t, 'commands', 'verify-evals.md'))).toBe(true);
    }
    expect(installPack(pack, opts({ dest: dir }), ctx).every((l) => l.startsWith('up to date'))).toBe(true);
  });

  it('into a project: .opencode for OpenCode and .claude for Claude Code', () => {
    const project = join(dir, 'proj');
    mkdirSync(project);
    installPack(pack, opts({ project }), ctx);
    expect(existsSync(join(project, '.opencode', 'skills', 'agent-eval-author', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(project, '.claude', 'skills', 'agent-eval-author', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(project, '.claude', 'agents', 'eval-critic.md'))).toBe(true);
  });

  it('--global goes to each tool\'s own user folder (XDG / CLAUDE_CONFIG_DIR)', () => {
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'xdg'), CLAUDE_CONFIG_DIR: join(dir, 'claude-home') };
    expect(configRoot('opencode', { global: true }, ['opencode'], env)).toBe(join(dir, 'xdg', 'opencode'));
    expect(configRoot('claude', { global: true }, ['claude'], env)).toBe(join(dir, 'claude-home'));
    installPack(pack, { targets: ['opencode', 'claude'], global: true, only: ['agent-eval-spec'] }, { ...ctx, project: undefined, evalsDir: undefined }, env);
    expect(readFileSync(join(dir, 'xdg', 'opencode', 'skills', 'agent-eval-spec', 'SKILL.md'), 'utf-8')).toContain('--project-dir .');
    expect(existsSync(join(dir, 'claude-home', 'skills', 'agent-eval-spec', 'SKILL.md'))).toBe(true);
  });

  it('--only and --kind select; an unknown name is an error', () => {
    installPack(pack, opts({ dest: dir, only: ['agent-eval-verify'], kinds: ['skill'] }), ctx);
    expect(existsSync(join(dir, 'opencode', 'skills', 'agent-eval-verify', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(dir, 'opencode', 'skills', 'agent-eval-spec'))).toBe(false);
    expect(() => installPack(pack, opts({ dest: dir, only: ['nope'] }), ctx)).toThrow(/no item named "nope"/);
    expect(parseKinds(['skills', 'agent'])).toEqual(['skill', 'agent']);
    expect(() => parseKinds(['widgets'])).toThrow(/--kind/);
  });

  it('never overwrites what is not from the pack, or edited by hand, without --force; an older pack needs --update', () => {
    const root = configRoot('opencode', { dest: dir }, ['opencode']);
    const file = join(root, 'skills', 'agent-eval-verify', 'SKILL.md');
    mkdirSync(join(root, 'skills', 'agent-eval-verify'), { recursive: true });
    writeFileSync(file, '---\nname: agent-eval-verify\ndescription: mine\n---\nmy own skill\n');
    const o = opts({ dest: dir, targets: ['opencode'], only: ['agent-eval-verify'] });
    expect(itemState(root, pack, item('agent-eval-verify'), 'opencode', ctx)).toBe('foreign');
    expect(() => installPack(pack, o, ctx)).toThrow(/nothing was written[\s\S]*not from the pack[\s\S]*--force/);
    expect(readFileSync(file, 'utf-8')).toContain('my own skill');
    installPack(pack, { ...o, force: true }, ctx);
    expect(itemState(root, pack, item('agent-eval-verify'), 'opencode', ctx)).toBe('up to date');

    // edited by hand: refused even with --update
    writeFileSync(file, readFileSync(file, 'utf-8') + '\nmy note\n');
    expect(itemState(root, pack, item('agent-eval-verify'), 'opencode', ctx)).toBe('edited');
    expect(() => installPack(pack, { ...o, update: true }, ctx)).toThrow(/edited by hand/);
    installPack(pack, { ...o, force: true }, ctx);

    // an older pack: other paths on this machine make the same text differ -> outdated -> --update replaces it
    const moved = { ...ctx, project: 'D:/other/place' };
    expect(itemState(root, pack, item('agent-eval-verify'), 'opencode', moved)).toBe('outdated');
    expect(() => installPack(pack, o, moved)).toThrow(/an older version[\s\S]*--update/);
    expect(installPack(pack, { ...o, update: true }, moved)[0]).toMatch(/^updated/);
    expect(readFileSync(file, 'utf-8')).toContain('D:/other/place');
  });

  it('a dry run writes nothing', () => {
    const lines = installPack(pack, opts({ dest: dir, dryRun: true }), ctx);
    expect(lines.every((l) => l.startsWith('would write'))).toBe(true);
    expect(existsSync(join(dir, 'opencode'))).toBe(false);
  });

  it('uninstall removes what it installed, keeps a foreign file, and drops the empty folders', () => {
    installPack(pack, opts({ dest: dir, targets: ['opencode'], only: ['agent-eval-spec', 'agent-eval-verify'] }), ctx);
    const foreign = join(dir, 'skills', 'agent-eval-verify', 'SKILL.md');
    writeFileSync(foreign, '---\nname: agent-eval-verify\ndescription: mine\n---\nmine\n');
    const lines = uninstallPack(pack, { targets: ['opencode'], dest: dir }, ctx);
    expect(lines.some((l) => l.startsWith('kept'))).toBe(true);
    expect(existsSync(join(dir, 'skills', 'agent-eval-spec'))).toBe(false);
    expect(readFileSync(foreign, 'utf-8')).toContain('mine');
  });

  it('refuses a project marked read-only; the project that is not read-only is fine; user-level and a folder always work', () => {
    const project = join(dir, 'client');
    mkdirSync(project);
    writeFileSync(join(dir, 'agent-eval.projects.json'), JSON.stringify([{ path: project, readOnly: true }]));
    const before = process.env['AGENT_EVAL_PROJECTS'];
    process.env['AGENT_EVAL_PROJECTS'] = join(dir, 'agent-eval.projects.json');
    try {
      const c = { ...ctx, project, dbPath: join(dir, 'agent-eval.db') };
      expect(() => guardReadOnly({}, c)).toThrow(/read-only/);
      expect(() => guardReadOnly({ global: true }, c)).not.toThrow();
      expect(() => guardReadOnly({ dest: join(dir, 'x') }, c)).not.toThrow();
      expect(() => guardReadOnly({}, { ...c, project: join(dir, 'other') })).not.toThrow();
    } finally {
      if (before === undefined) delete process.env['AGENT_EVAL_PROJECTS'];
      else process.env['AGENT_EVAL_PROJECTS'] = before;
    }
  });

  it('without --target it installs for the tools whose folder exists here, else OpenCode', () => {
    const project = join(dir, 'p');
    mkdirSync(join(project, '.claude'), { recursive: true });
    expect(parseTargets(undefined, { project })).toEqual(['claude']);
    mkdirSync(join(project, '.opencode'));
    expect(parseTargets(undefined, { project })).toEqual(['opencode', 'claude']);
    expect(parseTargets(undefined, { project: join(dir, 'empty') })).toEqual(['opencode']);
    expect(parseTargets('all', { project })).toEqual(['opencode', 'claude']);
    expect(parseTargets(undefined, { dest: dir })).toEqual(['opencode']);
    expect(() => parseTargets('cursor', { project })).toThrow(/--target/);
  });

  it('renderContext bakes the project for a project install and nothing for --global', () => {
    expect(renderContext({ global: true }).project).toBeUndefined();
    expect(renderContext({ projectDir: dir }).project).toBeDefined();
  });
});

describe('check catches what drifts', () => {
  /** A copy of a tiny pack with one deliberate defect. */
  function miniPack(skill: string, extra: { agent?: string; command?: string } = {}) {
    const root = join(dir, 'mini');
    mkdirSync(join(root, 'skills', 'agent-eval-x'), { recursive: true });
    writeFileSync(join(root, 'pack.json'), JSON.stringify({ name: 'mini', version: '1.0.0' }));
    writeFileSync(join(root, 'skills', 'agent-eval-x', 'SKILL.md'), skill);
    if (extra.agent) {
      mkdirSync(join(root, 'agents'), { recursive: true });
      writeFileSync(join(root, 'agents', 'a.md'), extra.agent);
    }
    if (extra.command) {
      mkdirSync(join(root, 'commands'), { recursive: true });
      writeFileSync(join(root, 'commands', 'c.md'), extra.command);
    }
    return checkPack(loadPack(root), buildProgram(), { packageRoot: join(dir, 'nowhere') });
  }
  const good = '---\nname: agent-eval-x\ndescription: >-\n  A skill that is described well enough: it does something and says when to use it, in words a person would say.\n---\n\n# X\n';

  it('a sound pack has no errors', () => {
    expect(miniPack(good).errors).toEqual([]);
  });

  it('front matter that is not valid YAML (a colon in a plain description) is an error: the tools could not load it', () => {
    const bad = '---\nname: agent-eval-x\ndescription: What it does: and when\n---\n\n# X\n';
    expect(miniPack(bad).errors.join(' ')).toMatch(/not valid YAML/);
  });

  it('a wrong name, a missing description and an unknown placeholder', () => {
    expect(miniPack('---\nname: other\ndescription: >-\n  A reasonably long description that explains what and when, in plain words.\n---\n\n# X\n').errors.join(' ')).toMatch(/must equal the folder name/);
    expect(miniPack('---\nname: agent-eval-x\n---\n\n# X\n').errors.join(' ')).toMatch(/description is missing/);
    expect(miniPack(`${good}\nUse {{NOPE}} here.\n`).errors.join(' ')).toMatch(/unknown placeholder \{\{NOPE\}\}/);
    expect(miniPack(`${good}\nWrite {{!NOPE}} to print it.\n`).errors).toEqual([]);
  });

  it('a command or a flag that does not exist is an error; real ones, a pattern, and prose after an inline span are not', () => {
    const r = miniPack(`${good}\n\`\`\`\n{{CLI}} nonsense --x\n{{CLI}} verify --no-such-flag\n{{CLI}} verify --json --changed\n{{CLI}} <command> --anything\n\`\`\`\n\nRun \`{{CLI}} voice enable --project {{PROJECT}}\` (it takes --provider).\n`);
    const text = r.errors.join(' | ');
    expect(text).toMatch(/"\{\{CLI\}\} nonsense" is not a command/);
    expect(text).toMatch(/"\{\{CLI\}\} verify" has no option --no-such-flag/);
    expect(text).not.toMatch(/--changed|--json|--anything|--provider/);
  });

  it('a wrong agent or command front matter, and a command that points to an agent that does not exist', () => {
    const r = miniPack(good, {
      agent: '---\ndescription: >-\n  An agent.\nrole: boss\ncapabilities: [read, fly]\n---\n\nbody\n',
      command: '---\ndescription: >-\n  A command.\nagent: ghost\nargument-hint: [list]\n---\n\nTask: $ARGUMENTS\n',
    });
    const text = r.errors.join(' | ');
    expect(text).toMatch(/role must be primary or subagent/);
    expect(text).toMatch(/unknown capability "fly"/);
    expect(text).toMatch(/agent "ghost" is not in the pack/);
    expect(text).toMatch(/argument-hint must be text/);
  });

  it('a list of assertion types that differs from the schema is an error (a missing type, an invented one, a wrong count)', () => {
    const spec = (rows: string, count: number) => `---\nname: agent-eval-spec\ndescription: >-\n  The contract of a spec, written long enough to be a reasonable description of what it does and when.\n---\n\n## Assertion types (${count})\n\n${rows}\n`;
    const all = ['contains', 'not_contains', 'regex', 'schema', 'llm-judge', 'trajectory', 'guideline-check', 'agents-md-check', 'invocation', 'file_exists', 'file_contains', 'custom', 'trajectory-judge', 'delegation', 'no-forbidden-writes', 'atlas-consistency', 'audio'];
    const run = (skill: string) => {
      const root = join(dir, 'asserts');
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, 'skills', 'agent-eval-spec'), { recursive: true });
      writeFileSync(join(root, 'pack.json'), JSON.stringify({ name: 'm', version: '1.0.0' }));
      writeFileSync(join(root, 'skills', 'agent-eval-spec', 'SKILL.md'), skill);
      return checkPack(loadPack(root), buildProgram(), { packageRoot: join(dir, 'nowhere') }).errors.join(' | ');
    };
    const list = (types: string[]) => types.map((t) => `\`${t}\``).join(', ');
    expect(run(spec(list(all), 17))).toBe('');
    expect(run(spec(list(all.filter((t) => t !== 'audio')), 16))).toMatch(/assertion type audio exists in the schema but is not listed/);
    expect(run(spec(list([...all, 'telepathy']), 18))).toMatch(/lists "telepathy", which is not an assertion type/);
    expect(run(spec(list(all), 12))).toMatch(/says 12 assertion types, the schema has 17/);
  });

  it('a file the skill names that does not exist is an error', () => {
    expect(miniPack(`${good}\nSee \`examples/does-not-exist/x.eval.yaml\`.\n`).errors.join(' ')).toMatch(/does not exist/);
  });
});

describe('scaffold (skill new)', () => {
  it('creates a skill from the template, an agent and a command; refuses a bad name and an existing one', () => {
    const root = join(dir, 'p');
    mkdirSync(join(root, 'skills', 'agent-eval-skill-kit', 'references'), { recursive: true });
    writeFileSync(join(root, 'pack.json'), JSON.stringify({ name: 'p', version: '1.0.0' }));
    writeFileSync(join(root, 'skills', 'agent-eval-skill-kit', 'references', 'skill-template.md'), readFileSync(join(pack.dir, 'skills', 'agent-eval-skill-kit', 'references', 'skill-template.md'), 'utf-8'));
    const file = scaffold(root, 'skill', 'agent-eval-triage', 'Sort failures: eval bug or agent bug. Use when many runs fail.');
    const made = splitFrontMatter(readFileSync(file, 'utf-8'));
    expect(made.meta['name']).toBe('agent-eval-triage');
    expect(made.meta['description']).toBe('Sort failures: eval bug or agent bug. Use when many runs fail.'); // a colon in the text survives
    expect(readFileSync(file, 'utf-8')).toContain('{{CLI}}'); // the template placeholders stay for the installer
    expect(readFileSync(file, 'utf-8')).not.toContain('{{NAME}}');
    scaffold(root, 'agent', 'helper', 'Helps: with things.');
    scaffold(root, 'command', 'do-it', 'Does it.');
    expect(splitFrontMatter(readFileSync(join(root, 'agents', 'helper.md'), 'utf-8')).meta['description']).toBe('Helps: with things.');
    expect(typeof splitFrontMatter(readFileSync(join(root, 'commands', 'do-it.md'), 'utf-8')).meta['argument-hint']).toBe('string');
    expect(() => scaffold(root, 'skill', 'Bad Name', 'x')).toThrow(/lowercase/);
    expect(() => scaffold(root, 'skill', 'agent-eval-triage', 'x')).toThrow(/already exists/);
    // what was scaffolded passes the check once it has a real description
    const result = checkPack(loadPack(root), buildProgram(), { packageRoot: root });
    expect(result.errors.filter((e) => /triage|helper|do-it/.test(e))).toEqual([]);
  });
});
