import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgent } from '../../src/addons/voice/agents.js';
import { mirrorVoiceRun, mirroredRunId } from '../../src/addons/voice/mirror.js';
import { createMockProvider } from '../../src/addons/voice/providers.js';
import { loadVoiceSpec, runVoiceSpec } from '../../src/addons/voice/run.js';
import { evalAudioFile, readEvalAudioMeta } from '../../src/audio/eval-audio-store.js';
import { initDatabase } from '../../src/storage/database.js';
import { getRun, listRuns } from '../../src/storage/runs.js';

const EXAMPLE = resolve(__dirname, '..', '..', 'examples', 'voice-promo', 'voice-evals');
let dir: string;
let labBefore: string | undefined;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'voice-mirror-'));
  labBefore = process.env['VOICE_LAB_HOME'];
  process.env['VOICE_LAB_HOME'] = join(dir, 'lab'); // the kept audio of the cases goes here, not into the real voice lab
});
afterAll(() => {
  if (labBefore === undefined) delete process.env['VOICE_LAB_HOME'];
  else process.env['VOICE_LAB_HOME'] = labBefore;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a voice run is also listed under Runs', () => {
  it('becomes an ordinary run (runner voice): cases, checks, and the question / answer kept for playback', async () => {
    const provider = createMockProvider();
    const spec = loadVoiceSpec(join(EXAMPLE, 'promo-agent.voice.yaml'));
    const agent = await createAgent(spec.agent, { provider, baseDir: EXAMPLE });
    const result = await runVoiceSpec(spec, { provider, agent, outDir: join(dir, 'run'), specDir: EXAMPLE });

    const db = initDatabase(join(dir, 'eval.db'));
    try {
      expect(mirrorVoiceRun(db, 'promo-agent-2026-01-01T00-00-00', result, { project: dir, projectName: 'demo' })).toBe(true);
      expect(mirrorVoiceRun(db, 'promo-agent-2026-01-01T00-00-00', result, { project: dir, projectName: 'demo' })).toBe(false); // idempotent

      const run = getRun(db, mirroredRunId('promo-agent-2026-01-01T00-00-00'))!;
      expect(run).toMatchObject({ runner: 'voice', agent: 'promo-agent', project: 'demo' });
      // one test case per attempt (a case with repeats appears once per attempt)
      expect(run.testCases.length).toBe(result.summary.attempts);
      expect(new Set(run.testCases.map((t) => t.caseId))).toEqual(new Set(result.cases.map((c) => c.id)));
      const shoes = run.testCases.find((t) => t.caseId === 'pl-shoes')!;
      expect(shoes.prompt).toMatch(/buty sportowe/);
      expect(shoes.output).toMatch(/249/);
      expect(shoes.assertions.length).toBeGreaterThan(0);
      expect(shoes.assertions.every((a) => a.type.startsWith('audio:'))).toBe(true);
      expect(listRuns(db, {}).some((r) => r.run_id === run.runId)).toBe(true);

      // the player of the run view finds both sides by the test case id
      const meta = readEvalAudioMeta(shoes.id);
      expect(meta).toMatchObject({ hasInput: true, hasReply: true, audioAgent: true });
      expect(meta?.reply?.transcript).toMatch(/249/);
      expect(existsSync(evalAudioFile(shoes.id, 'input')!)).toBe(true);
      expect(existsSync(evalAudioFile(shoes.id, 'reply')!)).toBe(true);
    } finally {
      db.close();
    }
  });
});
