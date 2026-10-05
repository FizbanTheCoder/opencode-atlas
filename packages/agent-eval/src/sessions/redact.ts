import { redact as redactObject } from 'llm-providers';

/**
 * Session text goes to disk and to a browser: key-like strings are masked first (S24). The patterns are deliberately the ones
 * that cause real incidents — provider API keys, GitHub tokens, AWS access keys, bearer tokens, `password=`-style assignments.
 * A false positive costs a masked word; a false negative would store a credential.
 */
const PATTERNS: Array<[RegExp, (m: string, ...g: string[]) => string]> = [
  [/\bsk-ant-[A-Za-z0-9_-]{12,}/g, (m) => mask(m)],
  [/\bsk-or-v1-[A-Za-z0-9_-]{12,}/g, (m) => mask(m)],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, (m) => mask(m)],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g, (m) => mask(m)],
  [/\bAKIA[0-9A-Z]{16}\b/g, (m) => mask(m)],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, (m) => mask(m)],
  [/\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/g, (_m, scheme, token) => `${scheme} ${mask(token)}`],
  [/\b((?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, (_m, head, value) => `${head}${mask(value)}`],
];

let counter: { n: number } | undefined;

/** Runs `fn` and reports how many strings were masked while it ran (parsers are synchronous). */
export function countRedactions<T>(fn: () => T): { value: T; count: number } {
  const outer = counter;
  const mine = { n: 0 };
  counter = mine;
  try {
    return { value: fn(), count: mine.n };
  } finally {
    counter = outer;
  }
}

function mask(value: string): string {
  if (counter) counter.n++;
  return value.length < 12 ? '…' : `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** Masks secret-looking substrings of free text. */
export function maskSecretsInText(text: string): string {
  let out = text;
  for (const [re, fn] of PATTERNS) out = out.replace(re, fn as (substring: string, ...args: string[]) => string);
  return out;
}

/** Deep copy of a JSON-like value with secret keys masked (llm-providers) and secret-looking strings masked. */
export function maskSecretsDeep<T>(value: T): T {
  const walked = redactObject(value);
  const visit = (v: unknown): unknown => {
    if (typeof v === 'string') return maskSecretsInText(v);
    if (Array.isArray(v)) return v.map(visit);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, visit(x)]));
    return v;
  };
  return visit(walked) as T;
}
