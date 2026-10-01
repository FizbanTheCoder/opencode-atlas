import { describe, it, expect } from 'vitest';
import type { AtlasGraph } from 'opencode-atlas';
import {
  assertNoForbiddenWrites,
  deniedWritesFor,
  globToRegExp,
  normalizeWritePath,
  writtenPath,
} from '../../src/assertions/no-forbidden-writes.js';
import type { TraceEntry } from '../../src/types.js';

function write(input: string, agent?: string): TraceEntry {
  return { timestamp: 0, duration: 0, type: 'file_write', name: 'write', input, agent };
}

describe('globToRegExp', () => {
  const m = (glob: string, path: string) => globToRegExp(glob).test(path);
  it('handles **, *, ?, {a,b} and directory patterns', () => {
    expect(m('src/**/*.ts', 'src/core/model.ts')).toBe(true);
    expect(m('src/**/*.ts', 'src/model.ts')).toBe(true);
    expect(m('src/**/*.ts', 'lib/model.ts')).toBe(false);
    expect(m('src/*.ts', 'src/core/model.ts')).toBe(false);
    expect(m('docs/?.md', 'docs/a.md')).toBe(true);
    expect(m('*.{lock,log}', 'pnpm-lock.lock')).toBe(true);
    expect(m('tmp/', 'tmp/x/y.txt')).toBe(true);
    expect(m('**', 'anything/at/all')).toBe(true);
  });
  it('matches a bare pattern against the basename (gitignore semantics)', () => {
    expect(m('*.md', 'docs/deep/readme.md')).toBe(true);
    expect(m('SKILL.md', '.opencode/skills/x/SKILL.md')).toBe(true);
    expect(m('SKILL.md', 'MYSKILL.md')).toBe(false);
  });
});

describe('normalizeWritePath / writtenPath', () => {
  it('makes absolute paths project-relative and posix', () => {
    expect(normalizeWritePath('C:\\proj\\src\\a.ts', 'C:\\proj')).toBe('src/a.ts');
    expect(normalizeWritePath('./src/a.ts')).toBe('src/a.ts');
    expect(normalizeWritePath('C:/proj/src/a.ts', 'C:/proj')).toBe('src/a.ts');
  });
  it('reads the path out of JSON payloads too', () => {
    expect(writtenPath(write('{"filePath":"x.txt","content":"..."}'))).toBe('x.txt');
    expect(writtenPath(write('{"file_path":"y.txt"}'))).toBe('y.txt');
    expect(writtenPath(write('plain.txt'))).toBe('plain.txt');
    expect(writtenPath(write('{"content":"no path"}'))).toBeUndefined();
  });
});

const graph: AtlasGraph = {
  version: 1,
  projectRoot: 'C:/proj',
  generatedAt: 'now',
  nodes: [
    { id: 'agent:writer', kind: 'agent', name: 'writer', meta: { deniedWrites: ['src/core/**', '*.lock'] } },
    { id: 'agent:free', kind: 'agent', name: 'free', meta: {} },
  ],
  edges: [],
  issues: [],
  meta: { externalPlugins: [], externalTools: [], instructions: [] },
};

describe('assertNoForbiddenWrites', () => {
  it('passes when no write matches the spec globs', () => {
    const r = assertNoForbiddenWrites([write('C:/proj/out/report.md')], { forbid_paths: ['src/**'] }, { cwd: 'C:/proj' });
    expect(r.passed).toBe(true);
    expect(r.type).toBe('no-forbidden-writes');
    expect(r.actual).toBe('out/report.md');
  });

  it('fails listing each forbidden write with the glob and the writing agent', () => {
    const r = assertNoForbiddenWrites(
      [write('C:/proj/src/core/model.ts', 'writer'), write('C:/proj/pnpm-lock.yaml'), write('C:/proj/README.md')],
      { forbid_paths: ['src/core/**', '*.yaml'] },
      { cwd: 'C:/proj' },
    );
    expect(r.passed).toBe(false);
    expect(r.message).toContain('src/core/model.ts (matches "src/core/**", by writer)');
    expect(r.message).toContain('pnpm-lock.yaml (matches "*.yaml")');
    expect(r.message).not.toContain('README.md');
  });

  it('falls back to the agent\'s atlas deniedWrites when the spec has no list', () => {
    expect(deniedWritesFor(graph, 'writer')).toEqual(['src/core/**', '*.lock']);
    expect(deniedWritesFor(graph, 'free')).toEqual([]);
    const r = assertNoForbiddenWrites([write('src/core/x.ts')], {}, { graph, rootAgent: 'writer' });
    expect(r.passed).toBe(false);
    expect(r.expected).toContain('[atlas deniedWrites of writer]');
  });

  it('passes (with an explanatory expected) when neither spec nor atlas forbids anything', () => {
    const r = assertNoForbiddenWrites([write('src/core/x.ts')], {}, { graph, rootAgent: 'free' });
    expect(r.passed).toBe(true);
    expect(r.expected).toMatch(/no forbidden paths/);
  });

  it('ignores reads and tool calls', () => {
    const trace: TraceEntry[] = [
      { timestamp: 0, duration: 0, type: 'file_read', name: 'read', input: 'src/core/x.ts' },
      { timestamp: 0, duration: 0, type: 'tool_call', name: 'bash', input: 'echo > src/core/x.ts' },
    ];
    expect(assertNoForbiddenWrites(trace, { forbid_paths: ['src/**'] }).passed).toBe(true);
  });
});
