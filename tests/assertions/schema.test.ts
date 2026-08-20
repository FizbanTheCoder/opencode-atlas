import { describe, it, expect } from 'vitest';
import { assertSchema } from '../../src/assertions/schema.js';

describe('assertSchema', () => {
  it('passes when JSON matches schema', () => {
    const output = JSON.stringify({ name: 'Alice', age: 30, active: true });
    const schema = { name: 'string', age: 'number', active: 'boolean' };
    const result = assertSchema(output, schema);
    expect(result.passed).toBe(true);
    expect(result.type).toBe('schema');
  });

  it('fails for invalid JSON', () => {
    const result = assertSchema('not json', { name: 'string' });
    expect(result.passed).toBe(false);
    expect(result.message).toBe('Output is not valid JSON');
  });

  it('fails when a field is missing', () => {
    const output = JSON.stringify({ name: 'Alice' });
    const result = assertSchema(output, { name: 'string', age: 'number' });
    expect(result.passed).toBe(false);
    expect(result.message).toContain('missing field "age"');
  });

  it('fails when a field has wrong type', () => {
    const output = JSON.stringify({ name: 'Alice', age: 'thirty' });
    const result = assertSchema(output, { name: 'string', age: 'number' });
    expect(result.passed).toBe(false);
    expect(result.message).toContain('expected number, got string');
  });

  it('reports multiple errors', () => {
    const output = JSON.stringify({ x: 1 });
    const schema = { name: 'string', active: 'boolean' };
    const result = assertSchema(output, schema);
    expect(result.passed).toBe(false);
    expect(result.message).toContain('missing field "name"');
    expect(result.message).toContain('missing field "active"');
  });

  it('passes with empty schema', () => {
    const result = assertSchema('{}', {});
    expect(result.passed).toBe(true);
  });
});
