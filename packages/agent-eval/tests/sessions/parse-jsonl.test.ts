import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectSessionFormat, parseSession } from '../../src/sessions/parse.js';
import { parseClaudeJsonl } from '../../src/sessions/parse-claude.js';
import { activeBranch, parsePiJsonl } from '../../src/sessions/parse-pi.js';
import { readJsonl } from '../../src/sessions/session-build.js';
import { extractCandidates } from '../../src/train/wizard.js';

const here = dirname(fileURLToPath(import.meta.url));
// secret-looking strings are put together here, never stored in the repository (a scanner cannot tell a test key from a real one)
const FAKE_ANTHROPIC_KEY = ['sk-ant-', 'api03-', 'ABCDEFGHIJKLMNOPQRSTUV123456'].join('');
const FAKE_GITHUB_TOKEN = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('');
const fixture = (name: string): string => readFileSync(join(here, 'fixtures', name), 'utf-8').replaceAll('__FAKE_ANTHROPIC_KEY__', FAKE_ANTHROPIC_KEY).replaceAll('__FAKE_GITHUB_TOKEN__', FAKE_GITHUB_TOKEN);
const CLAUDE = fixture('claude-code.session.jsonl');
const PI = fixture('pi.session.jsonl');

describe('format detection', () => {
  it('recognises each source and still tells an OpenCode export apart', () => {
    expect(detectSessionFormat(CLAUDE)).toBe('claude-jsonl');
    expect(detectSessionFormat(PI)).toBe('pi-jsonl');
    const openCode = JSON.stringify({ info: { id: 'ses_1', title: 't' }, messages: [] }, null, 2);
    expect(detectSessionFormat(openCode)).toBe('json');
    expect(detectSessionFormat('# Title\n\n**Session ID:** ses_1\n')).toBe('markdown');
    expect(detectSessionFormat('{"a":1}\n{"b":2}\n')).toBeUndefined();
    expect(detectSessionFormat('')).toBeUndefined();
    expect(() => parseSession('{"a":1}\n{"b":2}\n')).toThrow(/Claude Code session \(.jsonl\) or a Pi session/);
  });
  it('parseSession dispatches on the format and counts masked secrets', () => {
    expect(parseSession(CLAUDE)).toMatchObject({ source: 'claude-jsonl', id: 'cc-session-1' });
    expect(parseSession(PI)).toMatchObject({ source: 'pi-jsonl', id: 'pi-session-1' });
    expect(parseSession(CLAUDE).redactions).toBeGreaterThan(0);
    expect(parseSession(PI).redactions).toBeGreaterThan(0);
  });
  it('reads JSON lines and counts what is not JSON instead of failing', () => {
    expect(readJsonl('{"a":1}\n\nnot json\n[1]\n{"b":2}')).toEqual({ entries: [{ a: 1 }, { b: 2 }], skipped: 2 });
  });
});

describe('Claude Code adapter', () => {
  const s = parseClaudeJsonl(CLAUDE);

  it('merges the lines of one assistant message and attaches tool results to their calls', () => {
    expect(s.turns.map((t) => `${t.role}:${t.text.slice(0, 22)}`)).toEqual([
      'user:Add a retry to the ord',
      'assistant:I will read the client',
      'assistant:',
      'assistant:',
      'assistant:Added a retry with a f',
      "user:No, that's not what I ",
    ]);
    const first = s.turns[1]!;
    expect(first.toolCalls).toHaveLength(1);
    expect(first.toolCalls[0]).toMatchObject({ tool: 'Read', status: 'completed', outputText: expect.stringContaining('export class Client') });
    expect(first.reasoningChars).toBeGreaterThan(0);
    expect(first.finish).toBe('tool_use');
  });

  it('maps a skill and a delegation to the names the rest of agent-eval uses', () => {
    const calls = s.turns.flatMap((t) => t.toolCalls);
    expect(calls.find((c) => c.skill)).toMatchObject({ tool: 'skill', skill: 'retry-patterns', status: 'completed', outputText: 'Launching skill: retry-patterns' });
    expect(calls.find((c) => c.subagent)).toMatchObject({ tool: 'task', subagent: 'reviewer', status: 'error' });
  });

  it('counts the usage of a message once, not once per line', () => {
    expect(s.turns[1]!.tokens).toEqual({ input: 120, output: 30, reasoning: 20, cacheRead: 500, cacheWrite: 10 });
    expect(s.totals.tokens.input).toBe(120 + 200 + 210 + 300);
  });

  it('leaves out bookkeeping, side chains, meta lines and a cut last line, and says so', () => {
    const all = JSON.stringify(s.turns);
    expect(all).not.toContain('side chain thought');
    expect(all).not.toContain('meta line that must not');
    expect(s.warnings.join(' ')).toMatch(/1 line\(s\) were not valid JSON/);
    expect(s.warnings.join(' ')).toMatch(/1 entry of subagent side chains/);
    expect(s.warnings.join(' ')).toMatch(/unrecognised entry types ignored: brand-new-entry-type/);
  });

  it('masks secrets and keeps the session facts', () => {
    expect(s.turns[0]!.text).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(s).toMatchObject({ id: 'cc-session-1', source: 'claude-jsonl', directory: '/work/shop', model: 'claude-sonnet-5-5', title: expect.stringContaining('Add a retry') });
    expect(s.totals).toMatchObject({ turns: 6, toolCalls: 3 });
    expect(s.createdAt).toBe(Date.parse('2026-10-19T10:00:00.000Z'));
  });

  it('refuses a file that is not a session', () => {
    expect(() => parseClaudeJsonl('{"x":1}\n{"y":2}')).toThrow(/not a Claude Code session/);
    expect(() => parseClaudeJsonl('{"type":"mode","sessionId":"s"}')).toThrow(/no readable user\/assistant messages/);
  });

  it('a string content and a block list both give the person\'s words', () => {
    const blocks = '{"type":"user","sessionId":"s","message":{"role":"user","content":[{"type":"text","text":"Hello there"}]},"uuid":"1"}\n{"type":"assistant","sessionId":"s","message":{"id":"m","role":"assistant","content":[{"type":"text","text":"Hi"}]},"uuid":"2"}';
    expect(parseClaudeJsonl(blocks).turns.map((t) => t.text)).toEqual(['Hello there', 'Hi']);
  });
});

describe('Pi adapter', () => {
  const s = parsePiJsonl(PI);

  it('reads the active branch and leaves the abandoned one out, saying so', () => {
    expect(s.turns.map((t) => `${t.role}:${t.text.slice(0, 20)}`)).toEqual(['user:Why does the order e', 'assistant:I will check the log', 'assistant:The log file does no']);
    expect(JSON.stringify(s.turns)).not.toContain('abandoned branch');
    expect(s.warnings.join(' ')).toMatch(/1 entry on other branches/);
  });

  it('answers a tool call with its result by id and keeps the error', () => {
    const call = s.turns[1]!.toolCalls[0]!;
    expect(call).toMatchObject({ id: 'call_1', tool: 'bash', status: 'error', input: { command: 'tail -n 50 export.log' } });
    expect(call.outputText).toContain('No such file');
    expect(s.turns[1]!.reasoningChars).toBeGreaterThan(0);
    expect(s.turns[1]!.finish).toBe('toolUse');
  });

  it('takes usage and cost, the model of each answer, and the session facts', () => {
    expect(s.turns[1]).toMatchObject({ model: 'MiniMax-M3', provider: 'minimax', cost: 0.003, tokens: { input: 1000, output: 80, reasoning: 40, cacheRead: 400, cacheWrite: 0 } });
    expect(s.totals.cost).toBeCloseTo(0.005);
    expect(s).toMatchObject({ id: 'pi-session-1', source: 'pi-jsonl', directory: '/work/shop', model: 'MiniMax-M3', totals: { turns: 3, toolCalls: 1 } });
  });

  it('leaves out the system prompt and masks secrets', () => {
    expect(JSON.stringify(s.turns)).not.toContain('preamble');
    expect(s.turns[0]!.text).not.toContain(FAKE_GITHUB_TOKEN);
  });

  it('refuses a file without the session header, and reads a linear log in file order', () => {
    expect(() => parsePiJsonl('{"type":"message","message":{"role":"user","content":"x"}}')).toThrow(/not a Pi session/);
    const linear = '{"type":"session","version":1,"id":"p","cwd":"/x","timestamp":"2026-10-02T09:35:03.820Z"}\n{"type":"message","message":{"role":"user","content":[{"type":"text","text":"first question"}],"timestamp":1}}\n{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"answer"}],"model":"m","timestamp":2}}';
    expect(parsePiJsonl(linear).turns.map((t) => t.text)).toEqual(['first question', 'answer']);
  });

  it('activeBranch walks from the last entry to the root', () => {
    const e = (id: string, parentId: string | null) => ({ type: 'message', id, parentId });
    const { branch, otherBranches } = activeBranch([{ type: 'session' }, e('1', null), e('2', '1'), e('x', '1'), e('3', '2')]);
    expect(branch.map((b) => b['id'])).toEqual(['1', '2', '3']);
    expect(otherBranches).toBe(1);
  });
});

describe('both feed the test-creation wizard', () => {
  it('a Claude Code session becomes a candidate with what the agent used and the user\'s correction', () => {
    const [c] = extractCandidates([parseSession(CLAUDE)]);
    expect(c).toMatchObject({ sessionId: 'cc-session-1', skills: ['retry-patterns'], subagents: ['reviewer'] });
    expect(c!.tools).toEqual(['Read']);
    expect(c!.prompt).toContain('Add a retry to the order service client');
    expect(c!.prompt).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(c!.signals.map((x) => x.kind)).toEqual(expect.arrayContaining(['user-corrected', 'tool-error', 'skill-loaded', 'subagents-used']));
    expect(c!.finalReply).toContain('fixed delay');
  });
  it('a Pi session becomes a candidate too', () => {
    const [c] = extractCandidates([parseSession(PI)]);
    expect(c).toMatchObject({ sessionId: 'pi-session-1', tools: ['bash'] });
    expect(c!.signals.map((x) => x.kind)).toContain('tool-error');
  });
});
