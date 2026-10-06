import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dashboardNextArgs, prodBuildProblem, resolveAgentEvalRoot } from '../../src/cli/dashboard.js';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

describe('dashboardNextArgs', () => {
  it('binds Next to 127.0.0.1 in both dev and prod', () => {
    expect(dashboardNextArgs({ port: '3001' })).toEqual([
      'next',
      'dev',
      '--hostname',
      '127.0.0.1',
      '--port',
      '3001',
      '--turbopack',
    ]);
    expect(dashboardNextArgs({ port: '4000', prod: true })).toEqual([
      'next',
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      '4000',
    ]);
  });
});

describe('prodBuildProblem (S15: `dashboard --prod` builds when the build is missing, overwritten by dev, or stale)', () => {
  let dir: string;
  const seconds = (s: number) => new Date(Date.now() + s * 1000);
  const writeBuild = (routes: unknown) => {
    mkdirSync(join(dir, '.next'), { recursive: true });
    writeFileSync(join(dir, '.next', 'BUILD_ID'), 'abc');
    if (routes !== undefined) writeFileSync(join(dir, '.next', 'routes-manifest.json'), JSON.stringify(routes));
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'prod-build-'));
    mkdirSync(join(dir, 'app'), { recursive: true });
    writeFileSync(join(dir, 'app', 'page.tsx'), 'export default () => null;');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('no build, a manifest from `next dev` (no dataRoutes) or an unreadable manifest → rebuild', () => {
    expect(prodBuildProblem(dir)).toMatch(/no production build/);
    writeBuild({ version: 3, staticRoutes: [] });
    expect(prodBuildProblem(dir)).toMatch(/overwritten by `next dev`/);
    rmSync(join(dir, '.next', 'routes-manifest.json'));
    expect(prodBuildProblem(dir)).toMatch(/missing or unreadable/);
  });

  it('a source file newer than the build → rebuild; an up-to-date build is used; node_modules and .next are ignored', () => {
    writeBuild({ version: 3, dataRoutes: [] });
    utimesSync(join(dir, '.next', 'BUILD_ID'), seconds(10), seconds(10));
    expect(prodBuildProblem(dir)).toBeUndefined();
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'x', 'index.json'), '{}');
    utimesSync(join(dir, 'node_modules', 'x', 'index.json'), seconds(60), seconds(60));
    expect(prodBuildProblem(dir)).toBeUndefined();
    utimesSync(join(dir, 'app', 'page.tsx'), seconds(30), seconds(30));
    expect(prodBuildProblem(dir)).toMatch(/sources are newer/);
  });

  it('a rebuilt workspace library (its dist/ is compiled into the server bundle) → rebuild', () => {
    writeBuild({ version: 3, dataRoutes: [] });
    utimesSync(join(dir, '.next', 'BUILD_ID'), seconds(10), seconds(10));
    const libs = mkdtempSync(join(tmpdir(), 'prod-build-libs-')); // a sibling package, outside the dashboard directory
    const lib = join(libs, 'atlas', 'dist');
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, 'config.js'), 'export {}');
    utimesSync(join(lib, 'config.js'), seconds(-60), seconds(-60));
    expect(prodBuildProblem(dir, [lib, join(dir, 'libs', 'missing', 'dist')])).toBeUndefined();
    utimesSync(join(lib, 'config.js'), seconds(40), seconds(40));
    expect(prodBuildProblem(dir, [lib])).toMatch(/atlas\/dist is newer than the build/);
    rmSync(libs, { recursive: true, force: true });
  });
});

describe('resolveAgentEvalRoot (the dashboard command works from any directory)', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dash-root-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses the current directory when it is the package, else the package this module belongs to', () => {
    mkdirSync(join(dir, 'pkg', 'src', 'dashboard'), { recursive: true });
    writeFileSync(join(dir, 'pkg', 'src', 'dashboard', 'package.json'), '{}');
    mkdirSync(join(dir, 'elsewhere'), { recursive: true });
    const moduleUrl = pathToFileURL(join(dir, 'pkg', 'dist', 'cli', 'dashboard.js')).href;
    expect(resolveAgentEvalRoot(join(dir, 'pkg'), moduleUrl)).toBe(join(dir, 'pkg'));
    expect(resolve(resolveAgentEvalRoot(join(dir, 'elsewhere'), moduleUrl))).toBe(resolve(join(dir, 'pkg')));
    // nothing found anywhere: keep the cwd so the existing "Dashboard not found" message names a real path
    expect(resolveAgentEvalRoot(join(dir, 'elsewhere'), pathToFileURL(join(dir, 'x', 'dist', 'cli', 'dashboard.js')).href)).toBe(join(dir, 'elsewhere'));
  });
});
