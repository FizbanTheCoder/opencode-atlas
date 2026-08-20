import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  loadGuidelines,
  buildEvalPrompt,
  assertGuidelineCheck,
  assertAgentsMdCheck,
} from '../../src/assertions/guideline-check.js';
import type { TraceEntry } from '../../src/types.js';

const TMP_DIR = join(tmpdir(), 'agent-eval-guideline-test');

const SAMPLE_MD = `# Project Guidelines

Follow these rules.

## Code Style

Use consistent formatting.
Indent with 2 spaces.

## Testing

Write tests for every feature.
Use vitest.

## Deployment

Deploy via CI pipeline.

### Rollback

Have a rollback plan ready.
`;

const sampleTrace: TraceEntry[] = [
  {
    timestamp: 1,
    type: 'tool_call',
    name: 'read',
    input: 'README.md',
    duration: 50,
  },
  {
    timestamp: 2,
    type: 'model_call',
    name: 'claude',
    duration: 1200,
  },
];

beforeAll(() => {
  mkdirSync(TMP_DIR, { recursive: true });
  writeFileSync(join(TMP_DIR, 'guidelines.md'), SAMPLE_MD);
  writeFileSync(join(TMP_DIR, 'AGENTS.md'), SAMPLE_MD);
  writeFileSync(join(TMP_DIR, 'empty.md'), '');
});

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('loadGuidelines', () => {
  it('loads the full file when no sections specified', () => {
    const result = loadGuidelines(join(TMP_DIR, 'guidelines.md'));
    expect(result).toBe(SAMPLE_MD);
  });

  it('extracts only the requested heading sections', () => {
    const result = loadGuidelines(join(TMP_DIR, 'guidelines.md'), ['Testing']);
    expect(result).toContain('Write tests for every feature.');
    expect(result).toContain('Use vitest.');
    expect(result).not.toContain('Use consistent formatting.');
    expect(result).not.toContain('Deploy via CI pipeline.');
  });

  it('extracts multiple sections', () => {
    const result = loadGuidelines(join(TMP_DIR, 'guidelines.md'), [
      'Code Style',
      'Deployment',
    ]);
    expect(result).toContain('Indent with 2 spaces.');
    expect(result).toContain('Deploy via CI pipeline.');
    // Deployment includes its sub-section Rollback
    expect(result).toContain('Have a rollback plan ready.');
    expect(result).not.toContain('Write tests for every feature.');
  });

  it('is case-insensitive for section matching', () => {
    const result = loadGuidelines(join(TMP_DIR, 'guidelines.md'), [
      'code style',
    ]);
    expect(result).toContain('Indent with 2 spaces.');
  });

  it('returns empty string when no sections match', () => {
    const result = loadGuidelines(join(TMP_DIR, 'guidelines.md'), [
      'Nonexistent',
    ]);
    expect(result).toBe('');
  });
});

describe('buildEvalPrompt', () => {
  it('includes guidelines, output, and trace info', () => {
    const prompt = buildEvalPrompt('## Rule\nDo X.', 'I did X.', sampleTrace);
    expect(prompt).toContain('## Rule');
    expect(prompt).toContain('Do X.');
    expect(prompt).toContain('I did X.');
    expect(prompt).toContain('[tool_call] read');
    expect(prompt).toContain('[model_call] claude');
    expect(prompt).toContain('"compliant"');
  });

  it('truncates long trace inputs', () => {
    const longInput = 'a'.repeat(500);
    const trace: TraceEntry[] = [
      { timestamp: 1, type: 'file_read', name: 'big', input: longInput, duration: 10 },
    ];
    const prompt = buildEvalPrompt('rules', 'output', trace);
    // Input is sliced to 200 chars
    expect(prompt).not.toContain('a'.repeat(500));
    expect(prompt).toContain('a'.repeat(200));
  });
});

describe('assertGuidelineCheck', () => {
  it('auto-passes with warning (stub mode)', async () => {
    const result = await assertGuidelineCheck(
      'agent output',
      sampleTrace,
      join(TMP_DIR, 'guidelines.md'),
    );
    expect(result.passed).toBe(true);
    expect(result.type).toBe('guideline-check');
    expect(result.message).toContain('auto-pass');
  });

  it('fails when source file does not exist', async () => {
    const result = await assertGuidelineCheck(
      'output',
      sampleTrace,
      join(TMP_DIR, 'nonexistent.md'),
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('Failed to load guidelines');
  });

  it('fails when guidelines file is empty', async () => {
    const result = await assertGuidelineCheck(
      'output',
      sampleTrace,
      join(TMP_DIR, 'empty.md'),
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('empty');
  });

  it('fails when requested sections are not found', async () => {
    const result = await assertGuidelineCheck(
      'output',
      sampleTrace,
      join(TMP_DIR, 'guidelines.md'),
      ['Nonexistent Section'],
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('No matching sections');
  });
});

describe('assertAgentsMdCheck', () => {
  it('auto-passes with ComplianceReport in actual (stub mode)', async () => {
    const result = await assertAgentsMdCheck(
      'agent output',
      sampleTrace,
      join(TMP_DIR, 'AGENTS.md'),
    );
    expect(result.passed).toBe(true);
    expect(result.type).toBe('agents-md-check');
    expect(result.message).toContain('auto-pass');
    const report = JSON.parse(result.actual!);
    expect(report.compliant).toBe(true);
    expect(report.violations).toEqual([]);
  });

  it('fails when AGENTS.md does not exist', async () => {
    const result = await assertAgentsMdCheck(
      'output',
      sampleTrace,
      join(TMP_DIR, 'missing-AGENTS.md'),
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('Failed to load AGENTS.md');
  });
});
