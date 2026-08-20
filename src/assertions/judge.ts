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
