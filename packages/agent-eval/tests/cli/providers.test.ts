import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configLlmLayers, providersCommand, resolveAgentEvalLlm } from '../../src/cli/providers.js';
import type { Config } from '../../src/types.js';

const baseConfig: Config = { evals_dir: './evals', storage: './db', runner: { type: 'opencode' }, dashboard: { port: 1, host: 'x' }, ci: { junit: false, threshold: 1 } };

describe('agent-eval providers', () => {
  let tmp: string;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'ae-providers-'));
    for (const [k, v] of Object.entries({ XDG_CONFIG_HOME: join(tmp, 'cfg'), AGENT_EVAL_LLM_PROVIDER: '', AGENT_EVAL_LLM_MODEL: '', AGENT_EVAL_LLM_JUDGE_MODEL: '' })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  it('registers the shared commands for roles runner/judge/generate', () => {
    expect(providersCommand.name()).toBe('providers');
    expect(providersCommand.commands.map((c) => c.name()).sort()).toEqual(['doctor', 'list', 'models', 'set', 'test', 'usage']);
    expect(providersCommand.description()).toMatch(/runner, judge, generate/);
  });

  it('legacy runner.model and the llm: section become project layers with a visible origin', () => {
    const layers = configLlmLayers({ ...baseConfig, runner: { type: 'opencode', model: 'opencode/gpt-5.5' }, llm: { roles: { judge: { provider: 'anthropic', model: 'claude-haiku-4-5' } } } });
    expect(layers).toHaveLength(2);
    expect(layers[0]).toMatchObject({ layer: 'project', source: expect.stringContaining('runner.model (legacy'), settings: { roles: { runner: { provider: 'opencode', model: 'opencode/gpt-5.5' } } } });
    expect(layers[1]).toMatchObject({ layer: 'project', source: 'agent-eval.config.yaml#llm' });

    const r = resolveAgentEvalLlm({ projectRoot: tmp, config: { ...baseConfig, runner: { type: 'opencode', model: 'opencode/gpt-5.5' }, llm: { roles: { judge: { provider: 'anthropic', model: 'claude-haiku-4-5' } } } }, cli: { roles: { judge: { model: 'claude-opus-5-5' } } } });
    expect(r.tool).toBe('agent-eval');
    expect(r.roles.runner).toMatchObject({ provider: 'opencode', model: 'opencode/gpt-5.5', origin: { layer: 'project', source: expect.stringContaining('legacy') } });
    expect(r.roles.judge).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', origin: { layer: 'cli', source: '--model' } });
    expect(r.roles.generate).toMatchObject({ provider: 'opencode', origin: { layer: 'default' } });
    expect(r.files.project.path).toBe(join(tmp, '.agent-eval', 'agent-eval.llm.yaml'));
  });

  it('defaults: every role on the opencode harness, no config needed', () => {
    const r = resolveAgentEvalLlm({ projectRoot: tmp, config: baseConfig });
    expect(Object.values(r.roles).map((x) => x.provider)).toEqual(['opencode', 'opencode', 'opencode', 'opencode']);
    expect(r.roles.runner.model).toBe(''); // harness default — `opencode run` without --model, as before
  });
});
