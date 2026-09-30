import { describe, it, expect } from 'vitest';
import {
  validateSpecContent,
  specFileName,
  isValidSpecName,
} from '../../src/dashboard/lib/spec-validate.js';

const VALID = `agent: greeter
tags: [smoke]
test_cases:
  - id: hello
    prompt: "Say hello"
    assert:
      - type: contains
        value: hello
`;

describe('validateSpecContent', () => {
  it('accepts a well-formed agent spec', () => {
    const r = validateSpecContent(VALID);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('accepts a skill-mode spec', () => {
    const r = validateSpecContent(`mode: skill
skill: my-skill
test_cases:
  - id: c1
    prompt: do it
    assert:
      - type: contains
        value: ok
`);
    expect(r.ok).toBe(true);
  });

  it('accepts a command-mode spec', () => {
    const r = validateSpecContent(`mode: command
command: greet
test_cases:
  - id: c1
    prompt: Alice
    assert:
      - type: contains
        value: Alice
`);
    expect(r.ok).toBe(true);
  });

  it('reports YAML parse errors', () => {
    const r = validateSpecContent('agent: [unterminated');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/YAML parse error/);
  });

  it('rejects non-mapping documents', () => {
    const r = validateSpecContent('- just\n- a\n- list');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/mapping/);
  });

  it('requires agent (or skill)', () => {
    const r = validateSpecContent(`test_cases:
  - id: c1
    prompt: hi
    assert:
      - type: contains
        value: ok
`);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('agent'))).toBe(true);
  });

  it('requires a non-empty test_cases list', () => {
    const r = validateSpecContent('agent: greeter\ntest_cases: []\n');
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('test_cases'))).toBe(true);
  });

  it('reports per-case missing fields', () => {
    const r = validateSpecContent(`agent: greeter
test_cases:
  - prompt: hi
`);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('test_cases[0].id'))).toBe(true);
    expect(r.errors.some((e) => e.includes('test_cases[0].assert'))).toBe(true);
  });
});

describe('specFileName', () => {
  it('appends the .eval.yaml suffix', () => {
    expect(specFileName('my-spec')).toBe('my-spec.eval.yaml');
  });

  it('does not double the suffix', () => {
    expect(specFileName('my-spec.eval.yaml')).toBe('my-spec.eval.yaml');
  });

  it('sanitizes unsafe characters and traversal', () => {
    expect(specFileName('../../etc/passwd')).toBe('etc-passwd.eval.yaml');
    expect(specFileName('a b/c')).toBe('a-b-c.eval.yaml');
  });

  it('falls back to a default for empty names', () => {
    expect(specFileName('   ')).toBe('spec.eval.yaml');
  });
});

describe('isValidSpecName', () => {
  it('accepts simple names', () => {
    expect(isValidSpecName('my-spec')).toBe(true);
    expect(isValidSpecName('my-spec.eval.yaml')).toBe(true);
  });

  it('rejects traversal / unsafe names', () => {
    expect(isValidSpecName('../evil')).toBe(false);
    expect(isValidSpecName('a/b')).toBe(false);
  });
});
