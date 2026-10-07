import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExportFn } from '../../src/sessions/import-opencode.js';
import { exportSessionsZip } from '../../src/sessions/export.js';
import { fetchMissingChildren, findMissingChildren } from '../../src/sessions/missing.js';
import { parseSession } from '../../src/sessions/parse.js';
import { getSession, listSessions, projectKey, putSession } from '../../src/sessions/store.js';
import { crc32 } from '../../src/sessions/zip.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const raw = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): string => JSON.stringify(jsonExport(id, messages, info));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

/** The "OpenCode side": root -> c1 -> gc (three levels), root -> c2 (fails). */
const remote: Record<string, string> = {
  ses_root: raw('ses_root', [U('go'), A('', { agent: 'boss', tools: [task('a', 'p', 'ok', { child: 'ses_c1' }), task('b', 'p2', 'ok', { child: 'ses_c2' })] })], { agent: 'boss' }),
  ses_c1: raw('ses_c1', [U('x'), A('', { agent: 'a', tools: [task('deep', 'p', 'ok', { child: 'ses_gc' })] })], { agent: 'a' }),
  ses_gc: raw('ses_gc', [U('z'), A('ok ``` fenced', { agent: 'deep' })], { agent: 'deep' }),
};

/** Reads the entries of a ZIP produced by createZip (central directory -> inflate). */
function unzip(zip: Buffer): Record<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const crc = zip.readUInt32LE(p + 16);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lh = 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = inflateRawSync(zip.subarray(local + lh, local + lh + size));
    expect(crc32(data)).toBe(crc);
    out[name] = data.toString('utf8');
    p += 46 + nameLen;
  }
  return out;
}

describe('fetching missing subagent sessions', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atlas-missing-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  const exporter: ExportFn = async (id) => {
    calls.push(id);
    if (id === 'ses_c2') throw new Error('session not found');
    const r = remote[id];
    if (!r) throw new Error(`no session ${id}`);
    return r;
  };

  it('finds what is referenced but not stored and pulls it level by level, without typing an id', async () => {
    putSession(dir, key, parseSession(remote['ses_root']!));
    expect(findMissingChildren(dir, key).map((m) => m.id).sort()).toEqual(['ses_c1', 'ses_c2']);
    const r = await fetchMissingChildren(dir, key, 'C:/work/proj', { exporter });
    expect(r.fetched.map((f) => f.id)).toEqual(['ses_c1', 'ses_gc']);
    expect(r.fetched.map((f) => f.depth)).toEqual([1, 2]);
    expect(r.failed).toEqual([{ id: 'ses_c2', parentId: 'ses_root', error: 'session not found' }]);
    expect(r.remaining.map((m) => m.id)).toEqual(['ses_c2']);
    expect(getSession(dir, key, 'ses_gc')?.parentSessionId).toBe('ses_c1');
    expect(listSessions(dir, key).filter((h) => h.root).map((h) => h.id)).toEqual(['ses_root']);
  });

  it('does not ask twice for an id that already failed and can be limited to chosen roots', async () => {
    putSession(dir, key, parseSession(remote['ses_root']!));
    calls.length = 0;
    await fetchMissingChildren(dir, key, 'C:/work/proj', { exporter, rootIds: ['ses_nothing'] });
    expect(calls).toEqual([]);
    await fetchMissingChildren(dir, key, 'C:/work/proj', { exporter });
    expect(calls.filter((c) => c === 'ses_c2')).toHaveLength(1);
  });
});

describe('export as ZIP of Markdown', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atlas-export-'));
    for (const id of ['ses_root', 'ses_c1', 'ses_gc']) putSession(dir, key, parseSession(remote[id]!));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('packs the tree: README, overview, one file per session, the analysis; flags what is not stored', async () => {
    const r = await exportSessionsZip(dir, key, ['ses_root']);
    const files = unzip(r.zip);
    const names = Object.keys(files);
    expect(names).toContain('README.md');
    expect(names.filter((n) => /\/0[1-9]-.*\.md$/.test(n))).toHaveLength(3);
    expect(names.some((n) => n.endsWith('/analysis.md'))).toBe(true);
    const overview = files[names.find((n) => n.endsWith('00-overview.md'))!]!;
    expect(overview).toContain('3 session(s) in the tree (2 subagent)');
    expect(overview).toContain('Not in this archive');
    expect(overview).toContain('ses_c2');
    expect(r.missing).toEqual(['ses_c2']);
    const leaf = files[names.find((n) => n.includes('-deep-'))!]!;
    expect(leaf).toContain('subagent session (level 2)');
    expect(leaf).toContain('ok ``` fenced'); // the agent's own words are kept as they are
    expect(r.fileName).toMatch(/^sessions-\d{4}-\d\d-\d\d\.zip$/);
  });

  it('rejects an empty or unknown selection', async () => {
    await expect(exportSessionsZip(dir, key, [])).rejects.toThrow(/at least one/);
    await expect(exportSessionsZip(dir, key, ['ses_none'])).rejects.toThrow(/not found/);
  });
});
