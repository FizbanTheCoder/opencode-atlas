import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTestCase } from '../../src/cli/run.js';
import { loadEvalSpec } from '../../src/eval/spec-loader.js';
import { closeSpeechProviders, speechProvider } from '../../src/audio/eval-audio.js';
import { readEvalAudioMeta } from '../../src/audio/eval-audio-store.js';
import type { AgentRunner } from '../../src/runner/interface.js';
import type { EvalSpec, RunConfig, RunOutput, TestCaseDef } from '../../src/types.js';

/** Everything runs with the `mock` speech engine: fake speech that carries its text, no Python, no model, no network. */

let root: string;
let evals: string;
let work: string;

const lab = mkdtempSync(join(tmpdir(), 'agent-eval-lab-'));
const labBefore = process.env['VOICE_LAB_HOME'];
process.env['VOICE_LAB_HOME'] = lab; // stored case audio must not land in the real voice lab
afterAll(() => {
  if (labBefore === undefined) delete process.env['VOICE_LAB_HOME'];
  else process.env['VOICE_LAB_HOME'] = labBefore;
  rmSync(lab, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-eval-audio-test-'));
  evals = join(root, 'evals');
  work = join(root, 'work');
  mkdirSync(evals, { recursive: true });
  mkdirSync(work, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
afterAll(() => closeSpeechProviders());

interface Seen {
  prompt?: string;
  config?: RunConfig;
}

/** An agent that answers in text (and, when `writeReply` is set, also leaves an audio file in its working directory). */
function agent(seen: Seen, answer: string, opts: { attaches?: boolean; writeReply?: { file: string; text: string; lang?: string } } = {}): AgentRunner {
  return {
    ...(opts.attaches !== undefined ? { attaches: opts.attaches } : {}),
    async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
      seen.prompt = prompt;
      seen.config = config;
      if (opts.writeReply) await speechProvider('mock').tts({ text: opts.writeReply.text, lang: opts.writeReply.lang ?? 'en', out: join(config.cwd!, opts.writeReply.file) });
      return { output: answer, tokens: { input: 10, output: 5 }, cost: 0, duration: 1200, trace: [] };
    },
  };
}

const spec = (tc: TestCaseDef): EvalSpec => ({ agent: 'helper', description: 'audio', level: 'e2e', mode: 'standalone', test_cases: [tc] }) as unknown as EvalSpec;
const run = (runner: AgentRunner, tc: TestCaseDef) => (rmSync(join(work, 'out'), { recursive: true, force: true }), runTestCase(runner, spec(tc), tc, 0, work, undefined, undefined, undefined, { evalsDir: evals }));
const find = (r: Awaited<ReturnType<typeof run>>, type: string) => r.assertions.find((a) => a.type === type)!;

describe('spec: audio fields', () => {
  const write = (name: string, body: string): string => {
    const f = join(evals, name);
    writeFileSync(f, body);
    return f;
  };
  const HEAD = 'agent: helper\ndescription: d\nlevel: e2e\nmode: standalone\n';

  it('a spoken test case needs no prompt; a case without prompt and without audio is rejected', () => {
    const ok = loadEvalSpec(write('a.eval.yaml', `${HEAD}test_cases:\n  - id: spoken\n    audio:\n      say: "Ile to jest 17 plus 25?"\n      lang: pl\n      provider: mock\n    assert:\n      - type: contains\n        value: "42"\n`));
    expect(ok.test_cases[0]!.prompt).toBe('');
    expect(ok.test_cases[0]!.audio).toMatchObject({ say: 'Ile to jest 17 plus 25?', lang: 'pl', provider: 'mock' });
    expect(() => loadEvalSpec(write('b.eval.yaml', `${HEAD}test_cases:\n  - id: nothing\n    assert:\n      - type: contains\n        value: x\n`))).toThrow(/prompt or an audio input/);
  });

  it('audio needs exactly one of file / say, the assertion needs audio_check, reply checks need audio_reply', () => {
    expect(() => loadEvalSpec(write('c.eval.yaml', `${HEAD}test_cases:\n  - id: both\n    audio: { say: "a", file: "b.wav" }\n    assert:\n      - type: contains\n        value: x\n`))).toThrow(/exactly one of file/);
    expect(() => loadEvalSpec(write('d.eval.yaml', `${HEAD}test_cases:\n  - id: nocheck\n    prompt: hi\n    assert:\n      - type: audio\n`))).toThrow(/audio_check/);
    expect(() => loadEvalSpec(write('e.eval.yaml', `${HEAD}test_cases:\n  - id: noreply\n    prompt: hi\n    assert:\n      - type: audio\n        audio_check: transcript_contains\n        value: x\n`))).toThrow(/need audio_reply/);
    expect(() => loadEvalSpec(write('f.eval.yaml', `${HEAD}test_cases:\n  - id: noinput\n    prompt: hi\n    assert:\n      - type: audio\n        audio_check: input_intelligible\n`))).toThrow(/needs an audio input/);
    const fine = loadEvalSpec(write('g.eval.yaml', `${HEAD}test_cases:\n  - id: reply\n    prompt: hi\n    audio_reply: { file: out/answer.wav, provider: mock }\n    assert:\n      - type: audio\n        audio_check: transcript_contains\n        any: [one, two]\n`));
    expect(fine.test_cases[0]!.assert[0]).toMatchObject({ type: 'audio', audio_check: 'transcript_contains', any: ['one', 'two'] });
  });

  it('classic specs without any audio field load exactly as before', () => {
    const s = loadEvalSpec(write('h.eval.yaml', `${HEAD}test_cases:\n  - id: plain\n    prompt: "What is 2+2?"\n    assert:\n      - type: contains\n        value: "4"\n`));
    expect(s.test_cases[0]).toMatchObject({ id: 'plain', prompt: 'What is 2+2?' });
    expect(s.test_cases[0]!.audio).toBeUndefined();
  });
});

describe('spoken input: someone speaks, the agent answers in text', () => {
  it('a sentence to speak: the agent receives what the speech engine heard, the text reply is checked as usual, the sample is checked too', async () => {
    const seen: Seen = {};
    const tc: TestCaseDef = {
      id: 'say-pl',
      prompt: '',
      audio: { say: 'Ile to jest siedemnaście plus dwadzieścia pięć', lang: 'pl', provider: 'mock' },
      assert: [
        { type: 'contains', value: '42' },
        { type: 'audio', audio_check: 'input_intelligible' },
      ],
    };
    const r = await run(agent(seen, 'Wynik to 42.'), tc);
    expect(seen.prompt).toBe('Ile to jest siedemnaście plus dwadzieścia pięć');
    expect(r.prompt).toBe('Ile to jest siedemnaście plus dwadzieścia pięć'); // what was really sent is what is stored
    expect(r.status).toBe('pass');
    expect(find(r, 'audio:input_intelligible')).toMatchObject({ passed: true });
    expect(seen.config?.attachments).toBeUndefined(); // transcript only: no file goes to the agent
  });

  it('a recording from the evals directory is used as it is; the prompt can wrap the transcript', async () => {
    await speechProvider('mock').tts({ text: 'where is my order', lang: 'en', out: join(evals, 'recordings', 'order.wav') });
    const seen: Seen = {};
    const tc: TestCaseDef = { id: 'file', prompt: '', audio: { file: 'recordings/order.wav', lang: 'en', provider: 'mock', prompt: 'The customer said: "{{transcript}}". Reply briefly.' }, assert: [{ type: 'contains', value: 'shipped' }] };
    const r = await run(agent(seen, 'It has shipped.'), tc);
    expect(seen.prompt).toBe('The customer said: "where is my order". Reply briefly.');
    expect(r.status).toBe('pass');
  });

  it('the text prompt of the case is kept and the transcript follows it', async () => {
    const seen: Seen = {};
    await run(agent(seen, 'ok'), { id: 'both', prompt: 'Answer as a polite shop assistant.', audio: { say: 'do you have red shoes', lang: 'en', provider: 'mock' }, assert: [{ type: 'contains', value: 'ok' }] });
    expect(seen.prompt).toBe('Answer as a polite shop assistant.\n\ndo you have red shoes');
  });

  it('deliver: attach sends the audio file to a runner that attaches; another runner gets the path in the prompt', async () => {
    const tc: TestCaseDef = { id: 'att', prompt: 'Please answer the voice message.', audio: { say: 'what time is it', lang: 'en', provider: 'mock', deliver: 'attach' }, assert: [{ type: 'contains', value: 'ok' }] };
    const a: Seen = {};
    await run(agent(a, 'ok', { attaches: true }), tc);
    expect(a.config?.attachments).toHaveLength(1);
    expect(a.config!.attachments![0]).toMatch(/att\.wav$/);
    expect(a.prompt).toBe('Please answer the voice message.');
    const b: Seen = {};
    await run(agent(b, 'ok', { attaches: false }), tc);
    expect(b.config?.attachments).toBeUndefined();
    expect(b.prompt).toMatch(/Audio file of the user's message: .*att\.wav/);
    const both: Seen = {};
    await run(agent(both, 'ok', { attaches: true }), { ...tc, id: 'bothway', audio: { ...tc.audio!, deliver: 'both' } });
    expect(both.config?.attachments).toHaveLength(1);
    expect(both.prompt).toContain('what time is it');
  });

  it('a missing recording is an error with the places that were searched; nothing is sent to the agent', async () => {
    const seen: Seen = {};
    const r = await run(agent(seen, 'ok'), { id: 'gone', prompt: '', audio: { file: 'recordings/none.wav', provider: 'mock' }, assert: [{ type: 'contains', value: 'ok' }] });
    expect(r.status).toBe('error');
    expect(r.output).toContain('audio file "recordings/none.wav" not found');
    expect(r.output).toContain(evals);
    expect(seen.prompt).toBeUndefined();
  });

  it('the temporary sample is removed after the case', async () => {
    const seen: Seen = {};
    await run(agent(seen, 'ok', { attaches: true }), { id: 'tmp', prompt: '', audio: { say: 'hello there', lang: 'en', provider: 'mock', deliver: 'attach' }, assert: [{ type: 'contains', value: 'ok' }] });
    expect(existsSync(seen.config!.attachments![0]!)).toBe(false);
  });
});

describe('audio reply: the agent produces an audio file', () => {
  const reply = { file: 'out/answer.wav', lang: 'en', provider: 'mock' as const };

  it('checks on the audio the agent produced pass, with the text reply available to compare', async () => {
    const seen: Seen = {};
    const tc: TestCaseDef = {
      id: 'reply-ok',
      prompt: 'Read me the weather',
      audio_reply: reply,
      assert: [
        { type: 'contains', value: 'sunny' },
        { type: 'audio', audio_check: 'transcript_contains', any: ['sunny'] },
        { type: 'audio', audio_check: 'audible' },
        { type: 'audio', audio_check: 'duration_s', max: 10 },
        { type: 'audio', audio_check: 'language', is: 'en' },
      ],
    };
    const r = await run(agent(seen, 'It is sunny today.', { writeReply: { file: 'out/answer.wav', text: 'It is sunny today' } }), tc);
    expect(r.assertions.map((a) => [a.type, a.passed])).toEqual([['contains', true], ['audio:transcript_contains', true], ['audio:audible', true], ['audio:duration_s', true], ['audio:language', true]]);
    expect(r.status).toBe('pass');
  });

  it('a wrong content fails with what was heard; a missing file fails every reply check with the reason', async () => {
    const wrong = await run(agent({}, 'rainy', { writeReply: { file: 'out/answer.wav', text: 'It is rainy today' } }), { id: 'wrong', prompt: 'weather', audio_reply: reply, assert: [{ type: 'audio', audio_check: 'transcript_contains', value: 'sunny' }] });
    expect(wrong.status).toBe('fail');
    expect(find(wrong, 'audio:transcript_contains')).toMatchObject({ passed: false, expected: 'sunny' });
    expect(find(wrong, 'audio:transcript_contains').message).toContain('rainy');
    const none = await run(agent({}, 'sunny'), { id: 'none', prompt: 'weather', audio_reply: reply, assert: [{ type: 'contains', value: 'sunny' }, { type: 'audio', audio_check: 'audible' }] });
    expect(none.status).toBe('fail');
    expect(find(none, 'contains').passed).toBe(true); // the text part still passes
    expect(find(none, 'audio:audible')).toMatchObject({ passed: false });
    expect(find(none, 'audio:audible').message).toContain('did not produce out/answer.wav');
  });

  it('a file that is not audio is reported, not crashed on', async () => {
    const r = await run({ async invoke(_p, c) { mkdirSync(join(c.cwd!, 'out'), { recursive: true }); writeFileSync(join(c.cwd!, 'out', 'answer.wav'), 'not audio at all'); return { output: 'x', tokens: { input: 0, output: 0 }, cost: 0, duration: 5, trace: [] }; } }, { id: 'bad', prompt: 'p', audio_reply: reply, assert: [{ type: 'audio', audio_check: 'audible' }] });
    expect(find(r, 'audio:audible').message).toMatch(/could not be read as audio/);
  });

  it('input and reply together: someone speaks, the agent answers in audio, both are checked', async () => {
    const seen: Seen = {};
    const r = await run(agent(seen, 'Yes, we do.', { writeReply: { file: 'out/answer.wav', text: 'Yes we do have red shoes' } }), {
      id: 'dialogue',
      prompt: '',
      audio: { say: 'do you have red shoes', lang: 'en', provider: 'mock' },
      audio_reply: reply,
      assert: [{ type: 'audio', audio_check: 'input_intelligible' }, { type: 'audio', audio_check: 'transcript_contains', value: 'red shoes' }],
    });
    expect(seen.prompt).toBe('do you have red shoes');
    expect(r.status).toBe('pass');
  });

  it('a check the voice engine does not know fails with the list of known ones', async () => {
    const r = await run(agent({}, 'x', { writeReply: { file: 'out/answer.wav', text: 'hello there' } }), { id: 'unk', prompt: 'p', audio_reply: reply, assert: [{ type: 'audio', audio_check: 'no_such_check' }] });
    expect(find(r, 'audio:no_such_check').passed).toBe(false);
    expect(find(r, 'audio:no_such_check').message).toContain('unknown assertion type');
  });
});

describe('stored for the run view', () => {
  it('keeps the spoken input and the audio the agent wrote, with what each says', async () => {
    const tc = {
      id: 'kept',
      prompt: '',
      audio: { say: 'What is seventeen plus twenty five', lang: 'en', provider: 'mock' },
      audio_reply: { file: 'out/answer.wav', provider: 'mock' },
      assert: [{ type: 'audio', audio_check: 'transcript_contains', value: 'forty two' }],
    } as unknown as TestCaseDef;
    const r = await run(agent({}, 'forty two', { writeReply: { file: 'out/answer.wav', text: 'forty two' } }), tc);
    expect(r.status).toBe('pass');
    const meta = readEvalAudioMeta(r.id);
    expect(meta).toMatchObject({ hasInput: true, hasReply: true });
    expect(meta?.input?.said).toBe('What is seventeen plus twenty five');
    expect(meta?.reply?.transcript).toBe('forty two');
  });
});
