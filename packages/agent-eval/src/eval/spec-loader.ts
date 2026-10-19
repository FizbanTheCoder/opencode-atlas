import { readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { EvalSpec } from '../types.js';

function requireNonEmpty(
  ctx: z.RefinementCtx,
  value: string | undefined,
  path: string,
  message: string,
): void {
  if (value == null || value.trim() === '') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
  }
}

/** `{from?, to, min?, max?}` for the `delegation` assertion. */
const DelegationRuleSchema = z
  .object({
    from: z.string().optional(),
    to: z.string().min(1),
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().nonnegative().optional(),
  })
  .refine((r) => r.min == null || r.max == null || r.min <= r.max, { message: 'min must be <= max', path: ['min'] });

/** The assertion types a spec may use (the skills and the docs are checked against this list). */
export const ASSERTION_TYPE_NAMES = [
  'contains',
  'not_contains',
  'regex',
  'schema',
  'llm-judge',
  'trajectory',
  'guideline-check',
  'agents-md-check',
  'invocation',
  'file_exists',
  'file_contains',
  'custom',
  'trajectory-judge',
  'delegation',
  'no-forbidden-writes',
  'atlas-consistency',
  'audio',
] as const;

/** Zod schema for a single assertion definition. */
const AssertionDefSchema = z.object({
  type: z.enum(ASSERTION_TYPE_NAMES),
  value: z.string().optional(),
  pattern: z.string().optional(),
  schema: z.record(z.unknown()).optional(),
  rubric: z.string().optional(),
  model: z.string().optional(),
  expect_tools: z.array(z.string()).optional(),
  expect_skills: z.array(z.string()).optional(),
  forbid_skills: z.array(z.string()).optional(),
  expect_commands: z.array(z.string()).optional(),
  forbid_commands: z.array(z.string()).optional(),
  expect_subagents: z.array(z.string()).optional(),
  forbid_subagents: z.array(z.string()).optional(),
  source: z.string().optional(),
  sections: z.array(z.string()).optional(),
  file: z.string().optional(),
  // trajectory-judge
  reference: z.array(z.string()).optional(),
  criteria: z.enum(['accuracy', 'correctness', 'plan-adherence', 'laziness']).optional(),
  threshold: z.number().min(0).max(1).optional(),
  max_chars: z.number().int().positive().optional(),
  // delegation
  expect_delegations: z.array(DelegationRuleSchema).optional(),
  forbid_delegations: z.array(DelegationRuleSchema).optional(),
  // no-forbidden-writes
  forbid_paths: z.array(z.string()).optional(),
  // atlas-consistency
  check: z.array(z.enum(['subagents', 'skills', 'scripts'])).min(1).optional(),
  allow_mentions: z.boolean().optional(),
  // audio
  audio_check: z.string().optional(),
  any: z.array(z.string()).optional(),
  all: z.array(z.string()).optional(),
  flags: z.string().optional(),
  is: z.string().optional(),
  path: z.string().optional(),
  max: z.number().optional(),
  min: z.number().optional(),
  minRmsDb: z.number().optional(),
  preset: z.enum(['relevance', 'grounded', 'concise', 'polite']).optional(),
  facts: z.string().optional(),
  minScore: z.number().min(0).max(1).optional(),
}).superRefine((def, ctx) => {
  switch (def.type) {
    case 'contains':
    case 'not_contains':
      requireNonEmpty(ctx, def.value, 'value', `${def.type} requires value`);
      break;
    case 'regex':
      requireNonEmpty(ctx, def.pattern, 'pattern', 'regex requires pattern');
      break;
    case 'schema':
      if (def.schema == null || typeof def.schema !== 'object') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'schema requires schema', path: ['schema'] });
      }
      break;
    case 'llm-judge':
      requireNonEmpty(ctx, def.rubric, 'rubric', 'llm-judge requires rubric');
      break;
    case 'trajectory':
      if (!def.expect_tools || def.expect_tools.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'trajectory requires expect_tools',
          path: ['expect_tools'],
        });
      }
      break;
    case 'guideline-check':
      requireNonEmpty(ctx, def.source, 'source', 'guideline-check requires source');
      break;
    case 'file_exists':
    case 'custom':
      requireNonEmpty(ctx, def.file, 'file', `${def.type} requires file`);
      break;
    case 'file_contains':
      requireNonEmpty(ctx, def.file, 'file', 'file_contains requires file');
      if ((def.value == null || def.value === '') && (def.pattern == null || def.pattern === '')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'file_contains requires value or pattern',
          path: ['value'],
        });
      }
      break;
    case 'trajectory-judge':
      requireNonEmpty(ctx, def.rubric, 'rubric', 'trajectory-judge requires rubric');
      break;
    case 'delegation':
      if ((def.expect_delegations?.length ?? 0) === 0 && (def.forbid_delegations?.length ?? 0) === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'delegation requires expect_delegations or forbid_delegations',
          path: ['expect_delegations'],
        });
      }
      break;
    case 'audio':
      requireNonEmpty(ctx, def.audio_check, 'audio_check', 'audio requires audio_check (e.g. transcript_contains, language, duration_s, input_intelligible, llm_judge)');
      break;
    // no-forbidden-writes: `forbid_paths` optional (falls back to atlas deniedWrites)
    // atlas-consistency: no required fields
    default:
      break;
  }
});

/** Zod schema for a test case definition. */
/** Optional spoken input of a test case: a recording or a sentence to speak. */
const AudioInputSchema = z.object({
  file: z.string().min(1).optional(),
  say: z.string().min(1).optional(),
  lang: z.string().optional(),
  deliver: z.enum(['transcript', 'attach', 'both']).optional(),
  prompt: z.string().optional(),
  provider: z.enum(['local', 'mock', 'openai']).optional(),
}).refine((a) => (a.file === undefined) !== (a.say === undefined), { message: 'audio needs exactly one of file (a recording) or say (a sentence to speak)' });

/** Optional audio the agent must produce (a file in the run's working directory). */
const AudioReplySchema = z.object({
  file: z.string().min(1),
  lang: z.string().optional(),
  provider: z.enum(['local', 'mock', 'openai']).optional(),
});

const TestCaseDefSchema = z.object({
  id: z.string(),
  description: z.string().optional(),
  // may be empty (or absent) when a spoken input supplies the question
  prompt: z.string().default(''),
  audio: AudioInputSchema.optional(),
  audio_reply: AudioReplySchema.optional(),
  assert: z.array(AssertionDefSchema).min(1),
  tags: z.array(z.string()).optional(),
  repeats: z.number().int().positive().optional(),
  pass_threshold: z.number().optional(),
}).superRefine((tc, ctx) => {
  if (tc.prompt.trim() === '' && !tc.audio) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a test case needs a prompt or an audio input', path: ['prompt'] });
  }
  if (!tc.audio && tc.assert.some((a) => a.type === 'audio' && a.audio_check === 'input_intelligible')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'audio_check input_intelligible needs an audio input on the test case', path: ['audio'] });
  }
});

/** Zod schema for runner configuration. */
const RunnerDefSchema = z.object({
  model: z.string().optional(),
  cwd: z.string().optional(),
  timeout: z.number().optional(),
  command: z.string().optional(),
  isolation: z.enum(['none', 'worktree', 'copy']).optional(),
  parallel: z.number().int().positive().optional(),
  continue_on_checkpoint: z.boolean().optional(),
  max_continues: z.number().int().nonnegative().optional(),
  allowed_tools: z.array(z.string()).optional(),
  permission_mode: z.string().optional(),
});

/** `audio_agent:` — the Voice add-on's agent adapters (http | command | module) used as the system under test of an eval. */
const AudioAgentSchema = z
  .object({ type: z.enum(['http', 'command', 'module']) })
  .passthrough()
  .superRefine((a, ctx) => {
    const need = a.type === 'http' ? 'url' : a.type === 'command' ? 'command' : 'path';
    if (typeof a[need] !== 'string' || !String(a[need]).trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `audio_agent of type ${a.type} needs \`${need}\`` });
  });

/** Zod schema for metrics budgets. */
const MetricsDefSchema = z.object({
  token_budget: z.number().optional(),
  time_budget: z.number().optional(),
});

/** Zod schema for a complete eval specification. */
const EvalSpecSchema = z
  .object({
    agent: z.string().optional(),
    skill: z.string().optional(),
    parent: z.string().optional(),
    command: z.string().optional(),
    description: z.string().optional(),
    level: z.enum(['e2e', 'unit']).optional(),
    mode: z.enum(['standalone', 'subagent', 'skill', 'command']).optional(),
    repeats: z.number().optional(),
    pass_threshold: z.number().optional(),
    /** Restrict which backends may run this spec; omit = all backends. */
    runners: z.array(z.enum(['opencode', 'copilot', 'claude'])).min(1).optional(),
    runner: RunnerDefSchema.optional(),
    audio_agent: AudioAgentSchema.optional(),
    test_cases: z.array(TestCaseDefSchema).min(1),
    metrics: MetricsDefSchema.optional(),
  })
  .refine(
    (spec) => spec.mode === 'skill' || spec.mode === 'command' || spec.agent != null || spec.audio_agent != null,
    { message: 'agent is required when mode is not "skill" or "command"' },
  )
  .refine(
    (spec) => spec.mode !== 'skill' || spec.skill != null,
    { message: 'skill is required when mode is "skill"' },
  )
  .refine(
    // the audio of a reply comes from `audio_reply` (a file the agent writes) or from an `audio_agent` (it answers with audio)
    (spec) => spec.audio_agent != null || spec.test_cases.every((tc) => tc.audio_reply != null || !tc.assert.some((a) => a.type === 'audio' && a.audio_check !== 'input_intelligible')),
    { message: 'audio assertions on the reply need audio_reply (the file the agent produces) or an audio_agent; only input_intelligible works without it' },
  )
  .refine(
    (spec) => spec.audio_agent == null || spec.test_cases.every((tc) => tc.audio != null),
    { message: 'audio_agent: every test case needs `audio:` (a file or a sentence to say)' },
  )
  .refine(
    (spec) => spec.mode !== 'command' || spec.command != null,
    { message: 'command is required when mode is "command"' },
  )
  .refine(
    (spec) => spec.parent == null || spec.mode === 'subagent',
    { message: 'parent is only valid when mode is "subagent"' },
  );

function formatSpecLoadError(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Load and validate a single eval spec from a YAML file.
 * @param filepath - Path to the `.eval.yaml` file.
 * @returns Parsed and validated EvalSpec.
 * @throws {Error} if the file cannot be read, parsed, or validated. Message includes the filename.
 */
export function loadEvalSpec(filepath: string): EvalSpec {
  try {
    const raw = readFileSync(filepath, 'utf-8');
    const parsed = parse(raw);
    const spec = EvalSpecSchema.parse(parsed) as EvalSpec;
    spec.sourceFile = basename(filepath);
    return spec;
  } catch (err) {
    const name = basename(filepath);
    if (err instanceof Error && err.message.startsWith(`failed in ${name}:`)) throw err;
    throw new Error(`failed in ${name}: ${formatSpecLoadError(err)}`);
  }
}

/**
 * Load all `*.eval.yaml` / `*.eval.yml` files from a directory.
 * @param dir - Directory path to scan.
 * @returns Array of validated EvalSpecs.
 */
export function loadEvalSpecs(dir: string): EvalSpec[] {
  const entries = readdirSync(dir);
  const specs: EvalSpec[] = [];

  for (const entry of entries) {
    if (entry.endsWith('.eval.yaml') || entry.endsWith('.eval.yml')) {
      specs.push(loadEvalSpec(join(dir, entry)));
    }
  }

  return specs;
}

/**
 * Filter specs to those targeting a specific agent.
 * @param specs - Array of EvalSpecs.
 * @param agent - Agent name to match.
 */
export function filterByAgent(specs: EvalSpec[], agent: string): EvalSpec[] {
  return specs.filter((s) => s.agent === agent);
}

/**
 * Narrow specs to test cases that have the given tag, dropping specs (and
 * cases) that do not match. Matches `--tag` help text: filter *test cases*.
 * @param specs - Array of EvalSpecs.
 * @param tag - Tag to match.
 */
export function filterByTag(specs: EvalSpec[], tag: string): EvalSpec[] {
  const out: EvalSpec[] = [];
  for (const s of specs) {
    const cases = s.test_cases.filter((tc) => tc.tags?.includes(tag));
    if (cases.length > 0) {
      out.push({ ...s, test_cases: cases });
    }
  }
  return out;
}

/**
 * Filter specs by evaluation level.
 * @param specs - Array of EvalSpecs.
 * @param level - Level to match ('e2e' or 'unit').
 */
export function filterByLevel(specs: EvalSpec[], level: string): EvalSpec[] {
  return specs.filter((s) => s.level === level);
}

/** Strip the `.eval.yaml` / `.eval.yml` suffix for name comparisons. */
function stripSpecSuffix(value: string): string {
  return value.replace(/\.eval\.ya?ml$/i, '');
}

/**
 * Select a single spec by its source file name (with or without the
 * `.eval.yaml` suffix) or, as a fallback, by its `agent` / `skill` name.
 * @param specs - Array of EvalSpecs.
 * @param name - Spec file name or agent/skill name to match.
 */
export function filterBySpec(specs: EvalSpec[], name: string): EvalSpec[] {
  const target = stripSpecSuffix(name);
  return specs.filter(
    (s) =>
      (s.sourceFile != null && stripSpecSuffix(s.sourceFile) === target) ||
      s.agent === name ||
      s.skill === name ||
      s.command === name,
  );
}

/**
 * Narrow specs to a single test case by its `id`, dropping specs (and cases)
 * that do not match. Enables running one test case in isolation.
 * @param specs - Array of EvalSpecs.
 * @param caseId - Test-case id to keep.
 */
export function filterByCase(specs: EvalSpec[], caseId: string): EvalSpec[] {
  const out: EvalSpec[] = [];
  for (const s of specs) {
    const cases = s.test_cases.filter((tc) => tc.id === caseId);
    if (cases.length > 0) {
      out.push({ ...s, test_cases: cases });
    }
  }
  return out;
}

/**
 * Filter specs to those that target a runner backend.
 * Specs without a `runners` list apply to every backend.
 */
export function filterByBackend(
  specs: EvalSpec[],
  backend: 'opencode' | 'copilot' | 'claude',
): EvalSpec[] {
  return specs.filter((s) => {
    if (!s.runners || s.runners.length === 0) {
      // Parent/subagent evals require OpenCode `task` delegation unless the
      // spec explicitly opts into Copilot. Claude Code delegates natively
      // (`.opencode/agents` are passed as `--agents`), so it keeps them.
      if (backend === 'copilot' && s.parent) return false;
      return true;
    }
    return s.runners.includes(backend);
  });
}
