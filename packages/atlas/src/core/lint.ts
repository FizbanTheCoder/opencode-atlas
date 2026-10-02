import type { LintSeverityOverride } from "../config.js";

/** Structural / LLM confidence from which a disagreement with an explicit (config) group is still reported (S18). */
const ACKNOWLEDGED_MIN_CONFIDENCE = 0.8;
import type { AtlasEdge, AtlasNode, IssueSeverity, LintIssue, UnresolvedPathRef } from "./model.js";


/**
 * Structural lint over the finished graph. Parse-level issues (missing description, bad skill name, unresolved
 * references, permission conflicts) are emitted by graph.ts while it still has the raw frontmatter at hand.
 * Runs after assignGroups, so group-based rules (D-6) see `group` and `meta.groupSource`.
 */
export function lintGraph(nodes: AtlasNode[], edges: AtlasEdge[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, AtlasEdge[]>();
  const outgoing = new Map<string, AtlasEdge[]>();
  for (const e of edges) {
    (incoming.get(e.to) ?? incoming.set(e.to, []).get(e.to)!).push(e);
    (outgoing.get(e.from) ?? outgoing.set(e.from, []).get(e.from)!).push(e);
  }
  /** D-2: an @mention in an agent body without permission.task — could be a delegation, direction unknown (not a description mention). */
  const isImplicitDelegation = (e: AtlasEdge): boolean => e.kind === "mentions" && e.meta?.direction === "unknown";

  // duplicate names within a kind (e.g. agents/x.md + agent/x.md, or md + inline JSON without merge)
  // Only kinds whose `name` is an OpenCode registry identifier can collide. Scripts, plugins, files and instruction
  // files are identified by their path (node id = kind:relPath) and merely *display* a basename, so two `index.ts`
  // in different directories are not a conflict (false positive seen on weles-js, 2026-10-01).
  const REGISTRY_KINDS = new Set<AtlasNode["kind"]>(["agent", "skill", "command", "mcp-server"]);
  const seen = new Map<string, AtlasNode>();
  for (const n of nodes) {
    if (!REGISTRY_KINDS.has(n.kind)) continue;
    const key = `${n.kind}:${n.name.toLowerCase()}`;
    const prev = seen.get(key);
    if (prev && prev.id !== n.id) {
      issues.push({
        rule: "duplicate-name",
        severity: "error",
        message: `${n.kind} "${n.name}" is defined twice (${prev.path ?? "inline"} and ${n.path ?? "inline"})`,
        nodeId: n.id,
        ...(n.path ? { path: n.path } : {}),
      });
    } else {
      seen.set(key, n);
    }
  }

  for (const n of nodes) {
    const inc = incoming.get(n.id) ?? [];
    const out = outgoing.get(n.id) ?? [];
    const loc = n.path ? { path: n.path } : {};

    // D-3: path-like tokens that resolved to nothing (recorded by graph.ts with the referencing line)
    for (const ref of (n.meta.unresolvedPathRefs as UnresolvedPathRef[] | undefined) ?? []) {
      issues.push({
        rule: "referenced-path-missing",
        severity: "warning",
        message: `${n.kind} "${n.name}" references "${ref.path}" but no such file exists (looked in the project root, next to the referencing file, under .opencode/ and inside any skill named on the same line)`,
        nodeId: n.id,
        ...loc,
        line: ref.line,
      });
    }

    // D-6: config/heuristic group vs a structural (Louvain) or LLM proposal
    if (n.group) {
      const alternates: [string, string, string][] = [
        ["suggestedGroup", "suggestedGroupConfidence", "structural analysis (Louvain)"],
        ["llmGroup", "llmGroupConfidence", "the LLM layer"],
      ];
      for (const [key, confKey, label] of alternates) {
        const alt = n.meta[key];
        if (typeof alt !== "string" || alt === n.group) continue;
        const conf = n.meta[confKey];
        const confText = typeof conf === "number" ? ` (confidence ${conf.toFixed(2)})` : "";
        // S18: a group the architect assigned in the config is a decision, not a guess. A weak structural disagreement (the
        // proposal stays on the node as meta.suggestedGroup / llmGroup) no longer asks for a check that was already made;
        // only a strong one (>= ACKNOWLEDGED_MIN_CONFIDENCE) is still raised, as info. Heuristic groups keep the warning.
        const fromConfig = n.meta.groupSource === "config";
        if (fromConfig && !(typeof conf === "number" && conf >= ACKNOWLEDGED_MIN_CONFIDENCE)) continue;
        issues.push({
          rule: "group-mismatch",
          severity: fromConfig ? "info" : "warning",
          message: fromConfig
            ? `${n.kind} "${n.name}" is in group "${n.group}" (explicit in the atlas config) but ${label} strongly proposes "${alt}"${confText} — re-check the decision, or keep it if the coupling is intended`
            : `${n.kind} "${n.name}" is in group "${n.group}" (source: ${String(n.meta.groupSource ?? "unknown")}) but ${label} proposes "${alt}"${confText} — check whether the family assignment is right`,
          nodeId: n.id,
          ...loc,
        });
      }
    }

    switch (n.kind) {
      case "skill": {
        if (inc.length === 0) {
          issues.push({
            rule: "orphan-skill",
            severity: "warning",
            message: `skill "${n.name}" is not referenced by any agent, command, skill or instruction file — OpenCode can still load it on demand through the skill tool, but no prompt or command names it; check whether it is actually used`,
            nodeId: n.id,
            ...loc,
          });
        }
        // D-6: a skill pulled in by two or more families is a coupling point between them
        const byGroup = new Map<string, string[]>();
        for (const e of inc) {
          if (e.kind !== "uses-skill") continue;
          const g = byId.get(e.from)?.group;
          if (!g) continue;
          (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(e.from);
        }
        if (byGroup.size >= 2) {
          const groups = [...byGroup.entries()].sort((a, b) => a[0].localeCompare(b[0]));
          const detail = groups.map(([g, users]) => `${g} (${[...new Set(users)].sort().join(", ")})`).join("; ");
          issues.push({
            rule: "skill-shared-across-groups",
            severity: "info",
            message: `skill "${n.name}" is used by ${groups.length} groups: ${detail} — a coupling point between families; candidate for a shared module or a "shared" family`,
            nodeId: n.id,
            ...loc,
          });
        }
        break;
      }
      case "agent": {
        const mode = n.meta.mode as string | undefined;
        const hidden = n.meta.hidden === true;
        const isEntry = mode === "primary" || mode === "all";
        const delegatedTo = inc.some((e) => e.kind === "delegates-to" || isImplicitDelegation(e));
        if (!isEntry && !delegatedTo) {
          issues.push({
            rule: "orphan-agent",
            severity: "warning",
            message: `agent "${n.name}" (${mode ?? "mode unset"}) is never delegated to (no permission.task entry and no @mention in another agent or command)`,
            nodeId: n.id,
            ...loc,
          });
        }
        if (hidden && mode === "primary") {
          issues.push({ rule: "hidden-primary-agent", severity: "warning", message: `agent "${n.name}" is hidden but mode is primary — it cannot be selected in the TUI`, nodeId: n.id, ...loc });
        }
        // D-2: @mentions of agents from a prompt without permission.task are `mentions` (direction unknown), not delegations
        const hasTask = n.meta.taskAllowList !== undefined;
        const implicit = out.filter((e) => isImplicitDelegation(e) && byId.get(e.to)?.kind === "agent").map((e) => byId.get(e.to)!.name);
        if (!hasTask && implicit.length) {
          const targets = [...new Set(implicit)].sort();
          issues.push({
            rule: "delegation-without-task-permission",
            severity: "info",
            message: `agent "${n.name}" mentions ${targets.map((t) => `@${t}`).join(", ")} but declares no permission.task — shown as "mentions" (direction unknown), not as delegation; add permission.task if the agent is meant to call ${targets.length > 1 ? "them" : "it"} (OpenCode default applies)`,
            nodeId: n.id,
            ...loc,
          });
        }
        // unused task permission: allowed by D1 but never mentioned in the prompt
        const allow = (n.meta.taskAllowList as string[] | undefined) ?? [];
        for (const target of allow) {
          const mentioned = out.some((e) => e.to === `agent:${target}` && (e.rules ?? [e.rule]).some((r) => r !== "D1"));
          if (!mentioned) {
            issues.push({ rule: "unused-task-permission", severity: "info", message: `agent "${n.name}" allows delegation to "${target}" in permission.task but its prompt never mentions @${target}`, nodeId: n.id, ...loc });
          }
        }
        break;
      }
      case "script": {
        const role = n.meta.role as string | undefined;
        if (role !== "tool" && inc.length === 0) {
          issues.push({ rule: "orphan-script", severity: "warning", message: `script ${n.path ?? n.name} is not invoked or mentioned by any agent, skill, command or script`, nodeId: n.id, ...loc });
        }
        break;
      }
      case "plugin": {
        if (n.meta.declaredInConfig === false && n.meta.autoLoaded === true) {
          issues.push({ rule: "plugin-not-declared", severity: "info", message: `plugin ${n.path} is auto-loaded from the plugins directory but not listed in opencode.json "plugin"`, nodeId: n.id, ...loc });
        }
        break;
      }
      case "state-file":
      case "file": {
        if (n.meta.exists === false && n.meta.declared === true) {
          issues.push({ rule: "declared-file-missing", severity: "warning", message: `${n.kind} ${n.name} is referenced from prompts but does not exist on disk`, nodeId: n.id });
        }
        break;
      }
      case "external": {
        const referrers = [...new Set(inc.map((e) => e.from))].sort();
        issues.push({
          rule: "unresolved-reference",
          severity: "error",
          message: `${String(n.meta.expectedKind)} "${n.name}" is referenced by ${referrers.join(", ") || "nothing"} but does not exist in the project`,
          nodeId: n.id,
        });
        break;
      }
      default:
        break;
    }
  }

  return issues;
}

/**
 * Decision D-4: `atlas.config.ts → lint.severity` re-classifies any rule; "off" removes its issues.
 * Applied last, so it covers both parse-level (graph.ts) and structural (lintGraph) issues.
 */
export function applySeverityOverrides(issues: LintIssue[], overrides: Record<string, LintSeverityOverride>): LintIssue[] {
  const out: LintIssue[] = [];
  for (const i of issues) {
    const o = overrides[i.rule];
    if (o === undefined) {
      out.push(i);
      continue;
    }
    if (o === "off") continue;
    out.push({ ...i, severity: o as IssueSeverity });
  }
  return out;
}

export function sortIssues(issues: LintIssue[]): LintIssue[] {
  const rank: Record<string, number> = { error: 0, warning: 1, info: 2 };
  return [...issues].sort(
    (a, b) =>
      rank[a.severity]! - rank[b.severity]! ||
      a.rule.localeCompare(b.rule) ||
      (a.path ?? "").localeCompare(b.path ?? "") ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.message.localeCompare(b.message),
  );
}
