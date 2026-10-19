import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDashboardForProd } from '../../src/cli/dashboard.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dash-build-'));
  mkdirSync(join(dir, '.next', 'standalone'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const runner = (status: number) => {
  const calls: string[][] = [];
  return { calls, run: (_c: string, args: string[]) => (calls.push(args), { status }) };
};

describe('buildDashboardForProd (the first `next build` on Windows fails only at the standalone symlinks)', () => {
  it('a build that works is run once and nothing is removed', () => {
    const r = runner(0);
    const removed: string[] = [];
    expect(buildDashboardForProd(dir, { run: r.run, platform: 'win32', remove: (d) => removed.push(d), log: () => undefined })).toBe(true);
    expect(r.calls).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  it('on Windows, when only the standalone copy failed, the half-written folder is dropped and the build is accepted (no second build)', () => {
    const r = runner(1);
    const removed: string[] = [];
    const logs: string[] = [];
    const ok = buildDashboardForProd(dir, { run: r.run, platform: 'win32', usable: () => true, remove: (d) => removed.push(d), log: (s) => logs.push(s) });
    expect(ok).toBe(true);
    expect(r.calls).toHaveLength(1);
    expect(removed).toEqual([join(dir, '.next', 'standalone')]);
    expect(logs.join(' ')).toMatch(/not needed to run the dashboard/);
  });

  it('a build that did not finish compiling is a failure, on every platform', () => {
    const r = runner(1);
    expect(buildDashboardForProd(dir, { run: r.run, platform: 'win32', usable: () => false, remove: () => undefined, log: () => undefined })).toBe(false);
    expect(buildDashboardForProd(dir, { run: r.run, platform: 'linux', usable: () => true, log: () => undefined })).toBe(false);
  });

  it('a failure without a standalone folder is a real failure', () => {
    rmSync(join(dir, '.next'), { recursive: true, force: true });
    expect(buildDashboardForProd(dir, { run: runner(1).run, platform: 'win32', usable: () => true, log: () => undefined })).toBe(false);
  });
});
