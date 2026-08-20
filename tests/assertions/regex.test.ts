import { describe, it, expect } from 'vitest';
import { assertRegex } from '../../src/assertions/regex.js';

describe('assertRegex', () => {
  it('passes when output matches the pattern', () => {
    const result = assertRegex('order-12345', '\\d{5}');
    expect(result.passed).toBe(true);
    expect(result.type).toBe('regex');
    expect(result.actual).toBe('12345');
  });

  it('fails when output does not match the pattern', () => {
    const result = assertRegex('no numbers here', '^\\d+$');
    expect(result.passed).toBe(false);
    expect(result.actual).toBeUndefined();
    expect(result.message).toContain('does not match');
  });

  it('captures the first match', () => {
    const result = assertRegex('abc 42 def 99', '\\d+');
    expect(result.passed).toBe(true);
    expect(result.actual).toBe('42');
  });

  it('supports complex patterns', () => {
    const result = assertRegex('{"key": "value"}', '^\\{.*\\}$');
    expect(result.passed).toBe(true);
  });
});
