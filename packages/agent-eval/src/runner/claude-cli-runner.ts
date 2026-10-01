import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseMarkdown } from 'opencode-atlas';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry, TokenUsage } from '../types.js';
import { stripAnsi } from '../reporter/ansi.js';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';
import { ensureFallbackModelCall } from '../instrument/model-usage.js';
import { killProcessTree, quoteWindowsCmdForTest, TimedProcessError, type TimedSpawnResult } from './process.js';
import { wrapCommandPrompt } from '../eval/command-prompt.js';
import { asRecord } from './event-fields.js';

/**
 * Runner for Claude Code (`claude -p … --output-format stream-json --verbose`).
 *
 * Verified against Claude Code 2.1.286 on 2026-10-01 (`claude --help`):
 *  - `-p/--print`, `--output-format stream-json`, `--verbose`, `--no-session-persistence`
 *  - `--permission-mode <acceptEdits|auto|bypassPermissions|manual|dontAsk|plan>`
 *  - `--allowedTools <tools...>`, `--model <alias|id>`
 *  - `--agents <json>` (custom subagents) and `--agent <name>` (primary) — an agent
 *    defined through `--agents` can be selected with `--agent` (tested live).
 * There is no cwd flag: the process is spawned in `config.cwd`.
 *
 * Claude Code does not read `.opencode/`. The runner therefore turns every
 * `.opencode/agents/**.md` into a `--agents` entry (description + body prompt),
 * selects the primary with `--agent`, and lets orchestrators delegate natively via
 * the `Task`/`Agent` tool. When the project ships `.claude/agents/<name>.md`
 * Claude loads them itself and the runner only passes `--agent`.
 */

// ---------------------------------------------------------------------------
// Binary resolution
// ---------------------------------------------------------------------------

const WIN_NAMES = ['claude.exe', 'claude.cmd', 'claude.bat'];
const POSIX_NAMES = ['claude'];

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the `claude` executable: explicit override, `AGENT_EVAL_CLAUDE_BIN`,
 * then a PATH scan (Node's `spawn` on Windows does not apply PATHEXT to a bare
 * name), then the native-installer location `~/.local/bin/claude.exe`.
 * Falls back to the bare name so the spawn error names the binary.
 */
export function resolveClaudeExecutable(
  configured?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromOpts = configured?.trim();
  if (fromOpts) return fromOpts;
  const fromEnv = env['AGENT_EVAL_CLAUDE_BIN']?.trim();
  if (fromEnv) return fromEnv;

  const names = platform === 'win32' ? WIN_NAMES : POSIX_NAMES;
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of (env['PATH'] ?? env['Path'] ?? '').split(sep)) {
    if (!dir.trim()) continue;
    for (const name of names) {
      const candidate = join(dir.trim(), name);
      if (isFile(candidate)) return candidate;
    }
  }
  const home = env['USERPROFILE'] ?? env['HOME'];
  if (home) {
    const local = join(home, '.local', 'bin', platform === 'win32' ? 'claude.exe' : 'claude');
    if (isFile(local)) return local;
  }
  if (platform === 'win32' && env['APPDATA']) {
    const shim = join(env['APPDATA'], 'npm', 'claude.cmd');
    if (isFile(shim)) return shim;
  }
  return platform === 'win32' ? 'claude.exe' : 'claude';
}

/** True when a `claude` binary resolves to an existing file (used by `--runner all`). */
export function isClaudeAvailable(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const exe = resolveClaudeExecutable(undefined, platform, env);
  return isFile(exe);
}

// ---------------------------------------------------------------------------
// stream-json parsing
// ---------------------------------------------------------------------------

export interface ClaudeEventsResult {
  output: string;
  sessionId?: string;
  tokens: TokenUsage;
  cost: number;
  trace: TraceEntry[];
  /** `result.subtype` of the last result event (`success`, `error_during_execution`, …). */
  resultSubtype?: string;
  isError: boolean;
  errorMessage?: string;
  numTurns?: number;
  durationMs?: number;
}

/** Tool names Claude Code uses for subagent delegation (`Task` historically, `Agent` since 2.1.x). */
const SUBAGENT_TOOLS = new Set(['Task', 'Agent']);
const FILE_READ_TOOLS = new Set(['Read']);
const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function tsOf(event: Record<string, unknown>): number {
  const raw = event['timestamp'];
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

/** Text of a `tool_result` content (string or array of text blocks). */
function contentText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((c) => (asRecord(c)?.['type'] === 'text' ? str(asRecord(c)?.['text']) : undefined))
      .filter((s): s is string => s !== undefined);
    return parts.length ? parts.join('\n') : undefined;
  }
  return undefined;
}

function toolInputString(name: string, input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  if (FILE_READ_TOOLS.has(name) || FILE_WRITE_TOOLS.has(name)) {
    return str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']) ?? safeJson(input);
  }
  if (name === 'Bash' || name === 'PowerShell') return str(input['command']) ?? safeJson(input);
  if (name === 'Skill') return str(input['skill']) ?? str(input['name']) ?? safeJson(input);
  return safeJson(input);
}

function safeJson(v: unknown): string | undefined {
  try {
    return JSON.stringify(v);
  } catch {
    return undefined;
  }
}

/**
 * Parse the `stream-json` lines of `claude -p --verbose` into agent-eval's shape.
 *
 * - `assistant` events: `tool_use` blocks → trace entries (`Task`/`Agent` = subagent,
 *   `Read` = file_read, `Write`/`Edit` = file_write, rest = tool_call); `text`
 *   blocks of top-level turns → output; one `model_call` per message id with
 *   `usage` (input = input_tokens + cache_creation_input_tokens, output = output_tokens;
 *   cache reads are excluded, like OpenCode's `tokens.input`).
 * - `user` events: `tool_result` → output/duration of the matching entry.
 * - `system/task_started|task_notification`: subagent type, summary and duration.
 * - `result` (last one wins — a background subagent completion yields a second
 *   turn with cumulative usage): tokens from `modelUsage` (includes subagent turns;
 *   `usage` alone covers only the main conversation), `total_cost_usd`, `is_error`.
 * Nested events carry `parent_tool_use_id`; the agent of that tool use becomes
 * the entry's `agent`, and subagent entries record the caller as `parentAgent`.
 */
export function parseClaudeStreamEvents(stdout: string, opts: { rootAgent?: string } = {}): ClaudeEventsResult {
  const rootAgent = opts.rootAgent ?? 'claude';
  const events: Array<Record<string, unknown>> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const raw = JSON.parse(s) as unknown;
      const rec = asRecord(raw);
      if (rec) events.push(rec);
    } catch {
      /* partial / non-JSON line */
    }
  }

  const toolUseAgent = new Map<string, string>();
  const pending = new Map<string, TraceEntry>();
  const seenMessages = new Set<string>();
  const trace: TraceEntry[] = [];
  const modelCalls: TraceEntry[] = [];
  const texts: string[] = [];
  let sessionId: string | undefined;
  let result: Record<string, unknown> | undefined;

  const agentOf = (ev: Record<string, unknown>): string => {
    const parent = str(ev['parent_tool_use_id']);
    if (!parent) return rootAgent;
    return toolUseAgent.get(parent) ?? str(ev['subagent_type']) ?? 'subagent';
  };

  for (const ev of events) {
    sessionId ??= str(ev['session_id']);
    const type = str(ev['type']);

    if (type === 'system') {
      const subtype = str(ev['subtype']);
      const toolUseId = str(ev['tool_use_id']);
      if (subtype === 'task_started' && toolUseId) {
        const sub = str(ev['subagent_type']);
        if (sub) {
          toolUseAgent.set(toolUseId, sub);
          const entry = pending.get(toolUseId);
          if (entry && entry.type === 'subagent' && SUBAGENT_TOOLS.has(entry.name)) {
            entry.name = sub;
            entry.agent = sub;
          }
        }
      } else if (subtype === 'task_notification' && toolUseId) {
        const entry = pending.get(toolUseId);
        if (entry) {
          const summary = str(ev['summary']);
          if (summary) entry.output = summary;
          const usage = asRecord(ev['usage']);
          const dur = num(usage?.['duration_ms']);
          if (dur > 0) entry.duration = dur;
        }
      }
      continue;
    }

    if (type === 'assistant') {
      const message = asRecord(ev['message']);
      const content = Array.isArray(message?.['content']) ? (message!['content'] as unknown[]) : [];
      const agent = agentOf(ev);
      const timestamp = tsOf(ev);
      const topLevel = !str(ev['parent_tool_use_id']);

      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (!block) continue;
        const btype = str(block['type']);
        if (btype === 'text') {
          const text = str(block['text']);
          if (text && topLevel) texts.push(text);
        } else if (btype === 'tool_use') {
          const id = str(block['id']);
          const name = str(block['name']) ?? 'tool';
          const input = asRecord(block['input']);
          let entry: TraceEntry;
          if (SUBAGENT_TOOLS.has(name)) {
            const sub = str(input?.['subagent_type']);
            if (id && sub) toolUseAgent.set(id, sub);
            entry = {
              timestamp,
              type: 'subagent',
              name: sub ?? name,
              agent: sub ?? name,
              parentAgent: agent,
              input: str(input?.['prompt']) ?? safeJson(input),
              duration: 0,
              sessionId,
            };
          } else {
            entry = {
              timestamp,
              type: FILE_READ_TOOLS.has(name) ? 'file_read' : FILE_WRITE_TOOLS.has(name) ? 'file_write' : 'tool_call',
              name,
              agent,
              input: toolInputString(name, input),
              duration: 0,
              sessionId,
            };
          }
          trace.push(entry);
          if (id) pending.set(id, entry);
        }
      }

      const msgId = str(message?.['id']);
      const usage = asRecord(message?.['usage']);
      if (usage && msgId && !seenMessages.has(msgId)) {
        seenMessages.add(msgId);
        const model = str(message?.['model']) ?? 'claude';
        const call: TraceEntry = {
          timestamp,
          type: 'model_call',
          name: model,
          model,
          agent,
          sessionId,
          duration: 0,
          tokens: {
            input: num(usage['input_tokens']) + num(usage['cache_creation_input_tokens']),
            output: num(usage['output_tokens']),
          },
        };
        trace.push(call);
        modelCalls.push(call);
      }
      continue;
    }

    if (type === 'user') {
      const message = asRecord(ev['message']);
      const content = Array.isArray(message?.['content']) ? (message!['content'] as unknown[]) : [];
      const timestamp = tsOf(ev);
      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (!block || block['type'] !== 'tool_result') continue;
        const id = str(block['tool_use_id']);
        const entry = id ? pending.get(id) : undefined;
        if (!entry) continue;
        const text = contentText(block['content']);
        // Background subagents answer "Async agent launched…" here; the real result arrives in task_notification.
        if (text !== undefined && !(entry.type === 'subagent' && /^Async agent launched/i.test(text))) {
          entry.output = text;
        }
        if (block['is_error'] === true && text) entry.output = text;
        if (timestamp > 0 && entry.timestamp > 0 && entry.duration === 0) {
          entry.duration = Math.max(0, timestamp - entry.timestamp);
        }
      }
      continue;
    }

    if (type === 'result') {
      result = ev;
    }
  }

  // Totals from the (last) result event. `result.modelUsage` covers subagent turns too, while
  // `result.usage` counts only the main conversation — prefer modelUsage, then usage, then our own sum.
  let tokens: TokenUsage;
  const modelUsage = asRecord(result?.['modelUsage']);
  const usage = asRecord(result?.['usage']);
  if (modelUsage && Object.keys(modelUsage).length > 0) {
    tokens = Object.values(modelUsage).reduce<TokenUsage>(
      (acc, raw) => {
        const u = asRecord(raw);
        return {
          input: acc.input + num(u?.['inputTokens']) + num(u?.['cacheCreationInputTokens']),
          output: acc.output + num(u?.['outputTokens']),
        };
      },
      { input: 0, output: 0 },
    );
  } else if (usage) {
    tokens = {
      input: num(usage['input_tokens']) + num(usage['cache_creation_input_tokens']),
      output: num(usage['output_tokens']),
    };
  } else {
    tokens = modelCalls.reduce(
      (acc, c) => ({ input: acc.input + (c.tokens?.input ?? 0), output: acc.output + (c.tokens?.output ?? 0) }),
      { input: 0, output: 0 },
    );
  }
  const cost = num(result?.['total_cost_usd']);

  // Spread per-model cost over that model's calls proportionally to tokens (sums match total_cost_usd).
  if (modelUsage) {
    for (const [model, rawUsage] of Object.entries(modelUsage)) {
      const u = asRecord(rawUsage);
      const modelCost = num(u?.['costUSD']);
      const calls = modelCalls.filter((c) => c.model === model);
      if (!calls.length) continue;
      const weights = calls.map((c) => (c.tokens?.input ?? 0) + (c.tokens?.output ?? 0));
      const total = weights.reduce((a, b) => a + b, 0);
      calls.forEach((c, i) => {
        c.cost = total > 0 ? (modelCost * weights[i]!) / total : modelCost / calls.length;
      });
    }
  }

  const subtype = str(result?.['subtype']);
  const isError = result?.['is_error'] === true || (subtype !== undefined && subtype !== 'success');
  const errors = Array.isArray(result?.['errors']) ? (result!['errors'] as unknown[]).filter((e): e is string => typeof e === 'string') : [];
  const resultText = str(result?.['result']);
  const output = texts.join('\n').trim() || resultText || '';

  return {
    output,
    sessionId: str(result?.['session_id']) ?? sessionId,
    tokens,
    cost,
    trace,
    resultSubtype: subtype,
    isError,
    errorMessage: isError ? (errors.join('; ') || resultText || `claude result subtype: ${subtype ?? 'unknown'}`) : undefined,
    numTurns: result ? num(result['num_turns']) : undefined,
    durationMs: result ? num(result['duration_ms']) : undefined,
  };
}

// ---------------------------------------------------------------------------
// Agent definitions (`--agents`) from `.opencode/agents`
// ---------------------------------------------------------------------------

/** One entry of the `--agents` JSON. */
export interface ClaudeAgentDef {
  description: string;
  prompt: string;
  model?: string;
}

/**
 * Map an agent-eval / OpenCode model id to what `claude --model` accepts:
 * `anthropic/claude-x` → `claude-x`; aliases (`sonnet`, `haiku`, `fable`) and
 * bare ids pass through; models of another provider (`opencode/gpt-5.5`) are
 * dropped so the run uses the Claude Code default instead of failing.
 */
export function mapClaudeModel(model?: string): string | undefined {
  const m = model?.trim();
  if (!m) return undefined;
  const slash = m.indexOf('/');
  if (slash === -1) return m;
  const provider = m.slice(0, slash).toLowerCase();
  const id = m.slice(slash + 1);
  if (provider === 'anthropic' || provider === 'claude' || provider === 'claude-code') return id || undefined;
  return undefined;
}

function walkMarkdown(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const p = join(dir, name);
    let isDir = false;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      continue;
    }
    if (isDir) walkMarkdown(p, out);
    else if (/\.md$/i.test(name)) out.push(p);
  }
  return out;
}

/**
 * Read `.opencode/agents/**.md` and build the `--agents` map keyed by file
 * basename (the short name prompts use in `@mentions` / `subagent_type`).
 * Frontmatter `description` becomes the agent description, the body the prompt;
 * `model` is passed only when it maps to a Claude model.
 */
export function loadOpenCodeAgents(cwd: string): Record<string, ClaudeAgentDef> {
  const dir = join(cwd, '.opencode', 'agents');
  const agents: Record<string, ClaudeAgentDef> = {};
  for (const file of walkMarkdown(dir).sort()) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    const parsed = parseMarkdown(raw);
    const name = basename(file).replace(/\.md$/i, '');
    const description = str(parsed.data['description']) ?? `OpenCode agent ${name}`;
    const prompt = parsed.content.trim() || description;
    const def: ClaudeAgentDef = { description, prompt };
    const model = mapClaudeModel(str(parsed.data['model']));
    if (model) def.model = model;
    agents[name] = def;
  }
  return agents;
}

/** `.claude/agents/<name>.md` present → Claude loads the agent natively. */
export function hasClaudeAgent(cwd: string | undefined, agent: string | undefined): boolean {
  if (!cwd || !agent) return false;
  return existsSync(join(cwd, '.claude', 'agents', `${agent}.md`));
}

// ---------------------------------------------------------------------------
// Prompt + argv
// ---------------------------------------------------------------------------

/**
 * Wrap the user prompt for skill / command / parent-delegate modes. Agent
 * definitions are NOT inlined here when they can be passed as `--agents`
 * (see `planClaudeInvocation`); the fallback inlines like the other runners.
 */
export function prepareClaudePrompt(prompt: string, config: RunConfig, agentViaFlag: boolean): string {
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
      `You MUST delegate via the Task tool to the "${config.agent}" subagent (subagent_type: "${config.agent}").`,
      `Pass the user request below as the task prompt, then report only the subagent result.`,
      '',
      'User request:',
      prompt,
    ].join('\n');
  }

  if (!agentViaFlag && config.agent && config.cwd && config.mode !== 'command') {
    const agentDefPath = join(config.cwd, '.opencode', 'agents', `${config.agent}.md`);
    if (existsSync(agentDefPath)) {
      const agentDef = readFileSync(agentDefPath, 'utf-8');
      return `You are the agent "${config.agent}". Follow these instructions:\n\n${agentDef}\n\n---\n\nUser input:\n${prompt}`;
    }
  }

  return prompt;
}

export interface ClaudeInvocationPlan {
  /** `--agents` JSON (undefined when the project has no `.opencode/agents` or ships `.claude/agents`). */
  agents?: Record<string, ClaudeAgentDef>;
  /** `--agent <name>` for the primary. */
  agentFlag?: string;
  /** Final prompt text. */
  prompt: string;
}

/** Decide how the agent reaches Claude: native `.claude/agents`, `--agents` from `.opencode`, or inlined. */
export function planClaudeInvocation(prompt: string, config: RunConfig): ClaudeInvocationPlan {
  const primary = config.mode === 'subagent' && config.parentAgent ? config.parentAgent : config.agent;
  if (hasClaudeAgent(config.cwd, primary)) {
    return { agentFlag: primary, prompt: prepareClaudePrompt(prompt, config, true) };
  }
  const agents = config.cwd ? loadOpenCodeAgents(config.cwd) : {};
  const hasAgents = Object.keys(agents).length > 0;
  const agentFlag = primary && hasAgents && agents[primary] ? primary : undefined;
  return {
    agents: hasAgents ? agents : undefined,
    agentFlag,
    prompt: prepareClaudePrompt(prompt, config, agentFlag !== undefined),
  };
}

export const DEFAULT_PERMISSION_MODE = 'bypassPermissions';

/** `--permission-mode`: spec/runner config, then `AGENT_EVAL_CLAUDE_PERMISSION_MODE`, then bypassPermissions (evals are unattended). */
export function resolvePermissionMode(config: RunConfig, env: NodeJS.ProcessEnv = process.env): string {
  return config.permissionMode?.trim() || env['AGENT_EVAL_CLAUDE_PERMISSION_MODE']?.trim() || DEFAULT_PERMISSION_MODE;
}

/** Build `claude` argv (excluding the executable). The prompt is the last positional argument. */
export function buildClaudeCliArgs(
  prompt: string,
  config: RunConfig,
  plan: ClaudeInvocationPlan = planClaudeInvocation(prompt, config),
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--permission-mode',
    resolvePermissionMode(config, env),
  ];
  if (config.allowedTools?.length) args.push('--allowedTools', config.allowedTools.join(','));
  const model = mapClaudeModel(config.model);
  if (model) args.push('--model', model);
  if (plan.agents) args.push('--agents', JSON.stringify(plan.agents));
  if (plan.agentFlag) args.push('--agent', plan.agentFlag);
  args.push(plan.prompt);
  return args;
}

export function formatClaudeFailure(code: number | null, stderr: string, stdout: string): string {
  const raw = stripAnsi((stderr || stdout).trim()).slice(0, 1500);
  return `claude exited ${String(code)}: ${raw || '(no output)'}`;
}

// ---------------------------------------------------------------------------
// Process (spawned in cwd — `claude` has no cwd flag)
// ---------------------------------------------------------------------------

/**
 * Like `runTimedProcess`, plus `cwd`. stdin is closed so `claude -p` never waits
 * for input; `.cmd` shims go through `cmd /d /s /c` with one quoted command line.
 */
export function runClaudeProcess(
  exe: string,
  args: string[],
  cwd: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TimedSpawnResult> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error('Run cancelled'));
      return;
    }
    const stdio = ['ignore', 'pipe', 'pipe'] as const;
    const child =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)
        ? spawn(process.env['ComSpec'] || 'cmd.exe', ['/d', '/s', '/c', quoteWindowsCmdForTest(exe, args)], {
            cwd,
            stdio: [...stdio],
            windowsHide: true,
            windowsVerbatimArguments: true,
          })
        : spawn(exe, args, { cwd, stdio: [...stdio], windowsHide: true, detached: process.platform !== 'win32' });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (err?: Error, result?: TimedSpawnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolvePromise(result!);
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(new TimedProcessError(`timed out after ${timeoutMs}ms`, stdout, stderr));
    }, timeoutMs);
    const onAbort = () => {
      killProcessTree(child);
      finish(new TimedProcessError('Run cancelled', stdout, stderr));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => finish(undefined, { stdout, stderr, code }));
  });
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface ClaudeCliOptions {
  /** Executable name/path (defaults to a PATH lookup of `claude`; injectable for tests). */
  executable?: string;
  /** Session log recorder for capturing execution context. */
  recorder?: SessionLogRecorder;
}

/**
 * Runner that executes a prompt via Claude Code in print mode inside the
 * (isolated) workspace. Auth is whatever `claude` is logged in with (OAuth or
 * `ANTHROPIC_API_KEY`); the runner adds no keys of its own.
 */
export class ClaudeCliRunner implements AgentRunner {
  private recorder?: SessionLogRecorder;

  constructor(private opts: ClaudeCliOptions = {}) {
    this.recorder = opts.recorder;
  }

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const overallStartTime = Date.now();
    const startTime = process.hrtime.bigint();
    const exe = resolveClaudeExecutable(this.opts.executable);
    const plan = planClaudeInvocation(prompt, config);
    const args = buildClaudeCliArgs(prompt, config, plan);
    const timeoutMs = (config.timeout ?? 300) * 1000;
    const rootAgent = plan.agentFlag ?? config.parentAgent ?? config.agent ?? 'claude';
    let stdout = '';
    let stderr = '';
    let sessionId: string | undefined;
    let lastExitCode: number | null = null;
    let errorMessage: string | undefined;

    try {
      const result = await runClaudeProcess(exe, args, config.cwd, timeoutMs, config.signal);
      stdout = result.stdout;
      stderr = result.stderr;
      lastExitCode = result.code;
      const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;

      const parsed = parseClaudeStreamEvents(result.stdout, { rootAgent });
      sessionId = parsed.sessionId;

      if (result.code !== 0) {
        throw new Error(
          parsed.errorMessage
            ? `claude exited ${String(result.code)}: ${parsed.errorMessage}`
            : formatClaudeFailure(result.code, result.stderr, result.stdout),
        );
      }
      if (parsed.isError) {
        throw new Error(`claude reported an error: ${parsed.errorMessage ?? parsed.resultSubtype ?? 'unknown'}`);
      }

      const trace = ensureFallbackModelCall(parsed.trace, {
        name: mapClaudeModel(config.model) ?? 'claude',
        duration: elapsed,
        tokens: parsed.tokens,
        cost: parsed.cost,
        agent: rootAgent,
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
        runner: 'claude',
        sessionId,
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
