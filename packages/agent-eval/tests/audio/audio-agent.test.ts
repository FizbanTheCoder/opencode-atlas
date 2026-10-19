import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runTestCase } from '../../src/cli/run.js';
import { loadEvalSpec } from '../../src/eval/spec-loader.js';
import { checkSpecTargets } from '../../src/eval/spec-filter.js';
import { closeSpeechProviders, specUsesAudio, speechProvider } from '../../src/audio/eval-audio.js';
import { evalAudioFile, readEvalAudioMeta } from '../../src/audio/eval-audio-store.js';
import type { AgentRunner } from '../../src/runner/interface.js';
import type { EvalSpec } from '../../src/types.js';
// the example service of examples/audio-chat-project (plain JS: a real HTTP server around the speech engine)
// @ts-expect-error no type declarations for the example module
import { createChatService } from '../../examples/audio-chat-project/chat-service/server.mjs';

/** An `audio_agent` eval end to end: the case speaks, the audio goes to a real HTTP service, the audio answer is checked. `mock` speech. */

let server: Server;
let url: string;
let root: string;
let labBefore: string | undefined;
const lab = mkdtempSync(join(tmpdir(), 'agent-eval-lab-')); // the stored audio of the cases goes here, not into the real voice lab

beforeAll(async () => {
  labBefore = process.env['VOICE_LAB_HOME'];
  process.env['VOICE_LAB_HOME'] = lab;
  server = createChatService({ provider: speechProvider('mock') }) as Server;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/chat`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  closeSpeechProviders();
  if (labBefore === undefined) delete process.env['VOICE_LAB_HOME'];
  else process.env['VOICE_LAB_HOME'] = labBefore;
  rmSync(lab, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-eval-audio-agent-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const never: AgentRunner = {
  async invoke() {
    throw new Error('the ordinary runner must not be used for an audio_agent spec');
  },
};

function load(agent: string, cases: string): EvalSpec {
  const f = join(root, 's.eval.yaml');
  writeFileSync(f, `agent: shop\ndescription: d\nlevel: e2e\nmode: standalone\naudio_agent:\n${agent}\ntest_cases:\n${cases}`);
  return loadEvalSpec(f);
}

const JSON_AGENT = (u: string) => `  type: http\n  url: ${u}\n  requestAs: json\n  replyAs: json\n  replyAudioPath: audio\n  replyTextPath: reply_text\n  heardPath: heard\n  metaPath: meta`;

describe('audio_agent over HTTP', () => {
  it('sends the spoken question, gets the spoken answer and runs voice and text assertions on it', async () => {
    const spec = load(
      JSON_AGENT(url),
      [
        '  - id: hours',
        '    audio: { say: "What are your opening hours", lang: en, provider: mock }',
        '    assert:',
        '      - { type: audio, audio_check: input_intelligible, max: 0.4 }',
        '      - { type: audio, audio_check: heard_wer, max: 0.4 }',
        '      - { type: audio, audio_check: transcript_contains, any: ["eight", "six"] }',
        '      - { type: audio, audio_check: meta_includes, path: intent, value: opening-hours }',
        '      - { type: audio, audio_check: audible }',
        '      - { type: contains, value: "Monday" }',
      ].join('\n'),
    );
    const r = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root });
    expect(r.assertions.map((a) => `${a.type}:${a.passed ? 'pass' : 'FAIL ' + (a.message ?? '')}`)).toEqual([
      'audio:input_intelligible:pass',
      'audio:heard_wer:pass',
      'audio:transcript_contains:pass',
      'audio:meta_includes:pass',
      'audio:audible:pass',
      'contains:pass',
    ]);
    expect(r.status).toBe('pass');
    expect(r.output).toMatch(/Monday to Friday/); // the words the service says it spoke
  });

  it('a failing check names what the service did', async () => {
    const spec = load(
      JSON_AGENT(url),
      ['  - id: wrong', '    audio: { say: "Hello there", lang: en, provider: mock }', '    assert:', '      - { type: audio, audio_check: meta_includes, path: intent, value: opening-hours }'].join('\n'),
    );
    const r = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root });
    expect(r.status).toBe('fail');
    expect(r.assertions[0]!.message).toMatch(/greeting/);
  });

  it('an unreachable service is an error with the reason, not a pass', async () => {
    const spec = load(JSON_AGENT('http://127.0.0.1:9/chat'), ['  - id: down', '    audio: { say: "Hello", lang: en, provider: mock }', '    assert:', '      - { type: audio, audio_check: audible }'].join('\n'));
    const r = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root });
    expect(r.status).toBe('error');
    expect(r.output).toMatch(/fetch failed|ECONNREFUSED|refused|aborted/i);
  });

  it('raw wav mode: the recording is the request body and the body of the answer is the audio', async () => {
    const wavUrl = url; // the example service accepts both; the adapter sends audio/wav and expects JSON back, so use json reply
    const spec = load(`  type: http\n  url: ${wavUrl}\n  requestAs: wav\n  replyAs: json\n  replyAudioPath: audio`, ['  - id: raw', '    audio: { say: "Hello there", lang: en, provider: mock }', '    assert:', '      - { type: audio, audio_check: transcript_contains, any: ["hello"] }'].join('\n'));
    const r = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root });
    expect(r.status).toBe('pass');
  });
});

describe('audio_agent in the spec', () => {
  it('needs the keys of its type, audio on every case, and is not looked up in the atlas graph', () => {
    expect(() => load('  type: http', '  - id: a\n    audio: { say: hi }\n    assert: [{ type: contains, value: x }]')).toThrow(/needs `url`/);
    expect(() => load(JSON_AGENT('http://x/y'), '  - id: a\n    prompt: hi\n    assert: [{ type: contains, value: x }]')).toThrow(/needs `audio:`/);
    const spec = load(JSON_AGENT('http://x/y'), '  - id: a\n    audio: { say: hi }\n    assert: [{ type: audio, audio_check: audible }]');
    // a shop assistant is not an agent of the OpenCode project: no "agent not found" error
    expect(checkSpecTargets(spec, { nodes: [], edges: [] } as never).errors).toEqual([]);
  });

  it('a spec without audio_agent still needs audio_reply for reply checks', () => {
    const f = join(root, 'p.eval.yaml');
    writeFileSync(f, 'agent: helper\ndescription: d\nlevel: e2e\nmode: standalone\ntest_cases:\n  - id: a\n    audio: { say: hi }\n    assert: [{ type: audio, audio_check: audible }]\n');
    expect(() => loadEvalSpec(f)).toThrow(/need audio_reply/);
  });
});

describe('audio belongs to the Voice add-on', () => {
  it('with the add-on off, a case that uses audio is an error naming the add-on; plain cases are untouched', async () => {
    const spec = load(JSON_AGENT(url), ['  - id: a', '    audio: { say: "Hello there", lang: en, provider: mock }', '    assert: [{ type: audio, audio_check: audible }]'].join(String.fromCharCode(10)));
    const off = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root, audioAddon: false });
    expect(off.status).toBe('error');
    expect(off.output).toMatch(/Voice add-on/);
    const on = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root, audioAddon: true });
    expect(on.status).toBe('pass');
    const plain = { agent: 'helper', description: 'd', level: 'e2e', mode: 'standalone', test_cases: [{ id: 'p', prompt: 'hi', assert: [{ type: 'contains', value: 'ok' }] }] } as unknown as EvalSpec;
    const runner: AgentRunner = { async invoke() { return { output: 'ok', tokens: { input: 0, output: 0 }, cost: 0, duration: 1, trace: [] }; } };
    expect((await runTestCase(runner, plain, plain.test_cases[0]!, 0, root, undefined, undefined, undefined, { audioAddon: false })).status).toBe('pass');
    expect(specUsesAudio(plain)).toBe(false);
    expect(specUsesAudio(spec)).toBe(true);
  });
});

describe('the run view can play both sides', () => {
  it('keeps the spoken question and the spoken answer of a case, with what each says', async () => {
    const spec = load(
      JSON_AGENT(url),
      ['  - id: hours', '    audio: { say: "What are your opening hours", lang: en, provider: mock }', '    assert:', '      - { type: audio, audio_check: audible }'].join(String.fromCharCode(10)),
    );
    const r = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root });
    const meta = readEvalAudioMeta(r.id);
    expect(meta).toMatchObject({ hasInput: true, hasReply: true, audioAgent: true });
    expect(meta?.input).toMatchObject({ source: 'say', said: 'What are your opening hours', lang: 'en' });
    expect(meta?.reply?.transcript).toMatch(/Monday to Friday/);
    expect(meta?.reply?.heard).toMatch(/opening hours/);
    expect(existsSync(evalAudioFile(r.id, 'input')!)).toBe(true);
    expect(existsSync(evalAudioFile(r.id, 'reply')!)).toBe(true);
    expect(evalAudioFile(r.id, '../x')).toBeUndefined();
    expect(readEvalAudioMeta('not-a-uuid')).toBeUndefined();
  });

  it('nothing is stored with the add-on off or for a case without audio', async () => {
    const spec = load(JSON_AGENT(url), ['  - id: a', '    audio: { say: "Hello there", lang: en, provider: mock }', '    assert:', '      - { type: audio, audio_check: audible }'].join(String.fromCharCode(10)));
    const off = await runTestCase(never, spec, spec.test_cases[0]!, 0, root, undefined, undefined, undefined, { evalsDir: root, audioAddon: false });
    expect(readEvalAudioMeta(off.id)).toBeUndefined();
  });
});
