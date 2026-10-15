import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { labHome } from '../addons/voice/providers.js';

/**
 * The audio of a classic eval case (the voice sample sent to the agent, the audio the agent answered with) is kept next to the
 * Voice add-on's other files — `<lab home>/eval-audio/<test case id>/` — so the run view can play both and a person can judge
 * whether a case that passed really did. The key is the id of the stored test case (the same UUID `test_cases.id` holds).
 */

export interface EvalAudioMeta {
  input?: {
    /** `say`: generated from text; `file`: a recording of the spec. */
    source: 'say' | 'file';
    /** The sentence that was spoken (`say`) — what the speech engine was asked to say. */
    said?: string;
    lang?: string;
    /** What the speech engine heard in the sample. */
    transcript?: string;
    durationMs?: number;
  };
  reply?: {
    /** What the speech engine heard in the agent's audio. */
    transcript?: string;
    /** What the agent says it understood (its own speech recognition). */
    heard?: string;
    /** The agent's own text of the answer, when it reports one. */
    replyText?: string;
    durationMs?: number;
    /** Why there is no reply audio (the agent produced nothing / not readable). */
    missing?: string;
  };
  /** The case ran against an `audio_agent` (a service) rather than an OpenCode / Claude / Copilot run. */
  audioAgent?: boolean;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dirOf = (id: string, env: NodeJS.ProcessEnv): string => {
  if (!ID.test(id)) throw new Error('not a test case id');
  return join(labHome(env), 'eval-audio', id);
};

export function saveEvalAudio(id: string, data: { inputFile?: string | undefined; replyFile?: string | undefined; meta: EvalAudioMeta }, env: NodeJS.ProcessEnv = process.env): void {
  const dir = dirOf(id, env);
  mkdirSync(dir, { recursive: true });
  if (data.inputFile && existsSync(data.inputFile)) copyFileSync(data.inputFile, join(dir, 'input.wav'));
  if (data.replyFile && existsSync(data.replyFile)) copyFileSync(data.replyFile, join(dir, 'reply.wav'));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(data.meta));
}

export function readEvalAudioMeta(id: string, env: NodeJS.ProcessEnv = process.env): (EvalAudioMeta & { hasInput: boolean; hasReply: boolean }) | undefined {
  try {
    const dir = dirOf(id, env);
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as EvalAudioMeta;
    return { ...meta, hasInput: existsSync(join(dir, 'input.wav')), hasReply: existsSync(join(dir, 'reply.wav')) };
  } catch {
    return undefined;
  }
}

/** Path of the stored wav, or `undefined` (unknown id, nothing stored). */
export function evalAudioFile(id: string, kind: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (kind !== 'input' && kind !== 'reply') return undefined;
  try {
    const file = join(dirOf(id, env), `${kind}.wav`);
    return existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}
