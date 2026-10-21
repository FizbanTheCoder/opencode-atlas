import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { loadEvalSpec } from '../../src/eval/spec-loader.js';
import type { Session, ToolCall, Turn } from '../../src/sessions/model.js';
import { checkDataset } from '../../src/train/dataset.js';
import { addDraft, getDraft, listDrafts, publishDataset, updateDraft } from '../../src/train/drafts.js';
import { loadDatasetFromSpecs } from '../../src/train/spec-dataset.js';
import { acceptErrors, buildProposalPrompt, extractCandidates, isSurfaceOnly, parseProposal, proposeAssertions, replayWarnings, rubricText, sessionTag } from '../../src/train/wizard.js';

const call = (tool: string, extra: Partial<ToolCall> = {}): ToolCall => ({ id: `c-${tool}`, tool, status: 'completed', input: {}, inputText: '', inputChars: 0, outputText: '', outputChars: 0, ...extra });
const turn = (index: number, role: 'user' | 'assistant', text: string, toolCalls: ToolCall[] = [], extra: Partial<Turn> = {}): Turn => ({ index, id: `t${index}`, role, text, textChars: text.length, reasoningChars: 0, toolCalls, tokensEstimated: false, ...extra });
const session = (id: string, turns: Turn[], extra: Partial<Session> = {}): Session => ({ id, title: `title of ${id}`, source: 'opencode-json', agent: 'questmaster', model: 'github-copilot/gpt-6-luna', directory: '/proj', turns, totals: { tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0, durationMs: 0, tokensEstimated: false, turns: turns.length, toolCalls: 0 }, children: [], warnings: [], ...extra });

describe('candidates from sessions', () => {
  it('takes the first request of each root session with what the agent did', () => {
    const s = session('ses_a', [
      turn(0, 'user', 'Draft a test for adding a product to the cart as a guest'),
      turn(1, 'assistant', 'Done, here is the draft.', [call('skill', { skill: 'gauge-spec-guard' }), call('read'), call('task', { subagent: 'test-summoner' })]),
      turn(2, 'user', 'thanks'),
    ]);
    const [c] = extractCandidates([s]);
    expect(c).toMatchObject({ sessionId: 'ses_a', prompt: 'Draft a test for adding a product to the cart as a guest', agent: 'questmaster', tools: ['read'], skills: ['gauge-spec-guard'], subagents: ['test-summoner'], finalReply: 'Done, here is the draft.' });
    expect(c!.id).toMatch(/^sc_[0-9a-f]{12}$/);
    expect(c!.signals.map((x) => x.kind).sort()).toEqual(['follow-ups', 'skill-loaded', 'subagents-used']);
    expect(extractCandidates([s])[0]!.id).toBe(c!.id); // stable: reading the same session again never makes a second task
  });

  it('ranks a request the user had to correct above one that went fine, and says why', () => {
    const fine = session('ses_fine', [turn(0, 'user', 'Explain the retry policy of the order service'), turn(1, 'assistant', 'It retries three times.')]);
    const corrected = session('ses_bad', [turn(0, 'user', 'Rename the field in the order schema'), turn(1, 'assistant', 'Renamed.'), turn(2, 'user', "No, that's not what I asked, you changed the wrong field")]);
    const out = extractCandidates([fine, corrected]);
    expect(out.map((c) => c.sessionId)).toEqual(['ses_bad', 'ses_fine']);
    expect(out[0]!.signals[0]).toMatchObject({ kind: 'user-corrected' });
    expect(out[0]!.signals[0]!.detail).toContain("that's not what I asked");
  });

  it('recognises a correction in Polish too', () => {
    const s = session('ses_pl', [turn(0, 'user', 'Zmień nazwę pola w schemacie zamówienia'), turn(1, 'assistant', 'Zrobione.'), turn(2, 'user', 'Źle, popraw to jeszcze raz')]);
    expect(extractCandidates([s])[0]!.signals.some((x) => x.kind === 'user-corrected')).toBe(true);
  });

  it('skips subagent sessions, empty sessions, slash commands and very long messages', () => {
    const parent = session('ses_parent', [turn(0, 'user', 'Please review the cart steps carefully'), turn(1, 'assistant', 'ok')], { children: ['ses_child'] });
    const child = session('ses_child', [turn(0, 'user', 'You are the reviewer subagent, check the file'), turn(1, 'assistant', 'ok')]);
    const empty = session('ses_empty', [turn(0, 'assistant', 'hello')]);
    const command = session('ses_cmd', [turn(0, 'user', '/compact now please')]);
    const huge = session('ses_huge', [turn(0, 'user', 'x'.repeat(5000))]);
    expect(extractCandidates([parent, child, empty, command, huge]).map((c) => c.sessionId)).toEqual(['ses_parent']);
  });

  it('warns about what may not replay: earlier context, file locations, stack traces, a very short request', () => {
    expect(replayWarnings('Fix the error above in src/cart/cart.steps.ts:42', 12).length).toBe(2);
    expect(replayWarnings('ok', 12)[0]).toMatch(/very short/);
    expect(replayWarnings('Explain how retries work in general terms', 12)).toEqual([]);
    expect(replayWarnings('Why does this fail?\n  at doThing (/a/b/c.js:10:5)', 12).some((w) => /stack trace/.test(w))).toBe(true);
    const s = session('ses_w', [turn(0, 'user', 'Fix the error above in src/cart/cart.steps.ts:42'), turn(1, 'assistant', 'ok')]);
    expect(extractCandidates([s])[0]!.warnings.length).toBe(2);
  });

  it('marks a tool error and a missing reply', () => {
    const s = session('ses_e', [turn(0, 'user', 'Run the full validation of the spec files'), turn(1, 'assistant', '', [call('bash', { status: 'error' })])]);
    expect(extractCandidates([s])[0]!.signals.map((x) => x.kind)).toEqual(expect.arrayContaining(['tool-error', 'no-reply']));
  });
});

describe('proposals', () => {
  const cand = extractCandidates([session('ses_p', [turn(0, 'user', 'Draft a test for adding a product to the cart as a guest'), turn(1, 'assistant', 'Here is the draft.', [call('skill', { skill: 'gauge-spec-guard' })])])])[0]!;

  it('turns the model reply into one rubric and offers what the agent used as optional checks', () => {
    const p = parseProposal({ rubric: 'The reply produces a draft scenario for a guest adding a product to the cart.', mustDo: ['names the guest user', 'ends with the cart containing the product'], mustNotDo: ['claims the test was run'], confidence: 'high', note: '' }, cand);
    expect(p.confidence).toBe('high');
    const [rubric, observed] = p.suggestions;
    expect(rubric).toMatchObject({ source: 'model', defaultOn: true });
    expect(rubric!.assertion.rubric).toContain('PASS only if ALL of the following are true:');
    expect(rubric!.assertion.rubric).toContain('- claims the test was run');
    expect(observed).toMatchObject({ source: 'observed', defaultOn: false, assertion: { type: 'invocation', expect_skills: ['gauge-spec-guard'] } });
  });

  it('does not trust a malformed reply: no rubric, low confidence', () => {
    expect(parseProposal('nonsense', cand).suggestions.filter((s) => s.source === 'model')).toEqual([]);
    expect(parseProposal({ rubric: 'x', mustDo: [], confidence: 'certain' }, cand).confidence).toBe('medium');
    expect(parseProposal({ mustDo: [1, null, '  ok  '] }, cand).suggestions[0]!.assertion.rubric).toContain('- ok');
  });

  it('the prompt shows the request and the signals, and forbids requiring exact wording', () => {
    const prompt = buildProposalPrompt(cand);
    expect(prompt).toContain('Draft a test for adding a product to the cart as a guest');
    expect(prompt).toContain('never require a specific sentence or string');
    expect(prompt).toContain('Skills loaded: gauge-spec-guard');
  });

  it('asks again once when the reply is not JSON, then gives up gracefully', async () => {
    let calls = 0;
    const client = (reply: () => string): LlmClient => ({ provider: 'f', model: 'f', type: 'f', complete: async () => { calls++; return { text: reply(), provider: 'f', model: 'f', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 } as never; } });
    const good = await proposeAssertions(cand, client(() => (calls === 1 ? 'not json' : '{"rubric":"The reply drafts a guest scenario that ends with the product in the cart.","mustDo":["a"],"mustNotDo":[],"confidence":"low","note":"depends on the repo"}')));
    expect(calls).toBe(2);
    expect(good.confidence).toBe('low');
    expect(good.note).toBe('depends on the repo');
    calls = 0;
    const none = await proposeAssertions(cand, client(() => 'still not json'));
    expect(none.suggestions).toEqual([]);
    expect(none.note).toMatch(/write the check by hand/);
  });

  it('rubricText keeps the rubric alone when there are no items', () => {
    expect(rubricText('Just this.', [], [])).toBe('Just this.');
  });
});

describe('accepting a task', () => {
  const rubric = 'The reply drafts a scenario for a guest user that ends with the product in the cart.';
  it('needs an assertion about the outcome, not only text patterns', () => {
    expect(acceptErrors([])).toEqual(['no assertion: a task without a check scores nothing']);
    expect(acceptErrors([{ type: 'contains', value: 'cart' }]).join(' ')).toMatch(/only text-pattern checks/);
    expect(acceptErrors([{ type: 'regex', pattern: 'x' }, { type: 'contains', value: 'y' }], { allowSurfaceOnly: true })).toEqual([]);
    expect(acceptErrors([{ type: 'contains', value: 'cart' }, { type: 'llm-judge', rubric }])).toEqual([]);
    expect(acceptErrors([{ type: 'invocation', expect_skills: ['x'] }])).toEqual([]);
  });
  it('refuses a rubric too short to grade against and an unknown type', () => {
    expect(acceptErrors([{ type: 'llm-judge', rubric: 'good answer' }]).join(' ')).toMatch(/too short/);
    expect(acceptErrors([{ type: 'magic' as never }]).join(' ')).toMatch(/unknown assertion type/);
  });
  it('surface-only detection, also used when a dataset is checked', () => {
    expect(isSurfaceOnly([{ type: 'contains', value: 'a' }, { type: 'schema' }])).toBe(true);
    expect(isSurfaceOnly([{ type: 'contains', value: 'a' }, { type: 'llm-judge', rubric }])).toBe(false);
    expect(isSurfaceOnly([])).toBe(false);
    const tasks = [
      { id: 'a', prompt: 'p', assert: [{ type: 'contains' as const, value: 'x' }], split: 'train' as const },
      { id: 'b', prompt: 'p', assert: [{ type: 'llm-judge' as const, rubric }], split: 'val' as const },
    ];
    const w = checkDataset(tasks).warnings.join(' ');
    expect(w).toMatch(/1 task\(s\) are checked only by text patterns.* — a/);
  });
});

describe('drafts and the published dataset', () => {
  let dir: string;
  let db: Database.Database;
  const project = 'C:/Users/me/proj';
  const rubric = 'The reply drafts a scenario for a guest user that ends with the product in the cart.';
  const cand = (id: string, sid: string) => extractCandidates([session(sid, [turn(0, 'user', `Draft a test number ${id} for the cart`), turn(1, 'assistant', 'ok')])])[0]!;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'wizard-')); db = new Database(join(dir, 'w.db')); });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  it('a draft that is already there is not overwritten by reading the sessions again', () => {
    const c = cand('1', 'ses_1');
    const first = addDraft(db, { projectPath: project, dataset: 'ds', candidate: c, assertions: [{ type: 'llm-judge', rubric }] });
    expect(first.created).toBe(true);
    updateDraft(db, project, 'ds', c.id, { prompt: 'Edited by the reviewer', note: 'checked' });
    const again = addDraft(db, { projectPath: project, dataset: 'ds', candidate: c, assertions: [] });
    expect(again.created).toBe(false);
    expect(again.draft.prompt).toBe('Edited by the reviewer');
    expect(listDrafts(db, 'c:\\Users\\me\\proj\\', 'ds')).toHaveLength(1); // the project path is compared the way the project list does
  });

  it('accepting is refused with a message when the checks are not enough, and allowed knowingly', () => {
    const c = cand('2', 'ses_2');
    addDraft(db, { projectPath: project, dataset: 'ds', candidate: c, assertions: [{ type: 'contains', value: 'cart' }] });
    expect(() => updateDraft(db, project, 'ds', c.id, { status: 'accepted' })).toThrow(/only text-pattern checks/);
    expect(getDraft(db, project, 'ds', c.id)!.status).toBe('proposed');
    expect(updateDraft(db, project, 'ds', c.id, { status: 'accepted', allowSurfaceOnly: true }).status).toBe('accepted');
    expect(() => updateDraft(db, project, 'ds', c.id, { prompt: '  ' })).toThrow(/cannot be empty/);
    expect(() => updateDraft(db, project, 'ds', 'nope', {})).toThrow(/not found/);
  });

  it('publishes only accepted drafts as a normal eval spec the dataset loader reads, one session = one tag', () => {
    const a = cand('A', 'ses_alpha');
    const b = cand('B', 'ses_beta');
    const r = cand('R', 'ses_rejected');
    for (const c of [a, b, r]) addDraft(db, { projectPath: project, dataset: 'questmaster', candidate: c, assertions: [{ type: 'llm-judge', rubric }] });
    updateDraft(db, project, 'questmaster', a.id, { status: 'accepted', note: 'looks right' });
    updateDraft(db, project, 'questmaster', b.id, { status: 'accepted', assertions: [{ type: 'llm-judge', rubric }, { type: 'invocation', expect_subagents: ['test-summoner'] }] });
    updateDraft(db, project, 'questmaster', r.id, { status: 'rejected' });
    const datasets = join(dir, 'datasets');
    const out = publishDataset(db, project, datasets, 'questmaster', { kind: 'agent', name: 'questmaster' });
    expect(out.cases).toBe(2);
    const spec = loadEvalSpec(out.file); // the real schema accepts it
    expect(spec.agent).toBe('questmaster');
    expect(spec.test_cases.map((t) => t.tags)).toEqual([['from-session', sessionTag('ses_alpha')], ['from-session', sessionTag('ses_beta')]]);
    expect(spec.test_cases[0]!.description).toContain('looks right');
    expect(spec.test_cases[1]!.assert).toHaveLength(2);
    expect(readFileSync(out.file, 'utf-8')).toMatch(/^# Made by the test-creation wizard/);
    // and it flows into training: the loader makes tasks of it and keeps each session whole
    const { tasks } = loadDatasetFromSpecs([join(datasets, 'questmaster')]);
    expect(tasks.map((t) => t.sessionId).sort()).toEqual([slugOf('ses_alpha'), slugOf('ses_beta')].sort());
    // publishing twice changes nothing
    expect(readFileSync(publishDataset(db, project, datasets, 'questmaster', { kind: 'agent', name: 'questmaster' }).file, 'utf-8').split('\n').slice(1).join('\n')).toBe(readFileSync(out.file, 'utf-8').split('\n').slice(1).join('\n'));
  });

  it('a skill dataset gets the skill header; nothing accepted and bad dataset names are refused', () => {
    const c = cand('S', 'ses_s');
    addDraft(db, { projectPath: project, dataset: 'sk', candidate: c, assertions: [{ type: 'llm-judge', rubric }] });
    expect(() => publishDataset(db, project, join(dir, 'd'), 'sk', { kind: 'skill', name: 's' })).toThrow(/nothing accepted/);
    updateDraft(db, project, 'sk', c.id, { status: 'accepted' });
    const out = publishDataset(db, project, join(dir, 'd'), 'sk', { kind: 'skill', name: 'gauge-code-guard' });
    const spec = loadEvalSpec(out.file);
    expect(spec).toMatchObject({ skill: 'gauge-code-guard', mode: 'skill' });
    expect(() => addDraft(db, { projectPath: project, dataset: '../evil', candidate: c, assertions: [] })).toThrow(/dataset name/);
    expect(() => publishDataset(db, project, join(dir, 'd'), '..', { kind: 'skill', name: 's' })).toThrow(/dataset name/);
    mkdirSync(join(dir, 'x'), { recursive: true });
  });
});

const slugOf = (id: string): string => sessionTag(id).slice('session-'.length);
