import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { ClaudeCliRunner, isClaudeAvailable } from '../../src/runner/claude-cli-runner.js';
import { assertDelegation } from '../../src/assertions/delegation.js';

/**
 * Opt-in live smoke: `AGENT_EVAL_LIVE=1 pnpm test -- tests/runner/claude-live.smoke.test.ts`.
 * Needs a logged-in `claude` on PATH; spends a few cents (haiku).
 */
const live = process.env['AGENT_EVAL_LIVE'] === '1' && isClaudeAvailable();

describe.skipIf(!live)('ClaudeCliRunner (live)', () => {
  it('runs the orchestrator example and records the delegation', async () => {
    const cwd = resolve(__dirname, '../../examples/orchestrator-project');
    const runner = new ClaudeCliRunner();
    const out = await runner.invoke(
      'Compute 17 + 25 by delegating to your calc-helper subagent via the task tool. Report only the result and end with DONE.',
      { cwd, agent: 'orchestrator', mode: 'standalone', model: 'haiku', timeout: 180 },
    );
    expect(out.output).toContain('42');
    expect(out.tokens.output).toBeGreaterThan(0);
    const r = assertDelegation(out.trace, { expect_delegations: [{ from: 'orchestrator', to: 'calc-helper' }] }, 'orchestrator');
    expect(r.passed, r.message).toBe(true);
  }, 240_000);
});
