import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry, TokenUsage } from '../types.js';
import { resolveCopilotExecutable } from './copilot-bin.js';
import { stripAnsi } from '../reporter/ansi.js';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';
import { ensureFallbackModelCall } from '../instrument/model-usage.js';
import { runTimedProcess, TimedProcessError } from './process.js';
import { wrapCommandPrompt } from '../eval/command-prompt.js';

export interface CopilotCliOptions {
  /** Executable name/path (defaults to `copilot`; injectable for tests). */
  executable?: string;
  /** Session log recorder for capturing execution context. */
  recorder?: SessionLogRecorder;
}

export interface CopilotEventsResult {
  output: string;
  tokens: TokenUsage;
  cost: number;
  trace: TraceEntry[];
}

/**
 * Parse Copilot CLI `--output-format json` JSONL (best-effort).
 *
 * Copilot's event schema is not as stable as OpenCode's; we accept common
 * shapes (`assistant`/`message`/`text` content, `usage`/`tokens` counters)
 * and fall back to joining non-JSON lines as plain text.
 */
export function parseCopilotEvents(stdout: string): CopilotEventsResult {
  const texts: string[] = [];
  const plain: string[] = [];
  let input = 0;
  let output = 0;
  let cost = 0;
  const trace: TraceEntry[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(s) as Record<string, unknown>;
    } catch {
      plain.push(stripAnsi(s));
      continue;
    }

    const text = extractText(event);
    if (text) texts.push(text);

    const usage = extractUsage(event);
    if (usage) {
      input += usage.input;
      output += usage.output;
      cost += usage.cost;
      const model = usage.model ?? 'copilot';
      trace.push({
        timestamp: Number(event['timestamp']) || 0,
        type: 'model_call',
        name: model,
        model,
        duration: 0,
        tokens: { input: usage.input, output: usage.output },
        cost: usage.cost,
      });
    }

    const toolName = extractToolName(event);
    if (toolName) {
      trace.push({
        timestamp: Number(event['timestamp']) || Date.now(),
        type: 'tool_call',
        name: toolName,
        duration: Number(event['duration']) || 0,
        input: typeof event['input'] === 'string' ? event['input'] : undefined,
        output: typeof event['output'] === 'string' ? event['output'] : undefined,
      });
    }
  }

  const joined = texts.join('\n').trim();
  return {
    output: joined || plain.join('\n').trim(),
    tokens: { input, output },
    cost,
    trace,
  };
}

function extractText(event: Record<string, unknown>): string | undefined {
  for (const key of ['text', 'content', 'message', 'delta'] as const) {
    const v = event[key];
    if (typeof v === 'string' && v.trim()) return v;
  }
  const type = event['type'];
  if (type === 'assistant' || type === 'message' || type === 'response') {
    const data = event['data'];
    if (typeof data === 'string' && data.trim()) return data;
    if (data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      for (const key of ['text', 'content', 'message'] as const) {
        if (typeof d[key] === 'string' && (d[key] as string).trim()) {
          return d[key] as string;
        }
      }
    }
  }
  return undefined;
}

function extractUsage(event: Record<string, unknown>): {
  input: number;
  output: number;
  cost: number;
  model?: string;
} | null {
  const candidates = [event['usage'], event['tokens'], event['token_usage'], event];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const u = c as Record<string, unknown>;
    const input = Number(u['input'] ?? u['prompt_tokens'] ?? u['input_tokens']) || 0;
    const output = Number(u['output'] ?? u['completion_tokens'] ?? u['output_tokens']) || 0;
    const cost = Number(u['cost'] ?? u['total_cost'] ?? event['cost']) || 0;
    const model =
      (typeof event['model'] === 'string' && event['model'].trim() ? event['model'].trim() : undefined) ??
      (typeof u['model'] === 'string' && u['model'].trim() ? u['model'].trim() : undefined);
    if (input || output || cost) return { input, output, cost, model };
  }
  return null;
}

function extractToolName(event: Record<string, unknown>): string | undefined {
  const type = String(event['type'] ?? '');
  if (type === 'tool_call' || type === 'tool' || type === 'function_call') {
    if (typeof event['name'] === 'string') return event['name'];
    if (typeof event['tool'] === 'string') return event['tool'];
  }
  if (typeof event['toolName'] === 'string') return event['toolName'];
  return undefined;
}

/**
 * Wrap the user prompt so OpenCode agent/skill definitions still apply when
 * running under Copilot (which does not load `.opencode/agents` natively).
 */
export function prepareCopilotPrompt(prompt: string, config: RunConfig): string {
  if (config.mode === 'skill' && config.skillPath && existsSync(config.skillPath)) {
    const skill = readFileSync(config.skillPath, 'utf-8');
    return `You are using the following skill:\n\n${skill}\n\n---\n\nUser request:\n${prompt}`;
  }

  if (config.mode === 'command' && config.commandPath && existsSync(config.commandPath)) {
    const commandMd = readFileSync(config.commandPath, 'utf-8');
    const name = config.commandPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? 'command';
    return wrapCommandPrompt(commandMd, name, prompt);
  }

  if (config.mode === 'subagent' && config.parentAgent && config.agent) {
    return [
      `You are the "${config.parentAgent}" orchestrator.`,
      `Do not implement the work yourself and do not answer as the subagent.`,
      `You MUST delegate the work to the "${config.agent}" subagent role.`,
      `Pass the user request below as the task prompt, then report only the subagent result.`,
      '',
      'User request:',
      prompt,
    ].join('\n');
  }

  if (config.agent && config.cwd && config.mode !== 'command') {
    const agentDefPath = join(config.cwd, '.opencode', 'agents', `${config.agent}.md`);
    if (existsSync(agentDefPath)) {
      const agentDef = readFileSync(agentDefPath, 'utf-8');
      return `You are the agent "${config.agent}". Follow these instructions:\n\n${agentDef}\n\n---\n\nUser input:\n${prompt}`;
    }
  }

  return prompt;
}

/**
 * Build `copilot` argv (excluding the executable) for non-interactive runs.
 */
export function buildCopilotCliArgs(prompt: string, config: RunConfig): string[] {
  const args = [
    '--prompt',
    prepareCopilotPrompt(prompt, config),
    '--allow-all-tools',
    '--no-ask-user',
    '--no-auto-update',
    '--output-format',
    'json',
  ];
  if (config.cwd) args.push('-C', config.cwd);
  if (config.model) args.push('--model', config.model);
  return args;
}

export function formatCopilotFailure(code: number | null, stderr: string, stdout: string): string {
  const raw = stripAnsi((stderr || stdout).trim()).slice(0, 1500);
  return `copilot exited ${String(code)}: ${raw || '(no output)'}`;
}

/**
 * Runner that executes a prompt via GitHub Copilot CLI in non-interactive mode
 * (`copilot -p … --allow-all-tools --output-format json`), with cwd set to the
 * (isolated) workspace via `-C`.
 *
 * Auth uses the user's Copilot Pro subscription via `copilot login` or
 * `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN` — there is no separate
 * "completions API key".
 */
export class CopilotCliRunner implements AgentRunner {
  private recorder?: SessionLogRecorder;

  constructor(private opts: CopilotCliOptions = {}) {
    this.recorder = opts.recorder;
  }

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const overallStartTime = Date.now();
    const startTime = process.hrtime.bigint();
    const exe = resolveCopilotExecutable(this.opts.executable);
    const args = buildCopilotCliArgs(prompt, config);
    const timeoutMs = (config.timeout ?? 300) * 1000;
    let stdout = '';
    let stderr = '';
    let lastExitCode: number | null = null;
    let errorMessage: string | undefined;

    try {
      const result = await runTimedProcess(exe, args, timeoutMs, config.signal);
      stdout = result.stdout;
      stderr = result.stderr;
      lastExitCode = result.code;
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      if (result.code !== 0) {
        throw new Error(formatCopilotFailure(result.code, result.stderr, result.stdout));
      }

      const parsed = parseCopilotEvents(result.stdout);
      const trace = ensureFallbackModelCall(parsed.trace, {
        name: config.model ?? 'copilot',
        duration: elapsed,
        tokens: parsed.tokens,
        cost: parsed.cost,
        agent: config.agent,
      });

      return {
        output: parsed.output || stripAnsi(result.stdout).trim(),
        tokens: parsed.tokens,
        cost: parsed.cost,
        duration: elapsed,
        trace,
      };
    } catch (error) {
      if (error instanceof TimedProcessError) {
        stdout = stdout || error.stdout;
        stderr = stderr || error.stderr;
      }
      errorMessage = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.recorder?.record({
        testCaseId: config.testCaseId ?? 'unknown',
        runner: 'copilot',
        command: exe,
        args,
        cwd: config.cwd,
        stdout,
        stderr: stderr || (errorMessage ?? ''),
        events: errorMessage ? undefined : stdout,
        exitCode: lastExitCode ?? undefined,
        startedAt: new Date(overallStartTime).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - overallStartTime,
        metadata: errorMessage ? { error: errorMessage } : undefined,
      });
    }
  }
}
