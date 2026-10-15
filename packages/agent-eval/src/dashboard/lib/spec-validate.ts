import { parse } from 'yaml';

export interface SpecValidation {
  ok: boolean;
  errors: string[];
  /** Non-blocking findings (e.g. `expect_subagents` that the static graph says the agent never delegates to). */
  warnings: string[];
}

/**
 * What the project actually declares, derived from the opencode-atlas graph on the
 * server (`knownTargetsFromGraph`). Kept as plain arrays/records so this module stays
 * browser-safe and dependency-free.
 */
export interface KnownTargets {
  /** Canonical agent names (`folder/name` for nested agents). */
  agents: string[];
  skills: string[];
  commands: string[];
  /** alias → canonical: agent short names and skill directory names. */
  aliases: Record<string, string>;
  /** canonical agent → agents it delegates to (static `delegates-to` edges). */
  delegates: Record<string, string[]>;
  /** canonical agent → skills it uses (static `uses-skill` edges). */
  usesSkills: Record<string, string[]>;
}

/** Minimal structural view of an atlas graph (avoids importing opencode-atlas types into browser code). */
interface GraphLike {
  nodes: Array<{ id: string; kind: string; name: string; meta: Record<string, unknown> }>;
  edges: Array<{ from: string; to: string; kind: string }>;
}

/** Build `KnownTargets` from an atlas graph (server side). */
export function knownTargetsFromGraph(graph: GraphLike): KnownTargets {
  const out: KnownTargets = { agents: [], skills: [], commands: [], aliases: {}, delegates: {}, usesSkills: {} };
  const nameById = new Map<string, string>();
  const shortCounts = new Map<string, string[]>();
  for (const n of graph.nodes) {
    nameById.set(n.id, n.name);
    if (n.kind === 'agent') {
      out.agents.push(n.name);
      const short = typeof n.meta['shortName'] === 'string' ? (n.meta['shortName'] as string) : undefined;
      if (short) shortCounts.set(short, [...(shortCounts.get(short) ?? []), n.name]);
    } else if (n.kind === 'skill') {
      out.skills.push(n.name);
      const dir = typeof n.meta['dirName'] === 'string' ? (n.meta['dirName'] as string) : undefined;
      if (dir && dir !== n.name) out.aliases[dir] = n.name;
    } else if (n.kind === 'command') {
      out.commands.push(n.name);
    }
  }
  const agentSet = new Set(out.agents);
  for (const [short, canon] of shortCounts) {
    if (canon.length === 1 && !agentSet.has(short)) out.aliases[short] = canon[0]!;
  }
  for (const e of graph.edges) {
    if (!e.from.startsWith('agent:')) continue;
    const from = nameById.get(e.from);
    const to = nameById.get(e.to);
    if (!from || !to) continue;
    if (e.kind === 'delegates-to' && e.to.startsWith('agent:')) {
      (out.delegates[from] ??= []).push(to);
    } else if (e.kind === 'uses-skill' && e.to.startsWith('skill:')) {
      (out.usesSkills[from] ??= []).push(to);
    }
  }
  out.agents.sort();
  out.skills.sort();
  out.commands.sort();
  return out;
}

type TargetKind = 'agent' | 'skill' | 'command';

function canonical(known: KnownTargets, kind: TargetKind, name: string): string | undefined {
  const raw = name.trim().replace(/^@/, '');
  const list = kind === 'agent' ? known.agents : kind === 'skill' ? known.skills : known.commands;
  if (list.includes(raw)) return raw;
  const alias = known.aliases[raw];
  if (alias && list.includes(alias)) return alias;
  return undefined;
}

function levenshtein(a: string, b: string): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** Same tiers as `suggestAtlasNames` in src/discovery/atlas-adapter.ts: basename match, small edit distance, then substring / shared tokens. */
function suggestions(known: KnownTargets, kind: TargetKind, name: string): string[] {
  const raw = name.trim().replace(/^@/, '').toLowerCase();
  const list = kind === 'agent' ? known.agents : kind === 'skill' ? known.skills : known.commands;
  const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  const tokens = new Set(base.split(/[-_.]/).filter(Boolean));
  const scored: Array<[string, number]> = [];
  for (const c of list) {
    const lc = c.toLowerCase();
    const cbase = lc.includes('/') ? lc.slice(lc.lastIndexOf('/') + 1) : lc;
    if (cbase === base) {
      scored.push([c, 0]);
      continue;
    }
    const d = levenshtein(cbase, base);
    if (d <= Math.max(2, Math.floor(base.length / 4))) {
      scored.push([c, 1 + d]);
      continue;
    }
    if (lc.includes(raw) || raw.includes(cbase)) {
      scored.push([c, 20]);
      continue;
    }
    const ctokens = cbase.split(/[-_.]/).filter(Boolean);
    const shared = ctokens.filter((t) => tokens.has(t)).length;
    if (shared >= 2 && shared * 2 >= Math.min(tokens.size, ctokens.length)) scored.push([c, 30 - shared]);
  }
  const ranked = scored.sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]));
  const best = ranked.length && ranked[0]![1] < 20 ? ranked.filter(([, s]) => s < 20) : ranked;
  return best.slice(0, 3).map(([c]) => c);
}

function notFound(known: KnownTargets, kind: TargetKind, name: string): string {
  const s = suggestions(known, kind, name);
  const hint = s.length ? ` (did you mean ${s.map((x) => `"${x}"`).join(', ')}?)` : '';
  return `${kind} "${name}" does not exist in this project${hint}.`;
}

/**
 * Lightweight structural validation of an eval-spec YAML document. The CLI's
 * zod schema (src/eval/spec-loader.ts) does full validation at run time; this
 * catches the common authoring mistakes in the browser before saving.
 *
 * With `known` (the project's atlas targets) it also checks that the spec's
 * agent / skill / command / parent exist (errors with "did you mean" hints) and
 * that `expect_subagents` / `expect_skills` are reachable from the agent according
 * to the static graph (warnings — the agent may still call them, but nothing in its
 * prompt or permission.task says so).
 */
export function validateSpecContent(content: string, known?: KnownTargets): SpecValidation {
  let doc: unknown;
  try {
    doc = parse(content);
  } catch (e) {
    return { ok: false, errors: [`YAML parse error: ${e instanceof Error ? e.message : String(e)}`], warnings: [] };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['Spec must be a YAML mapping (object).'], warnings: [] };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const s = doc as Record<string, unknown>;
  const mode = typeof s['mode'] === 'string' ? (s['mode'] as string) : undefined;
  const str = (k: string): string | undefined => (typeof s[k] === 'string' && (s[k] as string).trim() ? (s[k] as string).trim() : undefined);

  if (mode === 'skill') {
    if (!str('skill')) errors.push('`skill` is required when mode is "skill".');
  } else if (mode === 'command') {
    if (!str('command')) errors.push('`command` is required when mode is "command".');
  } else if (!str('agent') && !isObject(s['audio_agent'])) {
    errors.push('`agent` is required (or set `mode: skill` / `mode: command`, or `audio_agent`).');
  }
  const audioAgent = s['audio_agent'];
  if (audioAgent !== undefined) {
    const a = isObject(audioAgent) ? audioAgent : undefined;
    const type = a && typeof a['type'] === 'string' ? (a['type'] as string) : undefined;
    const key = type === 'http' ? 'url' : type === 'command' ? 'command' : type === 'module' ? 'path' : undefined;
    if (!type || !key) errors.push('`audio_agent.type` must be http, command or module.');
    else if (typeof a?.[key] !== 'string' || !(a[key] as string).trim()) errors.push(`\`audio_agent.${key}\` is required for type ${type}.`);
  }
  if (str('parent') && mode !== 'subagent') {
    errors.push('`parent` is only valid when mode is "subagent".');
  }

  // Existence checks against the project (atlas graph).
  let agentCanonical: string | undefined;
  if (known) {
    const agent = str('agent');
    if (agent) {
      agentCanonical = canonical(known, 'agent', agent);
      if (!agentCanonical) errors.push(notFound(known, 'agent', agent));
    }
    const skill = str('skill');
    if (skill && !canonical(known, 'skill', skill)) errors.push(notFound(known, 'skill', skill));
    const command = str('command');
    if (command && !canonical(known, 'command', command)) errors.push(notFound(known, 'command', command));
    const parent = str('parent');
    if (parent) {
      const p = canonical(known, 'agent', parent);
      if (!p) errors.push(notFound(known, 'agent', parent).replace(/^agent/, 'parent agent'));
      else if (agentCanonical && !(known.delegates[p] ?? []).includes(agentCanonical)) {
        warnings.push(`parent "${parent}" never delegates to "${agent}" according to the static graph (no @mention / permission.task) — the delegation will probably not happen.`);
      }
    }
  }

  const tcs = s['test_cases'];
  if (!Array.isArray(tcs) || tcs.length === 0) {
    errors.push('`test_cases` must be a non-empty list.');
  } else {
    tcs.forEach((tc, i) => {
      if (!tc || typeof tc !== 'object') {
        errors.push(`test_cases[${i}] must be a mapping.`);
        return;
      }
      const t = tc as Record<string, unknown>;
      if (typeof t['id'] !== 'string' || !(t['id'] as string).trim()) {
        errors.push(`test_cases[${i}].id is required.`);
      }
      const spoken = isObject(t['audio']);
      if (!spoken && (typeof t['prompt'] !== 'string' || !(t['prompt'] as string).trim())) {
        errors.push(`test_cases[${i}].prompt is required (or an \`audio\` input).`);
      }
      if (audioAgent !== undefined && !spoken) errors.push(`test_cases[${i}].audio is required when the spec has \`audio_agent\`.`);
      if (t['audio'] !== undefined) {
        const au = isObject(t['audio']) ? t['audio'] : {};
        const given = ['file', 'say'].filter((k) => typeof au[k] === 'string' && (au[k] as string).trim());
        if (given.length !== 1) errors.push(`test_cases[${i}].audio needs exactly one of \`file\` / \`say\`.`);
        if (au['deliver'] !== undefined && !['transcript', 'attach', 'both'].includes(String(au['deliver']))) errors.push(`test_cases[${i}].audio.deliver must be transcript, attach or both.`);
      }
      if (Array.isArray(t['assert'])) {
        (t['assert'] as unknown[]).forEach((a, j) => {
          if (!isObject(a) || a['type'] !== 'audio') return;
          const check = a['audio_check'];
          const where = `test_cases[${i}].assert[${j}]`;
          if (typeof check !== 'string' || !AUDIO_CHECKS.includes(check)) errors.push(`${where}.audio_check must be one of: ${AUDIO_CHECKS.join(', ')}.`);
          else if (check !== 'input_intelligible' && audioAgent === undefined && !isObject(t['audio_reply'])) errors.push(`${where}: checks on the reply need \`audio_reply\` (or an \`audio_agent\`).`);
          else if (check === 'input_intelligible' && !spoken) errors.push(`${where}: input_intelligible needs an \`audio\` input on the case.`);
        });
      }
      if (!Array.isArray(t['assert']) || (t['assert'] as unknown[]).length === 0) {
        errors.push(`test_cases[${i}].assert must be a non-empty list.`);
      } else if (known) {
        (t['assert'] as unknown[]).forEach((a, j) => {
          if (!a || typeof a !== 'object' || (a as Record<string, unknown>)['type'] !== 'invocation') return;
          const inv = a as Record<string, unknown>;
          const where = `test_cases[${i}].assert[${j}]`;
          for (const n of asStrings(inv['expect_subagents'])) {
            const c = canonical(known, 'agent', n);
            if (!c) errors.push(`${where}.expect_subagents: ${notFound(known, 'agent', n)}`);
            else if (agentCanonical && !(known.delegates[agentCanonical] ?? []).includes(c)) {
              warnings.push(`${where}.expect_subagents: "${n}" is not reachable from "${agentCanonical}" in the static graph (no @mention / permission.task delegates-to edge).`);
            }
          }
          for (const n of asStrings(inv['expect_skills'])) {
            const c = canonical(known, 'skill', n);
            if (!c) errors.push(`${where}.expect_skills: ${notFound(known, 'skill', n)}`);
            else if (agentCanonical && !(known.usesSkills[agentCanonical] ?? []).includes(c)) {
              warnings.push(`${where}.expect_skills: "${n}" is not referenced by "${agentCanonical}" in the static graph (no uses-skill edge).`);
            }
          }
          for (const n of asStrings(inv['expect_commands'])) {
            if (!canonical(known, 'command', n)) errors.push(`${where}.expect_commands: ${notFound(known, 'command', n)}`);
          }
        });
      }
    });
  }

  return { ok: errors.length === 0, errors, warnings };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The checks of the Voice add-on that `type: audio` accepts as `audio_check` (kept in step with `addons/voice/assertions.ts`). */
const AUDIO_CHECKS = [
  'transcript_contains', 'transcript_not_contains', 'transcript_regex', 'language', 'same_language_as_input', 'heard_wer', 'input_intelligible',
  'text_audio_wer', 'latency_ms', 'duration_s', 'max_words', 'silence_ratio', 'longest_pause_ms', 'audible', 'no_clipping', 'meta_includes',
  'no_machine_speech', 'llm_judge',
];

function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

const BASE_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Sanitize a user-provided spec name into a safe `<name>.eval.yaml` filename. */
export function specFileName(name: string): string {
  let base = name
    .trim()
    .replace(/\.eval\.ya?ml$/i, '')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!base) base = 'spec';
  return `${base}.eval.yaml`;
}

/** True when a spec name (with or without the .eval.yaml suffix) is safe. */
export function isValidSpecName(name: string): boolean {
  const base = name.trim().replace(/\.eval\.ya?ml$/i, '');
  return BASE_NAME_RE.test(base);
}
