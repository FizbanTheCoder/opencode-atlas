import type { Session } from './model.js';
import { parseOpenCodeJson } from './parse-json.js';
import { parseOpenCodeMarkdown } from './parse-markdown.js';
import { countRedactions } from './redact.js';

/** Upload cap (characters of text); larger exports are rejected before parsing. */
export const MAX_SESSION_INPUT_CHARS = 20 * 1024 * 1024;

export type SessionFormat = 'json' | 'markdown';

export function detectSessionFormat(text: string): SessionFormat | undefined {
  const head = text.trimStart().slice(0, 4000);
  if (head.startsWith('{') && /"messages"\s*:/.test(text.slice(0, 2_000_000)) && /"info"\s*:/.test(head)) return 'json';
  if (/^#\s+.+/.test(head) && /\*\*Session ID:\*\*/.test(head)) return 'markdown';
  return undefined;
}

/** Parses an OpenCode session export, JSON or markdown (auto-detected). Throws a readable error for anything else. */
export function parseSession(text: string): Session {
  const { value, count } = countRedactions(() => parseUncounted(text));
  return count > 0 ? { ...value, redactions: count } : value;
}

function parseUncounted(text: string): Session {
  if (text.length > MAX_SESSION_INPUT_CHARS) throw new Error(`session file is too large (${Math.round(text.length / 1024 / 1024)} MB, limit ${MAX_SESSION_INPUT_CHARS / 1024 / 1024} MB)`);
  const format = detectSessionFormat(text);
  if (format === 'json') {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw new Error(`session JSON does not parse: ${err instanceof Error ? err.message : String(err)}`);
    }
    return parseOpenCodeJson(raw);
  }
  if (format === 'markdown') return parseOpenCodeMarkdown(text);
  throw new Error('unrecognised session file: expected `opencode export <id>` JSON or the OpenCode markdown export (starts with "# title" and "**Session ID:**")');
}
