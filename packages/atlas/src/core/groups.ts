import type { AtlasEdge, AtlasNode } from "./model.js";

const GROUPABLE = new Set(["agent", "skill", "command"]);

function dashPrefixes(name: string): string[] {
  const parts = name.split("-");
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("-"));
  return out;
}

/**
 * Group candidates for a name. An agent kept in a sub-directory ("test-wizard/test-wizard-builder") belongs to that
 * directory's family; a flat name contributes its dash-prefixes and itself (so an orchestrator named like the folder
 * or like the shared prefix joins the family).
 */
function prefixesOf(name: string): string[] {
  const slash = name.indexOf("/");
  if (slash > 0) return [name.slice(0, slash)];
  return [...dashPrefixes(name), name];
}

/**
 * Group assignment (docs/conventions.md §5), in priority order:
 *  1. explicit config.groups
 *  2. dash-prefix heuristic: the prefix shared by the most nodes (≥ minGroupSize); ties → longer prefix.
 *     A node whose full name *is* a prefix of others (orchestrator `test-wizard`) joins that group.
 *  3. parent hint (subagent description "… for @parent") → parent's group
 *  4. agents without a group inherit the majority group of the agents they delegate to
 */
export function assignGroups(
  nodes: AtlasNode[],
  edges: AtlasEdge[],
  options: { configGroups: Record<string, string[]>; minGroupSize: number; parentHints: Map<string, string> },
): void {
  const groupable = nodes.filter((n) => GROUPABLE.has(n.kind));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // 1. explicit
  const explicit = new Map<string, string>();
  for (const [group, names] of Object.entries(options.configGroups)) {
    for (const name of names) explicit.set(name, group);
  }
  for (const n of groupable) {
    const g = explicit.get(n.name) ?? explicit.get(n.id);
    if (g) n.group = g;
  }

  // 2. prefix heuristic
  const names = groupable.map((n) => n.name);
  const counts = new Map<string, number>();
  for (const name of names) {
    for (const p of new Set(prefixesOf(name))) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  for (const n of groupable) {
    if (n.group) continue;
    const candidates = prefixesOf(n.name).filter((p) => (counts.get(p) ?? 0) >= options.minGroupSize);
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => (counts.get(b)! - counts.get(a)!) || b.length - a.length);
    n.group = candidates[0]!;
  }

  // 3. parent hints
  for (const n of groupable) {
    if (n.group) continue;
    const parentId = options.parentHints.get(n.id);
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent?.group) n.group = parent.group;
  }

  // 4. majority of delegation targets
  for (const n of groupable) {
    if (n.group || n.kind !== "agent") continue;
    const tally = new Map<string, number>();
    for (const e of edges) {
      if (e.from !== n.id || e.kind !== "delegates-to") continue;
      const g = byId.get(e.to)?.group;
      if (g) tally.set(g, (tally.get(g) ?? 0) + 1);
    }
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best) n.group = best[0];
  }
}
