import { UndirectedGraph } from "graphology";
import louvainModule from "graphology-communities-louvain";

// graphology-communities-louvain is CommonJS: under NodeNext TypeScript sees `{ default: fn }`, Node's ESM loader hands
// us the function itself. Resolve both shapes once.
const louvain: typeof louvainModule.default = ((louvainModule as unknown as { default?: typeof louvainModule.default }).default ?? (louvainModule as unknown as typeof louvainModule.default));
import type { AtlasEdge, AtlasNode, EdgeKind } from "./model.js";

/**
 * Louvain community detection (decision D-12, stream S9) — the third, purely structural source of group proposals
 * after config → folder/prefix → parent/delegation (groups.ts). It never writes `group`; it writes
 * `meta.suggestedGroup`, `meta.suggestedGroupConfidence`, `meta.suggestedGroupSource = "louvain"` and
 * `meta.louvainCommunity` (the community index, used by `atlas render --format graphify`). Lint `group-mismatch`
 * (D-6) reports nodes whose assigned group disagrees with the proposal.
 *
 * Determinism: nodes are sorted by id before they enter the graph and Louvain runs with a seeded rng, so the same
 * graph always yields the same communities (graphology's Louvain is order-sensitive even with a fixed seed — hence
 * the sort).
 */

/** Node kinds that take part in the clustering; everything else (state files, plugins, externals …) is ignored. */
export const COMMUNITY_KINDS: ReadonlySet<string> = new Set(["agent", "skill", "command", "script"]);

/** Edge weights per kind (brief S9). `reads`/`writes` rarely connect two clusterable nodes; they count like a mention. */
export const DEFAULT_EDGE_WEIGHTS: Readonly<Record<EdgeKind, number>> = {
  "delegates-to": 3,
  "uses-skill": 2,
  "runs-script": 2,
  "invokes-command": 2,
  mentions: 1,
  reads: 1,
  writes: 1,
};

/**
 * `group` origins that do NOT vote on a community's name: an inherited "parent"/"delegation" group is not evidence of
 * a family. config/folder/prefix vote, and so does a group without `groupSource` (a hand-written or external graph).
 */
const NON_VOTING_GROUP_SOURCES: ReadonlySet<string> = new Set(["parent", "delegation"]);

export interface CommunityOptions {
  /** Seed of the deterministic rng. */
  seed?: number;
  /** Louvain resolution (1 = classic modularity; > 1 = more, smaller communities). */
  resolution?: number;
  /** Communities smaller than this get no `suggestedGroup` (an isolated node is not a family). Default 2. */
  minCommunitySize?: number;
  /** Override one or more edge weights. */
  weights?: Partial<Record<EdgeKind, number>>;
}

export interface Community {
  /** 0-based, stable: communities are numbered by their smallest member id. */
  index: number;
  /** Dominant `group` of the members (by config/folder/prefix), else `community-<index + 1>`. */
  name: string;
  /** Share of members that carry `name` as their group (for an unnamed community: share of members without a group). */
  confidence: number;
  /** Sorted node ids. */
  members: string[];
  /** Set when `name` comes from an existing group. */
  dominantGroup?: string;
}

export interface CommunityResult {
  communities: Community[];
  /** node id → community (only nodes of COMMUNITY_KINDS). */
  byNode: Map<string, Community>;
  modularity: number;
}

/** mulberry32 — small, fast, good enough for Louvain's random walk; seeded so results are reproducible. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Weight of one atlas edge in the undirected clustering graph: kind weight × confidence for non-static sources. */
export function edgeWeight(edge: AtlasEdge, weights: Readonly<Record<EdgeKind, number>> = DEFAULT_EDGE_WEIGHTS): number {
  const base = weights[edge.kind] ?? 1;
  return edge.source === "static" ? base : base * Math.max(0, Math.min(1, edge.confidence));
}

/**
 * Runs Louvain over the agent/skill/command/script sub-graph and names every community after the group most of its
 * members already have. Does not touch the nodes — see `suggestGroups` for the step that writes `meta`.
 */
export function detectCommunities(nodes: AtlasNode[], edges: AtlasEdge[], options: CommunityOptions = {}): CommunityResult {
  const seed = options.seed ?? 42;
  const minSize = options.minCommunitySize ?? 2;
  const weights: Record<EdgeKind, number> = { ...DEFAULT_EDGE_WEIGHTS, ...(options.weights ?? {}) };

  const members = nodes.filter((n) => COMMUNITY_KINDS.has(n.kind)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map(members.map((n) => [n.id, n]));
  const empty: CommunityResult = { communities: [], byNode: new Map(), modularity: 0 };
  if (members.length === 0) return empty;

  // Undirected, weighted, parallel edges summed; self-loops dropped.
  const graph = new UndirectedGraph({ allowSelfLoops: false });
  for (const n of members) graph.addNode(n.id);
  const pairWeights = new Map<string, { a: string; b: string; w: number }>();
  for (const e of edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    const w = edgeWeight(e, weights);
    if (w <= 0) continue;
    const [a, b] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const key = `${a}\u0000${b}`;
    const cur = pairWeights.get(key);
    if (cur) cur.w += w;
    else pairWeights.set(key, { a, b, w });
  }
  for (const { a, b, w } of [...pairWeights.values()].sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0))) {
    graph.addUndirectedEdge(a, b, { weight: w });
  }

  let mapping: Record<string, number>;
  let modularity = 0;
  if (graph.size === 0) {
    // Louvain throws on a graph without edges; every node is then its own community.
    mapping = Object.fromEntries(members.map((n, i) => [n.id, i]));
  } else {
    const detailed = louvain.detailed(graph, { rng: seededRng(seed), getEdgeWeight: "weight", ...(options.resolution !== undefined ? { resolution: options.resolution } : {}) });
    mapping = detailed.communities;
    modularity = detailed.modularity;
  }

  // Group raw community ids → member lists, then renumber by the smallest member id so indices are stable.
  const raw = new Map<number, string[]>();
  for (const n of members) {
    const c = mapping[n.id] ?? -1;
    (raw.get(c) ?? raw.set(c, []).get(c)!).push(n.id);
  }
  const ordered = [...raw.values()].map((ids) => ids.sort()).sort((x, y) => (x[0]! < y[0]! ? -1 : x[0]! > y[0]! ? 1 : 0));

  const communities: Community[] = [];
  const byNode = new Map<string, Community>();
  ordered.forEach((ids, index) => {
    const votes = new Map<string, number>();
    let ungrouped = 0;
    for (const id of ids) {
      const n = byId.get(id)!;
      if (!n.group) {
        ungrouped++;
        continue;
      }
      if (!NON_VOTING_GROUP_SOURCES.has(String(n.meta.groupSource ?? ""))) votes.set(n.group, (votes.get(n.group) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];
    let community: Community;
    if (best) {
      const agreeing = ids.filter((id) => byId.get(id)!.group === best[0]).length;
      community = { index, name: best[0], confidence: round(agreeing / ids.length), members: ids, dominantGroup: best[0] };
    } else {
      community = { index, name: `community-${index + 1}`, confidence: round(ungrouped / ids.length), members: ids };
    }
    communities.push(community);
    if (ids.length >= minSize) for (const id of ids) byNode.set(id, community);
  });

  return { communities, byNode, modularity };
}

const round = (x: number): number => Math.round(x * 100) / 100;

/**
 * The "suggestedGroup" step of group assignment: writes the Louvain proposal into `meta` of every clustered node.
 * `group` is never modified. Returns the detection result so callers (renderers, tests) can inspect the communities.
 */
export function suggestGroups(nodes: AtlasNode[], edges: AtlasEdge[], options: CommunityOptions = {}): CommunityResult {
  const result = detectCommunities(nodes, edges, options);
  for (const n of nodes) {
    const c = result.byNode.get(n.id);
    if (!c) continue;
    n.meta.suggestedGroup = c.name;
    n.meta.suggestedGroupConfidence = c.confidence;
    n.meta.suggestedGroupSource = "louvain";
    n.meta.louvainCommunity = c.index;
  }
  return result;
}
