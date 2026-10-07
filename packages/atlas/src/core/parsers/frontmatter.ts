import matter from "gray-matter";

export interface ParsedMarkdown {
  hasFrontmatter: boolean;
  data: Record<string, unknown>;
  /** Body without the frontmatter block. */
  content: string;
  /** 1-based line number where the body starts in the original file (for evidence line numbers). */
  bodyStartLine: number;
  /** YAML error, reduced to its first line (the library appends a code excerpt). */
  error?: string;
  /** 1-based line of the file the YAML error points at, when known. */
  errorLine?: number;
}

/**
 * gray-matter wrapper: never throws, reports YAML errors, and tells the caller where the body starts
 * so that reference evidence can point at real file lines.
 */
export function parseMarkdown(raw: string): ParsedMarkdown {
  const text = raw.replace(/^﻿/, "");
  if (!/^---\r?\n/.test(text)) {
    return { hasFrontmatter: false, data: {}, content: text, bodyStartLine: 1 };
  }
  try {
    const parsed = matter(text, {}); // explicit options bypass the library cache, which keeps a half-built result of a failed parse and returns it without the error next time
    const data = (parsed.data ?? {}) as Record<string, unknown>;
    // Count lines in the raw text up to the closing fence: opening fence + YAML lines, then +1 for the closing fence,
    // +1 for the first body line. gray-matter keeps the newline right after the closing fence as content line 1.
    const close = text.indexOf("\n---", 3);
    const linesBeforeClose = close === -1 ? 1 : text.slice(0, close).split(/\r?\n/).length;
    const bodyStartLine = linesBeforeClose + 2;
    return { hasFrontmatter: true, data, content: parsed.content, bodyStartLine };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]!.trim().replace(/:$/, "");
    // js-yaml reports a 0-based line inside the frontmatter text; its first line is the file's opening fence, so the file line is +1
    const mark = (err as { mark?: { line?: unknown } } | undefined)?.mark;
    const errorLine = typeof mark?.line === "number" ? mark.line + 1 : undefined;
    // Fall back: strip the block manually so references in the body are still scanned.
    const end = text.indexOf("\n---", 4);
    const content = end === -1 ? "" : text.slice(text.indexOf("\n", end + 1) + 1);
    const fmLines = end === -1 ? 0 : text.slice(0, end).split(/\r?\n/).length;
    return { hasFrontmatter: true, data: {}, content, bodyStartLine: fmLines + 2, error: message, ...(errorLine !== undefined ? { errorLine } : {}) };
  }
}

export function asString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function asBoolean(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}
