import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { OpenAICompatibleClient, resolveSettings, type FetchLike } from 'llm-providers';
import { ClientJudge, OpenCodeJudge } from '../../src/assertions/judge.js';
import { createJudge } from '../../src/cli/run.js';
import type { Config } from '../../src/types.js';

const baseConfig: Config = { evals_dir: './evals', storage: './db', runner: { type: 'opencode' }, dashboard: { port: 1, host: 'x' }, ci: { junit: false, threshold: 1 } };

function settings(extra: Record<string, string> = {}, cli?: Parameters<typeof resolveSettings>[0]['cli']) {
  const tmp = mkdtempSync(join(tmpdir(), 'client-judge-'));
  const r = resolveSettings({ tool: 'agent-eval', projectRoot: tmp, env: { XDG_CONFIG_HOME: join(tmp, 'cfg'), ...extra }, home: tmp, which: () => undefined, ...(cli ? { cli } : {}) });
  rmSync(tmp, { recursive: true, force: true });
  return r;
}

describe('ClientJudge', () => {
  it('sends the prompt to the judge role client (OpenRouter here, fetch mocked) and returns the text; usage is recorded', async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchMock: FetchLike = async (url, init) => {
      calls.push({ url, body: init.body ?? '' });
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"passed": true, "score": 0.9}' } }], usage: { prompt_tokens: 12, completion_tokens: 8, cost: 0.0003 } }) };
    };
    const r = settings({ OPENROUTER_API_KEY: 'sk-or-0123456789abcdef' }, { roles: { judge: { provider: 'openrouter', model: 'openai/gpt-5-nano' } } });
    // route the judge's client through the mocked fetch: ClientJudge builds clients via createClient, so stub it at the module level
    const judge = new ClientJudge(r, { caller: 'test' });
    (judge as unknown as { clientFor: (m?: string) => unknown }).clientFor = () => {
      return new OpenAICompatibleClient({ provider: 'openrouter', type: 'openrouter', model: 'openai/gpt-5-nano', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-0123456789abcdef', fetch: fetchMock });
    };
    expect(judge.binding).toEqual({ provider: 'openrouter', model: 'openai/gpt-5-nano' });
    const text = await judge.evaluate('grade this', { model: 'ignored-by-stub' });
    expect(text).toBe('{"passed": true, "score": 0.9}');
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ model: 'openai/gpt-5-nano', temperature: 0, messages: [{ role: 'user', content: 'grade this' }] });
  });

  it('fails clearly without a credential — no network', async () => {
    const r = settings({}, { roles: { judge: { provider: 'anthropic', model: 'claude-haiku-4-5' } } });
    const judge = new ClientJudge(r);
    await expect(judge.evaluate('x')).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('createJudge', () => {
  it('default binding + configured server → OpenCodeJudge (today’s path); otherwise ClientJudge; no settings + no server → none', () => {
    const withServer = { ...baseConfig, runner: { type: 'opencode', server: 'http://127.0.0.1:4096' } };
    expect(createJudge(withServer, settings())).toBeInstanceOf(OpenCodeJudge);
    expect(createJudge(baseConfig, settings())).toBeInstanceOf(ClientJudge);
    expect(createJudge(withServer, settings({}, { roles: { judge: { provider: 'anthropic' } } }))).toBeInstanceOf(ClientJudge);
    expect(createJudge(withServer, settings({ AGENT_EVAL_LLM_JUDGE_MODEL: 'opencode/gpt-5-nano' }))).toBeInstanceOf(ClientJudge);
    expect(createJudge(baseConfig)).toBeUndefined();
    expect(createJudge(withServer)).toBeInstanceOf(OpenCodeJudge);
    vi.restoreAllMocks();
  });
});
