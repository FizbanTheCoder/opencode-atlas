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

/** Complete result of an evaluation run. */
export interface RunResult {
  runId: string;
  evalSpec: string;
  agent: string;
  timestamp: Date;
  /** Human-readable project name this run belongs to (optional). */
  project?: string;
  /** Absolute path of the project root (the `.opencode` location); canonical scoping key. */
  projectPath?: string;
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
    | 'custom';
  value?: string;
  pattern?: string;
  schema?: Record<string, unknown>;
  rubric?: string;
  model?: string;
  expect_tools?: string[];
  expect_skills?: string[];
  forbid_skills?: string[];
  expect_subagents?: string[];
  forbid_subagents?: string[];
  source?: string;
  sections?: string[];
  file?: string;
}

/** Single test case in an eval spec. */
export interface TestCaseDef {
  id: string;
  description?: string;
  prompt: string;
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
  description?: string;
  level?: 'e2e' | 'unit';
  mode?: 'standalone' | 'subagent' | 'skill';
  repeats?: number;
  pass_threshold?: number;
  runner?: RunnerDef;
  test_cases: TestCaseDef[];
  metrics?: MetricsDef;
}

/** Output from an agent invocation. */
export interface RunOutput {
  output: string;
  tokens: TokenUsage;
  cost: number;
  duration: number;
  trace: TraceEntry[];
}

/** Configuration for an agent invocation. */
export interface RunConfig {
  model?: string;
  cwd?: string;
  timeout?: number;
  agent?: string;
  mode?: 'standalone' | 'subagent' | 'skill';
  skillPath?: string;
}

/** Application configuration (agent-eval.config.yaml). */
export interface Config {
  evals_dir: string;
  storage: string;
  runner: {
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

/** Info about a discovered agent. */
export interface AgentInfo {
  name: string;
  filepath: string;
  description: string;
  subagents: string[];
  skills: string[];
  permissions: Record<string, string>;
}

/** Info about a discovered skill. */
export interface SkillInfo {
  name: string;
  filepath: string;
  description: string;
  triggers: string[];
}

/** Info about a discovered command. */
export interface CommandInfo {
  name: string;
  filepath: string;
}

/** Parsed AGENTS.md data. */
export interface AgentsMdInfo {
  filepath: string;
  hardInvariants: string[];
  commands: string[];
  architecture: string;
}

/** Dependency edge between agents/skills. */
export interface Dependency {
  from: string;
  to: string;
  type: 'subagent' | 'skill';
}

/** Complete project map from discovery scan. */
export interface ProjectMap {
  agents: AgentInfo[];
  skills: SkillInfo[];
  commands: CommandInfo[];
  agentsMd: AgentsMdInfo | null;
  dependencies: Dependency[];
}

// --- Invocation Tracking ---

/** Report of what was actually invoked during a run. */
export interface InvocationReport {
  agentName: string;
  skillsLoaded: string[];
  skillsExpected: string[];
  skillsMissing: string[];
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
