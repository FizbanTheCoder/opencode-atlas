import type { Session, ToolCall, Turn } from './model.js';
import { totalTokens } from './model.js';
import { analyzeStored, formatAnalysis } from './service.js';
import { getSession } from './store.js';
import { createZip, type ZipEntry } from './zip.js';

/**
 * Export of stored sessions as Markdown files in one ZIP: per main session a folder with an overview (the agent -> subagent tree,
 * totals, what is missing), one file per session of the tree (conversation, tool calls) and, optionally, the analysis.
 * The stored sessions are already redacted (secret-looking strings were masked on import); nothing is read from the project.
 */

const slug = (s: string, max = 40): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'x';

const fence = (text: string, lang = ''): string => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${text}\n${f}`;
};

const iso = (ms: number | undefined): string => (ms === undefined ? '-' : new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + 'Z');
const num = (n: number): string => n.toLocaleString('en-US');

function callMd(c: ToolCall): string {
  const head = `- **${c.tool}**${c.subagent ? ` -> @${c.subagent}` : ''}${c.skill ? ` (${c.skill})` : ''} - ${c.status}${c.durationMs !== undefined ? `, ${Math.round(c.durationMs / 100) / 10} s` : ''}${c.childSessionId ? ` - subagent session \`${c.childSessionId}\`` : ''}`;
  const parts = [head];
  if (c.inputText) parts.push(`  <details><summary>input${c.inputChars > c.inputText.length ? ` (cut, ${num(c.inputChars)} chars)` : ''}</summary>\n\n${fence(c.inputText, 'json')}\n\n  </details>`);
  if (c.outputText) parts.push(`  <details><summary>output${c.outputChars > c.outputText.length ? ` (cut, ${num(c.outputChars)} chars)` : ''}</summary>\n\n${fence(c.outputText)}\n\n  </details>`);
  return parts.join('\n');
}

function turnMd(t: Turn): string {
  const who = t.role === 'user' ? 'User' : `Agent ${t.agent ?? ''}`.trim();
  const meta = [t.model, t.stage ? `stage ${t.stage}` : '', t.tokens ? `${num(totalTokens(t.tokens))} tokens` : '', t.durationMs !== undefined ? `${Math.round(t.durationMs / 100) / 10} s` : '', t.error ? `ERROR ${t.error}` : ''].filter(Boolean).join(' - ');
  const lines = [`### ${t.index + 1}. ${who}${meta ? ` _(${meta})_` : ''}`];
  if (t.text) lines.push('', t.text);
  if (t.toolCalls.length) lines.push('', ...t.toolCalls.map(callMd));
  return lines.join('\n');
}

export function sessionMarkdown(s: Session, ctx: { depth: number; parent?: string }): string {
  const t = s.totals;
  const lines = [
    `# ${s.label ?? s.title}`,
    '',
    `- id: \`${s.id}\``,
    `- level: ${ctx.depth === 0 ? 'main session' : `subagent session (level ${ctx.depth})${ctx.parent ? `, started by \`${ctx.parent}\`` : ''}`}`,
    `- agent: ${s.agent ?? '?'}${s.model ? `, model ${s.model}` : ''}`,
    `- started: ${iso(s.createdAt)}`,
    `- turns: ${t.turns}, tool calls: ${t.toolCalls}, tokens: ${t.tokensEstimated ? '~' : ''}${num(totalTokens(t.tokens))}`,
    ...(s.tags?.length ? [`- tags: ${s.tags.join(', ')}`] : []),
    ...(s.warnings.length ? ['', ...s.warnings.map((w) => `> note: ${w}`)] : []),
    '',
    '## Conversation',
    '',
    s.turns.map(turnMd).join('\n\n'),
    '',
  ];
  return lines.join('\n');
}

export interface ExportResult {
  zip: Buffer;
  fileName: string;
  files: string[];
  /** Subagent sessions referenced but not stored (they are not in the archive). */
  missing: string[];
}

export async function exportSessionsZip(dir: string, key: string, rootIds: string[], opts: { project?: string; withAnalysis?: boolean; atlasConfig?: string; thresholds?: unknown; expect?: unknown; prices?: unknown } = {}): Promise<ExportResult> {
  if (rootIds.length === 0) throw new Error('choose at least one session to export');
  const entries: ZipEntry[] = [];
  const missing: string[] = [];
  const index: string[] = ['# Session export', '', `Exported: ${iso(Date.now())}`, '', '| main session | sessions in the tree | tokens |', '|---|---|---|'];
  const used = new Set<string>();
  for (const rootId of rootIds) {
    const root = getSession(dir, key, rootId);
    if (!root) throw new Error(`session not found: ${rootId}`);
    let folder = slug(root.label ?? root.title);
    for (let n = 2; used.has(folder); n++) folder = `${slug(root.label ?? root.title, 36)}-${n}`;
    used.add(folder);
    const rootMissing: string[] = [];
    const tree: Array<{ s: Session; depth: number; parent?: string; file: string }> = [];
    const seen = new Set<string>();
    const walk = (id: string, depth: number, parent?: string): void => {
      if (seen.has(id)) return;
      seen.add(id);
      const s = getSession(dir, key, id);
      if (!s) { rootMissing.push(id); missing.push(id); return; }
      tree.push({ s, depth, ...(parent ? { parent } : {}), file: `${String(tree.length + 1).padStart(2, '0')}-${slug((s.agent ?? 'agent').split('/').pop()!, 24)}-${slug(s.id.slice(-8), 8)}.md` });
      for (const c of s.children) walk(c, depth + 1, id);
    };
    walk(rootId, 0);
    const totalTok = tree.reduce((n, x) => n + totalTokens(x.s.totals.tokens), 0);
    const overview = [
      `# ${root.label ?? root.title}`,
      '',
      `Main session \`${root.id}\`, ${tree.length} session(s) in the tree (${tree.length - 1} subagent), ${num(totalTok)} tokens in total.`,
      '',
      '## Tree',
      '',
      ...tree.map((x) => `${'  '.repeat(x.depth)}- [${x.s.label ?? x.s.title}](${x.file}) - ${x.s.agent ?? '?'}, ${x.s.totals.turns} turns, ${num(totalTokens(x.s.totals.tokens))} tokens`),
      '',
      ...(rootMissing.length ? ['## Not in this archive', '', 'Subagent sessions that were referenced but are not stored (fetch them in the dashboard first):', '', ...rootMissing.map((m) => `- \`${m}\``), ''] : []),
    ];
    entries.push({ name: `${folder}/00-overview.md`, content: overview.join('\n') });
    for (const x of tree) entries.push({ name: `${folder}/${x.file}`, content: sessionMarkdown(x.s, { depth: x.depth, ...(x.parent ? { parent: x.parent } : {}) }) });
    if (opts.withAnalysis !== false) {
      try {
        const { analysis } = await analyzeStored(dir, key, { ids: [rootId], ...(opts.project ? { project: opts.project } : {}), ...(opts.atlasConfig ? { atlasConfig: opts.atlasConfig } : {}), ...(opts.thresholds !== undefined ? { thresholds: opts.thresholds } : {}), ...(opts.expect !== undefined ? { expect: opts.expect } : {}), ...(opts.prices !== undefined ? { prices: opts.prices } : {}) });
        entries.push({ name: `${folder}/analysis.md`, content: formatAnalysis(analysis, 'md') });
      } catch (err) {
        entries.push({ name: `${folder}/analysis.md`, content: `# Analysis\n\nNot available: ${err instanceof Error ? err.message : String(err)}\n` });
      }
    }
    index.push(`| [${root.label ?? root.title}](${folder}/00-overview.md) | ${tree.length} | ${num(totalTok)} |`);
  }
  entries.unshift({ name: 'README.md', content: `${index.join('\n')}\n` });
  const stamp = new Date().toISOString().slice(0, 10);
  return { zip: createZip(entries), fileName: `sessions-${stamp}.zip`, files: entries.map((e) => e.name), missing: [...new Set(missing)] };
}
