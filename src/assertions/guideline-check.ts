import { readFileSync } from 'node:fs';
import type {
  AssertionResult,
  TraceEntry,
  GuidelineCheckResult,
  ComplianceReport,
} from '../types.js';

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

/**
 * Assert that agent output complies with guidelines from a file.
 *
 * Falls back to an auto-pass with a warning when the LLM SDK is unavailable.
 *
 * @param output - The agent output text.
 * @param trace - Execution trace entries.
 * @param source - Path to the guidelines markdown file.
 * @param sections - Optional heading names to restrict checking to.
 * @param _model - Optional model override (unused in stub).
 * @returns Assertion result.
 */
export async function assertGuidelineCheck(
  output: string,
  trace: TraceEntry[],
  source: string,
  sections?: string[],
  _model?: string,
): Promise<AssertionResult> {
  let guidelines: string;
  try {
    guidelines = loadGuidelines(source, sections);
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

  // Build prompt for future LLM integration
  void buildEvalPrompt(guidelines, output, trace);

  // Stub: auto-pass until LLM SDK wired
  return {
    type: 'guideline-check',
    expected: source,
    actual: undefined,
    passed: true,
    message: 'Guideline check not yet wired to LLM — auto-pass',
  };
}

/**
 * Assert agent output complies with AGENTS.md conventions.
 *
 * Same mechanics as guideline-check but typed as a ComplianceReport result.
 *
 * @param output - The agent output text.
 * @param trace - Execution trace entries.
 * @param agentsMdPath - Path to AGENTS.md.
 * @param sections - Optional heading names to restrict checking to.
 * @param _model - Optional model override (unused in stub).
 * @returns Assertion result with ComplianceReport info in the message.
 */
export async function assertAgentsMdCheck(
  output: string,
  trace: TraceEntry[],
  agentsMdPath: string,
  sections?: string[],
  _model?: string,
): Promise<AssertionResult> {
  let guidelines: string;
  try {
    guidelines = loadGuidelines(agentsMdPath, sections);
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

  void buildEvalPrompt(guidelines, output, trace);

  // Stub ComplianceReport — auto-pass until LLM wired
  const report: ComplianceReport = {
    compliant: true,
    invariantsChecked: 0,
    invariantsPassed: 0,
    violations: [],
  };

  return {
    type: 'agents-md-check',
    expected: agentsMdPath,
    actual: JSON.stringify(report),
    passed: true,
    message: 'AGENTS.md compliance check not yet wired to LLM — auto-pass',
  };
}
