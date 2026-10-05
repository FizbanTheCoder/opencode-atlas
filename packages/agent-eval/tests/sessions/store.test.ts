import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importFromOpenCode, jsonFromExport, type ExportFn } from '../../src/sessions/import-opencode.js';
import { parseSession } from '../../src/sessions/parse.js';
import { deleteSession, getSession, listSessions, loadWithDescendants, projectKey, putSession, resolveSessionsDir, MAX_STORED_SESSIONS_PER_PROJECT } from '../../src/sessions/store.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

describe('session store', () => {
  let dir: string;
  const key = projectKey('C:/work/weles-js');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-store-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('puts, lists (newest first, roots vs children), gets and deletes; replacing keeps one file', () => {
    const root = session('ses_root', [U('go'), A('', { tools: [task('x', 'p', 'ok', { child: 'ses_kid' })] })]);
    const kid = session('ses_kid', [U('x'), A('ok')]);
    const other = session('ses_other', [U('go'), A('done')], { time: { created: 1_700_000_000_000, updated: 1_700_000_001_000 } });
    expect(putSession(dir, key, root).replaced).toBe(false);
    putSession(dir, key, kid);
    putSession(dir, key, other);
    expect(putSession(dir, key, root).replaced).toBe(true);
    const list = listSessions(dir, key);
    expect(list.map((h) => h.id).sort()).toEqual(['ses_kid', 'ses_other', 'ses_root']);
    expect(list.at(-1)!.id).toBe('ses_other'); // the oldest session is last
    expect(list.find((h) => h.id === 'ses_kid')!.root).toBe(false);
    expect(list.find((h) => h.id === 'ses_root')).toMatchObject({ turns: 2, childIds: ['ses_kid'], tokensEstimated: false });
    expect(readdirSync(join(dir, key)).filter((f) => f.endsWith('.json'))).toHaveLength(3);
    expect(getSession(dir, key, 'ses_root')!.turns[1]!.toolCalls[0]!.subagent).toBe('x');
    expect(getSession(dir, key, 'ses_missing')).toBeUndefined();
    expect(deleteSession(dir, key, 'ses_other')).toBe(true);
    expect(deleteSession(dir, key, 'ses_other')).toBe(false);
  });

  it('loadWithDescendants returns the chosen roots plus every stored child, once', () => {
    putSession(dir, key, session('ses_a', [U('go'), A('', { tools: [task('x', 'p', 'ok', { child: 'ses_b' })] })]));
    putSession(dir, key, session('ses_b', [U('x'), A('', { tools: [task('y', 'p', 'ok', { child: 'ses_c' })] })]));
    putSession(dir, key, session('ses_c', [U('y'), A('ok')]));
    putSession(dir, key, session('ses_z', [U('z'), A('ok')]));
    expect(loadWithDescendants(dir, key, ['ses_a']).map((s) => s.id).sort()).toEqual(['ses_a', 'ses_b', 'ses_c']);
    expect(loadWithDescendants(dir, key, ['ses_a', 'ses_b', 'ses_zz']).map((s) => s.id).sort()).toEqual(['ses_a', 'ses_b', 'ses_c']);
  });

  it('rejects ids that could escape the directory; a corrupt file is listed as unreadable, not fatal', () => {
    const bad = session('ses_ok', [U('go'), A('x')]);
    for (const id of ['../evil', 'a/b', 'a\\b', '', 'x'.repeat(81), 'ses id']) {
      expect(() => putSession(dir, key, { ...bad, id }), id).toThrow(/invalid session id/);
      expect(() => getSession(dir, key, id), id).toThrow(/invalid session id/);
    }
    mkdirSync(join(dir, key), { recursive: true });
    writeFileSync(join(dir, key, 'ses_broken.json'), '{ not json');
    putSession(dir, key, bad);
    const list = listSessions(dir, key);
    expect(list.find((h) => h.id === 'ses_broken')).toMatchObject({ unreadable: true, root: true });
    expect(getSession(dir, key, 'ses_broken')).toBeUndefined();
  });

  it('project keys are stable per path (case/separator-insensitive on Windows) and different per project; the directory comes from the env or beside the DB', () => {
    expect(projectKey('C:/work/weles-js')).toBe(projectKey('C:\\work\\weles-js\\'));
    expect(projectKey('C:/work/weles-js')).not.toBe(projectKey('C:/work/other'));
    expect(projectKey('C:/work/weles-js')).toMatch(/^weles_js-[0-9a-f]{8}$/);
    expect(resolveSessionsDir({ env: { AGENT_EVAL_SESSIONS: join(dir, 'custom') } })).toBe(join(dir, 'custom'));
    expect(resolveSessionsDir({ env: {}, dbPath: join(dir, 'x', 'agent-eval.db') })).toBe(join(dir, 'x', 'agent-eval.sessions'));
  });

  it('refuses to grow without bound', () => {
    mkdirSync(join(dir, key), { recursive: true });
    for (let i = 0; i < MAX_STORED_SESSIONS_PER_PROJECT; i++) writeFileSync(join(dir, key, `s${i}.json`), '{}');
    expect(() => putSession(dir, key, session('ses_new', [U('a'), A('b')]))).toThrow(/store is full/);
  });
});

describe('importFromOpenCode (fake `opencode export`)', () => {
  const exports: Record<string, Session> = {
    ses_root: session('ses_root', [U('go'), A('', { tools: [task('a', 'p', 'ok', { child: 'ses_c1' }), task('b', 'p2', 'ok', { child: 'ses_c2' })] })]),
    ses_c1: session('ses_c1', [U('x'), A('', { tools: [task('deep', 'p', 'ok', { child: 'ses_gc' })] })]),
    ses_c2: session('ses_c2', [U('y'), A('ok')]),
    ses_gc: session('ses_gc', [U('z'), A('ok')]),
  };
  const calls: string[] = [];
  const exporter: ExportFn = async (id) => {
    calls.push(id);
    if (id === 'ses_c2') throw new Error('not found');
    const s = exports[id];
    if (!s) throw new Error(`no session ${id}`);
    return `Exporting session: ${id}\n${JSON.stringify(jsonExport(id, s.turns.map((t) => ({ role: t.role, text: t.text, tools: t.toolCalls.map((c) => ({ tool: c.tool, input: c.input, output: c.outputText, child: c.childSessionId })) }))))}`;
  };

  it('fetches children recursively, tolerates a missing child (reported, not fatal) and ignores the status line before the JSON', async () => {
    calls.length = 0;
    const r = await importFromOpenCode('ses_root', 'C:/proj', { exporter });
    expect(r.sessions.map((s) => s.id).sort()).toEqual(['ses_c1', 'ses_gc', 'ses_root']);
    expect(r.failed).toEqual([{ id: 'ses_c2', error: 'not found' }]);
    expect(calls).toEqual(['ses_root', 'ses_c1', 'ses_c2', 'ses_gc']);
    expect(jsonFromExport('Exporting session: x\n{"a":1}')).toBe('{"a":1}');
    expect(jsonFromExport('{"a":1}')).toBe('{"a":1}');
  });

  it('withChildren: false fetches only the session; a failing root is an error; unsafe ids never reach the CLI', async () => {
    calls.length = 0;
    expect((await importFromOpenCode('ses_root', 'C:/proj', { exporter, withChildren: false })).sessions).toHaveLength(1);
    expect(calls).toEqual(['ses_root']);
    await expect(importFromOpenCode('ses_nope', 'C:/proj', { exporter })).rejects.toThrow(/no session/);
    await expect(importFromOpenCode('--help; rm -rf', 'C:/proj', { exporter })).rejects.toThrow(/invalid session id/);
    await expect(importFromOpenCode('../x', 'C:/proj', { exporter })).rejects.toThrow(/invalid session id/);
  });
});
