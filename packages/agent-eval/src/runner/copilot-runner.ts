import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry, TokenUsage } from '../types.js';
import { ensureFallbackModelCall } from '../instrument/model-usage.js';
import { wrapCommandPrompt } from '../eval/command-prompt.js';

export interface CopilotOptions {
  /** Executable name/path (defaults to `copilot`; injectable for tests). */
  executable?: string;
}

export interface CopilotEventsResult {
  output: string;
  tokens: TokenUsage;
  cost: number;
  trace: TraceEntry[];
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Extract plain text from a Copilot event's content (string or content array). */
function extractText(event: Record<string, unknown>): string | undefined {
  const direct = asString(event['text']) ?? asString(event['delta']) ?? asString(event['message']);
  if (direct) return direct;
  const content = event['content'];
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((c) => (c && typeof c === 'object' ? asString((c as Record<string, unknown>)['text']) : undefined))
      .filter((s): s is string => !!s);
    if (parts.length) return parts.join('');
  }
  return undefined;
}

/** True when an event looks like assistant output (vs. user/system/tool). */
function isAssistantText(event: Record<string, unknown>): boolean {
  const type = asString(event['type']) ?? '';
  const role = asString(event['role']) ?? '';
  if (role && role !== 'assistant') return false;
  // Skip obvious non-text event kinds.
  if (/tool|usage|error|system|user|start|finish|init|result_meta/i.test(type) && !/assistant|message|text/i.test(type)) {
    return false;
  }
  return true;
}

/**
 * Parse the JSONL stream from `copilot -p --output-format json` into output
 * text, token/cost totals, and a tool-call trace.
 *
 * Best-effort and defensive: it tolerates several plausible event shapes
 * (assistant `text`/`content`/`delta`, `tool` events, `usage`/`tokens`), skips
 * blank/non-JSON/unknown lines, and never throws. The exact Copilot event
 * schema is confirmed against a live sample before the real-run acceptance.
 */
export function parseCopilotEvents(stdout: string): CopilotEventsResult {
  const texts: string[] = [];
  const trace: TraceEntry[] = [];
  let input = 0;
  let output = 0;
  let cost = 0;

  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let event: Record<string, unknown>;
    try {
      const parsed = JSON.parse(s);
      if (!parsed || typeof parsed !== 'object') continue;
      event = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = (asString(event['type']) ?? '').toLowerCase();

    // Tool call events.
    if (type.includes('tool')) {
      const name =
        asString(event['tool']) ?? asString(event['name']) ?? asString(event['tool_name']) ?? 'tool';
      trace.push({
        timestamp: 0,
        type: 'tool_call',
        name,
        input: (() => {
          const inp = event['input'] ?? event['arguments'] ?? event['args'];
          if (inp == null) return undefined;
          try { return typeof inp === 'string' ? inp : JSON.stringify(inp); } catch { return undefined; }
        })(),
        duration: 0,
      });
      continue;
    }

    // Token / cost usage.
    const usage = (event['usage'] ?? event['tokens']) as Record<string, unknown> | undefined;
    if (usage && typeof usage === 'object') {
      const stepIn = Number(usage['input'] ?? usage['input_tokens'] ?? usage['prompt_tokens']) || 0;
      const stepOut = Number(usage['output'] ?? usage['output_tokens'] ?? usage['completion_tokens']) || 0;
      const stepCost = Number(event['cost'] ?? usage['cost'] ?? usage['total_cost']) || 0;
      input += stepIn;
      output += stepOut;
      cost += stepCost;
      const model =
        asString(event['model']) ??
        asString(usage['model']) ??
        asString(event['modelID']) ??
        asString(event['modelId']) ??
        'copilot';
      trace.push({
        timestamp: 0,
        type: 'model_call',
        name: model,
        model,
        duration: 0,
        tokens: { input: stepIn, output: stepOut },
        cost: stepCost,
      });
    } else {
      cost += Number(event['cost']) || 0;
    }

    // Assistant text.
    if (isAssistantText(event)) {
      const t = extractText(event);
      if (t) texts.push(t);
    }
  }

  return {
    output: texts.join('').trim(),
    tokens: { input, output },
    cost,
    trace,
  };
}

interface SpawnResult { stdout: string; stderr: string; code: number | null }

function runProcess(exe: string, args: string[], timeoutMs: number): Promise<SpawnResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`copilot timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolvePromise({ stdout, stderr, code }); });
  });
}

/**
 * Runner that executes a prompt through the GitHub Copilot CLI in
 * non-interactive mode: `copilot -p <prompt> --output-format json
 * --allow-all-tools -C <cwd> [--model] [--agent] --no-color`. Honors
 * `runConfig.cwd` (via `-C`) so it composes with per-run isolation. Auth comes
 * from `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN` in the environment.
 */
export class CopilotRunner implements AgentRunner {
  constructor(private opts: CopilotOptions = {}) {}

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const startTime = process.hrtime.bigint();
    const exe = this.opts.executable ?? 'copilot';

    let fullPrompt = prompt;
    if (config.mode === 'skill' && config.skillPath && existsSync(config.skillPath)) {
      const skill = readFileSync(config.skillPath, 'utf-8');
      fullPrompt = `You are using the following skill:\n\n${skill}\n\n---\n\nUser request:\n${prompt}`;
    } else if (config.mode === 'command' && config.commandPath && existsSync(config.commandPath)) {
      const commandMd = readFileSync(config.commandPath, 'utf-8');
      const name = config.commandPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? 'command';
      fullPrompt = wrapCommandPrompt(commandMd, name, prompt);
    }

    const args = ['-p', fullPrompt, '--output-format', 'json', '--allow-all-tools', '--no-color'];
    if (config.cwd) args.push('-C', config.cwd);
    if (config.model) args.push('--model', config.model);
    if (config.agent && config.mode !== 'skill' && config.mode !== 'command') args.push('--agent', config.agent);

    const result = await runProcess(exe, args, (config.timeout ?? 300) * 1000);
    const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

    if (result.code !== 0) {
      throw new Error(
        `copilot exited ${String(result.code)}: ${(result.stderr || result.stdout).slice(0, 500)}`,
      );
    }

    const parsed = parseCopilotEvents(result.stdout);
    const trace = ensureFallbackModelCall(parsed.trace, {
      name: config.model ?? 'copilot',
      duration: elapsed,
      tokens: parsed.tokens,
      cost: parsed.cost,
      agent: config.agent,
    });

    return { output: parsed.output, tokens: parsed.tokens, cost: parsed.cost, duration: elapsed, trace };
  }
}
