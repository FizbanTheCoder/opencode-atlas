import type { LintIssue } from 'opencode-atlas';
import type { Finding, Severity } from './findings.js';
import { buildFixText, type FixFormat, type FixLang } from './fixprompt.js';

/**
 * A fix prompt for the problems the atlas itself reports (lint + the runtime/coverage overlay), in the same shape as the
 * one session analysis produces in `fixprompt.ts` — so both can go into a single report.
 *
 * The two sources are genuinely different and this adapter does not pretend otherwise: a session finding has a session, a
 * turn and a quote of what went wrong; an atlas signal has a file, maybe a line, and nothing to quote. So `evidence` stays
 * unset when there is no evidence, and `sessionId` carries a marker (`atlas`) the renderer recognises in order to stop
 * printing "in 1 session" for a report that never saw a session.
 *
 * Every rule family the atlas emits is covered below, so a new rule keeps getting an honest direction instead of silently
 * falling through. A rule that matches no family gets "open it and look", never a confident guess.
 *
 * Pure and deterministic: nothing is sent anywhere and no LLM is involved. The result is text to paste into Claude /
 * OpenCode, exactly like the Sessions tab.
 */

/** Marker in `sessionId`: this finding came from the atlas, not from a recorded session. */
export const ATLAS_SOURCE = 'atlas';

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

function asSeverity(sev: LintIssue['severity']): Severity {
  return sev === 'error' || sev === 'warning' || sev === 'info' ? sev : 'warning';
}

/** The rule families the atlas emits, keyed by pattern — so a rule added later still lands in a sensible family. */
const FAMILY: Array<{ re: RegExp; category: Finding['category'] }> = [
  { re: /eval|coverage|never-invoked|undeclared|unmatched|reference|unresolved/, category: 'contract' },
  { re: /missing|unknown|invalid|parse-error|not-declared|not-permitted|permission|outside-skills|mismatch|dangling|not-specified/, category: 'structure' },
  { re: /duplicate|orphan|shared-across|hidden/, category: 'structure' },
];

function asCategory(rule: string): Finding['category'] {
  return FAMILY.find((f) => f.re.test(rule))?.category ?? 'reliability';
}

/** `skill:vend-system-tests` → `skill "vend-system-tests"`, so the report never says ``agent `skill:x` ``. */
function nodeLabel(nodeId: string): string {
  const i = nodeId.indexOf(':');
  if (i < 0) return nodeId;
  const kind = nodeId.slice(0, i);
  const name = nodeId.slice(i + 1);
  return `${kind}${kind === 'external' ? ' ' : ' "'}${name}${kind === 'external' ? '' : '"'}`;
}

/** A node that does not exist in the project — the signal is about a missing declaration, not an existing file. */
const isExternal = (nodeId: string | undefined): boolean => !!nodeId && nodeId.startsWith('external:');

function location(i: LintIssue): string {
  if (i.path && i.line) return `${i.path}:${i.line}`;
  if (i.path) return i.path;
  return '(no file)';
}

const DIR: Record<FixLang, { open: (w: string) => string; wire: (w: string) => string; orphan: string; node: string }> = {
  en: {
    open: (w) => `Open ${w} and make the smallest change that removes this signal.`,
    wire: (w) => `Either wire ${w} into a flow that references it, or drop the reference if it is no longer needed.`,
    orphan: `Nothing references it — no agent, command, skill or instruction file. OpenCode can still load it on demand, so confirm before removing.`,
    node: 'node',
  },
  pl: {
    open: (w) => `Otwórz ${w} i wprowadź najmniejszą zmianę, która znosi ten sygnał.`,
    wire: (w) => `Albo podepnij ${w} w przepływie, który się do niego odwołuje, albo usuń samo odwołanie, jeśli nie jest już potrzebne.`,
    orphan: `Nic się do tego nie odwołuje — ani agent, komenda, skill, ani plik instrukcji. OpenCode i tak może to wczytać na żądanie, więc potwierdź przed usunięciem.`,
    node: 'węzeł',
  },
};

/**
 * The direction to take, from the rule alone. A lint signal says *what* is wrong; the architect decides *how* to fix it, so
 * this only points at the right file and the right kind of change.
 */
function recommendationFor(rule: string, i: LintIssue, lang: FixLang): string {
  const d = DIR[lang];
  const who = i.nodeId ? nodeLabel(i.nodeId) : `the ${d.node}`;

  if (/^(unresolved-reference|llm-unresolved-reference|declared-file-missing|referenced-path-missing|referenced-script-missing|script-import-missing|prompt-file-missing)$/.test(rule)) {
    return isExternal(i.nodeId) ? d.wire(who) : `${who} is referenced but missing from the project — declare it or remove the reference.`;
  }
  if (/^(orphan-(agent|skill|script)|hidden-primary-agent|unused-task-permission|plugin-not-declared|skill-shared-across-groups)$/.test(rule)) return d.orphan;
  if (/^(duplicate-name|skill-name-mismatch)$/.test(rule)) return `${who} is defined more than once — keep one definition so the winner is unambiguous.`;
  if (/^npm-script-unknown$/.test(rule)) return `${who} runs an npm script that package.json does not define — fix the script name in the command or add the script.`;
  if (/^eval-/.test(rule)) return `Look at the run of ${who}; fix the agent/skill or, if the eval itself is wrong, fix the eval.`;
  if (/^runtime-/.test(rule)) return `Something calls ${who} at runtime that the declaration does not describe — align the declaration with what actually runs.`;
  if (/^(delegation-|task-permission)/.test(rule)) return `Fix the permission and the prompt together: ${who} must allow and mention the delegation it performs.`;
  if (/^(skill-|agent-|command-).*(missing|invalid)/.test(rule)) return `Add what ${who} is missing in its frontmatter — the runner cannot select it without it.`;
  if (/^(frontmatter-parse-error|config-parse-error)$/.test(rule)) return `Fix the syntax error in ${who} — nothing else about it can be trusted until it parses.`;
  if (/^(group-mismatch|llm-analysis-failed|no-eval-coverage)$/.test(rule)) return `Look at ${who} and decide whether the signal is a real problem or a false alarm.`;
  if (/^plugin-missing$/.test(rule)) return `The plugin ${who} is missing — install it or remove it from opencode.json.`;
  if (/^skill-outside-skills-dir$/.test(rule)) return `Move ${who} into the skills directory, or accept that OpenCode will not load it from there.`;
  if (/^agent-mentioned-by-short-name$/.test(rule)) return `Use the full name in ${who} so the reference resolves unambiguously.`;
  if (/^declared-never-invoked$/.test(rule)) return `Either wire ${who} into a flow that calls it, or remove the declaration if it is dead.`;

  // Unknown rule: say where to look, never invent a fix.
  return d.open(who);
}

/**
 * Lint issues as findings. One finding per issue (the caller groups them), carrying a stable id built from the rule and
 * the location, so the same issue keeps its identity between runs and can be selected by id.
 */
export function lintIssuesToFindings(issues: LintIssue[], lang: FixLang = 'en'): Finding[] {
  const seen = new Map<string, number>();
  return issues.map((i) => {
    const base = `${i.rule}:${ATLAS_SOURCE}:${location(i)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return {
      id: `${base}:${n}`,
      rule: i.rule,
      category: asCategory(i.rule),
      severity: asSeverity(i.severity),
      sessionId: ATLAS_SOURCE,
      // The node this signal is about, when known. Stored raw; rendered through `nodeLabel` in `buildMapFixText`, so
      // `skill:x` never becomes "agent `skill:x`".
      ...(i.nodeId ? { agent: i.nodeId } : {}),
      title: i.message,
      detail: `${i.message} (${location(i)})`,
      // No evidence: an atlas signal has no recorded output to quote. Left unset rather than invented.
      recommendation: recommendationFor(i.rule, i, lang),
    } satisfies Finding;
  });
}

export interface MapFixOptions {
  format: FixFormat;
  lang?: FixLang;
  project?: string;
  minSeverity?: Severity;
  /** Only these finding ids. */
  findingIds?: string[];
  maxProblems?: number;
  maxEvidenceChars?: number;
}

const ATLAS_INTRO: Record<FixLang, RegExp> = {
  en: /^(Fix \d+ problems? found) by analysing recorded agent sessions of the OpenCode project/m,
  pl: /^(Napraw \d+ problem(?:y|ów)? znalezione) w analizie nagranych sesji agentów projektu OpenCode/m,
};
const ATLAS_REPLACEMENT: Record<FixLang, string> = {
  en: ' in the static atlas and the runtime overlay of the OpenCode project',
  pl: ' w statycznym atlasie i nałożeniu runtime projektu OpenCode',
};
const SESSION_LINE_RE = /^(Sessions analysed|Analizowane sesje):.*$/m;
/** The per-problem counter `buildFixText` adds for every problem — false for an atlas signal, which has no session. */
const SESSION_COUNT_RE = /^\s*\[.*?·\s*1× (in|w) 1 (session|sesj[aię])\];?\s*$/;

/**
 * One paste-ready prompt for everything the atlas and the session analysis found, worst first.
 *
 * `buildFixText` does the grouping, ordering and wording; this adapts the places where an atlas-only report would
 * otherwise make a false claim about sessions, and rewrites the atlas nodes the way the lint message itself names them.
 */
export function buildMapFixText(findings: Finding[], opts: MapFixOptions): { text: string; problems: number; omitted: number } {
  const pool = opts.findingIds ? findings.filter((f) => opts.findingIds!.includes(f.id)) : findings;
  const realSessions = [...new Set(pool.filter((f) => f.sessionId !== ATLAS_SOURCE).map((f) => f.sessionId))];
  const base = buildFixText(pool, {
    format: opts.format,
    ...(opts.lang ? { lang: opts.lang } : {}),
    ...(opts.findingIds ? { findingIds: opts.findingIds } : {}),
    ...(opts.minSeverity ? { minSeverity: opts.minSeverity } : {}),
    ...(opts.maxProblems ? { maxProblems: opts.maxProblems } : {}),
    ...(opts.maxEvidenceChars ? { maxEvidenceChars: opts.maxEvidenceChars } : {}),
    ...(opts.project ? { project: opts.project } : {}),
    ...(realSessions.length ? { sessions: realSessions } : {}),
  });

  const lang = opts.lang ?? 'en';
  const hasAtlas = pool.some((f) => f.sessionId === ATLAS_SOURCE);
  let text = base.text;
  if (hasAtlas) text = text.replace(ATLAS_INTRO[lang], `$1${ATLAS_REPLACEMENT[lang]}`);
  if (!realSessions.length) text = text.replace(SESSION_LINE_RE, '');

  // An atlas-only report has no sessions, so neither the per-problem counter nor "session atlas" may be printed.
  text = text
    .split('\n')
    .filter((line) => !SESSION_COUNT_RE.test(line))
    .join('\n')
    .replace(/\s*·\s*(session|sesja)\s+atlas\b/g, '')
    .replace(/,\s*(session|sesja)\s+atlas\b/g, '')
    // `agent `skill:x`` → `node skill "x"` — the same wording the lint message itself uses.
    .replace(/\bagent\s+`((?:agent|skill|command|instruction-file|script|external):[^`]+)`/g, (_m, id: string) => `node ${nodeLabel(id)}`)
    // The detail already ends in `(path:line)`; the "(no file)" marker must not end up double-parenthesised.
    .replace(/\(\(no file\)\)/g, '(no file)')
    .replace(/\n{3,}/g, '\n\n');

  return { ...base, text };
}

/**
 * Rules that fell through to the generic "open it and look" advice, i.e. rules this adapter does not know specifically.
 * Reported so a new atlas rule shows up here instead of quietly producing a vague report. The test keeps the exact
 * wording in one place, so checking for "known" means comparing against that wording rather than a shape.
 */
const GENERIC: Record<FixLang, RegExp> = { en: /^Open .+ and make the smallest change/, pl: /^Otwórz .+ i wprowadź najmniejszą zmianę/ };

/** The rules in `findings` that got only the generic direction — a signal to teach the adapter that rule. */
export function unknownRules(findings: Finding[], lang: FixLang = 'en'): string[] {
  return [...new Set(findings.filter((f) => GENERIC[lang].test(f.recommendation)).map((f) => f.rule))].sort();
}

/** Severity worst-first, for callers that need their own ordering. */
export const worstFirst = (a: Severity, b: Severity): number => RANK[a] - RANK[b];

/**
 * How many signals each rule contributes, worst first — for the one-line summary above the report ("26 signals, all
 * `unresolved-reference`"). The same rule repeated 26 times tells the reader nothing; the count and the rule do.
 */
export function summariseByRule(issues: LintIssue[]): Array<{ rule: string; count: number; severity: Severity }> {
  const by = new Map<string, { count: number; severity: Severity }>();
  for (const i of issues) {
    const cur = by.get(i.rule);
    const sev = asSeverity(i.severity);
    by.set(i.rule, { count: (cur?.count ?? 0) + 1, severity: cur && RANK[cur.severity] <= RANK[sev] ? cur.severity : sev });
  }
  return [...by.entries()]
    .map(([rule, v]) => ({ rule, ...v }))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.count - a.count);
}