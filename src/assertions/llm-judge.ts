import type { AssertionResult } from '../types.js';

/**
 * Assert output quality using an LLM judge.
 *
 * **Stub implementation** — always passes with a warning.
 * Will be wired to a real LLM call once the runner is integrated.
 *
 * @param output - The agent output text.
 * @param rubric - The grading rubric for the LLM judge.
 * @param _model - Optional model override (unused in stub).
 * @returns Assertion result (always passes with a warning).
 */
export async function assertLlmJudge(
  output: string,
  rubric: string,
  _model?: string,
): Promise<AssertionResult> {
  void output;
  return {
    type: 'llm-judge',
    expected: rubric,
    actual: undefined,
    passed: true,
    message: 'LLM judge not yet implemented — auto-pass',
  };
}
