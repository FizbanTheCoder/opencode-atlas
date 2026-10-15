import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { saveEvalAudio, type EvalAudioMeta } from '../../audio/eval-audio-store.js';
import { insertRun } from '../../storage/runs.js';
import type { AssertionResult, RunResult, TestCaseResult } from '../../types.js';
import type { AttemptResult, CaseResult, VoiceRunResult } from './run.js';

/**
 * A run of a voice spec (`*.voice.yaml`) is also written to the main eval database as an ordinary run — `runner: voice`, one test
 * case per attempt, the checks as assertions, the question and the answer kept for playback (the same player the run view of any
 * audio eval has) — so every run, voice or classic, is found under Runs. The voice store stays the source of the full report.
 */

export const mirroredRunId = (voiceRunId: string): string => `voice-${voiceRunId}`;

const attemptsOf = (c: CaseResult): AttemptResult[] => (c.attempts && c.attempts.length > 0 ? c.attempts : [c]);

function toTestCase(c: CaseResult, a: AttemptResult, outDir: string): TestCaseResult {
  const id = randomUUID();
  const assertions: AssertionResult[] = a.checks.map((k) => ({
    type: `audio:${k.type}`,
    expected: undefined,
    actual: k.measured === undefined ? (k.status === 'skip' ? 'skipped' : undefined) : typeof k.measured === 'string' ? k.measured : JSON.stringify(k.measured),
    passed: k.status !== 'fail', // a check that could not apply is shown as skipped and passes, as in classic evals
    message: k.status === 'skip' ? `skipped: ${k.detail}` : k.detail,
  }));
  const status: TestCaseResult['status'] = a.error ? 'error' : a.passed ? 'pass' : 'fail';
  const abs = (p: string): string => (isAbsolute(p) ? p : join(outDir, p));
  try {
    const meta: EvalAudioMeta = {
      ...(a.input
        ? {
            input: {
              source: c.say !== undefined || a.question ? 'say' : 'file',
              ...(a.question ?? c.say ? { said: (a.question ?? c.say) as string } : {}),
              ...(c.lang ? { lang: c.lang } : {}),
              ...(a.input.transcript ? { transcript: a.input.transcript } : {}),
              durationMs: Math.round(a.input.durationMs),
            },
          }
        : {}),
      reply: {
        ...(a.reply ? { transcript: a.reply.transcript, durationMs: Math.round(a.reply.durationMs) } : { missing: a.error ?? 'the agent produced no audio' }),
        ...(a.heard ? { heard: a.heard } : {}),
        ...(a.replyText ? { replyText: a.replyText } : {}),
      },
      audioAgent: true,
    };
    saveEvalAudio(id, { inputFile: a.input ? abs(a.input.path) : undefined, replyFile: a.reply ? abs(a.reply.path) : undefined, meta });
  } catch {
    // playback is a convenience; the run is recorded either way
  }
  return {
    id,
    caseId: c.id,
    status,
    description: [c.tags.length ? `[${c.tags.join(', ')}]` : '', c.lang ? `(${c.lang})` : ''].filter(Boolean).join(' ') || undefined,
    prompt: a.question ?? c.say ?? '(a recording)',
    output: a.error ?? a.reply?.transcript ?? '',
    duration: Math.round(a.elapsedMs),
    tokens: { input: 0, output: 0 },
    cost: 0,
    assertions,
    trace: [],
  };
}

export function voiceRunToRunResult(voiceRunId: string, r: VoiceRunResult, ctx: { project: string; projectName?: string | undefined }): RunResult {
  const testCases = r.cases.flatMap((c) => attemptsOf(c).map((a) => toTestCase(c, a, r.outDir)));
  return {
    runId: mirroredRunId(voiceRunId),
    evalSpec: `${r.name}.voice.yaml`,
    agent: r.name,
    suite: r.name,
    description: `Voice spec (${r.provider} speech${r.judge ? ', model judge' : ''}) — full report on the Voice page`,
    timestamp: new Date(r.startedAt),
    ...(ctx.projectName ? { project: ctx.projectName } : {}),
    projectPath: ctx.project,
    runner: 'voice',
    git: null,
    totalTokens: { input: 0, output: 0 },
    totalCost: 0,
    totalDuration: testCases.reduce((s, t) => s + t.duration, 0),
    status: r.summary.failed === 0 ? 'pass' : testCases.every((t) => t.status === 'error') ? 'error' : 'fail',
    testCases,
    meta: { voiceRunId, speech: r.provider },
  };
}

/** Writes the run into the eval database unless it is already there. Returns whether it was added. */
export function mirrorVoiceRun(db: BetterSqlite3.Database, voiceRunId: string, r: VoiceRunResult, ctx: { project: string; projectName?: string | undefined }): boolean {
  const exists = db.prepare('SELECT 1 FROM runs WHERE run_id = ?').get(mirroredRunId(voiceRunId));
  if (exists) return false;
  insertRun(db, voiceRunToRunResult(voiceRunId, r, ctx));
  return true;
}
