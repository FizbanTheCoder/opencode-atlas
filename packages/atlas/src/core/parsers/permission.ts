import picomatch from "picomatch";

export type PermissionValue = "allow" | "ask" | "deny";

const VALUES = new Set<string>(["allow", "ask", "deny"]);

/**
 * Evaluates OpenCode's `permission.task` (string or glob map) for one target agent.
 * Docs (2026-09-29): values allow|ask|deny, glob keys, "last matching rule wins".
 * Returns undefined when the permission is not specified or no rule matches.
 */
export function evaluateTaskPermission(task: unknown, target: string): PermissionValue | undefined {
  if (typeof task === "string") return VALUES.has(task) ? (task as PermissionValue) : undefined;
  if (!task || typeof task !== "object") return undefined;
  let result: PermissionValue | undefined;
  for (const [pattern, value] of Object.entries(task as Record<string, unknown>)) {
    if (typeof value !== "string" || !VALUES.has(value)) continue;
    if (picomatch.isMatch(target, pattern)) result = value as PermissionValue;
  }
  return result;
}

/**
 * Explicit (non-wildcard-only) task rules: keys that name or glob concrete agents.
 * `"*"` alone says nothing about *which* agents are delegated to, so it never produces an edge.
 */
export function explicitTaskRules(task: unknown): Array<{ pattern: string; value: PermissionValue }> {
  if (!task || typeof task !== "object") return [];
  const out: Array<{ pattern: string; value: PermissionValue }> = [];
  for (const [pattern, value] of Object.entries(task as Record<string, unknown>)) {
    if (pattern === "*" || pattern === "**") continue;
    if (typeof value === "string" && VALUES.has(value)) out.push({ pattern, value: value as PermissionValue });
  }
  return out;
}

export function isGlobPattern(s: string): boolean {
  return /[*?[\]{}]/.test(s);
}
