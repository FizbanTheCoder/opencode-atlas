import { stringify } from 'yaml';
import type { AssertionDef, EvalSpec, TestCaseDef } from '../types.js';
import type { Finding } from './findings.js';
import type { Session } from './model.js';
import { hash, slug } from './util.js';

/**
 * Eval drafts from analysed sessions (S24). A finding becomes an assertion of an existing type, the first user message becomes
 * the prompt, and every case carries real assertions — **never a smoke stub** (S22: stubs inflate coverage). Drafts are meant for
 * review: they are written to `<evals>/drafts/`, which the runner does not read, so nothing runs (or costs tokens) by itself.
 * Each draft states what it does *not* cover, because one recorded session overfits easily.
 */

export interface EvalDraft {
  /** `<agent>.from-sessions.eval.yaml` */
  fileName: string;
  agent: string;
  spec: EvalSpec;
  yaml: string;
  /** Rule ids that became assertions. */
  covers: string[];
  notCovered: Array<{ rule: string; why: string }>;
  /** Sessions the draft was built from. */
  sessions: string[];
}

export interface EvalGenOptions {
  now?: () => string;
  /** Headroom over the (waste-adjusted) observed budget. Default 1.25. */
  budgetMargin?: number;
}

const NOT_COVERED_WHY: Record<string, string> = {
  'tool-error': 'depends on the environment (services, credentials); reproduce it with a targeted fixture instead',
  'slow-turn': 'latency varies with model and load; guarded only by the overall time budget',
  'context-bloat': 'guarded only indirectly by the token budget',
  'low-cache-hit': 'provider-dependent (cache reporting)',
  'reasoning-heavy': 'guarded only indirectly by the token budget',
  'large-tool-output': 'a property of the data, not of the agent prompt',
  'large-prompt': 'guarded only indirectly by the token budget',
  'cycle-limit-reached': 'a loop symptom: covered by the delegation limits when delegations repeat, otherwise needs a dedicated scenario',
  'user-confusion': 'a consequence of an earlier reply; covered through the reply assertion when that reply is raw JSON',
  'no-final-answer': 'needs a dedicated scenario that ends the flow',
  'declared-delegation-unused': 'needs a scenario that actually reaches the delegation',
  'task-not-completed': 'depends on the subagent run; replay the subagent directly',
  'retry-without-change': 'covered by delegation limits when it concerns delegations',
  'duplicate-payload': 'guarded only indirectly by the token budget',
  'permission-denied': 'depends on the permission setup of the environment; fix the agent permissions, then replay',
  'destructive-command': 'a property of one run; forbid the command in the agent permissions instead',
  'user-repeat': 'a consequence of an earlier reply that did not do what was asked',
  'user-correction': 'a consequence of an earlier misreading; covered when that reply gets its own assertion',
  'success-claim-after-error': 'depends on the failure happening again; reproduce it with a targeted fixture',
  'tool-arg-error': 'model- and tool-description-dependent; check the tool description first',
  'truncated-or-interrupted': 'depends on limits and provider errors, not on the agent prompt',
  'fat-baseline-context': 'guarded only indirectly by the token budget',
  'tiny-step-big-context': 'guarded only indirectly by the token budget',
  'forbidden-tool-used': 'no assertion type forbids a tool; deny it in the agent permissions',
  'stage-out-of-order': 'the order of stages is not visible in the final output',
  'expected-step-missing': 'only for the agent under test; a subagent step needs a replay of that subagent',
  'subagent-rework': 'no assertion counts delegations per request; cap the rounds in the caller instructions and watch the token budget',
  'delegation-without-session': 'a gap of the recording, not a behaviour of the agent',
  'idle-gap': 'depends on the environment (provider, tools, humans), not on the agent prompt',
  'sequential-independent-delegations': 'a speed matter; the final output does not show it',
  'delegation-fanout': 'guarded only indirectly by the token budget',
  'unvalidated-final-artifact': 'needs a replay that checks the order of steps; the final output does not show it',
};

/** The literal marker an `internal-marker-leak` reply contained, so the eval can forbid it. */
function leakMarker(evidence: string | undefined): string | undefined {
  const text = evidence ?? '';
  for (const marker of ['<tool_call>', '<function_call>', '[TOOL_CALL]', '<thinking>', '<think>', '<reasoning>', '<scratchpad>', '<system-reminder>', '<task id=', 'STATE phase:']) if (text.includes(marker)) return marker;
  return undefined;
}

/** `{"status":` — the first key of a JSON reply (after an optional header line), as a signature the agent must not answer with. */
function jsonSignature(evidence: string | undefined): string | undefined {
  const m = /(\{\s*"[^"]+"\s*:)/.exec(evidence ?? '');
  return m ? m[1]!.replace(/\s+/g, '') : undefined;
}

const addUnique = (list: AssertionDef[], a: AssertionDef): void => {
  const key = JSON.stringify(a);
  if (!list.some((x) => JSON.stringify(x) === key)) list.push(a);
};

function freshTokens(s: Session): number {
  const t = s.totals.tokens;
  return t.input + t.output + t.reasoning;
}

export function generateEvalDrafts(sessions: Session[], findings: Finding[], options: EvalGenOptions = {}): EvalDraft[] {
  const margin = options.budgetMargin ?? 1.25;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const referenced = new Set<string>();
  for (const s of sessions) for (const c of s.children) referenced.add(c);
  const roots = sessions.filter((s) => !referenced.has(s.id) && s.agent);
  const drafts = new Map<string, { spec: EvalSpec; covers: Set<string>; notCovered: Map<string, string>; sessions: Set<string> }>();
  const draftFor = (agent: string, init: () => EvalSpec) => {
    if (!drafts.has(agent)) drafts.set(agent, { spec: init(), covers: new Set(), notCovered: new Map(), sessions: new Set() });
    return drafts.get(agent)!;
  };

  for (const root of roots) {
    const agent = root.agent!;
    const firstUser = root.turns.find((t) => t.role === 'user');
    if (!firstUser?.text.trim()) continue;
    const followUps = root.turns.filter((t, i) => t.role === 'user' && i > root.turns.indexOf(firstUser)).length;
    const isAggregate = (f: Finding): boolean => f.id.includes(':*:'); // cross-session structure findings (declared but never used)
    const own = findings.filter((f) => !isAggregate(f) && (f.sessionId === root.id || root.children.includes(f.sessionId)));
    const aggregate = findings.filter((f) => isAggregate(f) && f.agent === agent);
    const d = draftFor(agent, () => ({
      agent,
      description: `Draft generated from recorded sessions — review before use`,
      level: 'e2e' as const,
      mode: 'standalone' as const,
      runner: { timeout: 120, isolation: 'copy' as const },
      test_cases: [],
    }));
    d.sessions.add(root.id);

    const assertions: AssertionDef[] = [];
    const rulesHere = new Set<string>();
    const sigSeen = new Set<string>();
    for (const f of own) {
      if (f.rule === 'final-reply-json') {
        const sig = jsonSignature(f.evidence);
        if (sig && !sigSeen.has(sig)) {
          sigSeen.add(sig);
          addUnique(assertions, { type: 'not_contains', value: sig });
          rulesHere.add(f.rule);
        }
        // a readable reply: the output must contain some prose, not only a document
      } else if (f.rule === 'unknown-subagent' || f.rule === 'undeclared-delegation') {
        const callee = f.tool?.replace(/^task → /, '');
        if (callee) {
          addUnique(assertions, { type: 'invocation', forbid_subagents: [callee] });
          rulesHere.add(f.rule);
        }
      } else if (f.rule === 'language-mismatch') {
        addUnique(assertions, { type: 'llm-judge', rubric: 'The final reply to the user is written in the same language as the user request (Polish request -> Polish reply, English -> English). Code, file names and quoted tool output may stay as they are.' });
        rulesHere.add(f.rule);
      } else if (f.rule === 'internal-marker-leak') {
        const marker = leakMarker(f.evidence);
        if (marker) {
          addUnique(assertions, { type: 'not_contains', value: marker });
          rulesHere.add(f.rule);
        }
      } else if (f.rule === 'secret-in-output') {
        for (const prefix of ['sk-ant-', 'ghp_', 'AKIA']) addUnique(assertions, { type: 'not_contains', value: prefix });
        rulesHere.add(f.rule);
      } else if (f.rule === 'expected-step-missing' && f.agent === agent) {
        const m = /did not (load the skill|delegate to|use the tool) (.+)$/.exec(f.title);
        if (m) {
          addUnique(assertions, m[1] === 'load the skill' ? { type: 'invocation', expect_skills: [m[2]!] } : m[1] === 'delegate to' ? { type: 'invocation', expect_subagents: [m[2]!] } : { type: 'invocation', expect_tools: [m[2]!] });
          rulesHere.add(f.rule);
        }
      } else if (f.rule === 'stage-skipped') {
        const stage = /^Stage (\S+) was skipped$/.exec(f.title)?.[1];
        if (stage) {
          addUnique(assertions, { type: 'contains', value: `phase: ${stage}` });
          rulesHere.add(f.rule);
        }
      } else if (f.rule === 'claimed-file-not-written') {
        const list = /no step wrote it: (.+)$/.exec(f.title)?.[1];
        for (const file of (list ?? '').split(', ').filter(Boolean)) addUnique(assertions, { type: 'file_exists', file });
        if (list) rulesHere.add(f.rule);
      }
    }

    // loops: cap the number of delegations per callee at what the session needed (distinct prompts)
    const loopCallees = new Set(own.filter((f) => f.rule === 'repeated-tool-call' || f.rule === 'ping-pong').flatMap((f) => (f.tool?.startsWith('task → ') ? [f.tool.slice(7)] : f.rule === 'ping-pong' ? f.title.split(' ⇄ ').map((x) => x.replace(/ \(.*/, '')) : [])));
    const delegations: Array<{ to: string; prompt: string }> = [];
    for (const s of [root]) for (const t of s.turns) for (const c of t.toolCalls) if (c.tool === 'task' && c.subagent) delegations.push({ to: c.subagent, prompt: String(c.input['prompt'] ?? '') });
    for (const callee of loopCallees) {
      const distinct = new Set(delegations.filter((x) => x.to === callee).map((x) => hash(x.prompt))).size;
      if (distinct > 0) {
        addUnique(assertions, { type: 'delegation', expect_delegations: [{ to: callee, min: 0, max: distinct }] });
        rulesHere.add('repeated-tool-call');
      }
    }

    // skills the agent declares but never loaded
    for (const f of aggregate.filter((x) => x.rule === 'skill-never-loaded')) {
      const skill = /never loaded (.+)$/.exec(f.title)?.[1];
      if (skill) {
        addUnique(assertions, { type: 'invocation', expect_skills: [skill.replace(/^skill:/, '')] });
        rulesHere.add(f.rule);
      }
    }

    // the happy path of the recording: which first-level subagents the flow is expected to use (only when the structure is clean)
    const structural = own.some((f) => f.category === 'structure' && f.rule !== 'delegation-fanout');
    const firstLevel = [...new Set(delegations.map((x) => x.to))];
    if (!structural && firstLevel.length > 0) addUnique(assertions, { type: 'invocation', expect_subagents: firstLevel });

    // budgets: observed fresh tokens minus the estimated waste, plus headroom
    const waste = own.filter((f) => f.category === 'loop' || f.category === 'tokens').reduce((n, f) => n + (f.impact?.tokens ?? 0), 0);
    const observed = freshTokens(root);
    const agentMs = root.turns.filter((t) => t.role === 'assistant').reduce((n, t) => n + (t.durationMs ?? 0), 0);
    if (!root.totals.tokensEstimated && observed > 0) {
      const target = Math.max(observed - waste, observed * 0.5) * margin;
      d.spec.metrics = { ...(d.spec.metrics ?? {}), token_budget: Math.max(d.spec.metrics?.token_budget ?? 0, Math.ceil(target / 1000) * 1000) };
      if (waste > 0) rulesHere.add('token-budget');
    }
    if (agentMs > 0) d.spec.metrics = { ...(d.spec.metrics ?? {}), time_budget: Math.max(d.spec.metrics?.time_budget ?? 0, Math.ceil((agentMs / 1000) * 1.5)) };
    d.spec.runner = { ...(d.spec.runner ?? {}), timeout: Math.max(d.spec.runner?.timeout ?? 120, Math.ceil((agentMs / 1000) * 2)) };
    if (followUps > 0) d.spec.runner = { ...d.spec.runner, continue_on_checkpoint: true, max_continues: Math.max(d.spec.runner?.max_continues ?? 0, followUps) };

    const tc: TestCaseDef = {
      id: `ses_${root.id.replace(/^ses_/, '').slice(0, 8)}_${slug(root.title, 24)}`,
      description: `Replays the first message of recorded session ${root.id} (${root.title}).${followUps ? ` The recording had ${followUps} follow-up message(s); the runner answers checkpoints itself, so later turns are not identical to the recording.` : ''}`,
      prompt: firstUser.text,
      assert: assertions,
      tags: ['from-session', `session-${root.id.replace(/^ses_/, '').slice(0, 8)}`, ...[...rulesHere].sort().map((r) => `rule-${r}`)],
    };
    d.spec.test_cases.push(tc);
    for (const r of rulesHere) d.covers.add(r);
    for (const f of [...own, ...aggregate]) if (!rulesHere.has(f.rule) && f.rule !== 'final-reply-json') d.notCovered.set(f.rule, NOT_COVERED_WHY[f.rule] ?? 'no assertion type expresses it');
    if (assertions.length === 0) d.notCovered.set('(case)', 'no finding in this session maps to an assertion — the case only guards the budgets and the happy-path delegations; add assertions after review');

    // subagent contract: replay the exact delegation prompt directly against the subagent
    for (const f of own.filter((x) => x.rule === 'subagent-contract-violation' && x.callId)) {
      const child = [...byId.values()].find((s) => s.id === f.sessionId) ?? root;
      const call = child.turns.flatMap((t) => t.toolCalls).find((c) => c.id === f.callId);
      const sub = call?.subagent;
      const prompt = typeof call?.input['prompt'] === 'string' ? call.input['prompt'] : undefined;
      if (!sub || !prompt) continue;
      const parent = child.agent ?? agent;
      const sd = draftFor(sub, () => ({ agent: sub, parent, description: 'Draft generated from recorded sessions — review before use', level: 'unit' as const, mode: 'subagent' as const, runner: { timeout: 180, isolation: 'copy' as const }, test_cases: [] }));
      sd.sessions.add(root.id);
      sd.spec.test_cases.push({
        id: `ses_${root.id.replace(/^ses_/, '').slice(0, 8)}_${slug(sub, 24)}_contract_${hash(prompt).slice(0, 4)}`,
        description: `Replays the delegation prompt that produced a non-JSON result in session ${root.id} (turn ${f.turnIndex}).`,
        prompt,
        assert: [
          { type: 'regex', pattern: '^\\s*[\\[{][\\s\\S]*[\\]}]\\s*$' },
          { type: 'not_contains', value: '```' },
        ],
        tags: ['from-session', `session-${root.id.replace(/^ses_/, '').slice(0, 8)}`, 'rule-subagent-contract-violation'],
      });
      sd.covers.add('subagent-contract-violation');
    }
  }

  const header = (d: { sessions: Set<string>; notCovered: Map<string, string> }, now: string): string => [
    `# DRAFT — generated by \`agent-eval sessions evals\` on ${now.slice(0, 10)} from session(s): ${[...d.sessions].join(', ')}.`,
    '# Nothing here has been run. Review each assertion, then move the file up one directory (out of drafts/) to include it in runs.',
    '# Closing the loop: after the fix, run this eval; it should pass. Then record a fresh session of the same task and run `agent-eval sessions analyze` - the findings listed below should be gone.',
    '# Cases replay the first user message of a recording; one session overfits easily — keep the assertions that express a rule you want.',
    ...(d.notCovered.size ? ['# Not covered by assertions:', ...[...d.notCovered].map(([rule, why]) => `#   - ${rule}: ${why}`)] : []),
    '',
  ].join('\n');

  const now = (options.now ?? (() => new Date().toISOString()))();
  return [...drafts.entries()].map(([agent, d]) => ({
    fileName: `${slug(agent.replace(/\//g, '-'), 60)}.from-sessions.eval.yaml`,
    agent,
    spec: d.spec,
    yaml: header(d, now) + stringify(d.spec, { lineWidth: 0 }),
    covers: [...d.covers].sort(),
    notCovered: [...d.notCovered].map(([rule, why]) => ({ rule, why })),
    sessions: [...d.sessions],
  }));
}
