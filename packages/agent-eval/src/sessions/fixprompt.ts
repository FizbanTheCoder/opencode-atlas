import type { Finding, Severity } from './findings.js';

/**
 * Turns findings into text a person can paste (S25e-1): a compact prompt for Claude / OpenCode that asks for the fix, or the
 * description of an issue for a tracker (Jira etc.). Pure and deterministic — the analyser's hypotheses become a to-do list,
 * nothing is sent anywhere. Kept small on purpose: one entry per problem (rule × agent), one short evidence excerpt, no
 * session dumps. Evidence is already secret-masked at import.
 */

export type FixFormat = 'prompt' | 'issue';
export type FixLang = 'en' | 'pl';

export interface FixPromptOptions {
  format: FixFormat;
  lang?: FixLang;
  /** Project name for the context line. */
  project?: string;
  /** Lowest severity included (default warning). */
  minSeverity?: Severity;
  /** Only these finding ids (as in the analysis). */
  findingIds?: string[];
  /** Agent / skill name → file path in the project, so the reader knows what to edit. */
  files?: Record<string, string>;
  /** Names of the analysed sessions, for the context line. */
  sessions?: string[];
  maxProblems?: number;
  maxEvidenceChars?: number;
}

export interface Problem {
  rule: string;
  severity: Severity;
  title: string;
  agent?: string;
  tool?: string;
  stage?: string;
  /** First occurrence: where to look. */
  where: { sessionId: string; turnIndex?: number };
  count: number;
  sessions: number;
  detail: string;
  evidence?: string;
  recommendation: string;
  tokens?: number;
  ms?: number;
  known: boolean;
  /** Further occurrences (session#turn), a few. */
  also: string[];
}

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

const plProblems = (n: number): string => (n === 1 ? 'problem' : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 'problemy' : 'problemów');

const T = {
  en: {
    intro: (n: number, project: string) => `Fix ${n} problem${n === 1 ? '' : 's'} found by analysing recorded agent sessions of the OpenCode project${project ? ` "${project}"` : ''} (agents, skills and commands live under .opencode/).`,
    sessions: 'Sessions analysed',
    rules: 'Rules: change only the agent / skill / command instructions or config that cause the problem. Smallest possible edit; no new features, no unrelated changes. Findings are hypotheses from heuristics — verify each against the evidence before editing, and say so if one is a false alarm. Afterwards list every edit with the problem it addresses, and add or update an eval (evals/) that would have failed before the fix.',
    where: 'Where', seen: 'Seen', evidence: 'Evidence', cost: 'Cost', direction: 'Direction', also: 'Also at', known: 'known problem', times: (c: number, s: number) => `${c}× in ${s} session${s === 1 ? '' : 's'}`,
    more: (n: number) => `(${n} further problem${n === 1 ? '' : 's'} omitted — lower severity or the same rules elsewhere)`,
    agent: 'agent', stage: 'stage', turn: 'turn', session: 'session',
    issueTitle: (n: number, who: string) => `Fix ${n} problem${n === 1 ? '' : 's'} in ${who} found by session analysis`,
    context: 'Context', problems: 'Problems', ac: 'Acceptance criteria',
    acItems: ['Each problem above is fixed, or marked as a false alarm with a reason.', 'A re-run of the same scenario no longer shows these findings (agent-eval sessions analyze).', 'An eval covers each fixed problem and fails without the fix.', 'No unrelated behaviour changed.'],
    none: 'No problems at the chosen severity.',
  },
  pl: {
    intro: (n: number, project: string) => `Napraw ${n} ${plProblems(n)} znalezione w analizie nagranych sesji agentów projektu OpenCode${project ? ` „${project}”` : ''} (agenci, skille i komendy są w .opencode/).`,
    sessions: 'Analizowane sesje',
    rules: 'Zasady: zmieniaj tylko instrukcje / konfigurację agentów, skilli i komend, które powodują problem. Najmniejsza możliwa zmiana; bez nowych funkcji i niezwiązanych zmian. Ustalenia to hipotezy z heurystyk — sprawdź każde na dowodzie przed edycją i napisz, jeśli któreś jest fałszywym alarmem. Na końcu wypisz każdą zmianę z problemem, którego dotyczy, i dodaj lub zaktualizuj eval (evals/), który przed poprawką by nie przeszedł.',
    where: 'Gdzie', seen: 'Co widać', evidence: 'Dowód', cost: 'Koszt', direction: 'Kierunek', also: 'Także w', known: 'znany problem', times: (c: number, s: number) => `${c}× w ${s} ${s === 1 ? 'sesji' : 'sesjach'}`,
    more: (n: number) => `(pominięto kolejne problemy: ${n} — niższa waga lub te same reguły gdzie indziej)`,
    agent: 'agent', stage: 'etap', turn: 'tura', session: 'sesja',
    issueTitle: (n: number, who: string) => `Poprawić ${n} ${plProblems(n)} w ${who} (analiza sesji)`,
    context: 'Kontekst', problems: 'Problemy', ac: 'Kryteria akceptacji',
    acItems: ['Każdy z problemów jest naprawiony albo oznaczony jako fałszywy alarm z uzasadnieniem.', 'Ponowne uruchomienie tego samego scenariusza nie pokazuje tych ustaleń (agent-eval sessions analyze).', 'Eval pokrywa każdy naprawiony problem i nie przechodzi bez poprawki.', 'Żadne niezwiązane zachowanie się nie zmieniło.'],
    none: 'Brak problemów przy wybranej wadze.',
  },
} as const;

const clip = (s: string, n: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= n ? flat : `${flat.slice(0, n - 1)}…`;
};
const fmtTok = (n: number): string => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const fmtMs = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

/** One problem per rule × agent (× tool for tool-level rules), worst first. */
export function groupProblems(findings: Finding[], minSeverity: Severity = 'warning'): Problem[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    if (RANK[f.severity] > RANK[minSeverity]) continue;
    const key = `${f.rule}|${f.agent ?? '*'}|${f.tool ?? '*'}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const out: Problem[] = [];
  for (const list of groups.values()) {
    const first = list[0]!;
    const tokens = list.reduce((n, f) => n + (f.impact?.tokens ?? 0), 0);
    const ms = list.reduce((n, f) => n + (f.impact?.ms ?? 0), 0);
    out.push({
      rule: first.rule,
      severity: list.reduce<Severity>((w, f) => (RANK[f.severity] < RANK[w] ? f.severity : w), first.severity),
      title: first.title,
      ...(first.agent ? { agent: first.agent } : {}),
      ...(first.tool ? { tool: first.tool } : {}),
      ...(first.stage ? { stage: first.stage } : {}),
      where: { sessionId: first.sessionId, ...(first.turnIndex !== undefined ? { turnIndex: first.turnIndex } : {}) },
      count: list.length,
      sessions: new Set(list.map((f) => f.sessionId)).size,
      detail: first.detail,
      ...(first.evidence ? { evidence: first.evidence } : {}),
      recommendation: first.recommendation,
      ...(tokens ? { tokens } : {}),
      ...(ms ? { ms } : {}),
      known: list.every((f) => !!f.triage),
      also: list.slice(1, 4).map((f) => `${f.sessionId}${f.turnIndex !== undefined ? `#${f.turnIndex}` : ''}`),
    });
  }
  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.count - a.count || (b.tokens ?? 0) - (a.tokens ?? 0));
}

function fileOf(p: Problem, files: Record<string, string> | undefined): string | undefined {
  if (!files) return undefined;
  if (p.agent && files[p.agent]) return files[p.agent];
  // `team/analyzer` may be recorded as `analyzer`: try the short name
  const short = p.agent?.split('/').pop();
  return short ? Object.entries(files).find(([k]) => k.split('/').pop() === short)?.[1] : undefined;
}

function whereLine(p: Problem, files: Record<string, string> | undefined, t: (typeof T)['en'] | (typeof T)['pl']): string {
  const parts: string[] = [];
  if (p.agent) {
    const f = fileOf(p, files);
    parts.push(`${t.agent} \`${p.agent}\`${f ? ` (${f})` : ''}`);
  }
  if (p.stage) parts.push(`${t.stage} ${p.stage}`);
  if (p.tool) parts.push(p.tool);
  parts.push(`${t.session} ${p.where.sessionId}${p.where.turnIndex !== undefined ? `, ${t.turn} ${p.where.turnIndex}` : ''}`);
  return parts.join(' · ');
}

export function buildFixText(findings: Finding[], opts: FixPromptOptions): { text: string; problems: number; omitted: number } {
  const t = T[opts.lang ?? 'en'];
  const maxEvidence = opts.maxEvidenceChars ?? 240;
  let pool = findings;
  if (opts.findingIds) {
    const ids = new Set(opts.findingIds);
    pool = findings.filter((f) => ids.has(f.id));
  }
  const all = groupProblems(pool, opts.findingIds ? 'info' : (opts.minSeverity ?? 'warning'));
  const max = opts.maxProblems ?? 15;
  const problems = all.slice(0, max);
  const omitted = all.length - problems.length;
  if (problems.length === 0) return { text: t.none + '\n', problems: 0, omitted: 0 };

  const lines: string[] = [];
  const body = (): void => {
    problems.forEach((p, i) => {
      lines.push(opts.format === 'issue' ? `### ${i + 1}. ${p.title}` : `## ${i + 1}. ${p.title}`);
      lines.push(`[${p.severity} · ${p.rule} · ${t.times(p.count, p.sessions)}${p.known ? ` · ${t.known}` : ''}]`);
      lines.push(`- ${t.where}: ${whereLine(p, opts.files, t)}`);
      lines.push(`- ${t.seen}: ${clip(p.detail, 280)}`);
      if (p.evidence) lines.push(`- ${t.evidence}: "${clip(p.evidence, maxEvidence)}"`);
      if (p.tokens || p.ms) lines.push(`- ${t.cost}: ${[p.tokens ? `~${fmtTok(p.tokens)} tokens` : '', p.ms ? `~${fmtMs(p.ms)}` : ''].filter(Boolean).join(', ')}`);
      lines.push(`- ${t.direction}: ${clip(p.recommendation, 260)}`);
      if (p.also.length) lines.push(`- ${t.also}: ${p.also.join(', ')}`);
      lines.push('');
    });
    if (omitted > 0) lines.push(t.more(omitted), '');
  };

  if (opts.format === 'prompt') {
    lines.push(t.intro(problems.length + omitted, opts.project ?? ''));
    if (opts.sessions?.length) lines.push(`${t.sessions}: ${opts.sessions.slice(0, 5).join(', ')}${opts.sessions.length > 5 ? ` (+${opts.sessions.length - 5})` : ''}`);
    lines.push('', t.rules, '');
    body();
  } else {
    const who = [...new Set(problems.map((p) => p.agent).filter((a): a is string => !!a))];
    lines.push(`# ${t.issueTitle(problems.length + omitted, who.length === 0 ? (opts.project ?? 'the project') : who.slice(0, 3).join(', ') + (who.length > 3 ? ' …' : ''))}`, '');
    lines.push(`## ${t.context}`, `${t.intro(problems.length + omitted, opts.project ?? '')}${opts.sessions?.length ? ` ${t.sessions}: ${opts.sessions.slice(0, 5).join(', ')}.` : ''}`, '');
    lines.push(`## ${t.problems}`, '');
    body();
    lines.push(`## ${t.ac}`, ...t.acItems.map((a) => `- [ ] ${a}`), '');
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', problems: problems.length, omitted };
}
