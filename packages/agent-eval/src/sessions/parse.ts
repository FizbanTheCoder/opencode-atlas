import type { Session } from './model.js';
import { parseOpenCodeJson } from './parse-json.js';
import { parseOpenCodeMarkdown } from './parse-markdown.js';
import { parseClaudeJsonl } from './parse-claude.js';
import { parsePiJsonl } from './parse-pi.js';
import { countRedactions } from './redact.js';

/** Upload cap (characters of text); larger exports are rejected before parsing. */
export const MAX_SESSION_INPUT_CHARS = 20 * 1024 * 1024;

export type SessionFormat = 'json' | 'markdown' | 'claude-jsonl' | 'pi-jsonl';

const CLAUDE_TYPES = new Set(['user', 'assistant', 'attachment', 'system', 'queue-operation', 'last-prompt', 'mode', 'permission-mode', 'file-history-snapshot', 'summary']);

/** JSON Lines: the first line is a whole JSON object by itself (an OpenCode export is one pretty-printed object, so its first line is just `{`). */
function detectJsonl(text: string): 'claude-jsonl' | 'pi-jsonl' | undefined {
  const lines = text.split(/\r?\n/, 60).filter((l) => l.trim());
  if (lines.length === 0) return undefined;
  let first: unknown;
  try {
    first = JSON.parse(lines[0]!);
  } catch {
    return undefined;
  }
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return undefined;
  const objs: Array<Record<string, unknown>> = [];
  for (const l of lines) {
    try {
      const v = JSON.parse(l) as unknown;
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) objs.push(v as Record<string, unknown>);
    } catch {
      /* the 60th line may be cut */
    }
  }
  if (objs.some((o) => o['type'] === 'session' && typeof o['cwd'] === 'string' && typeof o['version'] === 'number')) return 'pi-jsonl';
  if (objs.some((o) => typeof o['sessionId'] === 'string' && typeof o['type'] === 'string' && CLAUDE_TYPES.has(o['type'] as string))) return 'claude-jsonl';
  return undefined;
}

export function detectSessionFormat(text: string): SessionFormat | undefined {
  const jsonl = detectJsonl(text);
  if (jsonl) return jsonl;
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
  if (format === 'claude-jsonl') return parseClaudeJsonl(text);
  if (format === 'pi-jsonl') return parsePiJsonl(text);
  throw new Error('unrecognised session file: expected `opencode export <id>` JSON, the OpenCode markdown export (starts with "# title" and "**Session ID:**"), a Claude Code session (.jsonl) or a Pi session (.jsonl)');
}
