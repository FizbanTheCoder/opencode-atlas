import { describe, it, expect } from 'vitest';
import { parseModel, extractJson, type Judge } from '../../src/assertions/judge.js';
import { assertLlmJudge, buildJudgePrompt } from '../../src/assertions/llm-judge.js';

function fakeJudge(response: string): Judge {
  return { evaluate: async () => response };
}

describe('parseModel', () => {
  it('splits provider/model on the first slash', () => {
    expect(parseModel('opencode/gpt-5.5')).toEqual({ providerID: 'opencode', modelID: 'gpt-5.5' });
    expect(parseModel('anthropic/claude-sonnet-4-5')).toEqual({
      providerID: 'anthropic',
      modelID: 'claude-sonnet-4-5',
    });
  });

  it('returns undefined for missing or malformed input', () => {
    expect(parseModel(undefined)).toBeUndefined();
    expect(parseModel('')).toBeUndefined();
    expect(parseModel('gpt-5.5')).toBeUndefined();
    expect(parseModel('/model')).toBeUndefined();
    expect(parseModel('provider/')).toBeUndefined();
  });
});

describe('extractJson', () => {
  it('parses a bare JSON object', () => {
    expect(extractJson('{"pass": true}')).toEqual({ pass: true });
  });

  it('parses JSON wrapped in prose', () => {
    expect(extractJson('Sure! Here is the verdict: {"pass": false, "score": 0.2} — hope that helps'))
      .toEqual({ pass: false, score: 0.2 });
  });

  it('parses JSON inside code fences', () => {
    const text = 'Verdict:\n```json\n{"pass": true, "reason": "ok"}\n```';
    expect(extractJson(text)).toEqual({ pass: true, reason: 'ok' });
  });

  it('returns null when there is no JSON', () => {
    expect(extractJson('no json here')).toBeNull();
    expect(extractJson('')).toBeNull();
  });
});

describe('buildJudgePrompt', () => {
  it('embeds the rubric and output and asks for JSON', () => {
    const p = buildJudgePrompt('the answer', 'be concise');
    expect(p).toContain('be concise');
    expect(p).toContain('the answer');
    expect(p).toContain('"pass"');
  });
});

describe('assertLlmJudge', () => {
  it('fails when no judge is configured', async () => {
    const r = await assertLlmJudge('out', 'rubric');
    expect(r.passed).toBe(false);
    expect(r.message).toContain('requires an OpenCode judge');
  });

  it('passes on a positive verdict', async () => {
    const r = await assertLlmJudge('out', 'rubric', {
      judge: fakeJudge('{"pass": true, "score": 0.95, "reason": "great"}'),
    });
    expect(r.passed).toBe(true);
    expect(r.actual).toBe('great');
  });

  it('fails on a negative verdict and surfaces the reason', async () => {
    const r = await assertLlmJudge('out', 'rubric', {
      judge: fakeJudge('{"pass": false, "score": 0.1, "reason": "off-topic"}'),
    });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('off-topic');
  });

  it('falls back to score threshold when pass is absent', async () => {
    const yes = await assertLlmJudge('out', 'rubric', { judge: fakeJudge('{"score": 0.8}') });
    expect(yes.passed).toBe(true);
    const no = await assertLlmJudge('out', 'rubric', { judge: fakeJudge('{"score": 0.3}') });
    expect(no.passed).toBe(false);
  });

  it('fails when the response is not parseable JSON', async () => {
    const r = await assertLlmJudge('out', 'rubric', { judge: fakeJudge('looks good!') });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('could not parse');
  });

  it('fails gracefully when the judge throws', async () => {
    const throwing: Judge = { evaluate: async () => { throw new Error('server down'); } };
    const r = await assertLlmJudge('out', 'rubric', { judge: throwing });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('server down');
  });
});
