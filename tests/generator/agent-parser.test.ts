import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseAgentDefinition } from '../../src/generator/agent-parser.js';

const SAMPLE_AGENT = `---
description: Orchestrate test building
mode: all
temperature: 0.1
---

You are the **Test Wizard** — orchestrator for Gauge test cases.

GOAL: deliver a passing Gauge scenario in MAX_CYCLES = 3 cycles.

## Classifications
- **A** — exact match
- **B** — needs correction
- **C** — missing capability

## Phase 1 — Gate
1. Validate syntax
2. Check coverage

## Phase 2 — Build and run
5. Run GAP RESOLUTION
6. Persist scenario
7. Execute

## Stop conditions
- Success: runner reports passing
- Failure: MAX_CYCLES exhausted
`;

describe('parseAgentDefinition', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-parse-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses agent name from filename', () => {
    writeFileSync(join(tmpDir, 'test-wizard.md'), SAMPLE_AGENT);
    const def = parseAgentDefinition(join(tmpDir, 'test-wizard.md'));
    expect(def.name).toBe('test-wizard');
  });

  it('extracts frontmatter', () => {
    writeFileSync(join(tmpDir, 'test-wizard.md'), SAMPLE_AGENT);
    const def = parseAgentDefinition(join(tmpDir, 'test-wizard.md'));
    expect(def.frontmatter['description']).toBe('Orchestrate test building');
    expect(def.frontmatter['temperature']).toBe(0.1);
  });

  it('extracts sections', () => {
    writeFileSync(join(tmpDir, 'test-wizard.md'), SAMPLE_AGENT);
    const def = parseAgentDefinition(join(tmpDir, 'test-wizard.md'));
    const titles = def.sections.map((s) => s.title);
    expect(titles).toContain('Classifications');
    expect(titles).toContain('Phase 1 — Gate');
    expect(titles).toContain('Phase 2 — Build and run');
    expect(titles).toContain('Stop conditions');
  });

  it('extracts goal', () => {
    writeFileSync(join(tmpDir, 'test-wizard.md'), SAMPLE_AGENT);
    const def = parseAgentDefinition(join(tmpDir, 'test-wizard.md'));
    expect(def.goal).toContain('passing Gauge scenario');
    expect(def.goal).toContain('MAX_CYCLES');
  });

  it('handles file without frontmatter', () => {
    writeFileSync(
      join(tmpDir, 'simple.md'),
      '# Simple Agent\n\nGOAL: do stuff\n\n## Step 1\nDo X.'
    );
    const def = parseAgentDefinition(join(tmpDir, 'simple.md'));
    expect(def.name).toBe('simple');
    expect(def.frontmatter).toEqual({});
    expect(def.goal).toBe('do stuff');
    expect(def.sections).toHaveLength(2);
  });
});
