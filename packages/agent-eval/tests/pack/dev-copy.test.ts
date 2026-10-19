import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { itemPaths, loadPack, renderItem, type RenderContext } from '../../src/pack/pack.js';

/**
 * `packages/agent-eval/.opencode/` is the copy of the pack that OpenCode loads when this package is the working directory (the evals of
 * `eval-writer` / `eval-critic` run against it). It is generated, never edited by hand: if this test fails, run
 * `pnpm --filter agent-eval skills:sync` and commit the result — a hand-made copy is how the old guides went stale.
 */
const root = resolve(__dirname, '..', '..', '.opencode');
const portable: RenderContext = { cliPath: 'agent-eval', dbPath: './agent-eval.db', platform: 'linux', portable: true };
const pack = loadPack();

describe('the committed OpenCode copy of the pack (.opencode)', () => {
  it('is exactly what `skill install --portable` writes, with no path of any machine in it', () => {
    const stale: string[] = [];
    for (const item of pack.items) {
      const rendered = renderItem(pack, item, 'opencode', portable);
      const paths = itemPaths(root, item);
      rendered.forEach((f, i) => {
        const abs = paths[i]!.abs;
        if (!existsSync(abs) || readFileSync(abs, 'utf-8').replace(/\r\n/g, '\n') !== f.text) stale.push(`${item.kind} ${item.name}: ${f.rel}`);
      });
    }
    expect(stale, 'run `pnpm --filter agent-eval skills:sync` and commit').toEqual([]);
  });

  it('holds no skill, agent or command that the pack does not have (a removed item must be removed here too)', () => {
    const names = (kind: 'skill' | 'agent' | 'command') => new Set(pack.items.filter((i) => i.kind === kind).map((i) => i.name));
    const skills = existsSync(join(root, 'skills')) ? readdirSync(join(root, 'skills')) : [];
    const agents = existsSync(join(root, 'agents')) ? readdirSync(join(root, 'agents')).map((f) => f.replace(/\.md$/, '')) : [];
    const commands = existsSync(join(root, 'commands')) ? readdirSync(join(root, 'commands')).map((f) => f.replace(/\.md$/, '')) : [];
    expect(skills.filter((s) => !names('skill').has(s))).toEqual([]);
    expect(agents.filter((s) => !names('agent').has(s))).toEqual([]);
    expect(commands.filter((s) => !names('command').has(s))).toEqual([]);
  });
});
