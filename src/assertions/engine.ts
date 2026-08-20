import type { AssertionDef, AssertionResult, TraceEntry } from '../types.js';
import { assertContains, assertNotContains } from './contains.js';
import { assertRegex } from './regex.js';
import { assertSchema } from './schema.js';
import { assertTrajectory } from './trajectory.js';
import { assertLlmJudge } from './llm-judge.js';
import { assertCustom } from './custom.js';

/**
 * Run all assertion definitions against the given output and trace.
 *
 * Dispatches each `AssertionDef` to the appropriate assertion function
 * based on its `type` field and collects all results.
 *
 * @param output - The agent output text.
 * @param trace - The execution trace entries.
 * @param defs - Array of assertion definitions to evaluate.
 * @returns Array of assertion results, one per definition.
 */
export async function runAssertions(
  output: string,
  trace: TraceEntry[],
  defs: AssertionDef[],
): Promise<AssertionResult[]> {
  const results: AssertionResult[] = [];

  for (const def of defs) {
    switch (def.type) {
      case 'contains':
        results.push(assertContains(output, def.value ?? ''));
        break;

      case 'not_contains':
        results.push(assertNotContains(output, def.value ?? ''));
        break;

      case 'regex':
        results.push(assertRegex(output, def.pattern ?? ''));
        break;

      case 'schema':
        results.push(assertSchema(output, def.schema ?? {}));
        break;

      case 'trajectory':
        results.push(assertTrajectory(trace, def.expect_tools ?? []));
        break;

      case 'llm-judge':
        results.push(await assertLlmJudge(output, def.rubric ?? '', def.model));
        break;

      case 'custom':
        results.push(await assertCustom(output, def.file ?? ''));
        break;

      default:
        results.push({
          type: def.type,
          expected: undefined,
          actual: undefined,
          passed: false,
          message: `Unsupported assertion type: ${def.type}`,
        });
    }
  }

  return results;
}
