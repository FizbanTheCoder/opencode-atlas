/**
 * The trainable document (skill `SKILL.md` or agent `.md`) and the bounded edits applied to it (F2, F6).
 *
 * Only the body is trainable: the YAML frontmatter (tools, permissions, model, description) is carried through byte for byte, and a
 * `<!-- LOCKED_START -->…<!-- LOCKED_END -->` region inside the body is never touched either. An edit that cannot be placed exactly
 * (target missing, target inside a locked part, empty) is skipped and reported — never guessed.
 */

export const LOCKED_START = '<!-- LOCKED_START -->';
export const LOCKED_END = '<!-- LOCKED_END -->';

export type EditOp = 'append' | 'insert_after' | 'replace' | 'delete';

export interface Edit {
  op: EditOp;
  /** Exact text of the document that `insert_after` / `replace` / `delete` act on. */
  target?: string;
  content?: string;
}

export type EditStatus = 'applied' | 'skipped_locked' | 'skipped_target_not_found' | 'skipped_missing_target' | 'skipped_empty_content' | 'skipped_unknown_op';

export interface EditReport {
  index: number;
  op: string;
  status: EditStatus;
}

export interface SplitDocument {
  /** Everything up to and including the closing `---` line and its newline; empty when the file has no frontmatter. */
  frontmatter: string;
  body: string;
}

/** Splits a leading `---` … `---` block off the text. A file that does not start with one has no frontmatter. */
export function splitDocument(text: string): SplitDocument {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { frontmatter: '', body: text };
  return { frontmatter: m[0], body: text.slice(m[0].length) };
}

export const joinDocument = (d: SplitDocument): string => d.frontmatter + d.body;

function lockedRanges(body: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let from = 0;
  for (;;) {
    const s = body.indexOf(LOCKED_START, from);
    if (s === -1) break;
    const e = body.indexOf(LOCKED_END, s + LOCKED_START.length);
    if (e === -1) {
      out.push([s, body.length]); // an unterminated lock protects the rest of the body
      break;
    }
    out.push([s, e + LOCKED_END.length]);
    from = e + LOCKED_END.length;
  }
  return out;
}

const overlapsLocked = (body: string, start: number, end: number): boolean => lockedRanges(body).some(([s, e]) => start < e && end > s);

/** Locked markers in content would let an edit forge a protected region, so they are stripped. */
const clean = (s: string | undefined): string => (s ?? '').replace(new RegExp(`${LOCKED_START}|${LOCKED_END}`, 'g'), '').trim();

function applyOne(body: string, edit: Edit): { body: string; status: EditStatus } {
  const content = clean(edit.content);
  const target = edit.target ?? '';
  switch (edit.op) {
    case 'append':
      if (!content) return { body, status: 'skipped_empty_content' };
      return { body: `${body.replace(/\s+$/, '')}\n\n${content}\n`, status: 'applied' };
    case 'insert_after': {
      if (!content) return { body, status: 'skipped_empty_content' };
      if (!target) return { body, status: 'skipped_missing_target' };
      const at = body.indexOf(target);
      if (at === -1) return { body, status: 'skipped_target_not_found' };
      const after = at + target.length;
      if (overlapsLocked(body, at, after)) return { body, status: 'skipped_locked' };
      const nl = body.indexOf('\n', after);
      const cut = nl === -1 ? body.length : nl + 1;
      // inserting inside a locked region (the line end lies past a lock start) would split it
      if (lockedRanges(body).some(([s, e]) => cut > s && cut <= e && after < s)) return { body, status: 'skipped_locked' };
      const head = body.slice(0, cut);
      return { body: `${head}${head.endsWith('\n') ? '' : '\n'}\n${content}\n${body.slice(cut)}`, status: 'applied' };
    }
    case 'replace': {
      if (!target) return { body, status: 'skipped_missing_target' };
      if (!content) return { body, status: 'skipped_empty_content' };
      const at = body.indexOf(target);
      if (at === -1) return { body, status: 'skipped_target_not_found' };
      if (overlapsLocked(body, at, at + target.length)) return { body, status: 'skipped_locked' };
      return { body: body.slice(0, at) + content + body.slice(at + target.length), status: 'applied' };
    }
    case 'delete': {
      if (!target) return { body, status: 'skipped_missing_target' };
      const at = body.indexOf(target);
      if (at === -1) return { body, status: 'skipped_target_not_found' };
      if (overlapsLocked(body, at, at + target.length)) return { body, status: 'skipped_locked' };
      return { body: body.slice(0, at) + body.slice(at + target.length), status: 'applied' };
    }
    default:
      return { body, status: 'skipped_unknown_op' };
  }
}

/** Applies the edits in order to the body of `doc`; the frontmatter is returned untouched. */
export function applyEdits(doc: string, edits: readonly Edit[]): { doc: string; reports: EditReport[]; applied: number } {
  const parts = splitDocument(doc);
  let body = parts.body;
  let applied = 0;
  const reports = edits.map((edit, index): EditReport => {
    const r = applyOne(body, edit);
    body = r.body;
    if (r.status === 'applied') applied++;
    return { index, op: String(edit.op), status: r.status };
  });
  return { doc: joinDocument({ frontmatter: parts.frontmatter, body }), reports, applied };
}

/** True when `a` and `b` differ only in the body (the frontmatter is identical) — the F2 invariant. */
export const sameFrontmatter = (a: string, b: string): boolean => splitDocument(a).frontmatter === splitDocument(b).frontmatter;
