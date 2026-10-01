import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LlmError, resolveSettings, type CompleteRequest, type CompleteResult, type LlmClient } from 'llm-providers';
import type { AgentDefinition } from '../../src/generator/agent-parser.js';
import {
  GENERATED_CASES_SCHEMA,
  buildEvalSpec,
  buildGenerationPrompt,
  describeGenerator,
  generateTestCases,
  normalizeGeneratedCases,
  serializeEvalSpec,
} from '../../src/generator/case-generator.js';
import { createGenerateClient, resolveGenerateLlm } from '../../src/cli/generate.js';
import type { Config } from '../../src/types.js';

const definition: AgentDefinition = {
  name: 'test-wizard',
  filepath: '.opencode/agents/test-wizard.md',
  frontmatter: { mode: 'primary' },
  goal: 'Orchestrate Gauge spec generation',
  fullContent: '# test-wizard\n\nOrchestrate Gauge spec generation.\n\n## Rules\n- never loop more than 3 times\n',
  sections: [{ title: 'Rules', content: '- never loop more than 3 times', depth: 2 }],
};

/** Fake client: records the request, replies with the given text/json. */
function fakeClient(reply: Partial<CompleteResult> & { text: string }, calls: CompleteRequest[] = []): LlmClient & { calls: CompleteRequest[] } {
  return {
    provider: 'fake',
    model: 'fake-1',
    type: 'openai-compatible',
    calls,
    async complete(req) {
      calls.push(req);
      return { usage: { input: 100, output: 50, cost: 0.001 }, provider: 'fake', model: 'fake-1', stopReason: 'end_turn', durationMs: 12, ...reply };
    },
  };
}

const twoCases = [
  { id: 'gen_tc001_happy', description: 'happy', prompt: 'Generate a spec for login', assert: [{ type: 'contains', value: 'Scenario' }], tags: ['happy-path'] },
  { id: 'gen_tc002_edge', prompt: 'Empty input', assert: [{ type: 'guideline-check', guideline: '.opencode/agents/test-wizard.md' }] },
];

describe('buildGenerationPrompt', () => {
  it('embeds the agent name, goal, sections and the full definition, and asks for a JSON array', () => {
    const p = buildGenerationPrompt(definition);
    expect(p).toContain('Name: test-wizard');
    expect(p).toContain('Goal: Orchestrate Gauge spec generation');
    expect(p).toContain('- Rules');
    expect(p).toContain('never loop more than 3 times');
    expect(p).toMatch(/Return ONLY a JSON array/);
  });
});

describe('normalizeGeneratedCases', () => {
  it('accepts a bare array and object wrappers; fills ids, defaults assert, keeps optional fields', () => {
    expect(normalizeGeneratedCases(twoCases).cases).toHaveLength(2);
    expect(normalizeGeneratedCases({ test_cases: twoCases }).cases).toHaveLength(2);
    expect(normalizeGeneratedCases({ cases: twoCases }).cases.map((c) => c.id)).toEqual(['gen_tc001_happy', 'gen_tc002_edge']);
    const { cases } = normalizeGeneratedCases([{ prompt: 'p', repeats: 2, pass_threshold: 0.5 }, { prompt: 'q', assert: 'nope', tags: ['a', 3] }]);
    expect(cases[0]).toEqual({ id: 'gen_tc001', prompt: 'p', assert: [], repeats: 2, pass_threshold: 0.5 });
    expect(cases[1]).toEqual({ id: 'gen_tc002', prompt: 'q', assert: [], tags: ['a'] });
  });

  it('rejects items without a prompt or that are not objects, de-duplicates ids, drops assertions without a type', () => {
    const { cases, rejected } = normalizeGeneratedCases([
      { id: 'x', prompt: 'a', assert: [{ type: 'contains', value: 'v' }, { value: 'no type' }, 'junk'] },
      { id: 'x', prompt: 'b' },
      { id: 'x', prompt: 'c' },
      { id: 'y', prompt: '   ' },
      42,
      null,
    ]);
    expect(cases.map((c) => c.id)).toEqual(['x', 'x_2', 'x_3']);
    expect(cases[0]!.assert).toEqual([{ type: 'contains', value: 'v' }]);
    expect(rejected).toEqual([
      { index: 3, reason: 'missing prompt' },
      { index: 4, reason: 'not an object' },
      { index: 5, reason: 'not an object' },
    ]);
  });

  it('throws when there is no array at all', () => {
    expect(() => normalizeGeneratedCases({ foo: 1 })).toThrow(/JSON array/);
    expect(() => normalizeGeneratedCases('text')).toThrow(/JSON array/);
  });
});

describe('generateTestCases (llm-providers client)', () => {
  it('sends one user message with the prompt and the JSON schema; uses the parsed json when the client provides it', async () => {
    const client = fakeClient({ text: 'ignored when json is set', json: twoCases });
    const gen = await generateTestCases(definition, client);
    expect(client.calls).toHaveLength(1);
    const req = client.calls[0]!;
    expect(req.messages).toEqual([{ role: 'user', content: buildGenerationPrompt(definition) }]);
    expect(req.json).toBe(GENERATED_CASES_SCHEMA);
    expect(req.maxTokens).toBeGreaterThanOrEqual(4096);
    expect(gen.cases.map((c) => c.id)).toEqual(['gen_tc001_happy', 'gen_tc002_edge']);
    expect(gen).toMatchObject({ provider: 'fake', model: 'fake-1', usage: { input: 100, output: 50, cost: 0.001 }, durationMs: 12, rejected: [] });
  });

  it('falls back to extracting JSON from text: fenced, with prose around, or an object wrapper', async () => {
    const fenced = await generateTestCases(definition, fakeClient({ text: 'Here you go:\n```json\n' + JSON.stringify(twoCases) + '\n```\nEnjoy.' }));
    expect(fenced.cases).toHaveLength(2);
    const wrapped = await generateTestCases(definition, fakeClient({ text: JSON.stringify({ test_cases: twoCases }) }));
    expect(wrapped.cases).toHaveLength(2);
  });

  it('fails with the provider/model in the message on refusal, error, non-JSON and a cut-off reply', async () => {
    await expect(generateTestCases(definition, fakeClient({ text: '', stopReason: 'refusal', stopDetail: 'policy' }))).rejects.toThrow(/fake\/fake-1 refused \(policy\)/);
    await expect(generateTestCases(definition, fakeClient({ text: '', stopReason: 'error', stopDetail: 'boom' }))).rejects.toThrow(/fake\/fake-1 error: boom/);
    await expect(generateTestCases(definition, fakeClient({ text: 'Sorry, I cannot help with that.' }))).rejects.toThrow(/did not return JSON: "Sorry, I cannot/);
    await expect(generateTestCases(definition, fakeClient({ text: '[{"id": "a", "prompt": "unterminated', stopReason: 'max_tokens' }))).rejects.toThrow(/cut off at maxTokens/);
    await expect(generateTestCases(definition, fakeClient({ text: '{"nothing": true}' }))).rejects.toThrow(/fake\/fake-1: model did not return a JSON array/);
  });

  it('propagates client errors (LlmError) untouched so the CLI can decide whether they are fatal', async () => {
    const client: LlmClient = { provider: 'anthropic', model: 'm', type: 'anthropic', complete: async () => { throw new LlmError('auth', 'bad key', 401); } };
    await expect(generateTestCases(definition, client)).rejects.toSatisfy((e: unknown) => e instanceof LlmError && e.fatal);
  });
});

describe('buildEvalSpec / serializeEvalSpec', () => {
  it('wraps cases into a spec with budgets and writes a header naming the agent and the model', () => {
    const spec = buildEvalSpec(definition, normalizeGeneratedCases(twoCases).cases);
    expect(spec).toMatchObject({ agent: 'test-wizard', metrics: { token_budget: 80000, time_budget: 180 } });
    const yaml = serializeEvalSpec(spec, 'openrouter/openai/gpt-5-nano');
    expect(yaml).toMatch(/^# Auto-generated by agent-eval generate\n# Agent: test-wizard\n# Model: openrouter\/openai\/gpt-5-nano\n# Generated: /);
    expect(yaml).toContain('agent: test-wizard');
    expect(yaml).toContain('id: gen_tc001_happy');
    expect(serializeEvalSpec(spec)).not.toContain('# Model:');
    expect(describeGenerator('openrouter', 'openai/gpt-5-nano')).toBe('openrouter/openai/gpt-5-nano');
    expect(describeGenerator('opencode', '')).toBe('opencode (harness default)');
  });
});

describe('generate command wiring (S13)', () => {
  const baseConfig: Config = { evals_dir: './evals', storage: './db', runner: { type: 'opencode' }, dashboard: { port: 1, host: 'x' }, ci: { junit: false, threshold: 1 } };

  it('resolves the generate role from the usual layers; --provider/--model override it; runner.model is not used', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'gen-llm-'));
    try {
      const cfg = { ...baseConfig, runner: { type: 'opencode', model: 'opencode/runner-model' } };
      const def = resolveGenerateLlm(cfg, tmp, {});
      expect(def.roles.generate.provider).toBe('opencode');
      expect(def.roles.generate.model).not.toBe('opencode/runner-model');
      expect(def.roles.runner.model).toBe('opencode/runner-model');
      const over = resolveGenerateLlm(cfg, tmp, { provider: 'anthropic', model: 'claude-haiku-4-5' });
      expect(over.roles.generate).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' });
      expect(over.roles.generate.origin.layer).toBe('cli');
      // project settings file layer (<project>/.agent-eval/agent-eval.llm.yaml) and the `llm:` section of the loaded config
      mkdirSync(join(tmp, '.agent-eval'), { recursive: true });
      writeFileSync(join(tmp, '.agent-eval', 'agent-eval.llm.yaml'), 'roles:\n  generate: { provider: anthropic, model: claude-sonnet-5-5 }\n');
      const fromFile = resolveGenerateLlm(baseConfig, tmp, {});
      expect(fromFile.roles.generate).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
      expect(fromFile.roles.generate.origin.layer).toBe('project');
      const fromConfig = resolveGenerateLlm({ ...baseConfig, llm: { roles: { generate: { provider: 'anthropic', model: 'claude-haiku-4-5' } } } } as Config, tmp, {});
      expect(fromConfig.roles.generate.model).toBe('claude-haiku-4-5');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('createGenerateClient fails clearly without a credential — no network, no server', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'gen-client-'));
    try {
      const r = resolveSettings({ tool: 'agent-eval', projectRoot: tmp, env: { XDG_CONFIG_HOME: join(tmp, 'cfg') }, home: tmp, which: () => undefined, cli: { roles: { generate: { provider: 'anthropic', model: 'claude-haiku-4-5' } } } });
      expect(() => createGenerateClient(r, tmp)).toThrow(/ANTHROPIC_API_KEY/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
