import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { parseSession } from '../../src/sessions/parse.js';
import { analyzeStored, importText } from '../../src/sessions/service.js';
import { attachSession, getSession, labelSession, listSessions, loadWithDescendants, projectKey, putSession } from '../../src/sessions/store.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

describe('session names and subagent attachment', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-attach-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const seed = () => {
    putSession(dir, key, session('ses_parent', [U('go'), A('done', { tokens: { input: 1000, output: 100 } })]));
    putSession(dir, key, session('ses_child', [U('work'), A('ok', { agent: 'team/analyzer', tokens: { input: 4000, output: 400 } })], { agent: 'team/analyzer' }));
  };

  it('names a session (kept across re-imports, cleared with an empty name), shows the date added and the token count in the header', () => {
    seed();
    expect(labelSession(dir, key, 'ses_parent', '  run 1\n ')).toBe(true);
    expect(labelSession(dir, key, 'ses_none', 'x')).toBe(false);
    putSession(dir, key, session('ses_parent', [U('go'), A('done', { tokens: { input: 1000, output: 100 } })])); // same session exported again
    const h = listSessions(dir, key).find((x) => x.id === 'ses_parent')!;
    expect(h).toMatchObject({ label: 'run 1', tokens: 1100 });
    expect(h.importedAt).toBeGreaterThan(0);
    labelSession(dir, key, 'ses_parent', '');
    expect(getSession(dir, key, 'ses_parent')!.label).toBeUndefined();
    const { session: named } = importText(dir, key, JSON.stringify(jsonExport('ses_named', [U('a'), A('b')])), ' my name ');
    expect(named.label).toBe('my name');
  });

  it('attaching makes the session a subagent of another: one whole in the list and in the analysis; detaching undoes it; re-importing the parent keeps it', () => {
    seed();
    expect(listSessions(dir, key).filter((h) => h.root).map((h) => h.id).sort()).toEqual(['ses_child', 'ses_parent']);
    attachSession(dir, key, 'ses_child', 'ses_parent');
    expect(listSessions(dir, key).filter((h) => h.root).map((h) => h.id)).toEqual(['ses_parent']);
    expect(listSessions(dir, key).find((h) => h.id === 'ses_child')!.parentId).toBe('ses_parent');
    expect(loadWithDescendants(dir, key, ['ses_parent']).map((s) => s.id).sort()).toEqual(['ses_child', 'ses_parent']);
    const r = analyzeSessions(loadWithDescendants(dir, key, ['ses_parent']));
    expect(r.rootCount).toBe(1);
    expect(r.sessions.find((s) => s.id === 'ses_parent')!.withChildren).toMatchObject({ sessions: 2 });
    expect(r.aggregate.totals.tokens.input).toBe(5000);

    putSession(dir, key, session('ses_parent', [U('go'), A('done')])); // a fresh export without the link
    expect(getSession(dir, key, 'ses_parent')!.children).toEqual(['ses_child']);

    attachSession(dir, key, 'ses_child', undefined);
    expect(listSessions(dir, key).filter((h) => h.root)).toHaveLength(2);
    expect(getSession(dir, key, 'ses_parent')!.children).toEqual([]);
  });

  it('a session has one parent, cycles and self-attachment are refused, unknown ids are reported', () => {
    seed();
    putSession(dir, key, session('ses_other', [U('x'), A('y')]));
    attachSession(dir, key, 'ses_child', 'ses_parent');
    attachSession(dir, key, 'ses_child', 'ses_other'); // moves it
    expect(getSession(dir, key, 'ses_parent')!.children).toEqual([]);
    expect(getSession(dir, key, 'ses_other')!.children).toEqual(['ses_child']);
    expect(() => attachSession(dir, key, 'ses_other', 'ses_child')).toThrow(/own subagent/);
    expect(() => attachSession(dir, key, 'ses_parent', 'ses_parent')).toThrow(/its own subagent/);
    expect(() => attachSession(dir, key, 'ses_nope', 'ses_parent')).toThrow(/not found/);
    expect(() => attachSession(dir, key, 'ses_parent', 'ses_nope')).toThrow(/not found/);
    expect(() => attachSession(dir, key, '../x', 'ses_parent')).toThrow(/invalid session id/);
  });

  it('analyzeStored over an attached pair counts one root and reports the label', async () => {
    seed();
    attachSession(dir, key, 'ses_child', 'ses_parent');
    labelSession(dir, key, 'ses_parent', 'checkout flow');
    const { analysis } = await analyzeStored(dir, key, { ids: ['ses_parent'] });
    expect(analysis.rootCount).toBe(1);
    expect(analysis.sessions[0]).toMatchObject({ id: 'ses_parent', label: 'checkout flow' });
    expect(analysis.sessions[0]!.importedAt).toBeGreaterThan(0);
  });
});
