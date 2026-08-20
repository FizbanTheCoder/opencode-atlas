import type { TraceEntry, AssertionResult } from '../types.js';

/**
 * Assert that the expected tool names appear as a subsequence
 * in the execution trace.
 *
 * A subsequence check means every tool in `expectedTools` must
 * appear in order within the trace, but other entries may be
 * interleaved.
 *
 * @param trace - The execution trace entries.
 * @param expectedTools - Ordered list of tool names expected as a subsequence.
 * @returns Assertion result indicating pass/fail.
 */
export function assertTrajectory(
  trace: TraceEntry[],
  expectedTools: string[],
): AssertionResult {
  const traceNames = trace.map((e) => e.name);

  let ei = 0;
  for (const name of traceNames) {
    if (ei < expectedTools.length && name === expectedTools[ei]) {
      ei++;
    }
  }

  const passed = ei === expectedTools.length;
  return {
    type: 'trajectory',
    expected: expectedTools.join(' → '),
    actual: traceNames.join(' → '),
    passed,
    message: passed
      ? undefined
      : `Trace does not contain expected subsequence; matched ${String(ei)}/${String(expectedTools.length)}`,
  };
}
