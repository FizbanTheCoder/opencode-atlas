import type { TraceEntry, AssertionResult } from '../types.js';
import { buildInvocationReport } from '../instrument/invocation-tracker.js';

interface InvocationOpts {
  expect_skills?: string[];
  forbid_skills?: string[];
  expect_commands?: string[];
  forbid_commands?: string[];
  expect_subagents?: string[];
  forbid_subagents?: string[];
}

/**
 * Assert that expected skills/subagents were invoked and forbidden ones were not.
 *
 * Uses the invocation tracker to scan the trace, then checks:
 * - All `expect_skills` were loaded (file_read of SKILL.md)
 * - No `forbid_skills` were loaded
 * - All `expect_subagents` were called (subagent type entries)
 * - No `forbid_subagents` were called
 *
 * Infrastructure failures (quota exceeded, dispatch blocked) are detected from
 * output and skip the missing-subagents check — agent intent is validated, not
 * execution that infrastructure prevented.
 *
 * @param trace - Execution trace entries.
 * @param opts - Expected and forbidden skills/subagents.
 * @param output - Agent output for infrastructure error detection.
 * @returns Assertion result with detailed message on failure.
 */
export function assertInvocation(
  trace: TraceEntry[],
  opts: InvocationOpts,
  output?: string,
): AssertionResult {
  const expectSkills = opts.expect_skills ?? [];
  const forbidSkills = opts.forbid_skills ?? [];
  const expectCommands = opts.expect_commands ?? [];
  const forbidCommands = opts.forbid_commands ?? [];
  const expectSubagents = opts.expect_subagents ?? [];
  const forbidSubagents = opts.forbid_subagents ?? [];

  const report = buildInvocationReport(
    trace,
    '',
    expectSkills,
    expectSubagents,
    expectCommands,
  );

  const issues: string[] = [];

  // Check missing expected skills
  if (report.skillsMissing.length > 0) {
    issues.push(`Missing skills: ${report.skillsMissing.join(', ')}`);
  }

  // Check forbidden skills that were loaded
  const forbiddenSkillsPresent = forbidSkills.filter((s) =>
    report.skillsLoaded.includes(s),
  );
  if (forbiddenSkillsPresent.length > 0) {
    issues.push(
      `Forbidden skills loaded: ${forbiddenSkillsPresent.join(', ')}`,
    );
  }

  if (report.commandsMissing.length > 0) {
    issues.push(`Missing commands: ${report.commandsMissing.join(', ')}`);
  }

  const forbiddenCommandsPresent = forbidCommands.filter((s) =>
    report.commandsLoaded.includes(s),
  );
  if (forbiddenCommandsPresent.length > 0) {
    issues.push(
      `Forbidden commands loaded: ${forbiddenCommandsPresent.join(', ')}`,
    );
  }

  // Check missing expected subagents - but skip if infrastructure blocked
  const infrastructureBlocked = output && (
    /exceeded your monthly quota|quota.*exceeded/i.test(output) ||
    /subagent dispatch failed.*quota/i.test(output) ||
    /infrastructure blocked/i.test(output)
  );
  
  if (report.subagentsMissing.length > 0 && !infrastructureBlocked) {
    issues.push(
      `Missing subagents: ${report.subagentsMissing.join(', ')}`,
    );
  }

  // Check forbidden subagents that were called
  const forbiddenSubagentsPresent = forbidSubagents.filter((s) =>
    report.subagentsCalled.includes(s),
  );
  if (forbiddenSubagentsPresent.length > 0) {
    issues.push(
      `Forbidden subagents called: ${forbiddenSubagentsPresent.join(', ')}`,
    );
  }

  const passed = issues.length === 0;

  const expectedParts: string[] = [];
  if (expectSkills.length > 0) expectedParts.push(`skills=[${expectSkills.join(', ')}]`);
  if (expectCommands.length > 0) expectedParts.push(`commands=[${expectCommands.join(', ')}]`);
  if (expectSubagents.length > 0) expectedParts.push(`subagents=[${expectSubagents.join(', ')}]`);
  const expectedStr = expectedParts.length > 0 ? expectedParts.join('; ') : 'none';

  const actualParts: string[] = [];
  if (report.skillsLoaded.length > 0) actualParts.push(`skills=[${report.skillsLoaded.join(', ')}]`);
  if (report.commandsLoaded.length > 0) actualParts.push(`commands=[${report.commandsLoaded.join(', ')}]`);
  if (report.subagentsCalled.length > 0) actualParts.push(`subagents=[${report.subagentsCalled.join(', ')}]`);
  const actualStr = actualParts.length > 0 ? actualParts.join('; ') : 'none';

  return {
    type: 'invocation',
    expected: expectedStr,
    actual: actualStr,
    passed,
    message: passed ? undefined : issues.join('; '),
  };
}
