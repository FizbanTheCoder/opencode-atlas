import { describe, it, expect } from 'vitest';
import { assertContains, assertNotContains } from '../../src/assertions/contains.js';

describe('assertContains', () => {
  it('passes when output contains the value', () => {
    const result = assertContains('hello world', 'world');
    expect(result.passed).toBe(true);
    expect(result.type).toBe('contains');
    expect(result.expected).toBe('world');
    expect(result.actual).toBe('world');
    expect(result.message).toBeUndefined();
  });

  it('fails when output does not contain the value', () => {
    const result = assertContains('hello world', 'mars');
    expect(result.passed).toBe(false);
    expect(result.message).toContain('mars');
  });

  it('is case-sensitive', () => {
    const result = assertContains('Hello World', 'hello');
    expect(result.passed).toBe(false);
  });

  it('handles empty value (always passes)', () => {
    const result = assertContains('anything', '');
    expect(result.passed).toBe(true);
  });
});

describe('assertNotContains', () => {
  it('passes when output does not contain the value', () => {
    const result = assertNotContains('hello world', 'mars');
    expect(result.passed).toBe(true);
    expect(result.type).toBe('not_contains');
    expect(result.actual).toBeUndefined();
    expect(result.message).toBeUndefined();
  });

  it('fails when output contains the value', () => {
    const result = assertNotContains('hello world', 'world');
    expect(result.passed).toBe(false);
    expect(result.actual).toBe('world');
    expect(result.message).toContain('world');
  });
});
