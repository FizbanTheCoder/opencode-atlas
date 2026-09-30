import type { AssertionDef, AssertionResult, TraceEntry } from '../types.js';
import { assertContains, assertNotContains } from './contains.js';
import { assertRegex } from './regex.js';
import { assertSchema } from './schema.js';
import { assertTrajectory } from './trajectory.js';
import { assertLlmJudge } from './llm-judge.js';
import { assertCustom } from './custom.js';
import { assertGuidelineCheck, assertAgentsMdCheck } from './guideline-check.js';
import { assertInvocation } from './invocation.js';
import { assertFileExists } from './file-exists.js';
import { assertFileContains } from './file-contains.js';
import type { Judge } from './judge.js';

/** Context available to assertions that call an LLM or read project files. */
export interface AssertionContext {
  /** Judge used by llm-judge / guideline-check / agents-md-check. */
  judge?: Judge;
  /** Project directory to resolve relative guideline/AGENTS.md paths against. */
  cwd?: string;
}

/**
 * Run all assertion definitions against the given output and trace.
 *
 * Dispatches each `AssertionDef` to the appropriate assertion function
 * based on its `type` field and collects all results.
 *
 * @param output - The agent output text.
 * @param trace - The execution trace entries.
 * @param defs - Array of assertion definitions to evaluate.
 * @param ctx - Optional judge + cwd context for LLM-backed assertions.
 * @returns Array of assertion results, one per definition.
 */
export async function runAssertions(
  output: string,
  trace: TraceEntry[],
  defs: AssertionDef[],
  ctx: AssertionContext = {},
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
        results.push(
          await assertLlmJudge(output, def.rubric ?? '', { model: def.model, judge: ctx.judge }),
        );
        break;

      case 'custom':
        results.push(await assertCustom(output, def.file ?? '', ctx.cwd));
        break;

      case 'guideline-check':
        results.push(
          await assertGuidelineCheck(output, trace, def.source ?? '', {
            sections: def.sections,
            model: def.model,
            judge: ctx.judge,
            cwd: ctx.cwd,
          }),
        );
        break;

      case 'agents-md-check':
        results.push(
          await assertAgentsMdCheck(output, trace, def.file ?? def.source ?? 'AGENTS.md', {
            sections: def.sections,
            model: def.model,
            judge: ctx.judge,
            cwd: ctx.cwd,
          }),
        );
        break;

      case 'invocation':
        results.push(
          assertInvocation(trace, {
            expect_skills: def.expect_skills,
            forbid_skills: def.forbid_skills,
            expect_commands: def.expect_commands,
            forbid_commands: def.forbid_commands,
            expect_subagents: def.expect_subagents,
            forbid_subagents: def.forbid_subagents,
          }, output),
        );
        break;

      case 'file_exists':
        results.push(assertFileExists(def.file ?? '', ctx.cwd));
        break;

      case 'file_contains':
        results.push(
          assertFileContains(def.file ?? '', def.value, def.pattern, ctx.cwd),
        );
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
