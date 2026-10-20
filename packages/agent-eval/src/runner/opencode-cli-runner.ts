import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import type { AgentRunner } from './interface.js';
import type { RunConfig, RunOutput, TraceEntry, TokenUsage } from '../types.js';
import { parseOpenCodeTrace } from './trace-parse.js';
import { opencodeMajor, resolveOpenCodeExecutable } from './opencode-bin.js';
import { stripAnsi } from '../reporter/ansi.js';
import {
  buildCheckpointContinuation,
  isOrchestratorIncomplete,
} from './orchestrator-continue.js';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';
import { extractTaskSubagentNames } from '../instrument/invocation-tracker.js';
import { ensureFallbackModelCall } from '../instrument/model-usage.js';
import { runTimedProcess, TimedProcessError } from './process.js';
import { wrapCommandPrompt } from '../eval/command-prompt.js';
import {
  asRecord,
  extractAgent,
  extractMetadataModel,
  extractModel,
  extractSessionId,
  extractToolMetadata,
  metadataSessionId,
} from './event-fields.js';

export interface OpenCodeCliOptions {
  /** OpenCode server to attach to (reuses a running `opencode serve`). */
  server?: string;
  /** Executable name/path (defaults to `opencode`; injectable for tests). */
  executable?: string;
  /** Session log recorder for capturing execution context. */
  recorder?: SessionLogRecorder;
}

export interface RunEventsResult {
  output: string;
  /** Parent OpenCode session id (first seen; used for `--session` continue). */
  sessionId?: string;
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
 *
 * All text parts are kept (orchestrators emit incremental STATE blocks). When
 * `continueOnCheckpoint` is set, the runner may `--session` continue until the
 * orchestrator reaches a terminal stop — assertions then see the full transcript.
 *
 * Each `step_finish` becomes a `model_call` with tokens/cost and, when the
 * stream stamps them, `providerID`/`modelID`/`agent`. Nested `task` tools map
 * child `sessionID`s onto the delegated subagent so later child steps (when
 * OpenCode includes them) are not lumped into the orchestrator.
 */
export function parseRunEvents(stdout: string): RunEventsResult {
  const parsed: Array<{
    event: Record<string, unknown>;
    part?: Record<string, unknown>;
    sid?: string;
  }> = [];

  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let event: Record<string, unknown>;
    try {
      const raw = JSON.parse(s) as unknown;
      if (!raw || typeof raw !== 'object') continue;
      event = raw as Record<string, unknown>;
    } catch {
      continue;
    }
    const part = asRecord(event['part']);
    parsed.push({ event, part, sid: extractSessionId(event, part) });
  }

  const sessionAgent = new Map<string, string>();
  const sessionModel = new Map<string, string>();
  let primarySession: string | undefined;
  let lastAgent: string | undefined;
  let lastModel: string | undefined;

  const remember = (sid: string | undefined, agent?: string, model?: string) => {
    if (agent) {
      lastAgent = agent;
      if (sid) sessionAgent.set(sid, agent);
    }
    if (model) {
      lastModel = model;
      if (sid) sessionModel.set(sid, model);
    }
  };

  for (const row of parsed) {
    if (row.sid && !primarySession) primarySession = row.sid;
    remember(row.sid, extractAgent(row.event, row.part), extractModel(row.event, row.part));

    const part = row.part;
    if (!part) continue;
    if (part['type'] === 'tool' && /^(task|subagent)$/i.test(asStringish(part['tool']) ?? '')) {
      const state = asRecord(part['state']);
      const input = state?.['input'];
      const inputStr = typeof input === 'string' ? input : input != null ? safeJson(input) : undefined;
      const childAgent = inputStr ? extractTaskSubagentNames(inputStr)[0] : undefined;
      const meta = extractToolMetadata(part);
      const childSid = metadataSessionId(meta);
      const childModel = extractMetadataModel(meta);
      if (childSid) remember(childSid, childAgent, childModel);
    }
    if (part['type'] === 'subtask') {
      const childAgent = extractAgent(row.event, part);
      remember(row.sid, childAgent, extractModel(row.event, part));
    }
  }

  const texts: string[] = [];
  const trace: TraceEntry[] = [];
  let input = 0;
  let output = 0;
  let cost = 0;

  for (const row of parsed) {
    const part = row.part;
    if (part && part['type'] === 'text' && typeof part['text'] === 'string') {
      texts.push(part['text'] as string);
    }

    if (part && (part['type'] === 'tool' || part['type'] === 'subtask')) {
      for (const entry of parseOpenCodeTrace([part])) {
        const meta = extractToolMetadata(part);
        const childSid = metadataSessionId(meta) ?? entry.sessionId ?? row.sid;
        const agent =
          entry.agent ??
          extractAgent(row.event, part) ??
          (childSid ? sessionAgent.get(childSid) : undefined) ??
          (row.sid ? sessionAgent.get(row.sid) : undefined) ??
          lastAgent;
        const model =
          entry.model ??
          extractMetadataModel(meta) ??
          extractModel(row.event, part) ??
          (childSid ? sessionModel.get(childSid) : undefined) ??
          (row.sid ? sessionModel.get(row.sid) : undefined) ??
          lastModel;
        trace.push({
          ...entry,
          agent,
          model,
          sessionId: childSid ?? row.sid,
        });
      }
    }

    const isFinish =
      row.event['type'] === 'step_finish' || part?.['type'] === 'step-finish';
    if (isFinish && part) {
      const tk = asRecord(part['tokens']);
      const stepIn = tk ? Number(tk['input']) || 0 : 0;
      const stepOut = tk ? Number(tk['output']) || 0 : 0;
      const stepCost = Number(part['cost']) || 0;
      input += stepIn;
      output += stepOut;
      cost += stepCost;
      const model =
        extractModel(row.event, part) ??
        (row.sid ? sessionModel.get(row.sid) : undefined) ??
        lastModel ??
        'opencode';
      const agent =
        extractAgent(row.event, part) ??
        (row.sid ? sessionAgent.get(row.sid) : undefined) ??
        lastAgent;
      trace.push({
        timestamp: Number(row.event['timestamp']) || 0,
        type: 'model_call',
        name: model,
        model,
        agent,
        sessionId: row.sid,
        duration: 0,
        tokens: { input: stepIn, output: stepOut },
        cost: stepCost,
      });
    }
  }

  return {
    output: texts.join('\n').trim(),
    sessionId: primarySession,
    tokens: { input, output },
    cost,
    trace,
  };
}

function asStringish(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function safeJson(v: unknown): string | undefined {
  try {
    return JSON.stringify(v);
  } catch {
    return undefined;
  }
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

  if (config.mode === 'command' && config.commandPath && existsSync(config.commandPath)) {
    const commandMd = readFileSync(config.commandPath, 'utf-8');
    const name = config.commandPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? 'command';
    return wrapCommandPrompt(commandMd, name, prompt);
  }

  // Real wiring: run the primary parent and require a task-tool delegation.
  if (config.mode === 'subagent' && config.parentAgent && config.agent) {
    return [
      `You are the "${config.parentAgent}" orchestrator.`,
      `Do not implement the work yourself and do not answer as the subagent.`,
      `You MUST delegate via the task tool to @${config.agent} (hidden subagent).`,
      `Pass the user request below as the task prompt, then report only the subagent result.`,
      '',
      'User request:',
      prompt,
    ].join('\n');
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
 * In `mode: skill` the runner puts SKILL.md into the prompt (see `prepareOpenCodePrompt`), so the model never reads the file and the
 * invocation tracker (which counts a skill as loaded when SKILL.md is read) could not see it: `expect_skills` was unsatisfiable. The
 * inlined skill is recorded as the file read it replaces.
 */
export function withInlinedSkill(trace: TraceEntry[], config: RunConfig): TraceEntry[] {
  if (config.mode !== 'skill' || !config.skillPath || !existsSync(config.skillPath)) return trace;
  const entry: TraceEntry = { timestamp: trace[0]?.timestamp ?? Date.now(), type: 'file_read', name: 'inlined skill', input: config.skillPath, output: '(inlined into the prompt by the runner)', duration: 0 };
  return [entry, ...trace];
}

/**
 * OpenCode 2 on Windows mangles a prompt given as an argument (it arrives wrapped in quotes, every `"` turned into `\"`), so with
 * `major >= 2` the prompt travels on stdin and is not part of the argv.
 */
export function openCodePromptOnStdin(major: number): boolean {
  return major >= 2;
}

/**
 * Build `opencode run` argv (excluding the executable). `--agent` is omitted
 * for skill and subagent modes: skills are inlined, and subagents cannot be
 * selected as the primary `--agent`. Pass `sessionId` to continue an existing
 * orchestrator session past a human checkpoint (`opencode run --session`). With `major >= 2` (OpenCode 2) there is no `--dir`
 * (the caller starts the process in `config.cwd`) and the running server is attached with `--server`.
 */
export function buildOpenCodeCliArgs(
  prompt: string,
  config: RunConfig,
  server?: string,
  sessionId?: string,
  major = 1,
): string[] {
  const args = ['run', '--format', 'json', '--auto'];
  // When continuing an existing session, the session already has a cwd. Passing
  // `--dir` again can break continuation when the server canonicalizes the path
  // differently than the client provides (leading to "Session not found").
  if (major < 2 && !sessionId && config.cwd) args.push('--dir', config.cwd);
  if (server) args.push(major >= 2 ? '--server' : '--attach', server);
  if (config.model) args.push('--model', config.model);
  if (sessionId) {
    args.push('--session', sessionId.trim());
  } else if (config.mode === 'subagent' && config.parentAgent) {
    args.push('--agent', config.parentAgent);
  } else if (config.mode === 'command') {
    if (config.agent) args.push('--agent', config.agent);
  } else if (config.agent && config.mode !== 'skill' && config.mode !== 'subagent') {
    args.push('--agent', config.agent);
  }
  for (const file of config.attachments ?? []) args.push('--file', file); // `opencode run --file <path>`
  if (!openCodePromptOnStdin(major)) args.push(prepareOpenCodePrompt(prompt, config));
  return args;
}

/** Prefer stderr, then stdout; strip color; surface OpenCode JSON error messages. */
export function formatOpenCodeFailure(code: number | null, stderr: string, stdout: string): string {
  const raw = stripAnsi((stderr || stdout).trim());
  const jsonMsg = extractJsonErrorMessage(raw) ?? extractJsonErrorMessage(stripAnsi(stdout));
  const detail = jsonMsg ?? raw.slice(0, 1500);
  return `opencode run exited ${String(code)}: ${detail}`;
}

/**
 * The message of the first fatal `{"type":"error"}` event. v1 sends `error: { name, data: { message } }`, v2 `error: { type, message }`.
 * v2 also emits `aborted` ("Step interrupted") in the middle of runs that go on to finish — that one is not an error.
 */
function extractJsonErrorMessage(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(s) as {
        type?: string;
        error?: { name?: string; type?: string; message?: string; data?: { message?: string; ref?: string } };
      };
      if (parsed.type !== 'error') continue;
      const e = parsed.error;
      if (e?.type === 'aborted') continue;
      const message = e?.data?.message ?? e?.message;
      if (!message) continue;
      const ref = e?.data?.ref ? ` (${e.data.ref})` : '';
      return `${e?.name ?? e?.type ?? 'Error'}: ${message}${ref}`;
    } catch {
      /* not json */
    }
  }
  return undefined;
}

/** OpenCode 2 can exit 1 after an interrupted step although the run finished: the stream ends with a `stop` finish and has text. */
export function finishedDespiteExit(stdout: string): boolean {
  let lastReason: string | undefined;
  let text = false;
  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const ev = JSON.parse(s) as { type?: string; part?: { type?: string; reason?: string; text?: string } };
      if (ev.part?.type === 'text' && ev.part.text) text = true;
      if (ev.type === 'step_finish' || ev.part?.type === 'step-finish') lastReason = ev.part?.reason;
    } catch {
      /* not json */
    }
  }
  return text && lastReason === 'stop';
}

function normalizeServerUrl(server: string): URL | undefined {
  const raw = server.trim();
  if (!raw) return undefined;
  try {
    return new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    return undefined;
  }
}

async function assertAttachServerReachable(server: string, timeoutMs = 1500): Promise<void> {
  const url = normalizeServerUrl(server);
  if (!url) return;
  const host = url.hostname;
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!Number.isFinite(port) || port <= 0) return;

  await new Promise<void>((resolvePromise, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('timeout'));
    }, timeoutMs);
    socket.on('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolvePromise();
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  }).catch(() => {
    throw new Error(
      `OpenCode server is not reachable at ${server}. Start it with \`opencode serve\` (default port 4096) or update runner.server.`,
    );
  });
}

/**
 * Runner that executes an agent IN a specific directory via
 * `opencode run --dir <cwd> --format json --auto` (optionally `--attach`ing to a
 * running server). Because it honors `runConfig.cwd`, it works with per-run
 * isolated workspaces — unlike the fixed-cwd server runner.
 *
 * For orchestrators (`continueOnCheckpoint`), when the first turn stops at a
 * human gate / mid-STATE (e.g. test-wizard `C gaps: 2 | scenario: not created`),
 * the runner continues the same OpenCode `--session` with unattended replies
 * until a terminal stop or `maxContinues` / timeout budget is exhausted.
 */
export class OpenCodeCliRunner implements AgentRunner {
  readonly attaches = true;
  private recorder?: SessionLogRecorder;

  constructor(private opts: OpenCodeCliOptions = {}) {
    this.recorder = opts.recorder;
  }

  async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
    const overallStartTime = Date.now();
    const startTime = process.hrtime.bigint();
    const exe = resolveOpenCodeExecutable(this.opts.executable);
    const timeoutMs = (config.timeout ?? 300) * 1000;
    const maxContinues = Math.max(0, config.maxContinues ?? 5);
    const wantContinue = Boolean(config.continueOnCheckpoint);

    let combinedStdout = '';
    let allStderr = '';
    let sessionId: string | undefined;
    let continues = 0;
    let nextPrompt = prompt;
    let lastExitCode: number | null = null;
    let errorMessage: string | undefined;
    const major = await opencodeMajor(exe);
    const args = buildOpenCodeCliArgs(nextPrompt, config, this.opts.server, sessionId, major);

    if (this.opts.server) {
      await assertAttachServerReachable(this.opts.server);
    }

    try {
      while (true) {
        const elapsedMs = Number(process.hrtime.bigint() - startTime) / 1e6;
        const remaining = Math.max(1_000, timeoutMs - elapsedMs);
        const currentArgs = buildOpenCodeCliArgs(nextPrompt, config, this.opts.server, sessionId, major);
        const result = await runTimedProcess(
          exe,
          currentArgs,
          remaining,
          config.signal,
          major >= 2 ? config.cwd : undefined,
          openCodePromptOnStdin(major) ? prepareOpenCodePrompt(nextPrompt, config) : undefined,
        );

        allStderr += result.stderr;
        lastExitCode = result.code;

        const jsonErr =
          extractJsonErrorMessage(stripAnsi(result.stdout)) ??
          extractJsonErrorMessage(stripAnsi(result.stderr));

        if (jsonErr) {
          combinedStdout = combinedStdout || result.stdout;
          throw new Error(`opencode run reported an error: ${jsonErr}`);
        }

        if (result.code !== 0 && !(major >= 2 && finishedDespiteExit(result.stdout))) {
          combinedStdout = combinedStdout || result.stdout;
          throw new Error(formatOpenCodeFailure(result.code, result.stderr, result.stdout));
        }

        combinedStdout = combinedStdout
          ? `${combinedStdout}\n${result.stdout}`
          : result.stdout;

        const latest = parseRunEvents(result.stdout);
        if (latest.sessionId) sessionId = latest.sessionId;

        const soFar = parseRunEvents(combinedStdout);
        const incomplete = isOrchestratorIncomplete(soFar.output);
        const canContinue =
          wantContinue &&
          incomplete &&
          Boolean(sessionId) &&
          continues < maxContinues &&
          Number(process.hrtime.bigint() - startTime) / 1e6 < timeoutMs - 5_000;

        if (!canContinue) {
          const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;
          const trace = ensureFallbackModelCall(soFar.trace, {
            name: config.model ?? 'opencode',
            duration: elapsed,
            tokens: soFar.tokens,
            cost: soFar.cost,
            agent: config.agent ?? config.parentAgent,
          });

          return {
            output: soFar.output,
            tokens: soFar.tokens,
            cost: soFar.cost,
            duration: elapsed,
            trace: withInlinedSkill(trace, config),
          };
        }

        continues += 1;
        nextPrompt = buildCheckpointContinuation(soFar.output);
      }
    } catch (error) {
      if (error instanceof TimedProcessError) {
        combinedStdout = combinedStdout || error.stdout;
        allStderr = allStderr || error.stderr;
      }
      errorMessage = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.recorder?.record({
        testCaseId: config.testCaseId ?? 'unknown',
        runner: 'opencode',
        sessionId,
        command: exe,
        args,
        cwd: config.cwd,
        stdout: combinedStdout,
        stderr: allStderr,
        events: errorMessage ? undefined : combinedStdout,
        exitCode: lastExitCode ?? undefined,
        startedAt: new Date(overallStartTime).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - overallStartTime,
        metadata: errorMessage ? { error: errorMessage } : undefined,
      });
    }
  }
}
