import type { LlmSettingsInput } from 'llm-providers';

/** Token counts for a single message or aggregated run. */
export interface TokenUsage {
  input: number;
  output: number;
}

/** Extended token info from OpenCode SDK (per message). */
export interface DetailedTokenUsage extends TokenUsage {
  reasoning: number;
  cache: { read: number; write: number };
}

/** Single entry in an execution trace. */
export interface TraceEntry {
  timestamp: number;
  type: 'tool_call' | 'subagent' | 'file_read' | 'file_write' | 'model_call';
  name: string;
  input?: string;
  output?: string;
  duration: number;
  tokens?: TokenUsage;
  /** USD cost for this step when the runner reported it (model_call). */
  cost?: number;
  /** Provider/model id when known (`opencode/gpt-5.5`). */
  model?: string;
  /** Agent or subagent that produced this entry (orchestrator vs nested task). */
  agent?: string;
  /**
   * For `subagent` entries: the agent that issued the delegation (the caller), when the
   * runner knows it (Claude runner: `parent_tool_use_id` chain). `agent` stays the callee.
   */
  parentAgent?: string;
  /** OpenCode/Copilot session id when the event stream includes one. */
  sessionId?: string;
}

/** Result of a single assertion evaluation. */
export interface AssertionResult {
  type: string;
  expected: string | undefined;
  actual: string | undefined;
  passed: boolean;
  message?: string;
}

/** Result of a single test case within a run. */
export interface TestCaseResult {
  id: string;
  caseId: string;
  status: 'pass' | 'fail' | 'error' | 'timeout';
  /** Spec test-case description (shown in dashboard). */
  description?: string;
  /** The prompt/input sent to the agent (persisted for review/preview). */
  prompt?: string;
  output: string;
  duration: number;
  tokens: TokenUsage;
  cost: number;
  assertions: AssertionResult[];
  trace: TraceEntry[];
  /** Human review override of the automated status, if any. */
  manualStatus?: 'pass' | 'fail' | null;
  manualNote?: string | null;
  reviewedAt?: string | null;
}

/** Git metadata captured at run time. */
export interface GitInfo {
  branch: string;
  commit: string;
  dirty: boolean;
}

/** Agent execution backend that produced a run (`opencode` | `copilot` | `claude` | `cli`). */
export type RunBackend = 'opencode' | 'copilot' | 'claude' | 'cli' | 'voice';

/** Complete result of an evaluation run. */
export interface RunResult {
  runId: string;
  evalSpec: string;
  agent: string;
  /** Eval YAML filename stem (`test-wizard-unit`); primary dashboard grouping key. */
  suite?: string;
  skill?: string;
  parent?: string;
  mode?: EvalSpec['mode'];
  command?: string;
  /** Distinct agents/subagents observed (declared + trace). */
  usedAgents?: string[];
  usedSkills?: string[];
  usedCommands?: string[];
  /** Distinct models observed (declared `runner.model` + `model_call` traces). */
  usedModels?: string[];
  /** Eval YAML `description` (shown in dashboard instead of repeating agent). */
  description?: string;
  timestamp: Date;
  /** Human-readable project name this run belongs to (optional). */
  project?: string;
  /** Absolute path of the project root (the `.opencode` location); canonical scoping key. */
  projectPath?: string;
  /** Which runner backend executed this run. */
  runner?: RunBackend;
  /**
   * Batch id shared by every run written by one CLI invocation (#50). One
   * Run-tab click over 20 specs yields one job id, not 20 — this is what makes
   * the 20 rows a single run in the UI. Omitted = the run predates batching
   * (`job_id IS NULL` means exactly that and is never backfilled).
   */
  jobId?: string;
  git: GitInfo | null;
  totalTokens: TokenUsage;
  totalCost: number;
  totalDuration: number;
  status: 'pass' | 'fail' | 'error';
  testCases: TestCaseResult[];
  meta?: Record<string, unknown>;
}

/** Assertion definition from an eval spec. */
export interface AssertionDef {
  type:
    | 'contains'
    | 'not_contains'
    | 'regex'
    | 'schema'
    | 'llm-judge'
    | 'trajectory'
    | 'guideline-check'
    | 'agents-md-check'
    | 'invocation'
    | 'file_exists'
    | 'file_contains'
    | 'custom'
    | 'trajectory-judge'
    | 'delegation'
    | 'no-forbidden-writes'
    | 'atlas-consistency'
    | 'audio';
  value?: string;
  pattern?: string;
  schema?: Record<string, unknown>;
  rubric?: string;
  model?: string;
  expect_tools?: string[];
  expect_skills?: string[];
  forbid_skills?: string[];
  expect_commands?: string[];
  forbid_commands?: string[];
  expect_subagents?: string[];
  forbid_subagents?: string[];
  source?: string;
  sections?: string[];
  file?: string;
  // --- trajectory-judge ---
  /** Expected steps (free text, in order) the judge compares the trajectory against. */
  reference?: string[];
  /** Prompt family (openevals pattern): accuracy (default) | correctness | plan-adherence | laziness. */
  criteria?: TrajectoryCriteria;
  /** Minimum judge score (0–1) to pass; when omitted the judge's own `pass` verdict decides. */
  threshold?: number;
  /** Transcript budget in characters (default 48 000 ≈ 12k tokens); subagent + file_write entries are kept first. */
  max_chars?: number;
  // --- delegation ---
  expect_delegations?: DelegationRule[];
  forbid_delegations?: DelegationRule[];
  // --- no-forbidden-writes ---
  /** Globs (project-relative, posix) that `file_write` entries must not touch; defaults to atlas `meta.deniedWrites`. */
  forbid_paths?: string[];
  // --- atlas-consistency ---
  /** Which runtime calls to verify against the static graph (default: all three). */
  check?: AtlasCallKind[];
  /** Accept a prose `@mention` edge (atlas D-2, direction unknown) as a declaration. Default false: surfaces the gap. */
  allow_mentions?: boolean;
  // --- audio (optional: checks on the voice sample sent to the agent and / or the audio reply it produced) ---
  /** Which audio check: any of the voice checks (`transcript_contains`, `language`, `duration_s`, `silence_ratio`, `audible`, `input_intelligible`, `llm_judge` …). */
  audio_check?: string;
  any?: string[];
  all?: string[];
  flags?: string;
  is?: string;
  path?: string;
  max?: number;
  min?: number;
  minRmsDb?: number;
  preset?: 'relevance' | 'grounded' | 'concise' | 'polite';
  facts?: string;
  minScore?: number;
}

/**
 * A spoken input for a test case (optional): a recording (`file`) or a sentence to be spoken by a speech engine (`say`).
 * By default the agent receives the **transcript** as text (what a voice front-end does); `deliver: attach` sends the audio file
 * itself (the agent / model must accept audio), `both` does both.
 */
export interface AudioInputDef {
  /** A recording; relative paths are looked up in the evals directory, then in the project. */
  file?: string;
  /** A sentence to speak (text-to-speech) instead of a recording. */
  say?: string;
  lang?: string;
  deliver?: 'transcript' | 'attach' | 'both';
  /** Text template for the prompt: `{{transcript}}` and `{{file}}` are replaced. Without it the transcript is the prompt. */
  prompt?: string;
  /** Speech engine: local | mock | openai (default: AGENT_EVAL_SPEECH or local). */
  provider?: string;
}

/** An audio file the agent is expected to produce (optional), relative to the run's working directory. */
export interface AudioReplyDef {
  file: string;
  lang?: string;
  provider?: string;
}

/** Prompt family for `trajectory-judge` (modelled on openevals' TRAJECTORY_ACCURACY / CORRECTNESS / PLAN_ADHERENCE / LAZINESS). */
export type TrajectoryCriteria = 'accuracy' | 'correctness' | 'plan-adherence' | 'laziness';

/** One expected / forbidden delegation in a `delegation` assertion. */
export interface DelegationRule {
  /** Calling agent; defaults to the run's primary agent. */
  from?: string;
  /** Called subagent (short name, as prompts write it). */
  to: string;
  /** Minimum number of calls (default 1 for expect_*). */
  min?: number;
  /** Maximum number of calls (default unlimited). */
  max?: number;
}

/** Runtime call kinds `atlas-consistency` checks against static edges. */
export type AtlasCallKind = 'subagents' | 'skills' | 'scripts';

/** Structured verdict returned by `trajectory-judge`. */
export interface TrajectoryJudgeResult {
  score: number;
  pass: boolean;
  reason: string;
  violations: string[];
}

/** Single test case in an eval spec. */
export interface TestCaseDef {
  id: string;
  description?: string;
  /** The text sent to the agent; may be empty when `audio` supplies the input. */
  prompt: string;
  /** Optional spoken input (a recording or a sentence to speak). */
  audio?: AudioInputDef;
  /** Optional audio the agent must produce; the `audio` assertions then check it. */
  audio_reply?: AudioReplyDef;
  assert: AssertionDef[];
  tags?: string[];
  repeats?: number;
  pass_threshold?: number;
}

/** Runner configuration in an eval spec. */
export interface RunnerDef {
  model?: string;
  cwd?: string;
  timeout?: number;
  command?: string;
  /** Per-spec isolation; used when the CLI/config flag is omitted. */
  isolation?: 'none' | 'worktree' | 'copy';
  /**
   * Max concurrent executions for this spec (honored when the CLI flag is
   * omitted). `--parallel > 1` still requires isolation != none.
   */
  parallel?: number;
  /**
   * When true, OpenCodeCliRunner continues the same `--session` with unattended
   * replies if the orchestrator pauses at a human checkpoint / mid-STATE
   * (needed for test-wizard create-path).
   */
  continue_on_checkpoint?: boolean;
  /** Max session continues after checkpoints (default 5). */
  max_continues?: number;
  /** Claude Code runner: `--allowedTools` list (e.g. `[Read, "Bash(git *)"]`). */
  allowed_tools?: string[];
  /** Claude Code runner: `--permission-mode` (default `bypassPermissions`). */
  permission_mode?: string;
}

/** Metrics budgets in an eval spec. */
export interface MetricsDef {
  token_budget?: number;
  time_budget?: number;
}

/** Parsed eval specification (one YAML file). */
export interface EvalSpec {
  agent?: string;
  skill?: string;
  /**
   * Primary agent used to invoke a hidden subagent. When set with
   * `mode: subagent`, OpenCode runs `--agent <parent>` and the prompt requires
   * a `task` delegation to `@<agent>` (OpenCode rejects `--agent` on subagents).
   */
  parent?: string;
  /**
   * OpenCode slash-command under `.opencode/commands/<name>.md`.
   * Required when `mode: command`; `agent` may be omitted (or taken from
   * the command frontmatter).
   */
  command?: string;
  description?: string;
  level?: 'e2e' | 'unit';
  mode?: 'standalone' | 'subagent' | 'skill' | 'command';
  repeats?: number;
  pass_threshold?: number;
  /**
   * Which runner backends this spec applies to (`opencode`, `copilot`, `claude`).
   * When omitted, the spec runs on every selected backend.
   */
  runners?: Array<'opencode' | 'copilot' | 'claude'>;
  runner?: RunnerDef;
  /**
   * An agent that is spoken to (audio in, audio out) instead of an OpenCode / Claude / Copilot run: an HTTP service, a command or a
   * module, the same adapters as the Voice add-on. Every test case then needs `audio:`; `agent` is only a label.
   */
  audio_agent?: AudioAgentDef;
  test_cases: TestCaseDef[];
  metrics?: MetricsDef;
  /** Source file name (basename) this spec was loaded from; set by the loader. */
  sourceFile?: string;
}

/** Output from an agent invocation. */
export interface RunOutput {
  output: string;
  tokens: TokenUsage;
  cost: number;
  duration: number;
  trace: TraceEntry[];
  /** Set by the audio-agent runner: the spoken answer and what the service reported about it. */
  audio?: AudioAgentReply;
}

/** `audio_agent:` of a spec; the keys are those of the Voice add-on's `agent:` (`http` needs `url`, `command` needs `command`, `module` needs `path`). */
export interface AudioAgentDef {
  type: 'http' | 'command' | 'module';
  [key: string]: unknown;
}

export interface AudioAgentReply {
  /** The agent's answer as an audio file (a temporary file: call `cleanup()` when done). */
  replyAudio: string;
  replyText?: string;
  /** What the agent says it understood (its own speech recognition). */
  heard?: string;
  meta?: Record<string, unknown>;
  timings?: { totalMs: number; firstByteMs?: number; [k: string]: number | undefined };
  cleanup?: () => void;
}

/** Configuration for an agent invocation. */
export interface RunConfig {
  model?: string;
  cwd?: string;
  timeout?: number;
  agent?: string;
  /** Primary orchestrator when evaluating a hidden subagent via task delegation. */
  parentAgent?: string;
  mode?: 'standalone' | 'subagent' | 'skill' | 'command';
  skillPath?: string;
  /** Absolute path to `.opencode/commands/<name>.md` when `mode: command`. */
  commandPath?: string;
  /** Continue OpenCode `--session` past human checkpoints (orchestrators). */
  continueOnCheckpoint?: boolean;
  maxContinues?: number;
  /** Test case ID for session log correlation */
  testCaseId?: string;
  /** Abort the spawned agent process (SIGINT/SIGTERM on the CLI run). */
  signal?: AbortSignal;
  /** Claude Code runner: tools passed to `--allowedTools`. */
  allowedTools?: string[];
  /** Claude Code runner: `--permission-mode` override. */
  permissionMode?: string;
  /** Language of the spoken input (`audio.lang`), passed to an audio agent. */
  audioLang?: string;
  /** Files to attach to the message (an audio sample with `audio.deliver: attach`); runners that cannot attach mention them in the prompt. */
  attachments?: string[];
}

/** Application configuration (agent-eval.config.yaml). */
export interface Config {
  evals_dir: string;
  storage: string;
  runner: {
    /**
     * Default backend selection: `opencode` | `copilot` | `all` | `cli`.
     * Overridden by `--runner` / `--backend` on the CLI.
     */
    type: string;
    model?: string;
    server?: string;
    timeout?: number;
    cwd?: string;
    /** Per-run filesystem isolation: none | worktree | copy. */
    isolation?: 'none' | 'worktree' | 'copy';
    /** Max concurrent test-case executions (1 = sequential). */
    parallel?: number;
    /** OpenCode execution path: 'cli' (opencode run --dir, default) or 'server' (legacy fixed-cwd). */
    exec?: 'cli' | 'server';
  };
  dashboard: {
    port: number;
    host: string;
  };
  ci: {
    junit: boolean;
    threshold: number;
    budget_tokens?: number;
  };
  /**
   * Optional LLM provider/role settings (S11) — same shape as `.agent-eval/agent-eval.llm.yaml`
   * (`providers`, `roles.runner|judge|generate`, `usage`); merged as the project layer by `resolveAgentEvalLlm`.
   */
  llm?: LlmSettingsInput;
}

// --- Guideline & Compliance ---

/** Structured result from guideline-check assertion. */
export interface GuidelineCheckResult {
  compliant: boolean;
  score: number;
  violations: Array<{
    guideline: string;
    finding: string;
    severity: 'low' | 'medium' | 'high';
  }>;
  passed_guidelines: number;
  total_guidelines: number;
}

/** Compliance report for AGENTS.md checks. */
export interface ComplianceReport {
  compliant: boolean;
  invariantsChecked: number;
  invariantsPassed: number;
  violations: Array<{
    invariant: string;
    evidence: string;
    severity: 'warning' | 'violation';
  }>;
}

// --- Project Discovery ---
// Produced by src/discovery/atlas-adapter.ts from an opencode-atlas graph (one scanner for CLI, dashboard and evals).

/** Info about a discovered agent. */
export interface AgentInfo {
  /** Atlas node id (`agent:<name>`). */
  id: string;
  /**
   * Canonical OpenCode name: path inside `.opencode/agents/` without `.md`
   * (`test-wizard/test-wizard-qualify` for a nested file).
   */
  name: string;
  /** File basename when the agent lives in a sub-directory — what prompts and eval specs usually write. */
  shortName?: string;
  /** Absolute path of the agent markdown (or of opencode.json for inline agents). */
  filepath: string;
  description: string;
  /** Canonical names of agents this one delegates to (`delegates-to` edges; unresolved targets keep the raw name). */
  subagents: string[];
  /** Skill names this agent uses (`uses-skill` edges). */
  skills: string[];
  /** Flattened OpenCode `permission` frontmatter (nested objects are JSON-encoded). */
  permissions: Record<string, string>;
  /** Frontmatter `mode` (`primary` | `subagent` | `all`) when declared. */
  mode?: string;
  /** Frontmatter `model` when declared. */
  model?: string;
  /** Group assigned by atlas (dash-prefix heuristic or atlas.config groups). */
  group?: string;
}

/** Info about a discovered skill. */
export interface SkillInfo {
  id: string;
  name: string;
  filepath: string;
  description: string;
  /** Kept for backwards compatibility; `triggers` is not an OpenCode field and atlas does not parse it. */
  triggers: string[];
  group?: string;
}

/** Info about a discovered command. */
export interface CommandInfo {
  id: string;
  name: string;
  filepath: string;
  description?: string;
  /** Frontmatter `agent` the command runs as. */
  agent?: string;
  group?: string;
}

/** Info about a discovered script / custom tool (`.opencode/scripts`, `.opencode/tools`, skill scripts). */
export interface ScriptInfo {
  id: string;
  /** Project-relative posix path (atlas node name). */
  name: string;
  filepath: string;
  /** `script` | `tool` */
  role: string;
  /** False when a prompt references the script but the file does not exist. */
  exists: boolean;
}

/** Parsed AGENTS.md data. */
export interface AgentsMdInfo {
  filepath: string;
  hardInvariants: string[];
  commands: string[];
  architecture: string;
}

/** Dependency edge between agents/skills/commands/scripts (atlas edge, names as OpenCode knows them). */
export interface Dependency {
  from: string;
  to: string;
  type: 'subagent' | 'skill' | 'command' | 'script';
  /** `static` (parsed from files) or `llm` (atlas enrich). */
  source?: string;
  /** `<path>:<line>: <matched line>` — where the reference was found. */
  evidence?: string;
  /** Atlas detection rule (D1..D18). */
  rule?: string;
}

/** Lint issue reported by atlas for the scanned project. */
export interface ProjectIssue {
  rule: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  nodeId?: string;
  path?: string;
  line?: number;
}

/** Complete project map from discovery scan. */
export interface ProjectMap {
  agents: AgentInfo[];
  skills: SkillInfo[];
  commands: CommandInfo[];
  scripts: ScriptInfo[];
  agentsMd: AgentsMdInfo | null;
  dependencies: Dependency[];
  /** Atlas lint issues (errors first). */
  issues: ProjectIssue[];
  /**
   * The full atlas graph the map was derived from (`AtlasGraph` from opencode-atlas).
   * Typed loosely so that types.ts stays dependency-free; cast at the call site.
   */
  graph: unknown;
}

// --- Invocation Tracking ---

/** Report of what was actually invoked during a run. */
export interface InvocationReport {
  agentName: string;
  skillsLoaded: string[];
  skillsExpected: string[];
  skillsMissing: string[];
  commandsLoaded: string[];
  commandsExpected: string[];
  commandsMissing: string[];
  subagentsCalled: string[];
  subagentsExpected: string[];
  subagentsMissing: string[];
  toolCallCount: Record<string, number>;
}

// --- Statistical Evaluation (repeats) ---

/** Descriptive statistics for a metric across repeated runs. */
export interface MetricStats {
  mean: number;
  median: number;
  stdDev: number;
  min: number;
  max: number;
}

/** Aggregated result of a test case run multiple times. */
export interface RepeatResult {
  caseId: string;
  repeats: number;
  passCount: number;
  failCount: number;
  passRate: number;
  passThreshold: number;
  status: 'pass' | 'fail' | 'unstable';
  tokenStats: MetricStats;
  costStats: MetricStats;
  durationStats: MetricStats;
  failureBreakdown: Record<string, number>;
  runs: TestCaseResult[];
}

// --- Session Logging ---

/**
 * Complete session log data captured during harness execution.
 */
export interface SessionLogData {
  /** Unique identifier for this session log */
  id?: string;
  /** Test case this log belongs to */
  testCaseId: string;
  /** Runner backend: 'opencode' | 'copilot' | 'claude' | 'cli' */
  runner: string;
  /** OpenCode session ID (if available) */
  sessionId?: string;
  /** Base executable name (e.g., 'opencode', 'copilot') */
  command: string;
  /** Command-line arguments */
  args: string[];
  /** Working directory where command executed */
  cwd?: string;
  /** Complete stdout capture */
  stdout: string;
  /** Complete stderr capture */
  stderr: string;
  /** JSONL event stream (OpenCode/Copilot --format json) */
  events?: string;
  /** Process exit code */
  exitCode?: number;
  /** Execution start timestamp (ISO 8601) */
  startedAt: string;
  /** Execution completion timestamp (ISO 8601) */
  completedAt?: string;
  /** Execution duration in milliseconds */
  durationMs?: number;
  /** Extensibility: truncation markers, error info, etc. */
  metadata?: Record<string, unknown>;
}
