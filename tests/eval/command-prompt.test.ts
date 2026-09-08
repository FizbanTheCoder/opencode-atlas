import { describe, it, expect } from 'vitest';
import {
  parseCommandFrontmatter,
  expandCommandTemplate,
  wrapCommandPrompt,
} from '../../src/eval/command-prompt.js';

const GREET_MD = `---
description: Greet someone by name
agent: greeter
---

Greet the user. The name is: $ARGUMENTS

Reply with hello or hi.
`;

describe('command prompt', () => {
  it('parses OpenCode command frontmatter', () => {
    const parsed = parseCommandFrontmatter(GREET_MD);
    expect(parsed.agent).toBe('greeter');
    expect(parsed.description).toContain('Greet someone');
    expect(parsed.body).toContain('$ARGUMENTS');
    expect(parsed.body).not.toContain('agent: greeter');
  });

  it('substitutes $ARGUMENTS with the eval prompt', () => {
    expect(expandCommandTemplate('Hello $ARGUMENTS!', 'Alice')).toBe('Hello Alice!');
  });

  it('appends the user request when the template has no $ARGUMENTS', () => {
    const out = expandCommandTemplate('Always greet politely.', 'Bob');
    expect(out).toContain('Always greet politely.');
    expect(out).toContain('User request:');
    expect(out).toContain('Bob');
  });

  it('wraps the command as an OpenCode slash-command prompt', () => {
    const prompt = wrapCommandPrompt(GREET_MD, 'greet', 'Alice');
    expect(prompt).toContain('/greet');
    expect(prompt).toContain('Alice');
    expect(prompt).not.toContain('$ARGUMENTS');
  });
});
