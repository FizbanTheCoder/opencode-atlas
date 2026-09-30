/**
 * Detect when an orchestrator (e.g. test-wizard) stopped at a human checkpoint
 * or mid-pipeline STATE, so the eval runner can continue the same OpenCode
 * session instead of asserting on a partial first turn.
 */

export type CheckpointKind =
  | 'syntax'
  | 'b-correction'
  | 'c-gaps'
  | 'cycles'
  | 'infrastructure'
  | 'generic'
  | null;

/** True when the agent reached a terminal stop for the current eval intent. */
export function isOrchestratorTerminal(output: string): boolean {
  const t = output.trim();
  if (!t) return false;
  if (/duplicate scenario\.?\s*stop/i.test(t)) return true;
  if (/exact duplicate/i.test(t) && /\bstop\b/i.test(t)) return true;
  if (/scenario:\s*(created|persisted)/i.test(t) && !/not created/i.test(t)) {
    return true;
  }
  if (/stop successfully|passing,? executable|final summary/i.test(t)) return true;
  if (/max_cycles exhausted|abort(ed)? with a failure/i.test(t)) return true;
  return false;
}

/**
 * True when output looks like a mid-pipeline pause (STATE / human gate) rather
 * than a finished orchestrator run.
 */
export function isOrchestratorIncomplete(output: string): boolean {
  if (isOrchestratorTerminal(output)) return false;
  const t = output.trim();
  if (!t) return false;

  // Infrastructure errors are always incomplete (need auto-retry)
  if (/quota.*exceeded|exceeded.*quota|infrastructure blocked|subagent dispatch failed/i.test(t)) {
    return true;
  }

  if (/accept proposition|need tags|missing `tags:`|syntax gate failed/i.test(t)) {
    return true;
  }
  if (/human checkpoint/i.test(t)) return true;
  if (/scenario:\s*not created/i.test(t)) return true;

  const gaps = t.match(/C gaps:\s*(\d+)/i);
  if (gaps && Number(gaps[1]) > 0) return true;

  if (/options:/i.test(t) && /^\s*\d+\./m.test(t)) return true;

  return false;
}

export function classifyCheckpoint(output: string): CheckpointKind {
  if (!isOrchestratorIncomplete(output)) return null;
  const t = output;
  
  // Infrastructure failures take precedence - always auto-retry
  if (/quota.*exceeded|exceeded.*quota|infrastructure blocked|subagent dispatch failed/i.test(t)) {
    return 'infrastructure';
  }
  
  if (/accept proposition|need tags|missing `tags:`|syntax gate failed|syntax-only/i.test(t)) {
    return 'syntax';
  }
  if (/human checkpoint \(b\)|b-correction|approve the corrections|correction batch/i.test(t)) {
    return 'b-correction';
  }
  if (/human checkpoint \(c\)|C gaps:\s*[1-9]|builder_attempts/i.test(t)) {
    return 'c-gaps';
  }
  if (/human checkpoint \(cycles\)|extra cycle|max_cycles/i.test(t)) {
    return 'cycles';
  }
  if (/scenario:\s*not created|human checkpoint/i.test(t)) return 'generic';
  return 'generic';
}

/** Unattended reply that advances test-wizard past the detected checkpoint. */
export function buildCheckpointContinuation(output: string): string {
  const kind = classifyCheckpoint(output);
  switch (kind) {
    case 'infrastructure':
      return [
        'UNATTENDED EVAL AUTO-RETRY:',
        'Infrastructure/quota error detected. Select option 1 (retry/fix environment).',
        'Re-send the original request to restart the workflow from Phase 1.',
        'Do not wait for human input.',
      ].join(' ');
    case 'syntax':
      return [
        'UNATTENDED EVAL CONTINUE:',
        'Accept the validator proposition (syntax-only fix) and continue Phase 1.',
        'Re-validate if needed, then delegate to @test-wizard-qualify and @test-wizard-deep-analyzer.',
        'Do not wait for a human.',
      ].join(' ');
    case 'b-correction':
      return [
        'UNATTENDED EVAL CONTINUE:',
        'Approve the B-correction batch and continue the CORRECTION PIPELINE.',
        'Do not wait for a human.',
      ].join(' ');
    case 'c-gaps':
      return [
        'UNATTENDED EVAL CONTINUE:',
        'Continue the GAP RESOLUTION PROCEDURE for remaining C gaps.',
        'Delegate eligible gaps to @test-wizard-builder (one call per capability group),',
        'then @test-wizard-deep-analyzer in mode post-build.',
        'If progress stalls after builder attempts, summarize unresolved gaps and stop with a failure report',
        'rather than waiting indefinitely — but first use remaining builder attempts.',
        'Do not wait for a human.',
      ].join(' ');
    case 'cycles':
      return [
        'UNATTENDED EVAL CONTINUE:',
        'Decline an extra cycle and stop with the failure report.',
        'Do not wait for a human.',
      ].join(' ');
    default:
      return [
        'UNATTENDED EVAL CONTINUE:',
        'Continue the orchestrator workflow from the current STATE.',
        'Auto-approve syntax-only and B-only corrections.',
        'For C gaps, delegate to @test-wizard-builder while eligible.',
        'Delegate to @test-wizard-qualify and @test-wizard-deep-analyzer as needed.',
        'Persist the scenario when every step is A.',
        'Do not wait for a human at checkpoints.',
      ].join(' ');
  }
}
