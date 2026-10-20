import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HARNESS_PATHS, isSecretName, prepareScopedWorkspace, resolveProfile, scopePaths } from '../../src/train/workspace.js';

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
