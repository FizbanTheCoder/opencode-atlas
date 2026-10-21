import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HARNESS_PATHS, isSecretName, prepareScopedWorkspace, resolveProfile, scopePaths, workspaceFingerprint } from '../../src/train/workspace.js';
import { memoryCache } from '../../src/train/cache.js';
import { runnerEvaluator } from '../../src/train/evaluate.js';
import type { AgentRunner } from '../../src/runner/interface.js';

let root: string;
const put = (rel: string, text = 'x'): void => {
  const f = join(root, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'train-ws-'));
  put('.opencode/agents/a.md');
  put('.opencode/skills/s/SKILL.md');
  put('.opencode/skills/s/reference/r.md');
  put('.opencode/node_modules/pkg/index.js');
  put('.opencode/.env', 'SECRET=1');
  put('.claude/settings.json');
  put('.github/copilot-instructions.md');
  put('.github/workflows/ci.yml');
  put('AGENTS.md');
  put('CLAUDE.md');
  put('.env', 'TOKEN=abc');
  put('src/app.ts');
  put('big/data.bin');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const listing = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: false }).map((p) => String(p).split('\\').join('/')).sort();

describe('workspace profiles', () => {
  it('copies what the harness reads and nothing else', () => {
    const paths = scopePaths({ profile: 'minimal', backend: 'opencode' }, '.opencode/skills/s/SKILL.md');
    const ws = prepareScopedWorkspace(root, paths);
    try {
      const files = listing(ws.dir);
      expect(files).toContain('.opencode/agents/a.md');
      expect(files).toContain('.opencode/skills/s/reference/r.md');
      expect(files).toContain('AGENTS.md');
      // not what another harness reads, not the rest of the project
      expect(files).not.toContain('CLAUDE.md');
      expect(files.some((f) => f.startsWith('.claude'))).toBe(false);
      expect(files.some((f) => f.startsWith('src'))).toBe(false);
      expect(files.some((f) => f.startsWith('big'))).toBe(false);
      expect(files.some((f) => f.startsWith('.github'))).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  it('never copies secrets or node_modules, even inside an included folder', () => {
    const ws = prepareScopedWorkspace(root, scopePaths({ profile: 'minimal', backend: 'claude' }, '.opencode/agents/a.md'));
    try {
      const files = listing(ws.dir);
      expect(files).not.toContain('.env');
      expect(files).not.toContain('.opencode/.env');
      expect(files.some((f) => f.includes('node_modules'))).toBe(false);
      expect(files).toContain('CLAUDE.md');
      expect(files).toContain('.claude/settings.json');
      expect(files).toContain('.opencode/agents/a.md');
    } finally {
      ws.cleanup();
    }
  });

  it('every profile carries .opencode (the Claude and Copilot runners read agents from there)', () => {
    for (const b of Object.keys(HARNESS_PATHS) as Array<keyof typeof HARNESS_PATHS>) expect(HARNESS_PATHS[b]).toContain('.opencode');
    const copilot = prepareScopedWorkspace(root, scopePaths({ profile: 'minimal', backend: 'copilot' }, '.opencode/agents/a.md'));
    try {
      expect(listing(copilot.dir)).toContain('.github/copilot-instructions.md');
      expect(listing(copilot.dir)).not.toContain('.github/workflows/ci.yml');
    } finally {
      copilot.cleanup();
    }
  });

  it('adds extras and the folder of the target, and skips paths that do not exist', () => {
    const paths = scopePaths({ profile: 'minimal', backend: 'opencode', include: ['src', 'does-not-exist'] }, 'custom-dir/skill.md');
    expect(paths).toEqual(expect.arrayContaining(['src', 'does-not-exist', 'custom-dir']));
    const ws = prepareScopedWorkspace(root, paths);
    try {
      expect(existsSync(join(ws.dir, 'src', 'app.ts'))).toBe(true);
      expect(existsSync(join(ws.dir, 'does-not-exist'))).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  it('refuses paths that leave the project', () => {
    expect(() => scopePaths({ profile: 'minimal', backend: 'opencode', include: ['../elsewhere'] }, 'x.md')).toThrow(/inside the project/);
    expect(() => scopePaths({ profile: 'minimal', backend: 'opencode', include: ['C:/Windows', '/etc'] }, 'x.md')).toThrow(/inside the project/);
  });

  it('cleanup removes the copy and is safe to repeat; the project is untouched', () => {
    const ws = prepareScopedWorkspace(root, ['.opencode']);
    ws.cleanup();
    ws.cleanup();
    expect(existsSync(ws.dir)).toBe(false);
    expect(existsSync(join(root, '.env'))).toBe(true);
    expect(existsSync(join(root, '.opencode', 'agents', 'a.md'))).toBe(true);
  });

  it('recognises secret-looking names and profile defaults', () => {
    for (const n of ['.env', '.env.local', '.npmrc', 'id_rsa', 'server.pem', 'api.key', 'credentials.json', 'secrets.yaml']) expect(isSecretName(n)).toBe(true);
    for (const n of ['SKILL.md', 'environment.md', 'keyboard.ts']) expect(isSecretName(n)).toBe(false);
    expect(resolveProfile(undefined)).toBe('minimal');
    expect(resolveProfile('auto')).toBe('minimal');
    expect(resolveProfile('full')).toBe('full');
  });
});

describe('workspace fingerprint (what a saved result depends on besides the document)', () => {
  const TARGET = '.opencode/agents/a.md';
  const minimal = { profile: 'minimal' as const, backend: 'opencode' as const };
  beforeEach(() => {
    put('.opencode/rules/r.md', 'rule one');
  });

  it('changes when a file the agent can read changes, and ignores the document under test, secrets and files outside the scope', () => {
    const base = workspaceFingerprint(root, minimal, TARGET);
    expect(workspaceFingerprint(root, minimal, TARGET)).toBe(base);
    put('.opencode/agents/a.md', 'the document under test changed');
    expect(workspaceFingerprint(root, minimal, TARGET)).toBe(base); // keyed on its own
    put('src/app.ts', 'outside the minimal workspace');
    put('.env', 'TOKEN=changed');
    put('.opencode/.env', 'SECRET=changed');
    put('.opencode/node_modules/pkg/index.js', 'dependency');
    expect(workspaceFingerprint(root, minimal, TARGET)).toBe(base);
    put('.opencode/rules/r.md', 'rule two');
    expect(workspaceFingerprint(root, minimal, TARGET)).not.toBe(base);
  });

  it('a new or removed file in the workspace is a change; AGENTS.md counts', () => {
    const base = workspaceFingerprint(root, minimal, TARGET);
    put('.opencode/rules/new.md', 'x');
    const added = workspaceFingerprint(root, minimal, TARGET);
    expect(added).not.toBe(base);
    rmSync(join(root, '.opencode/rules/new.md'));
    expect(workspaceFingerprint(root, minimal, TARGET)).toBe(base);
    put('AGENTS.md', 'project instructions changed');
    expect(workspaceFingerprint(root, minimal, TARGET)).not.toBe(base);
  });

  it('a full workspace also notices files outside .opencode, by size and time', () => {
    const base = workspaceFingerprint(root, { profile: 'full', backend: 'opencode' }, TARGET);
    put('.opencode/agents/a.md', 'target changed');
    expect(workspaceFingerprint(root, { profile: 'full', backend: 'opencode' }, TARGET)).toBe(base);
    put('src/app.ts', 'a much longer replacement of the application file');
    expect(workspaceFingerprint(root, { profile: 'full', backend: 'opencode' }, TARGET)).not.toBe(base);
  });

  it('a missing project gives a stable value, not an error', () => {
    expect(workspaceFingerprint(join(root, 'nope'), minimal, TARGET)).toBe(workspaceFingerprint(join(root, 'nope'), minimal, TARGET));
  });

  it('a saved result is reused only while the files around the document are the same', async () => {
    let calls = 0;
    const runner: AgentRunner = { invoke: async () => { calls++; return { output: 'OK', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] }; } };
    const cache = memoryCache();
    const target = { kind: 'agent' as const, name: 'a', relPath: TARGET };
    const task = { id: 't', prompt: 'p', assert: [{ type: 'contains' as const, value: 'OK' }], split: 'train' as const };
    const ev = () => runnerEvaluator({ runner, projectDir: root, target, scope: minimal, cache });
    await ev()('doc', [task]);
    await ev()('doc', [task]);
    expect(calls).toBe(1); // nothing changed: reused
    put('.opencode/rules/r.md', 'the rule the agent reads was rewritten');
    await ev()('doc', [task]);
    expect(calls).toBe(2); // the environment changed: it is a different test
    put('src/app.ts', 'unrelated source file');
    await ev()('doc', [task]);
    expect(calls).toBe(2); // not something the agent can read: still reused
  });
});
