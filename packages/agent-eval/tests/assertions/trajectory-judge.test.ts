import { describe, it, expect } from 'vitest';
import {
  assertTrajectoryJudge,
  buildTrajectoryJudgePrompt,
  parseTrajectoryVerdict,
} from '../../src/assertions/trajectory-judge.js';
import { TRAJECTORY_PROMPTS } from '../../src/assertions/prompts/index.js';
import type { Judge } from '../../src/assertions/judge.js';
import type { TraceEntry } from '../../src/types.js';

function judge(response: string, seen: string[] = []): Judge {
  return {
    evaluate: async (prompt) => {
      seen.push(prompt);
      return response;
    },
  };
}

const trace: TraceEntry[] = [
  { timestamp: 0, duration: 0, type: 'tool_call', name: 'task', input: '{"subagent_type":"calc-helper"}' },
  { timestamp: 0, duration: 0, type: 'subagent', name: 'calc-helper', agent: 'calc-helper', parentAgent: 'orchestrator', input: '17 + 25', output: '42' },
];

describe('buildTrajectoryJudgePrompt', () => {
  it('includes rubric, transcript, final output and the verdict schema', () => {
    const prompt = buildTrajectoryJudgePrompt('42 DONE', trace, { rubric: 'Must delegate arithmetic.' }, 'orchestrator');
    expect(prompt).toContain('Must delegate arithmetic.');
    expect(prompt).toContain('[orchestrator] delegate → calc-helper');
    expect(prompt).toContain('<final_output>\n42 DONE');
    expect(prompt).toContain('"violations": string[]');
    expect(prompt).not.toContain('<reference_trajectory>');
  });

  it('adds the reference steps and switches prompt family by criteria', () => {
    const prompt = buildTrajectoryJudgePrompt('x', trace, {
      rubric: 'r',
      reference: ['delegate to calc-helper', 'report result'],
      criteria: 'plan-adherence',
    });
    expect(prompt).toContain('<reference_trajectory>\n1. delegate to calc-helper\n2. report result');
    expect(prompt).toContain('adhered to its plan');
  });

  it('exposes all four openevals-style families', () => {
    expect(Object.keys(TRAJECTORY_PROMPTS).sort()).toEqual(['accuracy', 'correctness', 'laziness', 'plan-adherence']);
    for (const build of Object.values(TRAJECTORY_PROMPTS)) {
      const text = build({ transcript: 'T', output: 'O', rubric: 'R' });
      expect(text).toContain('<trajectory>\nT');
      expect(text).toContain('"score": number');
    }
  });
});

describe('parseTrajectoryVerdict', () => {
  it('clamps score, keeps pass, filters violations', () => {
    expect(parseTrajectoryVerdict({ score: 1.4, pass: true, reason: 'ok', violations: ['a', 2] })).toEqual({
      score: 1,
      pass: true,
      reason: 'ok',
      violations: ['a'],
    });
  });
  it('derives pass from score when the model omits it, and rejects non-verdicts', () => {
    expect(parseTrajectoryVerdict({ score: 0.3 })?.pass).toBe(false);
    expect(parseTrajectoryVerdict({ score: 0.8 })?.pass).toBe(true);
    expect(parseTrajectoryVerdict({ hello: 'world' })).toBeNull();
    expect(parseTrajectoryVerdict(null)).toBeNull();
  });
});

describe('assertTrajectoryJudge', () => {
  it('passes on a passing verdict and records the verdict JSON', async () => {
    const r = await assertTrajectoryJudge('42 DONE', trace, { rubric: 'delegates' }, {
      judge: judge('```json\n{"score":0.9,"pass":true,"reason":"delegated at step 2","violations":[]}\n```'),
      rootAgent: 'orchestrator',
    });
    expect(r.passed).toBe(true);
    expect(r.type).toBe('trajectory-judge');
    expect(JSON.parse(r.actual!)).toMatchObject({ score: 0.9, pass: true });
  });

  it('fails with reason and violations when the judge fails it', async () => {
    const r = await assertTrajectoryJudge('42', trace, { rubric: 'r' }, {
      judge: judge('{"score":0.2,"pass":false,"reason":"did the math itself","violations":["no delegation","no DONE"]}'),
    });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('score 0.20');
    expect(r.message).toContain('did the math itself');
    expect(r.message).toContain('- no delegation');
  });

  it('lets threshold override the judge pass flag in both directions', async () => {
    const low = await assertTrajectoryJudge('x', trace, { rubric: 'r', threshold: 0.95 }, {
      judge: judge('{"score":0.9,"pass":true,"reason":"","violations":[]}'),
    });
    expect(low.passed).toBe(false);
    const high = await assertTrajectoryJudge('x', trace, { rubric: 'r', threshold: 0.5 }, {
      judge: judge('{"score":0.6,"pass":false,"reason":"","violations":[]}'),
    });
    expect(high.passed).toBe(true);
  });

  it('fails clearly without a judge, with an empty rubric, on judge errors and on unparsable output', async () => {
    expect((await assertTrajectoryJudge('x', trace, { rubric: 'r' })).message).toMatch(/requires an OpenCode judge/);
    expect((await assertTrajectoryJudge('x', trace, { rubric: ' ' }, { judge: judge('{}') })).message).toMatch(/requires rubric/);
    const failing: Judge = { evaluate: async () => { throw new Error('boom'); } };
    expect((await assertTrajectoryJudge('x', trace, { rubric: 'r' }, { judge: failing })).message).toMatch(/call failed: boom/);
    expect((await assertTrajectoryJudge('x', trace, { rubric: 'r' }, { judge: judge('no json here') })).message).toMatch(/could not parse/);
  });

  it('passes the per-assertion model to the judge and respects max_chars', async () => {
    const seen: string[] = [];
    let model: string | undefined;
    const j: Judge = {
      evaluate: async (prompt, opts) => {
        seen.push(prompt);
        model = opts?.model;
        return '{"score":1,"pass":true,"reason":"","violations":[]}';
      },
    };
    const big: TraceEntry[] = Array.from({ length: 50 }, (_, i) => ({
      timestamp: 0, duration: 0, type: 'tool_call' as const, name: `t${i}`, input: 'i'.repeat(400),
    }));
    await assertTrajectoryJudge('x', big, { rubric: 'r', model: 'opencode/gpt-5.5', max_chars: 3_000 }, { judge: j });
    expect(model).toBe('opencode/gpt-5.5');
    const transcript = seen[0]!.split('<trajectory>')[1]!.split('</trajectory>')[0]!;
    expect(transcript.length).toBeLessThanOrEqual(3_100);
    expect(transcript).toMatch(/omitted/);
  });
});
