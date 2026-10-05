import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { buildFixText, groupProblems } from '../../src/sessions/fixprompt.js';
import { parseSession } from '../../src/sessions/parse.js';
import { fixTextStored } from '../../src/sessions/service.js';
import { projectKey, putSession } from '../../src/sessions/store.js';
import { setTriage } from '../../src/sessions/triage.js';
import type { Finding } from '../../src/sessions/findings.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';
import { miniGraph } from './graph-builder.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

const finding = (over: Partial<Finding>): Finding => ({ id: 'x', rule: 'tool-error', category: 'reliability', severity: 'warning', sessionId: 'ses_a', title: 'Tool failed: bash', detail: 'bash printed an error.', recommendation: 'Fix the cause.', ...over });

describe('groupProblems', () => {
  it('one problem per rule × agent × tool, worst and most frequent first, with a few further locations', () => {
    const fs = [
      finding({ id: '1', turnIndex: 3, agent: 'a', tool: 'bash', evidence: 'Error: boom', impact: { tokens: 100, estimated: true } }),
      finding({ id: '2', turnIndex: 7, agent: 'a', tool: 'bash', sessionId: 'ses_b', impact: { tokens: 50, estimated: true } }),
      finding({ id: '3', turnIndex: 9, agent: 'a', tool: 'bash' }),
      finding({ id: '4', rule: 'task-not-completed', severity: 'error', title: 'Delegation did not complete', agent: 'a' }),
      finding({ id: '5', rule: 'large-tool-output', severity: 'info', title: 'Very large tool output' }),
    ];
    const p = groupProblems(fs);
    expect(p.map((x) => x.rule)).toEqual(['task-not-completed', 'tool-error']); // info is below the default severity
    expect(p[1]).toMatchObject({ count: 3, sessions: 2, tokens: 150, where: { sessionId: 'ses_a', turnIndex: 3 }, also: ['ses_b#7', 'ses_a#9'], known: false });
    expect(groupProblems(fs, 'info')).toHaveLength(3);
    expect(groupProblems(fs, 'error')).toHaveLength(1);
  });
});

describe('buildFixText', () => {
  const fs = [
    finding({ id: '1', turnIndex: 4, agent: 'orchestrator', stage: 'CHECKPOINT_B', rule: 'final-reply-json', category: 'communication', title: 'Reply to the user is raw JSON', detail: 'Turn 4 answers the user with a JSON document.', evidence: '{"status":"completed","a":1,"b":2}', recommendation: 'Render prose.', impact: { tokens: 15_000, estimated: true } }),
    finding({ id: '2', turnIndex: 8, agent: 'team/analyzer', severity: 'error', rule: 'task-not-completed', title: 'Delegation did not complete', detail: 'The task ended in error.', recommendation: 'Check the subagent session.', triage: { status: 'accepted', at: 't' } }),
  ];

  it('prompt: a short brief with where / seen / evidence / cost / direction per problem and the rules of the job', () => {
    const { text, problems, omitted } = buildFixText(fs, { format: 'prompt', project: 'weles-js', files: { orchestrator: '.opencode/agents/orchestrator.md' }, sessions: ['Order flow run 1'] });
    expect(problems).toBe(2);
    expect(omitted).toBe(0);
    expect(text).toContain('Fix 2 problems found by analysing recorded agent sessions of the OpenCode project "weles-js"');
    expect(text).toContain('Sessions analysed: Order flow run 1');
    expect(text).toContain('## 1. Delegation did not complete'); // the error comes first
    expect(text).toContain('[error · task-not-completed · 1× in 1 session · known problem]');
    expect(text).toContain('- Where: agent `orchestrator` (.opencode/agents/orchestrator.md) · stage CHECKPOINT_B · session ses_a, turn 4');
    expect(text).toContain('- Evidence: "{"status":"completed","a":1,"b":2}"');
    expect(text).toContain('- Cost: ~15k tokens');
    expect(text).toContain('- Direction: Render prose.');
    expect(text).toContain('add or update an eval');
    expect(text.length).toBeLessThan(2500); // economical
  });

  it('issue: title, context, problems and acceptance criteria as checkboxes', () => {
    const { text } = buildFixText(fs, { format: 'issue', project: 'weles-js' });
    expect(text.startsWith('# Fix 2 problems in team/analyzer, orchestrator found by session analysis')).toBe(true);
    expect(text).toContain('## Context');
    expect(text).toContain('### 1. Delegation did not complete');
    expect(text).toContain('## Acceptance criteria');
    expect(text).toContain('- [ ] An eval covers each fixed problem');
  });

  it('Polish, a selection by finding id (any severity), the cap with a note, evidence clipped, and the empty case', () => {
    expect(buildFixText(fs, { format: 'prompt', lang: 'pl' }).text).toContain('Napraw 2 problemy znalezione w analizie');
    const one = buildFixText([...fs, finding({ id: '9', severity: 'info', rule: 'large-tool-output', title: 'Very large tool output' })], { format: 'prompt', findingIds: ['9'] });
    expect(one.problems).toBe(1);
    expect(one.text).toContain('Very large tool output');
    const many = Array.from({ length: 20 }, (_, i) => finding({ id: `m${i}`, rule: `rule-${i}`, title: `Problem ${i}` }));
    const capped = buildFixText(many, { format: 'prompt', maxProblems: 5 });
    expect(capped).toMatchObject({ problems: 5, omitted: 15 });
    expect(capped.text).toContain('15 further problems omitted');
    const long = buildFixText([finding({ id: 'l', evidence: 'x'.repeat(2000) })], { format: 'prompt' });
    expect(long.text.length).toBeLessThan(1800);
    expect(buildFixText([], { format: 'prompt' })).toEqual({ text: 'No problems at the chosen severity.\n', problems: 0, omitted: 0 });
  });
});

describe('fixTextStored', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-fix-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('builds the text from stored sessions, resolves agent files from the graph, and honours triage', async () => {
    putSession(dir, key, session('ses_f', [U('go'), A('', { agent: 'orchestrator', tools: [task('ghost', 'x', '{}')] }), A('{"status":"completed","a":1,"b":2}', { agent: 'orchestrator' })], { title: 'Order flow run' }));
    const r = await fixTextStored(dir, key, { format: 'prompt' }, { project: 'C:/work/proj' });
    expect(r.problems).toBeGreaterThan(0);
    expect(r.tokens).toBe(Math.ceil(r.text.length / 4));
    expect(r.text).toContain('Reply to the user is raw JSON');
    expect(r.text).toContain('Sessions analysed: Order flow run');
    // with a graph the file of the agent is named
    const analysis = analyzeSessions([session('ses_f', [U('go'), A('{"status":"completed","a":1,"b":2}', { agent: 'orchestrator' })])], { graph: miniGraph() });
    const text = buildFixText(analysis.findings, { format: 'prompt', files: { orchestrator: '.opencode/agents/orchestrator.md' } }).text;
    expect(text).toContain('(.opencode/agents/orchestrator.md)');
    setTriage(dir, key, { rule: 'final-reply-json', status: 'dismissed' });
    const after = await fixTextStored(dir, key, { format: 'prompt' }, { project: 'C:/work/proj' });
    expect(after.text).not.toContain('Reply to the user is raw JSON');
  });
});
