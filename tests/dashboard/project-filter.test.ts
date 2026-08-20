import { describe, it, expect } from 'vitest';
import { projectFilter } from '../../src/dashboard/lib/project-filter.js';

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
