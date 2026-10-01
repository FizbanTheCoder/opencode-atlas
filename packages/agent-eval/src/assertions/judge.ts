import { createClient, type LlmClient, type ResolvedSettings } from 'llm-providers';

/**
 * LLM "judge" abstraction used by the LLM-backed assertions
 * (`llm-judge`, `guideline-check`, `agents-md-check`).
 *
 * A judge takes a prompt and returns the model's raw text response. The
 * concrete `OpenCodeJudge` drives a running OpenCode server (the same one the
 * runner uses), so no extra provider SDK/keys are required.
 */
export interface Judge {
  evaluate(prompt: string, opts?: { model?: string }): Promise<string>;
}

/** Parse a `provider/model` string into OpenCode's model selector, or undefined. */
export function parseModel(model?: string): { providerID: string; modelID: string } | undefined {
  if (!model) return undefined;
  const trimmed = model.trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return undefined;
  return { providerID: trimmed.slice(0, slash), modelID: trimmed.slice(slash + 1) };
}

/**
 * Best-effort extraction of a JSON object from an LLM response. Models often
 * wrap JSON in prose or ```json fences, so we strip fences and take the first
 * balanced-looking `{...}` span. Returns `null` when nothing parses.
 */
export function extractJson(text: string): unknown | null {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence?.[1] ?? text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Judge over the llm-providers client for role `judge` (S11): Anthropic / OpenRouter / OpenCode Zen / any
 * OpenAI-compatible endpoint, or the OpenCode / Claude Code harness (`opencode run`, no server, no key).
 * Per-assertion `model` overrides create a sibling client for the same provider; every call lands in the usage log.
 */
export class ClientJudge implements Judge {
  private readonly clients = new Map<string, LlmClient>();

  constructor(
    private readonly settings: ResolvedSettings,
    private readonly options: { caller?: string; project?: string } = {},
  ) {}

  /** Provider/model the judge will use when the assertion does not override `model`. */
  get binding(): { provider: string; model: string } {
    const b = this.settings.roles.judge;
    return { provider: b.provider, model: b.model };
  }

  private clientFor(model?: string): LlmClient {
    const key = model ?? '';
    let client = this.clients.get(key);
    if (!client) {
      client = createClient('judge', this.settings, {
        ...(model ? { model } : {}),
        usage: { caller: this.options.caller ?? 'agent-eval run', ...(this.options.project ? { project: this.options.project } : {}) },
      });
      this.clients.set(key, client);
    }
    return client;
  }

  async evaluate(prompt: string, opts?: { model?: string }): Promise<string> {
    const client = this.clientFor(opts?.model);
    const res = await client.complete({ messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 4096 });
    if (res.stopReason === 'refusal') throw new Error(`Judge: model refused (${res.stopDetail ?? 'refusal'})`);
    if (res.stopReason === 'error') throw new Error(`Judge: model error: ${res.stopDetail ?? 'unknown'}`);
    return res.text.trim();
  }
}

/** Judge implementation backed by a running OpenCode server (`opencode serve`). */
export class OpenCodeJudge implements Judge {
  private serverUrl: string;

  constructor(serverUrl?: string) {
    this.serverUrl = (serverUrl ?? 'http://localhost:4096').replace(/\/$/, '');
  }

  async evaluate(prompt: string, opts?: { model?: string }): Promise<string> {
    const sessionResp = await fetch(`${this.serverUrl}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!sessionResp.ok) {
      throw new Error(`Judge: failed to create session: ${sessionResp.status} ${await sessionResp.text()}`);
    }
    const session = (await sessionResp.json()) as { id: string };

    const body: Record<string, unknown> = { parts: [{ type: 'text', text: prompt }] };
    const model = parseModel(opts?.model);
    if (model) body['model'] = model;

    const msgResp = await fetch(`${this.serverUrl}/session/${session.id}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!msgResp.ok) {
      throw new Error(`Judge: failed to send message: ${msgResp.status} ${await msgResp.text()}`);
    }
    const data = (await msgResp.json()) as {
      info?: { error?: { data?: { message?: string }; message?: string } };
      parts: Array<{ type: string; text?: string; content?: string }>;
    };

    const err = data.info?.error;
    if (err) {
      throw new Error(`Judge: model error: ${err.data?.message ?? err.message ?? 'unknown'}`);
    }

    return data.parts
      .filter((p) => p.type === 'text')
      .map((p) => p.text ?? p.content ?? '')
      .join('\n')
      .trim();
  }
}
