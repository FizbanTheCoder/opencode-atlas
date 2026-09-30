import { readFileSync } from 'node:fs';
import type {
  AssertionResult,
  TraceEntry,
  GuidelineCheckResult,
} from '../types.js';
import { extractJson, type Judge } from './judge.js';
import { resolveWorkspacePath } from './workspace-path.js';

export interface GuidelineOptions {
  /** Optional heading names to restrict checking to. */
  sections?: string[];
  /** Optional per-assertion model override. */
  model?: string;
  /** The judge used to call the model. When absent, the assertion fails clearly. */
  judge?: Judge;
  /** Base directory to resolve a relative `source` path against. */
  cwd?: string;
}

/**
 * Load a markdown guidelines file and optionally extract only named sections.
 *
 * A "section" is a markdown heading (any level) whose text matches one of the
 * provided section names (case-insensitive). The section body runs from its
 * heading line through the last line before the next heading of equal or
 * lesser depth (or EOF).
 *
 * @param filepath - Path to the markdown file.
 * @param sections - Optional heading names to extract. If omitted, the full file is returned.
 * @returns The extracted text (concatenated sections or full file).
 */
export function loadGuidelines(filepath: string, sections?: string[]): string {
  const content = readFileSync(filepath, 'utf-8');

  if (!sections || sections.length === 0) {
    return content;
  }

  const lines = content.split('\n');
  const lowerSections = sections.map((s) => s.toLowerCase().trim());
  const extracted: string[] = [];
  let capturing = false;
  let captureDepth = 0;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (headingMatch) {
      const depth = headingMatch[1]!.length;
      const title = headingMatch[2]!.trim().toLowerCase();

      if (lowerSections.includes(title)) {
        capturing = true;
        captureDepth = depth;
        extracted.push(line);
        continue;
      }

      // A heading at equal or lesser depth ends the current section
      if (capturing && depth <= captureDepth) {
        capturing = false;
      }
    }

    if (capturing) {
      extracted.push(line);
    }
  }

  return extracted.join('\n');
}

/**
 * Build the prompt sent to an LLM to evaluate guideline compliance.
 *
 * The prompt instructs the model to return a JSON `GuidelineCheckResult`.
 *
 * @param guidelines - The guideline text to check against.
 * @param output - The agent output to evaluate.
 * @param trace - Execution trace entries.
 * @returns The evaluation prompt string.
 */
export function buildEvalPrompt(
  guidelines: string,
  output: string,
  trace: TraceEntry[],
): string {
  const traceSnippet = trace
    .map(
      (t) =>
        `[${t.type}] ${t.name}${t.input ? ` input=${t.input.slice(0, 200)}` : ''}`,
    )
    .join('\n');

  return `You are an evaluation judge. Check the following agent output and execution trace against the provided guidelines.

<guidelines>
${guidelines}
</guidelines>

<agent_output>
${output}
</agent_output>

<trace>
${traceSnippet}
</trace>

Respond with ONLY a JSON object matching this schema:
{
  "compliant": boolean,
  "score": number (0-1),
  "violations": [{"guideline": string, "finding": string, "severity": "low"|"medium"|"high"}],
  "passed_guidelines": number,
  "total_guidelines": number
}`;
}

/** Resolve a source path against an optional base cwd. Must stay in workspace. */
function resolveSource(source: string, cwd?: string): string {
  return resolveWorkspacePath(source, cwd ?? process.cwd());
}

/**
 * Assert that agent output complies with guidelines from a file, judged by an
 * LLM. Fails clearly when no judge is configured. Passes when the judge reports
 * the output as compliant.
 *
 * @param output - The agent output text.
 * @param trace - Execution trace entries.
 * @param source - Path to the guidelines markdown file (relative to `opts.cwd`).
 * @param opts - Sections, model override, judge, and base cwd.
 */
export async function assertGuidelineCheck(
  output: string,
  trace: TraceEntry[],
  source: string,
  opts: GuidelineOptions = {},
): Promise<AssertionResult> {
  const { sections, model, judge, cwd } = opts;
  let guidelines: string;
  try {
    guidelines = loadGuidelines(resolveSource(source, cwd), sections);
  } catch (err) {
    return {
      type: 'guideline-check',
      expected: source,
      actual: undefined,
      passed: false,
      message: `Failed to load guidelines from ${source}: ${(err as Error).message}`,
    };
  }

  if (!guidelines.trim()) {
    return {
      type: 'guideline-check',
      expected: source,
      actual: undefined,
      passed: false,
      message: sections
        ? `No matching sections found: ${sections.join(', ')}`
        : 'Guidelines file is empty',
    };
  }

  if (!judge) {
    return {
      type: 'guideline-check',
      expected: source,
      actual: undefined,
      passed: false,
      message: 'guideline-check requires an OpenCode judge (set runner.type: opencode and start `opencode serve`)',
    };
  }

  return evaluateWithJudge('guideline-check', source, guidelines, output, trace, judge, model);
}

/** Shared judge call + parsing for guideline / AGENTS.md checks. */
async function evaluateWithJudge(
  type: 'guideline-check' | 'agents-md-check',
  expected: string,
  guidelines: string,
  output: string,
  trace: TraceEntry[],
  judge: Judge,
  model?: string,
): Promise<AssertionResult> {
  let raw: string;
  try {
    raw = await judge.evaluate(buildEvalPrompt(guidelines, output, trace), { model });
  } catch (err) {
    return {
      type,
      expected,
      actual: undefined,
      passed: false,
      message: `${type} call failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = extractJson(raw) as GuidelineCheckResult | null;
  if (!parsed || typeof parsed.compliant !== 'boolean') {
    return {
      type,
      expected,
      actual: raw.slice(0, 300),
      passed: false,
      message: `${type} could not parse a JSON verdict from the model response`,
    };
  }

  const violations = Array.isArray(parsed.violations) ? parsed.violations : [];
  return {
    type,
    expected,
    actual: JSON.stringify(parsed),
    passed: parsed.compliant,
    message: parsed.compliant
      ? undefined
      : `${type} found ${violations.length} violation(s)` +
        (violations[0] ? `: ${violations[0].guideline} — ${violations[0].finding}` : ''),
  };
}

/**
 * Assert agent output complies with AGENTS.md conventions, judged by an LLM.
 *
 * Same mechanics as guideline-check, scoped to an AGENTS.md file.
 *
 * @param output - The agent output text.
 * @param trace - Execution trace entries.
 * @param agentsMdPath - Path to AGENTS.md (relative to `opts.cwd`).
 * @param opts - Sections, model override, judge, and base cwd.
 */
export async function assertAgentsMdCheck(
  output: string,
  trace: TraceEntry[],
  agentsMdPath: string,
  opts: GuidelineOptions = {},
): Promise<AssertionResult> {
  const { sections, model, judge, cwd } = opts;
  let guidelines: string;
  try {
    guidelines = loadGuidelines(resolveSource(agentsMdPath, cwd), sections);
  } catch (err) {
    return {
      type: 'agents-md-check',
      expected: agentsMdPath,
      actual: undefined,
      passed: false,
      message: `Failed to load AGENTS.md from ${agentsMdPath}: ${(err as Error).message}`,
    };
  }

  if (!guidelines.trim()) {
    return {
      type: 'agents-md-check',
      expected: agentsMdPath,
      actual: undefined,
      passed: false,
      message: sections
        ? `No matching sections found in AGENTS.md: ${sections.join(', ')}`
        : 'AGENTS.md file is empty',
    };
  }

  if (!judge) {
    return {
      type: 'agents-md-check',
      expected: agentsMdPath,
      actual: undefined,
      passed: false,
      message: 'agents-md-check requires an OpenCode judge (set runner.type: opencode and start `opencode serve`)',
    };
  }

  return evaluateWithJudge('agents-md-check', agentsMdPath, guidelines, output, trace, judge, model);
}
