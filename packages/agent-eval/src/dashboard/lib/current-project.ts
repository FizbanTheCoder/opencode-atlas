'use client';

/**
 * The dashboard's single notion of "current project", shared across pages via
 * localStorage. The value is one of:
 *  - ''            → All projects (no scoping)
 *  - 'unassigned'  → runs with no project attribution
 *  - <absolute path> → a specific saved project (its `.opencode` location)
 *
 * Concrete-path selections also drive the Run and Map pages; the special
 * 'all'/'unassigned' values only scope statistics.
 */
export const PROJECT_KEY = 'agentEvalProject';
export const PROJECT_NAME_KEY = 'agentEvalProjectName';
export const BRANCH_KEY = 'agentEvalBranch';

export function getCurrentProject(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(PROJECT_KEY) ?? '';
}

/** Current git-branch scope: '' (all), 'none' (no branch), or a branch name. */
export function getCurrentBranch(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(BRANCH_KEY) ?? '';
}

export function setCurrentBranch(value: string): void {
  if (typeof window === 'undefined') return;
  if (value) window.localStorage.setItem(BRANCH_KEY, value);
  else window.localStorage.removeItem(BRANCH_KEY);
}

export function getCurrentProjectName(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(PROJECT_NAME_KEY) ?? '';
}

export function setCurrentProject(value: string, name = ''): void {
  if (typeof window === 'undefined') return;
  if (value) window.localStorage.setItem(PROJECT_KEY, value);
  else window.localStorage.removeItem(PROJECT_KEY);
  if (name) window.localStorage.setItem(PROJECT_NAME_KEY, name);
  else window.localStorage.removeItem(PROJECT_NAME_KEY);
}

/** True when the value is a real project path (not All / Unassigned). */
export function isConcreteProject(value: string): boolean {
  return !!value && value !== 'all' && value !== 'unassigned';
}

/** Query suffix for scoping API calls, e.g. "?project=%2Fabs" or "". */
export function projectQuery(prefixChar: '?' | '&' = '?'): string {
  const v = getCurrentProject();
  return v ? `${prefixChar}project=${encodeURIComponent(v)}` : '';
}

/**
 * Combined scope query string for both project and branch, e.g.
 * "?project=%2Fabs&branch=feature-x", or "" when nothing is scoped.
 * Extra `params` (like `agent`/`limit`) can be merged in.
 */
export function scopeQuery(extra: Record<string, string> = {}): string {
  const parts: string[] = [];
  const project = getCurrentProject();
  const branch = getCurrentBranch();
  if (project) parts.push(`project=${encodeURIComponent(project)}`);
  if (branch) parts.push(`branch=${encodeURIComponent(branch)}`);
  for (const [k, v] of Object.entries(extra)) {
    if (v) parts.push(`${k}=${encodeURIComponent(v)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
