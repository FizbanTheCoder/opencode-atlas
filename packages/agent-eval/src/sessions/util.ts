import { createHash } from 'node:crypto';

/** Caps keeping a stored session small even when a tool printed megabytes. */
export const MAX_TEXT_CHARS = 40_000;
export const MAX_TOOL_OUTPUT_CHARS = 30_000;
export const MAX_TOOL_INPUT_CHARS = 30_000;

export const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** Cuts to `max` characters and says how much was dropped (the original length is kept separately by callers). */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[… ${text.length - max} characters cut]`;
}

/** Rough token estimate for text (≈ 4 characters per token for English / code). Only used when real counts are missing. */
export const estimateTokens = (chars: number): number => Math.ceil(chars / 4);

/** Stable JSON (sorted keys) so two calls with the same arguments hash equal regardless of key order. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}

/** Id-safe slug: used for stored file names and eval ids. */
export const slug = (s: string, max = 40): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || 'x';

export const SESSION_ID_RE = /^[A-Za-z0-9_.-]{1,80}$/;
