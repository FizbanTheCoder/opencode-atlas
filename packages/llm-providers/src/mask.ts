/**
 * Secret masking. Keys never leave the process unmasked: `providers list`, the dashboard API and the usage log
 * all go through `maskSecret` / `redact`.
 */

/** `sk-ant-api03-…abcd` style: keeps a short prefix and the last 4 characters; short values become `…`. */
export function maskSecret(value: string | undefined | null): string {
  if (!value) return "";
  const s = String(value);
  if (s.length < 12) return "…";
  const prefixMatch = /^([a-z0-9]{1,6}-)/i.exec(s);
  const prefix = prefixMatch ? prefixMatch[1]! : s.slice(0, 3);
  return `${prefix}…${s.slice(-4)}`;
}

const SECRET_KEY = /(^|[_-])(key|token|secret|password|authorization|credential)s?$/i;
const BEARER = /^(Bearer|Basic)\s+(\S+)$/i;

/**
 * Deep copy with every secret-looking value masked: object keys matching key/token/secret/password/authorization,
 * `credential.value` of inline credentials, `Authorization`/`x-api-key` headers (any case).
 * Non-secret strings are untouched. Safe to call on settings, request headers and API responses.
 */
export function redact<T>(input: T): T {
  return walk(input, "") as T;
}

function walk(v: unknown, key: string): unknown {
  if (Array.isArray(v)) return v.map((x) => walk(x, key));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const inline = o.kind === "inline" && typeof o.value === "string";
    for (const [k, val] of Object.entries(o)) {
      if (inline && k === "value") out[k] = maskSecret(val as string);
      else if (typeof val === "string" && isSecretKey(k)) out[k] = maskHeaderOrSecret(val);
      else out[k] = walk(val, k);
    }
    return out;
  }
  if (typeof v === "string" && isSecretKey(key)) return maskHeaderOrSecret(v);
  return v;
}

function maskHeaderOrSecret(value: string): string {
  const m = BEARER.exec(value);
  return m ? `${m[1]} ${maskSecret(m[2])}` : maskSecret(value);
}

export function isSecretKey(key: string): boolean {
  if (!key) return false;
  const k = key.toLowerCase();
  if (k === "x-api-key" || k === "api-key" || k === "apikey" || k === "authorization" || k === "auth") return true;
  if (k === "kind" || k === "name" || k === "path") return false;
  return SECRET_KEY.test(k);
}

/** True when the text looks like it contains a raw API key (used by `providers doctor` on log/graph files). */
export function looksLikeSecret(text: string): boolean {
  return /\b(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|ghu_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,})\b/.test(text);
}
