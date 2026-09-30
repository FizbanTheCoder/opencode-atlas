import type { AtlasEdge, AtlasGraph, AtlasNode, IssueSeverity, LintIssue, NodeKind } from "../core/model.js";
import type { Renderer, RenderOptions, RenderedFile } from "./types.js";
import { filterGraph } from "./json.js";

/**
 * Obsidian vault renderer. Reads ONLY the AtlasGraph; returns paths relative to `options.out` (posix separators —
 * `renderToDisk` joins them with the platform separator).
 *
 *  <group|_ungrouped>/<kind>/<safe-name>.md   one note per node: flat frontmatter (Dataview-friendly), Outgoing/Incoming
 *  <group|_ungrouped>/_index.md               nodes of the group by kind + the group's issues
 *  _atlas.md                                  entry point: groups, kind counts, every issue
 *
 * Wikilinks use the vault-relative path with the original name as alias: [[group/kind/safe-name|name]], so links stay
 * unambiguous even when two nodes sanitise to the same file name in different folders.
 */

const UNGROUPED = "_ungrouped";
const KIND_ORDER: NodeKind[] = ["agent", "command", "skill", "script", "plugin", "mcp-server", "state-file", "file", "instruction-file", "external"];
const SEVERITY_RANK: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

/**
 * File/folder name safe on Windows, macOS, Linux and inside Obsidian wikilinks:
 * `/` `\` → `__`; `< > : " | ? * # ^ [ ]` + control chars → `_`; no leading dots (Obsidian hides dotfiles),
 * no trailing dots/spaces (Windows), reserved device names prefixed.
 */
export function safeFileName(name: string): string {
  let s = name
    .replace(/[\\/]+/g, "__")
    .replace(/[<>:"|?*#^[\]\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  if (s === "") s = "_";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = `_${s}`;
  return s;
}

const safeTag = (s: string): string => {
  const t = s.replace(/[^A-Za-z0-9_\-/]/g, "_");
  return /^[0-9]+$/.test(t) ? `t${t}` : t;
};

const PLAIN_YAML = /^[A-Za-z][A-Za-z0-9_./-]*$/;
const YAML_WORDS = new Set(["true", "false", "null", "yes", "no", "on", "off", "y", "n", "~"]);

/** YAML scalar: numbers/booleans/null raw, simple words bare, everything else JSON-quoted (valid YAML double-quoted). */
export function yamlScalar(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "null";
  if (typeof v === "boolean") return String(v);
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return PLAIN_YAML.test(s) && !YAML_WORDS.has(s.toLowerCase()) ? s : JSON.stringify(s);
}

const isPrimitive = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v);

const safeKey = (k: string): string => k.replace(/[^A-Za-z0-9_-]/g, "_");

/** Flattens nested `meta` into `meta_a_b: scalar | [scalars]` pairs — flat keys query well in Dataview. */
export function flattenMeta(meta: Record<string, unknown>, prefix = "meta"): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(meta)) {
    const key = `${prefix}_${safeKey(k)}`;
    if (v === undefined) continue;
    if (isPrimitive(v)) out.push([key, yamlScalar(v)]);
    else if (Array.isArray(v)) out.push([key, v.every(isPrimitive) ? `[${v.map(yamlScalar).join(", ")}]` : yamlScalar(JSON.stringify(v))]);
    else if (typeof v === "object") out.push(...flattenMeta(v as Record<string, unknown>, key));
  }
  return out;
}

interface NoteRef {
  node: AtlasNode;
  /** vault-relative note path without `.md` (posix). */
  notePath: string;
  fileName: string;
  groupDir: string;
}

/** Assigns every node a unique `<groupDir>/<kind>/<file>` (case-insensitive uniqueness per folder — Windows). */
export function assignNotePaths(nodes: readonly AtlasNode[]): Map<string, NoteRef> {
  const used = new Set<string>();
  const refs = new Map<string, NoteRef>();
  for (const n of nodes) {
    const groupDir = n.group !== undefined ? safeFileName(n.group) : UNGROUPED;
    const base = safeFileName(n.name);
    let fileName = base;
    let i = 2;
    while (used.has(`${groupDir}/${n.kind}/${fileName}`.toLowerCase())) fileName = `${base}-${i++}`;
    const notePath = `${groupDir}/${n.kind}/${fileName}`;
    used.add(notePath.toLowerCase());
    refs.set(n.id, { node: n, notePath, fileName, groupDir });
  }
  return refs;
}

const link = (ref: NoteRef): string => `[[${ref.notePath}|${ref.node.name}]]`;

const frontmatter = (pairs: [string, string][]): string => ["---", ...pairs.map(([k, v]) => `${k}: ${v}`), "---"].join("\n");

const quoteBlock = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((l) => `  > ${l}`)
    .join("\n");

const formatIssueLine = (i: LintIssue, target?: string): string => {
  const loc = i.path ? ` (${i.path}${i.line ? `:${i.line}` : ""})` : "";
  return `- **${i.severity}** \`${i.rule}\`${target ? ` ${target}` : ""} — ${i.message}${loc}`;
};

function edgeLine(e: AtlasEdge, other: NoteRef, direction: "out" | "in"): string {
  const llm = e.source === "llm" ? ` _(llm, confidence ${e.confidence})_` : "";
  const head = direction === "out" ? `- \`${e.kind}\` → ${link(other)}${llm}` : `- ${link(other)} → \`${e.kind}\`${llm}`;
  return e.evidence ? `${head}\n${quoteBlock(e.evidence)}` : head;
}

function renderNode(ref: NoteRef, g: AtlasGraph, refs: Map<string, NoteRef>): string {
  const n = ref.node;
  const outgoing = g.edges.filter((e) => e.from === n.id && refs.has(e.to));
  const incoming = g.edges.filter((e) => e.to === n.id && refs.has(e.from));
  const issues = g.issues.filter((i) => i.nodeId === n.id);
  const worst = issues.map((i) => i.severity).sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])[0];

  const fm: [string, string][] = [
    ["id", yamlScalar(n.id)],
    ["kind", yamlScalar(n.kind)],
    ["name", yamlScalar(n.name)],
  ];
  if (n.group !== undefined) fm.push(["group", yamlScalar(n.group)]);
  if (n.path !== undefined) fm.push(["path", yamlScalar(n.path)]);
  if (n.summary !== undefined) fm.push(["summary", yamlScalar(n.summary)]);
  const tags = ["atlas", safeTag(n.kind)];
  if (n.group !== undefined) tags.push(safeTag(n.group));
  fm.push(["tags", `[${tags.join(", ")}]`]);
  fm.push(["issues", String(issues.length)]);
  if (worst) fm.push(["severity", worst]);
  fm.push(["outgoing", String(outgoing.length)], ["incoming", String(incoming.length)]);
  fm.push(...flattenMeta(n.meta));

  const lines: string[] = [frontmatter(fm), "", `# ${n.name}`, ""];
  if (n.summary) lines.push(n.summary, "");
  lines.push(`- kind: \`${n.kind}\``);
  lines.push(`- group: ${n.group !== undefined ? `[[${ref.groupDir}/_index|${n.group}]]` : "_none_"}`);
  if (n.path) lines.push(`- path: \`${n.path}\``);
  lines.push(`- id: \`${n.id}\``);
  lines.push("");

  if (issues.length) {
    lines.push("## Issues", "");
    for (const i of issues) lines.push(formatIssueLine(i));
    lines.push("");
  }

  lines.push("## Outgoing", "");
  if (outgoing.length) for (const e of outgoing) lines.push(edgeLine(e, refs.get(e.to)!, "out"));
  else lines.push("_none_");
  lines.push("", "## Incoming", "");
  if (incoming.length) for (const e of incoming) lines.push(edgeLine(e, refs.get(e.from)!, "in"));
  else lines.push("_none_");
  lines.push("");
  return lines.join("\n");
}

function renderGroupIndex(groupName: string | undefined, members: NoteRef[], g: AtlasGraph, refs: Map<string, NoteRef>): string {
  const ids = new Set(members.map((m) => m.node.id));
  const issues = g.issues.filter((i) => i.nodeId !== undefined && ids.has(i.nodeId));
  const title = groupName ?? "(ungrouped)";
  const fm: [string, string][] = [
    ["kind", "atlas-group"],
    ["group", yamlScalar(groupName ?? UNGROUPED)],
    ["tags", `[atlas, index${groupName !== undefined ? `, ${safeTag(groupName)}` : ""}]`],
    ["nodes", String(members.length)],
    ["issues", String(issues.length)],
  ];
  const lines = [frontmatter(fm), "", `# ${title}`, "", `[[_atlas|← atlas]]`, ""];
  for (const kind of KIND_ORDER) {
    const ofKind = members.filter((m) => m.node.kind === kind);
    if (!ofKind.length) continue;
    lines.push(`## ${kind}`, "");
    for (const m of ofKind) lines.push(`- ${link(m)}${m.node.summary ? ` — ${m.node.summary}` : ""}`);
    lines.push("");
  }
  if (issues.length) {
    lines.push("## Issues", "");
    for (const i of issues) lines.push(formatIssueLine(i, link(refs.get(i.nodeId!)!)));
    lines.push("");
  }
  return lines.join("\n");
}

function renderAtlasIndex(g: AtlasGraph, groups: Map<string, { name: string | undefined; members: NoteRef[] }>, refs: Map<string, NoteRef>): string {
  const fm: [string, string][] = [
    ["kind", "atlas-root"],
    ["project", yamlScalar(g.projectRoot)],
    ["generated", yamlScalar(g.generatedAt)],
    ["tags", "[atlas, index]"],
    ["nodes", String(g.nodes.length)],
    ["edges", String(g.edges.length)],
    ["issues", String(g.issues.length)],
  ];
  const lines = [frontmatter(fm), "", `# Atlas — ${g.projectRoot}`, "", `Generated ${g.generatedAt} by opencode-atlas. ${g.nodes.length} nodes, ${g.edges.length} edges, ${g.issues.length} issues.`, ""];

  lines.push("## Groups", "");
  for (const [dir, grp] of groups) {
    const errors = g.issues.filter((i) => i.severity === "error" && i.nodeId && grp.members.some((m) => m.node.id === i.nodeId)).length;
    lines.push(`- [[${dir}/_index|${grp.name ?? "(ungrouped)"}]] — ${grp.members.length} nodes${errors ? `, ${errors} error(s)` : ""}`);
  }
  lines.push("");

  lines.push("## Kinds", "");
  for (const kind of KIND_ORDER) {
    const count = g.nodes.filter((n) => n.kind === kind).length;
    if (count) lines.push(`- #${safeTag(kind)} — ${count}`);
  }
  lines.push("");

  lines.push(`## Issues (${g.issues.length})`, "");
  if (g.issues.length) {
    const sorted = [...g.issues].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
    for (const i of sorted) lines.push(formatIssueLine(i, i.nodeId && refs.has(i.nodeId) ? link(refs.get(i.nodeId)!) : undefined));
  } else lines.push("_none_");
  lines.push("");

  if (g.meta.externalTools.length) {
    lines.push("## External tools", "", g.meta.externalTools.map((t) => `\`${t}\``).join(", "), "");
  }
  return lines.join("\n");
}

export function renderObsidian(graph: AtlasGraph, options: RenderOptions): RenderedFile[] {
  const g = filterGraph(graph, options);
  const refs = assignNotePaths(g.nodes);

  const groups = new Map<string, { name: string | undefined; members: NoteRef[] }>();
  const grouped = [...refs.values()].filter((r) => r.node.group !== undefined).sort((a, b) => a.groupDir.localeCompare(b.groupDir));
  for (const r of grouped) {
    if (!groups.has(r.groupDir)) groups.set(r.groupDir, { name: r.node.group, members: [] });
    groups.get(r.groupDir)!.members.push(r);
  }
  const ungrouped = [...refs.values()].filter((r) => r.node.group === undefined);
  if (ungrouped.length) groups.set(UNGROUPED, { name: undefined, members: ungrouped });

  const files: RenderedFile[] = [{ path: "_atlas.md", content: renderAtlasIndex(g, groups, refs) }];
  for (const [dir, grp] of groups) {
    files.push({ path: `${dir}/_index.md`, content: renderGroupIndex(grp.name, grp.members, g, refs) });
    for (const m of grp.members) files.push({ path: `${m.notePath}.md`, content: renderNode(m, g, refs) });
  }
  return files;
}

export const obsidianRenderer: Renderer = {
  format: "obsidian",
  outputKind: "dir",
  description: "Obsidian vault: one note per node with wikilinks, _index.md per group, _atlas.md root (Dataview-friendly frontmatter)",
  async render(graph, options) {
    return { files: renderObsidian(graph, options) };
  },
};
