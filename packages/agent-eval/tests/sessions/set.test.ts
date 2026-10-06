import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeStored } from '../../src/sessions/service.js';
import { MAX_SET_FILES, buildTree, formatTree, importSet, type SetFile } from '../../src/sessions/set.js';
import { getSession, listSessions, projectKey } from '../../src/sessions/store.js';
import { T0, jsonExport, task, type MsgSpec } from './builders.js';

const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const file = (name: string, id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): SetFile => ({ name, text: JSON.stringify(jsonExport(id, messages, info)) });
const bareTask = (subagent: string, extra: Record<string, unknown> = {}) => ({ tool: 'task', input: { description: `call ${subagent}`, subagent_type: subagent, prompt: 'p' }, output: 'result', ...extra });

/** main → analyzer → validator, exported separately; the exports carry no child ids */
function looseSet(): SetFile[] {
  return [
    file('validator.json', 'ses_leaf', [U('v'), A('ok', { agent: 'team/validator' })], { title: 'Validate (@team/validator subagent)', agent: 'team/validator', time: { created: T0 + 400, updated: T0 + 3000 } }),
    file('main.json', 'ses_top', [U('Create the order test'), A('', { agent: 'orchestrator', tools: [bareTask('team/analyzer')] }), A('Done.', { agent: 'orchestrator' })]),
    file('analyzer.json', 'ses_mid', [U('a'), A('', { agent: 'team/analyzer', offsetMs: 150, tools: [bareTask('team/validator')] })], { title: 'Analyse (@team/analyzer subagent)', agent: 'team/analyzer', time: { created: T0 + 150, updated: T0 + 3000 } }),
  ];
}

describe('importSet', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-set-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('rebuilds the three-level tree of a set given in any order, from titles and delegation times', () => {
    const r = importSet(dir, key, looseSet(), { setName: 'Order flow run 1' });
    expect(r.imported.map((i) => i.id)).toEqual(['ses_leaf', 'ses_top', 'ses_mid']);
    expect(r.failed).toEqual([]);
    expect(r.link.linked.map((l) => `${l.child}->${l.parent}`).sort()).toEqual(['ses_leaf->ses_mid', 'ses_mid->ses_top']);
    expect(r.tree).toHaveLength(1);
    expect(r.tree[0]!.id).toBe('ses_top');
    expect(r.tree[0]!.children[0]!.id).toBe('ses_mid');
    expect(r.tree[0]!.children[0]!.children[0]!.id).toBe('ses_leaf');
    expect(r.loose).toEqual([]);
    expect(r.tag).toBe('set-order_flow_run_1');
    expect(getSession(dir, key, 'ses_leaf')!.tags).toEqual(['set-order_flow_run_1']);
    const text = formatTree(r.tree);
    expect(text.split('\n')[0]).toContain('Session ses_top');
    expect(text).toMatch(/└─ .*Analyse/);
    expect(text).toMatch(/ {3}└─ .*Validate/);
  });

  it('uses the child ids the exports carry, and parentID when the export names its parent; the set is then one analysis', async () => {
    const files = [
      file('top.json', 'ses_a', [U('go'), A('', { agent: 'orchestrator', tools: [task('team/analyzer', 'p', 'ok', { child: 'ses_b' })] }), A('Done.', { agent: 'orchestrator' })]),
      file('b.json', 'ses_b', [U('x'), A('ok', { agent: 'team/analyzer' })], { agent: 'team/analyzer' }),
      // no title suffix, no task call reference: only the export's parentID says where it belongs
      file('c.json', 'ses_c', [U('y'), A('ok', { agent: 'team/helper' })], { agent: 'team/helper', parentID: 'ses_b', title: 'Helper work' }),
    ];
    const r = importSet(dir, key, files);
    expect(r.tree).toHaveLength(1);
    expect(r.link.linked).toEqual([expect.objectContaining({ child: 'ses_c', parent: 'ses_b', how: 'parent-id' })]);
    expect(r.tree[0]!.children[0]!.children[0]!.id).toBe('ses_c');
    const a = await analyzeStored(dir, key, { ids: ['ses_a'] });
    expect(a.analysis.rootCount).toBe(1);
    expect(a.analysis.sessions.map((s) => s.depth)).toEqual([0, 1, 2]);
  });

  it('a subagent session whose parent is not in the set is reported as loose, not guessed; a broken file does not stop the rest', () => {
    const files = [looseSet()[0]!, { name: 'broken.json', text: '{ nope' }, file('other.json', 'ses_other', [U('x'), A('y')])];
    const r = importSet(dir, key, files);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]!.file).toBe('broken.json');
    expect(r.loose).toEqual(['ses_leaf']);
    expect(r.link.unmatched).toEqual(['ses_leaf']);
    expect(listSessions(dir, key)).toHaveLength(2);
  });

  it('re-adding the same set changes nothing; adding a missing parent later places the loose child', () => {
    const [leaf, top, mid] = looseSet();
    importSet(dir, key, [leaf!, mid!]);
    expect(buildTree(dir, key).map((t) => t.id)).toEqual(['ses_mid']); // the analyzer is the top of what is known; its parent is still missing
    const r = importSet(dir, key, [top!]);
    expect(r.tree).toHaveLength(1);
    expect(r.tree[0]!.children[0]!.children[0]!.id).toBe('ses_leaf');
    const again = importSet(dir, key, looseSet());
    expect(again.imported.every((i) => i.replaced)).toBe(true);
    expect(buildTree(dir, key)).toHaveLength(1);
  });

  it('refuses empty and oversized sets', () => {
    expect(() => importSet(dir, key, [])).toThrow(/no files/);
    const many = Array.from({ length: MAX_SET_FILES + 1 }, (_, i) => file(`f${i}.json`, `ses_m${i}`, [U('x'), A('y')]));
    expect(() => importSet(dir, key, many)).toThrow(/at most 100 files/);
  });
});
