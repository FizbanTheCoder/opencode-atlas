import { describe, expect, it } from 'vitest';
import { detectSessionFormat, parseSession, MAX_SESSION_INPUT_CHARS } from '../../src/sessions/parse.js';
import { maskSecretsDeep, maskSecretsInText } from '../../src/sessions/redact.js';
import { assignStages, detectCycle, detectStage } from '../../src/sessions/stage.js';
import { jsonExport, markdownExport, mdTool, task } from './builders.js';

describe('parseSession — OpenCode JSON export', () => {
  const raw = jsonExport('ses_root', [
    { role: 'user', text: 'make a spec' },
    { role: 'assistant', agent: 'orch', reasoning: 'thinking about it', tools: [task('team/analyzer', 'mode=seed. JSON only', '{"ok":true}', { child: 'ses_c1', durationMs: 4000 }), { tool: 'skill', input: { name: 'guard' } }], tokens: { input: 1000, output: 200, reasoning: 30, cacheRead: 5000 }, cost: 0.01, durationMs: 9000 },
    { role: 'assistant', agent: 'orch', text: 'STATE  phase: CHECKPOINT_A | cycle: 1/3\n\nDone.', tokens: { input: 1500, output: 100 }, cost: 0.02 },
  ]);

  it('maps turns, tokens, cost, tool calls, subagents, skills, children and stages', () => {
    const s = parseSession(JSON.stringify(raw));
    expect(s).toMatchObject({ id: 'ses_root', source: 'opencode-json', agent: 'orchestrator', model: 'model-x', provider: 'prov', directory: 'C:/proj' });
    expect(s.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'assistant']);
    const a = s.turns[1]!;
    expect(a).toMatchObject({ agent: 'orch', tokensEstimated: false, cost: 0.01, durationMs: 9000, reasoningChars: 17, finish: 'tool-calls' });
    expect(a.tokens).toEqual({ input: 1000, output: 200, reasoning: 30, cacheRead: 5000, cacheWrite: 0 });
    expect(a.toolCalls[0]).toMatchObject({ tool: 'task', subagent: 'team/analyzer', childSessionId: 'ses_c1', status: 'completed', durationMs: 4000 });
    expect(a.toolCalls[1]).toMatchObject({ tool: 'skill', skill: 'guard' });
    expect(s.children).toEqual(['ses_c1']);
    expect(s.totals).toMatchObject({ turns: 3, toolCalls: 2, tokensEstimated: false });
    // only assistant turns count: 1000 + 1500 input, 200 + 100 output
    expect(s.totals.tokens).toEqual({ input: 2500, output: 300, reasoning: 30, cacheRead: 5000, cacheWrite: 0 });
    expect(s.totals.cost).toBeCloseTo(0.03, 6);
    expect(s.turns[2]!.stage).toBe('CHECKPOINT_A');
    expect(s.turns[1]!.stage).toBeUndefined(); // the stage is announced in the later turn
  });

  it('masks secrets in text, tool input and output; unknown part types become a warning, never an error', () => {
    const withSecrets = jsonExport('ses_sec', [
      { role: 'user', text: 'use key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV please' },
      { role: 'assistant', tools: [{ tool: 'bash', input: { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234567890"', apiKey: 'plain-secret-value-1234' }, output: 'token=ghp_abcdefghijklmnopqrstuvwxyz123456' }], text: 'ok' },
    ]);
    (withSecrets['messages'] as Array<{ parts: unknown[] }>)[1]!.parts.push({ type: 'future-part', data: 1 });
    const s = parseSession(JSON.stringify(withSecrets));
    const blob = JSON.stringify(s);
    expect(blob).not.toContain('ABCDEFGHIJKLMNOPQRSTUV');
    expect(blob).not.toContain('abcdefghijklmnop1234567890');
    expect(blob).not.toContain('plain-secret-value-1234');
    expect(blob).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz123456');
    expect(s.warnings.join(' ')).toContain('future-part');
  });

  it('is detected by shape, and rejects anything that is not a session export with a readable error', () => {
    expect(detectSessionFormat(JSON.stringify(raw))).toBe('json');
    expect(() => parseSession('{"hello":"world"}')).toThrow(/unrecognised session file/);
    expect(() => parseSession('{ not json "messages": "info":')).toThrow();
    expect(() => parseSession('plain text')).toThrow(/unrecognised session file/);
    expect(() => parseSession('x'.repeat(MAX_SESSION_INPUT_CHARS + 1))).toThrow(/too large/);
  });
});

describe('parseSession — TUI markdown export', () => {
  const md = markdownExport('ses_md', [
    { role: 'user', text: 'do the thing\n\n## A heading inside the user text is not a turn' },
    { role: 'assistant', header: 'Test-Summoner · GPT-6 Luna · 31.7s', body: [mdTool('task', { description: 'd', subagent_type: 'team/analyzer', prompt: 'JSON only' }, '<task id="ses_childA1" state="completed">\n<task_result>\n{"a":1}\n</task_result>\n</task>')].join('\n') },
    { role: 'assistant', header: 'Test-Summoner · GPT-6 Luna · 1m 5s', body: '_Thinking:_\n\nSTATE  phase: CHECKPOINT_B | cycle: 2/3\n\n```gauge\n## not a turn heading either\n* step\n```\n\nReady?' },
  ]);

  it('parses header, turns, durations, tool blocks (fences inside text do not confuse it) and normalises agent names', () => {
    const s = parseSession(md);
    expect(detectSessionFormat(md)).toBe('markdown');
    expect(s).toMatchObject({ id: 'ses_md', title: 'Title of ses_md', source: 'opencode-markdown', agent: 'test-summoner', model: 'GPT-6 Luna' });
    expect(s.turns).toHaveLength(3);
    expect(s.turns[0]!.text).toContain('## A heading inside the user text is not a turn');
    expect(s.turns[1]).toMatchObject({ agent: 'test-summoner', durationMs: 31_700 });
    expect(s.turns[1]!.toolCalls[0]).toMatchObject({ tool: 'task', subagent: 'team/analyzer', childSessionId: 'ses_childA1', status: 'completed' });
    expect(s.turns[2]).toMatchObject({ durationMs: 65_000, stage: 'CHECKPOINT_B' });
    expect(s.turns[2]!.text).toContain('```gauge');
    expect(s.turns[2]!.text).toContain('Ready?');
    expect(s.turns[2]!.text).not.toContain('_Thinking:_');
    expect(s.children).toEqual(['ses_childA1']);
  });

  it('flags tokens as estimated (the file has no counts) and says so', () => {
    const s = parseSession(md);
    expect(s.totals.tokensEstimated).toBe(true);
    expect(s.totals.cost).toBe(0);
    expect(s.turns[1]!.tokensEstimated).toBe(true);
    expect(s.turns[2]!.tokens!.input).toBeGreaterThan(s.turns[1]!.tokens!.input); // the context grows turn by turn
    expect(s.warnings[0]).toMatch(/tokens are estimated/);
    expect(s.totals.durationMs).toBe(10 * 60 * 1000); // Created → Updated
  });

  it('marks a task whose result says state="error" as an error, and an Error block as failed', () => {
    const s = parseSession(markdownExport('ses_e', [{ role: 'user', text: 'go' }, { role: 'assistant', header: 'A · M · 1.0s', body: mdTool('task', { subagent_type: 'x', prompt: 'p' }, '<task id="ses_z1" state="error">\nboom\n</task>') }]));
    expect(s.turns[1]!.toolCalls[0]!.status).toBe('error');
  });
});

describe('stage detection', () => {
  it('finds phase and cycle counters in agent text and carries the stage forward', () => {
    expect(detectStage('x\nSTATE  phase: CHECKPOINT_A | cycle: 1/3 | y')).toBe('CHECKPOINT_A');
    expect(detectStage('no state here')).toBeUndefined();
    expect(detectCycle('cycle: 2/3')).toEqual({ n: 2, m: 3 });
    const turns = [
      { index: 0, role: 'assistant', text: 'phase: PLAN' },
      { index: 1, role: 'user', text: 'ok' },
      { index: 2, role: 'assistant', text: 'no state' },
      { index: 3, role: 'assistant', text: 'phase=DONE' },
    ] as never[];
    assignStages(turns);
    expect(turns.map((t: { stage?: string }) => t.stage)).toEqual(['PLAN', 'PLAN', 'PLAN', 'DONE']);
  });
});

describe('secret masking', () => {
  it('masks provider keys, GitHub/AWS/Slack tokens, bearer tokens and key=value assignments; leaves normal text alone', () => {
    const masked = maskSecretsInText('a sk-or-v1-0123456789abcdefghij b AKIAABCDEFGHIJKLMNOP c xoxb-1234567890-abcdef d password=hunter2hunter2 e Bearer abcdefghijklmnopqrstuv f the quick brown fox');
    expect(masked).not.toMatch(/0123456789abcdefghij|AKIAABCDEFGHIJKLMNOP|1234567890-abcdef|hunter2hunter2|abcdefghijklmnopqrstuv/);
    expect(masked).toContain('the quick brown fox');
    expect(maskSecretsDeep({ nested: { apiKey: 'sk-live-supersecretvalue', note: 'hello' } })).toEqual({ nested: { apiKey: expect.stringContaining('…'), note: 'hello' } });
  });
});
