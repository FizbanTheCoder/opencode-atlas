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
