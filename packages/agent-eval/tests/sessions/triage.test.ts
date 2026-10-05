import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { DEFAULT_THRESHOLDS, sanitizeThresholds } from '../../src/sessions/findings.js';
import { parseSession } from '../../src/sessions/parse.js';
import { maskSecretsInText, countRedactions } from '../../src/sessions/redact.js';
import { analyzeStored } from '../../src/sessions/service.js';
import { cleanTags, getSession, listSessions, projectKey, putSession, setTags } from '../../src/sessions/store.js';
import { applyTriage, clearTriage, loadTriage, setTriage, triageKey } from '../../src/sessions/triage.js';
import { generateEvalDrafts } from '../../src/sessions/evalgen.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const jsonReply = '{"status":"completed","a":1,"b":2}';

describe('triage of findings', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-triage-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const flawed = () => session('ses_flaw', [U('go'), A(jsonReply, { agent: 'orchestrator' })]);

  it('stores decisions per rule / agent / tool beside the sessions, replaces and clears them', () => {
    const e = setTriage(dir, key, { rule: 'final-reply-json', status: 'dismissed', note: ' ok\nby design ' }, () => '2026-10-05T10:00:00.000Z');
    expect(e).toMatchObject({ key: 'final-reply-json|*|*', status: 'dismissed', note: 'ok by design' });
    setTriage(dir, key, { rule: 'final-reply-json', status: 'accepted' });
    expect(loadTriage(dir, key)).toHaveLength(1);
    expect(loadTriage(dir, key)[0]!.status).toBe('accepted');
    setTriage(dir, key, { rule: 'tool-error', agent: 'team/analyzer', tool: 'bash', status: 'dismissed' });
    expect(loadTriage(dir, key).map((x) => x.key).sort()).toEqual(['final-reply-json|*|*', 'tool-error|team/analyzer|bash']);
    expect(clearTriage(dir, key, 'tool-error|team/analyzer|bash')).toBe(true);
    expect(clearTriage(dir, key, 'nope|*|*')).toBe(false);
    expect(() => setTriage(dir, key, { rule: '../x', status: 'dismissed' })).toThrow(/invalid rule/);
    expect(() => setTriage(dir, key, { rule: 'tool-error', status: 'maybe' as 'dismissed' })).toThrow(/status/);
  });

  it('a corrupt triage file is ignored, and the session list does not mistake the metadata for a session', () => {
    mkdirSync(join(dir, '_meta'), { recursive: true });
    writeFileSync(join(dir, '_meta', `${key}.triage.json`), '{ nope');
    expect(loadTriage(dir, key)).toEqual([]);
    setTriage(dir, key, { rule: 'tool-error', status: 'dismissed' });
    putSession(dir, key, flawed());
    expect(listSessions(dir, key).map((h) => h.id)).toEqual(['ses_flaw']);
  });

  it('dismissed findings leave the analysis (and the rule numbers) for good, accepted ones stay marked; the most specific decision wins', () => {
    const s = flawed();
    const plain = analyzeSessions([s]);
    expect(plain.findings.some((f) => f.rule === 'final-reply-json')).toBe(true);
    expect(plain.suppressed).toBe(0);

    const dismissed = analyzeSessions([s], { triage: [{ key: triageKey('final-reply-json'), rule: 'final-reply-json', status: 'dismissed', at: 'x' }] });
    expect(dismissed.findings.some((f) => f.rule === 'final-reply-json')).toBe(false);
    expect(dismissed.aggregate.rules.some((r) => r.rule === 'final-reply-json')).toBe(false);
    expect(dismissed.suppressed).toBeGreaterThan(0);
    expect(dismissed.sessions[0]!.findingIds.some((id) => id.startsWith('final-reply-json'))).toBe(false);

    const accepted = analyzeSessions([s], { triage: [{ key: triageKey('final-reply-json', 'orchestrator'), rule: 'final-reply-json', agent: 'orchestrator', status: 'accepted', note: 'known', at: 't' }] });
    expect(accepted.findings.find((f) => f.rule === 'final-reply-json')).toMatchObject({ triage: { status: 'accepted', note: 'known', at: 't' } });
    expect(accepted.suppressed).toBe(0);

    // decision for another agent does not apply; a broad dismissal loses against nothing, an agent-specific accept beats a global dismiss
    const other = applyTriage(plain.findings, [{ key: triageKey('final-reply-json', 'someone-else'), rule: 'final-reply-json', agent: 'someone-else', status: 'dismissed', at: 'x' }]);
    expect(other.suppressed).toEqual([]);
    const both = applyTriage(plain.findings, [
      { key: triageKey('final-reply-json'), rule: 'final-reply-json', status: 'dismissed', at: 'x' },
      { key: triageKey('final-reply-json', 'orchestrator'), rule: 'final-reply-json', agent: 'orchestrator', status: 'accepted', at: 'y' },
    ]);
    expect(both.kept.find((f) => f.rule === 'final-reply-json')?.triage?.status).toBe('accepted');
  });

  it('analyzeStored applies the stored decisions, so eval drafts are not built from dismissed false alarms', async () => {
    putSession(dir, key, flawed());
    const before = await analyzeStored(dir, key, { ids: ['ses_flaw'] });
    const draftBefore = generateEvalDrafts(before.sessions, before.analysis.findings)[0]!;
    expect(draftBefore.spec.test_cases[0]!.assert).toContainEqual({ type: 'not_contains', value: '{"status":' });
    setTriage(dir, key, { rule: 'final-reply-json', status: 'dismissed' });
    const after = await analyzeStored(dir, key, { ids: ['ses_flaw'] });
    expect(after.analysis.findings.some((f) => f.rule === 'final-reply-json')).toBe(false);
    const draftAfter = generateEvalDrafts(after.sessions, after.analysis.findings)[0]!;
    expect(draftAfter.spec.test_cases[0]!.assert).not.toContainEqual({ type: 'not_contains', value: '{"status":' });
  });
});

describe('tags', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-tags-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('normalises tags, shows them in the list, keeps them across a re-import and clears them with an empty list', () => {
    expect(cleanTags(['Before Fix', 'before-fix', 'v2!', '', 'ŁÓDŹ', 'x'.repeat(100)])).toEqual(['before-fix', 'v2', 'd', 'x'.repeat(40)]);
    expect(cleanTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(12);
    putSession(dir, key, session('ses_t', [U('a'), A('b')]));
    expect(setTags(dir, key, 'ses_t', ['A', 'b'])).toBe(true);
    expect(setTags(dir, key, 'ses_none', ['a'])).toBe(false);
    expect(listSessions(dir, key)[0]!.tags).toEqual(['a', 'b']);
    putSession(dir, key, session('ses_t', [U('a'), A('b')]));
    expect(getSession(dir, key, 'ses_t')!.tags).toEqual(['a', 'b']);
    setTags(dir, key, 'ses_t', []);
    expect(getSession(dir, key, 'ses_t')!.tags).toBeUndefined();
  });
});

describe('thresholds and redaction counter', () => {
  it('sanitizeThresholds keeps known positive numbers and reports everything else instead of applying it', () => {
    const r = sanitizeThresholds({ largeToolOutputChars: 50_000, typo: 1, repeatedCall: 0, slowTurnMs: 'fast', pingPongCycles: 4 });
    expect(r.thresholds).toEqual({ largeToolOutputChars: 50_000, pingPongCycles: 4 });
    expect(r.ignored.map((x) => x.split(' ')[0]).sort()).toEqual(['repeatedCall', 'slowTurnMs', 'typo']);
    expect(sanitizeThresholds(undefined)).toEqual({ thresholds: {}, ignored: [] });
    expect(sanitizeThresholds([1]).ignored).toHaveLength(1);
  });

  it('a project threshold changes what is found: a raised limit silences large-tool-output', async () => {
    const big = session('ses_big', [U('go'), A('', { agent: 'x', tools: [{ tool: 'read', input: { f: 'a' }, output: 'x'.repeat(25_000) }] }), A('done')]);
    expect(analyzeSessions([big]).findings.some((f) => f.rule === 'large-tool-output')).toBe(true);
    expect(analyzeSessions([big], { thresholds: { largeToolOutputChars: 30_000 } }).findings.some((f) => f.rule === 'large-tool-output')).toBe(false);
    expect(DEFAULT_THRESHOLDS.largeToolOutputChars).toBe(20_000);
  });

  it('counts masked secrets while parsing, never storing the values; nested counters do not leak', () => {
    const key1 = 'sk-ant-abcdefghijklmnopqrstuvwx';
    const s = session('ses_secret', [U(`my key is ${key1}`), A('ok', { tools: [{ tool: 'bash', input: { command: 'echo' }, output: 'token=abcdefgh12345678 and AKIAABCDEFGHIJKLMNOP' }] })]);
    expect(s.redactions).toBe(3);
    expect(JSON.stringify(s)).not.toContain(key1);
    expect(session('ses_plain', [U('hi'), A('hello')]).redactions).toBeUndefined();
    const { count } = countRedactions(() => { maskSecretsInText('sk-ant-abcdefghijklmnopqrstuvwx'); return countRedactions(() => maskSecretsInText('sk-ant-zzzzzzzzzzzzzzzzzzzzzz')).count; });
    expect(count).toBe(1);
  });
});
