import { describe, it, expect } from 'vitest';
import { resolveCopilotExecutable } from '../../src/runner/copilot-bin.js';
import { CopilotCliRunner } from '../../src/runner/copilot-cli-runner.js';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * Live smoke: only runs when Copilot CLI is on PATH/resolvable AND auth looks
 * available (token env or prior `copilot login`). Unit tests never hit the network.
 */
function copilotAuthAvailable(): boolean {
  if (
    process.env['COPILOT_GITHUB_TOKEN'] ||
    process.env['GH_TOKEN'] ||
    process.env['GITHUB_TOKEN']
  ) {
    return true;
  }
  // Heuristic: ~/.copilot exists after `copilot login`
  const home = process.env['USERPROFILE'] ?? process.env['HOME'];
  if (home && existsSync(`${home}/.copilot`)) return true;
  return false;
}

function copilotBinResolvable(): boolean {
  try {
    const exe = resolveCopilotExecutable();
    if (existsSync(exe)) return true;
    const probe = spawnSync(exe, ['--version'], { encoding: 'utf-8', timeout: 15_000 });
    return probe.status === 0;
  } catch {
    return false;
  }
}

const runLive = process.env['AGENT_EVAL_LIVE_COPILOT'] === '1'
  && copilotBinResolvable()
  && copilotAuthAvailable();

describe.skipIf(!runLive)('CopilotCliRunner live smoke', () => {
  it('runs a trivial prompt non-interactively', async () => {
    const runner = new CopilotCliRunner();
    const result = await runner.invoke('Reply with exactly the word pong and nothing else.', {
      timeout: 120,
      cwd: process.cwd(),
    });
    expect(result.output.toLowerCase()).toContain('pong');
    expect(result.duration).toBeGreaterThan(0);
  }, 180_000);
});
