import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry, TokenUsage } from '../types.js';
import { parseOpenCodeTrace } from './trace-parse.js';
import { resolveOpenCodeExecutable } from './opencode-bin.js';
import { stripAnsi } from '../reporter/ansi.js';

export interface OpenCodeCliOptions {
  /** OpenCode server to attach to (reuses a running `opencode serve`). */
  server?: string;
  /** Executable name/path (defaults to `opencode`; injectable for tests). */
  executable?: string;
}

export interface RunEventsResult {
  output: string;
  tokens: TokenUsage;
  cost: number;
  trace: TraceEntry[];
}

/**
 * Parse the JSONL event stream emitted by `opencode run --format json` into an
 * output string, token/cost totals, and a tool/subagent trace.
 *
 * Events look like `{ type, timestamp, sessionID, part: {...} }`. Text comes
 * from `part.type === 'text'`, token/cost from `step_finish` parts, and the tool
 * / subtask parts are mapped through `parseOpenCodeTrace`.
 */
export function parseRunEvents(stdout: string): RunEventsResult {
  const texts: string[] = [];
  const parts: unknown[] = [];
  let input = 0;
  let output = 0;
  let cost = 0;

  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let event: { type?: string; part?: Record<string, unknown> };
    try {
      event = JSON.parse(s) as typeof event;
    } catch {
      continue;
    }
    const part = event.part;
    if (part && typeof part === 'object') {
      parts.push(part);
      if (part['type'] === 'text' && typeof part['text'] === 'string') {
        texts.push(part['text'] as string);
      }
      const isFinish = event.type === 'step_finish' || part['type'] === 'step-finish';
      if (isFinish) {
        const tk = part['tokens'] as { input?: unknown; output?: unknown } | undefined;
        if (tk && typeof tk === 'object') {
          input += Number(tk.input) || 0;
          output += Number(tk.output) || 0;
        }
        cost += Number(part['cost']) || 0;
      }
    }
  }

  return {
    output: texts.join('\n').trim(),
    tokens: { input, output },
    cost,
    trace: parseOpenCodeTrace(parts),
  };
}

/**
 * Wrap the user prompt for skill / subagent modes.
 *
 * OpenCode `run --agent <name>` only accepts *primary* agents. Subagents
 * (`mode: subagent` in frontmatter) exit 1 with "is a subagent, not a primary
 * agent". For those evals we run the default agent and inject the definition.
 * Skill mode already inlined SKILL.md; keep that behavior here so the CLI
 * runner matches the legacy server runner.
 */
export function prepareOpenCodePrompt(prompt: string, config: RunConfig): string {
  if (config.mode === 'skill' && config.skillPath && existsSync(config.skillPath)) {
    const skill = readFileSync(config.skillPath, 'utf-8');
    return `You are using the following skill:\n\n${skill}\n\n---\n\nUser request:\n${prompt}`;
  }

  if (config.mode === 'subagent' && config.agent && config.cwd) {
    const agentDefPath = join(config.cwd, '.opencode', 'agents', `${config.agent}.md`);
    if (existsSync(agentDefPath)) {
      const agentDef = readFileSync(agentDefPath, 'utf-8');
      return `You are the agent "${config.agent}". Follow these instructions:\n\n${agentDef}\n\n---\n\nUser input:\n${prompt}`;
    }
  }

  return prompt;
}

/**
 * Build `opencode run` argv (excluding the executable). `--agent` is omitted
 * for skill and subagent modes: skills are inlined, and subagents cannot be
 * selected as the primary `--agent`.
 */
export function buildOpenCodeCliArgs(
  prompt: string,
  config: RunConfig,
  server?: string,
): string[] {
  const args = ['run', '--format', 'json', '--auto'];
  if (config.cwd) args.push('--dir', config.cwd);
  if (server) args.push('--attach', server);
  if (config.model) args.push('--model', config.model);
  const passAgent = Boolean(config.agent) && config.mode !== 'skill' && config.mode !== 'subagent';
  if (passAgent && config.agent) args.push('--agent', config.agent);
  args.push(prepareOpenCodePrompt(prompt, config));
  return args;
}

/** Prefer stderr, then stdout; strip color; surface OpenCode JSON error messages. */
export function formatOpenCodeFailure(code: number | null, stderr: string, stdout: string): string {
  const raw = stripAnsi((stderr || stdout).trim());
  const jsonMsg = extractJsonErrorMessage(raw) ?? extractJsonErrorMessage(stripAnsi(stdout));
  const detail = jsonMsg ?? raw.slice(0, 1500);
  return `opencode run exited ${String(code)}: ${detail}`;
}

function extractJsonErrorMessage(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(s) as {
        type?: string;
        error?: { name?: string; data?: { message?: string; ref?: string } };
      };
      const data = parsed.error?.data;
      if (parsed.type === 'error' && data?.message) {
        const ref = data.ref ? ` (${data.ref})` : '';
        return `${parsed.error?.name ?? 'Error'}: ${data.message}${ref}`;
      }
    } catch {
      /* not json */
    }
  }
  return undefined;
}

interface SpawnResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

function spawnOpenCode(exe: string, args: string[]): ChildProcess {
  const stdio: StdioOptions = ['ignore', 'pipe', 'pipe'];
  if (/\.(mjs|cjs|js)$/i.test(exe)) {
    return spawn(process.execPath, [exe, ...args], { stdio });
  }
  // Node cannot CreateProcess a .cmd/.bat without a shell (EINVAL).
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    const comspec = process.env['ComSpec'] || 'cmd.exe';
    return spawn(comspec, ['/d', '/s', '/c', exe, ...args], { stdio, windowsHide: true });
  }
  return spawn(exe, args, { stdio });
}

function runProcess(exe: string, args: string[], timeoutMs: number): Promise<SpawnResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawnOpenCode(exe, args);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`opencode run timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, code });
    });
  });
}

/**
 * Runner that executes an agent IN a specific directory via
 * `opencode run --dir <cwd> --format json --auto` (optionally `--attach`ing to a
 * running server). Because it honors `runConfig.cwd`, it works with per-run
 * isolated workspaces — unlike the fixed-cwd server runner.
 */
export class OpenCodeCliRunner implements AgentRunner {
  constructor(private opts: OpenCodeCliOptions = {}) {}

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const startTime = process.hrtime.bigint();
    const exe = resolveOpenCodeExecutable(this.opts.executable);
    const args = buildOpenCodeCliArgs(prompt, config, this.opts.server);

    const result = await runProcess(exe, args, (config.timeout ?? 300) * 1000);
    const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

    if (result.code !== 0) {
      throw new Error(formatOpenCodeFailure(result.code, result.stderr, result.stdout));
    }

    const parsed = parseRunEvents(result.stdout);
    const trace: TraceEntry[] = [
      ...parsed.trace,
      {
        timestamp: 0,
        type: 'model_call',
        name: config.model ?? 'opencode',
        duration: elapsed,
        tokens: parsed.tokens,
      },
    ];

    return {
      output: parsed.output,
      tokens: parsed.tokens,
      cost: parsed.cost,
      duration: elapsed,
      trace,
    };
  }
}
