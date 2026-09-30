/**
 * Build a SQL fragment that scopes a `runs` query to a project.
 *
 * The `project` value comes from the dashboard's global project switcher:
 * - empty / null / "all" → no scoping (all projects)
 * - "unassigned"         → runs with no project attribution (project_path IS NULL)
 * - any other value      → an absolute project path (project_path = ?)
 */
export interface ProjectFilter {
  /** SQL condition without a leading WHERE/AND (empty string when unscoped). */
  clause: string;
  /** Positional params to append for the clause. */
  params: string[];
}

export function projectFilter(project: string | null | undefined): ProjectFilter {
  const value = (project ?? '').trim();
  if (!value || value === 'all') {
    return { clause: '', params: [] };
  }
  if (value === 'unassigned') {
    return { clause: 'project_path IS NULL', params: [] };
  }
  return { clause: 'project_path = ?', params: [value] };
}

/**
 * Build a SQL fragment that scopes a `runs` query to a git branch.
 * - empty / null / "all" → no scoping
 * - "none"               → runs with no branch recorded (git_branch IS NULL)
 * - any other value      → git_branch = ?
 */
export function branchFilter(branch: string | null | undefined): ProjectFilter {
  const value = (branch ?? '').trim();
  if (!value || value === 'all') {
    return { clause: '', params: [] };
  }
  if (value === 'none') {
    return { clause: 'git_branch IS NULL', params: [] };
  }
  return { clause: 'git_branch = ?', params: [value] };
}

/**
 * Combine project and branch scoping into a single WHERE-ready clause + params.
 * `clause` is empty when neither dimension is scoped.
 */
export function buildRunScope(
  project: string | null | undefined,
  branch: string | null | undefined,
): ProjectFilter {
  const parts: string[] = [];
  const params: string[] = [];
  for (const f of [projectFilter(project), branchFilter(branch)]) {
    if (f.clause) {
      parts.push(f.clause);
      params.push(...f.params);
    }
  }
  return { clause: parts.join(' AND '), params };
}
