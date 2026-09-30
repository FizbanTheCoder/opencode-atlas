import { describe, it, expect } from 'vitest';
import { formatTarget, mergeStringLists, parseStringList } from '../../src/dashboard/lib/suite.js';

describe('dashboard suite helpers', () => {
  it('parses JSON array columns', () => {
    expect(parseStringList('["b","a","b"]')).toEqual(['a', 'b']);
    expect(parseStringList(null)).toEqual([]);
  });

  it('merges used-inventory lists', () => {
    expect(mergeStringLists(['wizard'], ['qualify', 'wizard'])).toEqual(['qualify', 'wizard']);
  });

  it('formats skill-only targets instead of unknown', () => {
    expect(formatTarget({ agent: 'unknown', skill: 'gauge-code-guard', mode: 'skill' })).toBe(
      'skill:gauge-code-guard',
    );
    expect(formatTarget({ command: 'greet', mode: 'command', agent: 'greeter' })).toBe(
      'command:greet',
    );
  });
});
