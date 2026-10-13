import os from "node:os";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { findExecutable } from "../credentials.js";
import type { Harness } from "../settings.js";
import type { Usage } from "../usage.js";
import { LlmError, extractJson, jsonInstruction, systemText, type CompleteRequest, type CompleteResult, type LlmClient } from "./types.js";

export interface HarnessExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type HarnessExec = (file: string, args: string[], stdin: string, options: { cwd: string; timeoutMs: number; signal?: AbortSignal; env: NodeJS.ProcessEnv }) => Promise<HarnessExecResult>;

export interface HarnessClientOptions {
  provider?: string;
  harness: Harness;
  /** `provider/model` for opencode, alias or id for claude (`sonnet`, `claude-sonnet-5-5`). Empty = the harness default. */
  model: string;
  /** Executable override (`AGENT_EVAL_OPENCODE_BIN` style). */
  executable?: string;
  /** Working directory for the harness process. Default: an empty scratch dir so project agents/skills don't load. */
  cwd?: string;
  timeoutMs?: number;
  /** Injected process runner (tests feed recorded output). */
  exec?: HarnessExec;
  env?: NodeJS.ProcessEnv;
}

const NO_TOOLS_PREAMBLE = "You are used as a plain completion endpoint. Do not use any tools, skills, or files; do not ask questions. Answer the request below directly and completely in your reply.";

/**
 * Runs the host tool as a completion endpoint — no API key, the harness's own login/tokens:
 *  - opencode:    `opencode run --format json [--model provider/model] --dir <scratch>` with the prompt on stdin;
 *                 text = the last assistant message, usage = Σ `step_finish` tokens/cost (cost as reported by OpenCode).
 *  - claude-code: `claude -p --output-format json [--model m]` with the prompt on stdin; usage/cost from the result object.
 * Structured output is best effort: the schema goes into the prompt and the reply is parsed with `extractJson`.
 */
export class HarnessClient implements LlmClient {
  readonly type = "harness";
  readonly provider: string;
  readonly model: string;
  private readonly exec: HarnessExec;

  constructor(private readonly opts: HarnessClientOptions) {
    this.provider = opts.provider ?? opts.harness;
    this.model = opts.model;
    this.exec = opts.exec ?? defaultHarnessExec;
    if (opts.harness === "copilot") throw new LlmError("harness", "copilot is only available as an agent-eval runner, not as a completion provider");
  }

  private executable(): string {
    const bin = this.opts.harness === "opencode" ? "opencode" : "claude";
    const env = this.opts.env ?? process.env;
    const fromEnv = this.opts.harness === "opencode" ? env.AGENT_EVAL_OPENCODE_BIN : env.AGENT_EVAL_CLAUDE_BIN;
    const found = this.opts.executable ?? fromEnv ?? findExecutable(bin, env);
    if (!found) throw new LlmError("no-credentials", `${bin} binary not found on PATH — install ${this.opts.harness === "opencode" ? "OpenCode (`npm i -g opencode-ai`)" : "Claude Code"} or pick another provider`);
    return found;
  }

  private buildPrompt(req: CompleteRequest): string {
    const parts: string[] = [NO_TOOLS_PREAMBLE];
    const sys = systemText(req.system);
    if (sys) parts.push(`<system>\n${sys}\n</system>`);
    const convo = req.messages.map((m) => (req.messages.length === 1 ? m.content : `${m.role === "user" ? "User" : "Assistant"}:\n${m.content}`)).join("\n\n");
    parts.push(convo);
    if (req.json) parts.push(jsonInstruction(req.json).trim());
    return parts.join("\n\n");
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const file = this.executable();
    const prompt = this.buildPrompt(req);
    const cwd = this.opts.cwd ?? scratchCwd();
    const timeoutMs = this.opts.timeoutMs ?? 180_000;
    const env = { ...(this.opts.env ?? process.env) };
    if (this.opts.harness === "opencode") env.PWD = cwd; // OpenCode 2 reads its directory from $PWD, not the process cwd
    // The process already runs in `cwd`, so no `--dir` (OpenCode v2 dropped it). v2 also dropped `--variant`: it takes `provider/model#variant`.
    const v2 = this.opts.harness === "opencode" && openCodeMajor(file, env, Boolean(this.opts.exec)) >= 2;
    const ocModel = this.model ? (v2 && req.effort ? `${this.model}#${req.effort}` : this.model) : "";
    const args = this.opts.harness === "opencode" ? ["run", "--format", "json", ...(ocModel ? ["--model", ocModel] : []), ...(!v2 && req.effort ? ["--variant", req.effort] : [])] : ["-p", "--output-format", "json", ...(this.model ? ["--model", this.model] : [])];
    if (this.opts.harness === "claude-code") {
      // Running `claude -p` from inside a Claude Code session is refused unless these are unset.
      delete env.CLAUDECODE;
      delete env.CLAUDE_CODE_ENTRYPOINT;
    }
    const started = Date.now();
    const res = await this.exec(file, args, prompt, { cwd, timeoutMs, env, ...(req.signal ? { signal: req.signal } : {}) });
    const durationMs = Date.now() - started;
    if (res.timedOut) throw new LlmError("timeout", `${this.provider}: ${path.basename(file)} did not finish within ${timeoutMs}ms (hung on a permission prompt or a tool?)`);
    const parsed = this.opts.harness === "opencode" ? parseOpenCodeRun(res.stdout) : parseClaudeResult(res.stdout);
    if (res.code !== 0 && !parsed.text) {
      const parsedError = parsed.error && !parsed.error.startsWith("unparseable output") ? parsed.error : undefined;
      const detail = (parsedError ?? (res.stderr.trim() || parsed.error || res.stdout.trim() || "no output")).slice(0, 600);
      throw new LlmError(classify(detail), `${this.provider}: ${path.basename(file)} exited ${String(res.code)} — ${detail}`);
    }
    if (parsed.error && !parsed.text) throw new LlmError(classify(parsed.error), `${this.provider}: ${parsed.error}`);
    const result: CompleteResult = { text: parsed.text, usage: parsed.usage, provider: this.provider, model: parsed.model ?? this.model, stopReason: parsed.text ? "end_turn" : "error", durationMs };
    if (parsed.error) result.stopDetail = parsed.error;
    if (req.json && parsed.text) result.json = extractJson(parsed.text);
    return result;
  }
}

const majors = new Map<string, number>();
/** Major version of the OpenCode binary (cached). `AGENT_EVAL_OPENCODE_MAJOR` overrides; an injected exec (tests) or an unreadable version means 1. */
function openCodeMajor(file: string, env: NodeJS.ProcessEnv, injected: boolean): number {
  const forced = Number(env.AGENT_EVAL_OPENCODE_MAJOR);
  if (Number.isInteger(forced) && forced > 0) return forced;
  if (injected) return 1;
  const known = majors.get(file);
  if (known !== undefined) return known;
  let major = 1;
  try {
    const out = execFileSync(file, ["--version"], { encoding: "utf8", timeout: 15_000, windowsHide: true, env, stdio: ["ignore", "pipe", "ignore"] });
    major = Number(/(\d+)\.\d+/.exec(out)?.[1]) || 1;
  } catch {
    // an old or odd binary: assume the v1 command line
  }
  majors.set(file, major);
  return major;
}

function classify(detail: string): LlmError["kind"] {
  if (/not logged in|no credentials|unauthori[sz]ed|401|invalid api key|auth/i.test(detail)) return "auth";
  if (/model.*not found|unknown model|ModelNotFound|404/i.test(detail)) return "model-not-found";
  if (/rate limit|429|quota/i.test(detail)) return "rate-limit";
  return "harness";
}

let scratch: string | undefined;
function scratchCwd(): string {
  if (!scratch) {
    scratch = path.join(os.tmpdir(), "llm-providers-harness");
    mkdirSync(scratch, { recursive: true });
  }
  return scratch;
}

export interface ParsedHarnessOutput {
  text: string;
  usage: Usage;
  model?: string;
  error?: string;
}

/** `opencode run --format json`: JSONL events `{type, part}`; text of the LAST assistant message, Σ step_finish tokens/cost. */
export function parseOpenCodeRun(stdout: string): ParsedHarnessOutput {
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const textsByMessage = new Map<string, string[]>();
  let lastMessage: string | undefined;
  let error: string | undefined;
  let model: string | undefined;
  let sawFinish = false;
  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(s) as Record<string, unknown>;
    } catch {
      continue;
    }
    const part = (ev.part && typeof ev.part === "object" ? ev.part : undefined) as Record<string, unknown> | undefined;
    if (ev.type === "error" || part?.type === "error") {
      const e = (ev.error ?? part?.error) as { name?: string; data?: { message?: string } } | undefined;
      error = `${e?.name ?? "Error"}: ${e?.data?.message ?? JSON.stringify(e ?? ev).slice(0, 300)}`;
      continue;
    }
    if (part?.type === "text" && typeof part.text === "string") {
      const mid = String(part.messageID ?? "");
      lastMessage = mid;
      const arr = textsByMessage.get(mid) ?? [];
      arr.push(part.text);
      textsByMessage.set(mid, arr);
    }
    if (ev.type === "step_finish" || part?.type === "step-finish") {
      sawFinish = true;
      const tk = (part?.tokens ?? {}) as { input?: number; output?: number; cache?: { read?: number; write?: number } };
      usage.input += Number(tk.input) || 0;
      usage.output += Number(tk.output) || 0;
      usage.cacheRead = (usage.cacheRead ?? 0) + (Number(tk.cache?.read) || 0);
      usage.cacheWrite = (usage.cacheWrite ?? 0) + (Number(tk.cache?.write) || 0);
      usage.cost = (usage.cost ?? 0) + (Number(part?.cost) || 0);
    }
    const m = (part?.modelID ?? ev.modelID) as string | undefined;
    const p = (part?.providerID ?? ev.providerID) as string | undefined;
    if (m) model = p ? `${p}/${m}` : m;
  }
  if (!sawFinish) delete usage.cost;
  const text = lastMessage !== undefined ? (textsByMessage.get(lastMessage) ?? []).join("\n").trim() : "";
  const out: ParsedHarnessOutput = { text, usage };
  if (model) out.model = model;
  if (error) out.error = error;
  return out;
}

/** `claude -p --output-format json`: one result object (`result`, `usage`, `total_cost_usd`, `modelUsage`). */
export function parseClaudeResult(stdout: string): ParsedHarnessOutput {
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let obj: Record<string, unknown> | undefined;
  // Some versions print log lines before the JSON — take the last line that parses as an object with "type".
  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try {
      const j = JSON.parse(s) as Record<string, unknown>;
      if (j && typeof j === "object" && "type" in j) obj = j;
    } catch {
      /* skip */
    }
  }
  if (!obj) {
    try {
      obj = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      return { text: "", usage, error: `unparseable output: ${stdout.slice(0, 200)}` };
    }
  }
  const u = (obj.usage ?? {}) as Record<string, number | undefined>;
  usage.input = Number(u.input_tokens) || 0;
  usage.output = Number(u.output_tokens) || 0;
  usage.cacheRead = Number(u.cache_read_input_tokens) || 0;
  usage.cacheWrite = Number(u.cache_creation_input_tokens) || 0;
  if (typeof obj.total_cost_usd === "number") usage.cost = obj.total_cost_usd;
  const models = Object.keys((obj.modelUsage ?? {}) as Record<string, unknown>);
  const text = typeof obj.result === "string" ? obj.result.trim() : "";
  const out: ParsedHarnessOutput = { text, usage };
  if (models[0]) out.model = models[0];
  if (obj.is_error || (obj.subtype && obj.subtype !== "success")) out.error = typeof obj.result === "string" && obj.is_error ? obj.result : `claude exited with ${String(obj.subtype ?? "error")}`;
  return out;
}

export const defaultHarnessExec: HarnessExec = (file, args, stdin, options) =>
  new Promise((resolve) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    const onAbort = () => child.kill();
    options.signal?.addEventListener("abort", onAbort);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ code: null, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin, "utf8");
  });
