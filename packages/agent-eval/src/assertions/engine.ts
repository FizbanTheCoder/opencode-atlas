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
import { assertTrajectoryJudge } from './trajectory-judge.js';
import { assertDelegation } from './delegation.js';
import { assertNoForbiddenWrites } from './no-forbidden-writes.js';
import { assertAtlasConsistency } from './atlas-consistency.js';
import { assertAudio } from './audio.js';
import type { AudioEvalContext } from '../audio/eval-audio.js';
import type { Judge } from './judge.js';
import type { AtlasGraph } from 'opencode-atlas';
import { buildProjectGraph } from '../discovery/atlas-adapter.js';

/** Context available to assertions that call an LLM or read project files. */
export interface AssertionContext {
  /** Judge used by llm-judge / guideline-check / agents-md-check / trajectory-judge. */
  judge?: Judge;
  /** Project directory to resolve relative guideline/AGENTS.md paths against. */
  cwd?: string;
  /** Primary agent of the run (caller of top-level delegations; owner of atlas `deniedWrites`). */
  agent?: string;
  /**
   * Atlas graph of the project for `no-forbidden-writes` / `atlas-consistency`.
   * When omitted it is built from `cwd` on first use (once per `runAssertions` call).
   */
  graph?: AtlasGraph;
  /** Optional audio of the test case (spoken input, audio reply) for `type: audio` assertions. */
  audio?: AudioEvalContext;
  /** How long the agent took (ms), for latency checks of `type: audio`. */
  durationMs?: number;
}

/** Assertion types that need the static atlas graph. */
const GRAPH_TYPES: ReadonlySet<string> = new Set(['atlas-consistency', 'no-forbidden-writes']);

async function loadGraph(ctx: AssertionContext, def: AssertionDef): Promise<AtlasGraph | undefined> {
  if (ctx.graph) return ctx.graph;
  // `no-forbidden-writes` with explicit globs does not need the graph at all.
  if (def.type === 'no-forbidden-writes' && def.forbid_paths?.length) return undefined;
  if (!ctx.cwd) return undefined;
  try {
    ctx.graph = await buildProjectGraph(ctx.cwd);
  } catch {
    return undefined;
  }
  return ctx.graph;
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
  // A graph passed in by the caller is shared; one built here is scoped to this call.
  ctx = ctx.graph ? ctx : { ...ctx };

  for (const def of defs) {
    const graph = GRAPH_TYPES.has(def.type) ? await loadGraph(ctx, def) : undefined;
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

      case 'audio':
        results.push(await assertAudio(def, { audio: ctx.audio, replyText: output, ...(ctx.durationMs !== undefined ? { durationMs: ctx.durationMs } : {}), ...(ctx.judge ? { judge: ctx.judge } : {}) }));
        break;

      case 'trajectory-judge':
        results.push(
          await assertTrajectoryJudge(output, trace, def, { judge: ctx.judge, rootAgent: ctx.agent }),
        );
        break;

      case 'delegation':
        results.push(
          assertDelegation(
            trace,
            { expect_delegations: def.expect_delegations, forbid_delegations: def.forbid_delegations },
            ctx.agent,
          ),
        );
        break;

      case 'no-forbidden-writes':
        results.push(
          assertNoForbiddenWrites(trace, { forbid_paths: def.forbid_paths }, {
            cwd: ctx.cwd,
            rootAgent: ctx.agent,
            graph,
          }),
        );
        break;

      case 'atlas-consistency':
        results.push(
          assertAtlasConsistency(trace, { check: def.check, allow_mentions: def.allow_mentions }, {
            graph,
            rootAgent: ctx.agent,
          }),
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
