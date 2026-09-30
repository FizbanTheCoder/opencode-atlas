import type { AtlasEdge, AtlasNode, LintIssue } from "./model.js";

/**
 * Structural lint over the finished graph. Parse-level issues (missing description, bad skill name, unresolved
 * references, permission conflicts) are emitted by graph.ts while it still has the raw frontmatter at hand.
 */
export function lintGraph(nodes: AtlasNode[], edges: AtlasEdge[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const incoming = new Map<string, AtlasEdge[]>();
  const outgoing = new Map<string, AtlasEdge[]>();
  for (const e of edges) {
    (incoming.get(e.to) ?? incoming.set(e.to, []).get(e.to)!).push(e);
    (outgoing.get(e.from) ?? outgoing.set(e.from, []).get(e.from)!).push(e);
  }

  // duplicate names within a kind (e.g. agents/x.md + agent/x.md, or md + inline JSON without merge)
  const seen = new Map<string, AtlasNode>();
  for (const n of nodes) {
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

    switch (n.kind) {
      case "skill": {
        if (inc.length === 0) {
          issues.push({ rule: "orphan-skill", severity: "warning", message: `skill "${n.name}" is not referenced by any agent, command, skill or instruction file`, nodeId: n.id, ...loc });
        }
        break;
      }
      case "agent": {
        const mode = n.meta.mode as string | undefined;
        const hidden = n.meta.hidden === true;
        const isEntry = mode === "primary" || mode === "all";
        const delegatedTo = inc.some((e) => e.kind === "delegates-to");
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
        if (mode === "all" || mode === "primary") {
          const hasTask = n.meta.taskAllowList !== undefined;
          const delegates = out.some((e) => e.kind === "delegates-to");
          if (delegates && !hasTask) {
            issues.push({ rule: "delegation-without-task-permission", severity: "info", message: `agent "${n.name}" delegates to other agents but declares no permission.task (OpenCode default applies)`, nodeId: n.id, ...loc });
          }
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
