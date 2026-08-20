import { describe, it, expect } from 'vitest';
import { projectFilter, branchFilter, buildRunScope } from '../../src/dashboard/lib/project-filter.js';

describe('projectFilter', () => {
  it('returns no clause for empty / all', () => {
    expect(projectFilter(null)).toEqual({ clause: '', params: [] });
    expect(projectFilter(undefined)).toEqual({ clause: '', params: [] });
    expect(projectFilter('')).toEqual({ clause: '', params: [] });
    expect(projectFilter('all')).toEqual({ clause: '', params: [] });
    expect(projectFilter('   ')).toEqual({ clause: '', params: [] });
  });

  it('filters to NULL project for "unassigned"', () => {
    expect(projectFilter('unassigned')).toEqual({ clause: 'project_path IS NULL', params: [] });
  });

  it('filters by exact project path otherwise', () => {
    expect(projectFilter('/abs/project-a')).toEqual({
      clause: 'project_path = ?',
      params: ['/abs/project-a'],
    });
  });
});

describe('branchFilter', () => {
  it('returns no clause for empty / all', () => {
    expect(branchFilter(null)).toEqual({ clause: '', params: [] });
    expect(branchFilter('all')).toEqual({ clause: '', params: [] });
  });

  it('filters to NULL branch for "none"', () => {
    expect(branchFilter('none')).toEqual({ clause: 'git_branch IS NULL', params: [] });
  });

  it('filters by exact branch otherwise', () => {
    expect(branchFilter('feature-x')).toEqual({ clause: 'git_branch = ?', params: ['feature-x'] });
  });
});

describe('buildRunScope', () => {
  it('is empty when neither dimension is scoped', () => {
    expect(buildRunScope(null, null)).toEqual({ clause: '', params: [] });
  });

  it('combines project and branch with AND', () => {
    expect(buildRunScope('/p/a', 'feature-x')).toEqual({
      clause: 'project_path = ? AND git_branch = ?',
      params: ['/p/a', 'feature-x'],
    });
  });

  it('includes only the scoped dimension', () => {
    expect(buildRunScope('', 'main')).toEqual({ clause: 'git_branch = ?', params: ['main'] });
    expect(buildRunScope('/p/a', '')).toEqual({ clause: 'project_path = ?', params: ['/p/a'] });
  });
});
