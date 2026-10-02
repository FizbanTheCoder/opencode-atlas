import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dashboardNextArgs, prodBuildProblem } from '../../src/cli/dashboard.js';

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
});
