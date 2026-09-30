import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  loadEvalSpec,
  loadEvalSpecs,
  filterByAgent,
  filterByTag,
  filterByLevel,
  filterBySpec,
  filterByCase,
} from '../src/eval/spec-loader.js';
import type { EvalSpec } from '../src/types.js';

describe('spec-loader', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-spec-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const validYaml = `
agent: my-agent
description: "Test eval spec"
runner:
  model: anthropic/claude-sonnet-4-20250514
  timeout: 60
metrics:
  token_budget: 10000
  time_budget: 30
test_cases:
  - id: tc001
    description: "Basic greeting"
    prompt: "Say hello"
    assert:
      - type: contains
        value: "hello"
    tags: [smoke, fast]
  - id: tc002
    prompt: "Count to five"
    assert:
      - type: regex
        pattern: "[1-5]"
    tags: [regression]
`;

  describe('loadEvalSpec', () => {
    it('parses valid spec with agent, test_cases, assertions, tags, metrics', () => {
      const filepath = join(tmpDir, 'valid.eval.yaml');
      writeFileSync(filepath, validYaml);

      const spec = loadEvalSpec(filepath);

      expect(spec.agent).toBe('my-agent');
      expect(spec.description).toBe('Test eval spec');
      expect(spec.runner?.model).toBe('anthropic/claude-sonnet-4-20250514');
      expect(spec.runner?.timeout).toBe(60);
      expect(spec.metrics?.token_budget).toBe(10000);
      expect(spec.metrics?.time_budget).toBe(30);
      expect(spec.test_cases).toHaveLength(2);
      expect(spec.test_cases[0].id).toBe('tc001');
      expect(spec.test_cases[0].assert[0].type).toBe('contains');
      expect(spec.test_cases[0].assert[0].value).toBe('hello');
      expect(spec.test_cases[0].tags).toEqual(['smoke', 'fast']);
    });

    it('parses optional runners backend list', () => {
      const yaml = `
agent: my-agent
runners: [opencode, copilot]
test_cases:
  - id: tc001
    prompt: "Say hello"
    assert:
      - type: contains
        value: "hello"
`;
      const filepath = join(tmpDir, 'runners.eval.yaml');
      writeFileSync(filepath, yaml);
      const spec = loadEvalSpec(filepath);
      expect(spec.runners).toEqual(['opencode', 'copilot']);
    });

    it('parses spec with mode: skill and skill field', () => {
      const yaml = `
skill: code-review
mode: skill
description: "Skill eval"
test_cases:
  - id: tc_skill_01
    prompt: "Review this code"
    assert:
      - type: llm-judge
        rubric: "Provides actionable feedback"
`;
      const filepath = join(tmpDir, 'skill.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);

      expect(spec.skill).toBe('code-review');
      expect(spec.mode).toBe('skill');
      expect(spec.agent).toBeUndefined();
      expect(spec.test_cases[0].assert[0].type).toBe('llm-judge');
    });

    it('parses spec with mode: command and command field', () => {
      const yaml = `
command: greet
mode: command
description: "Slash-command eval"
test_cases:
  - id: tc_cmd
    prompt: "Alice"
    assert:
      - type: contains
        value: "Alice"
`;
      const filepath = join(tmpDir, 'greet-command.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);

      expect(spec.command).toBe('greet');
      expect(spec.mode).toBe('command');
      expect(spec.agent).toBeUndefined();
      expect(spec.sourceFile).toBe('greet-command.eval.yaml');
    });

    it('throws on mode: command without command field', () => {
      const yaml = `
mode: command
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`;
      const filepath = join(tmpDir, 'command-no-name.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow(/command/i);
    });

    it('parses spec with level: e2e', () => {
      const yaml = `
agent: test-agent
level: e2e
test_cases:
  - id: tc_e2e
    prompt: "Run end-to-end"
    assert:
      - type: contains
        value: "done"
`;
      const filepath = join(tmpDir, 'e2e.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);
      expect(spec.level).toBe('e2e');
    });

    it('parses spec with level: unit', () => {
      const yaml = `
agent: test-agent
level: unit
test_cases:
  - id: tc_unit
    prompt: "Unit test"
    assert:
      - type: contains
        value: "pass"
`;
      const filepath = join(tmpDir, 'unit.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);
      expect(spec.level).toBe('unit');
    });

    it('throws on missing agent field when mode is not skill', () => {
      const yaml = `
description: "No agent"
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`;
      const filepath = join(tmpDir, 'no-agent.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow();
    });

    it('throws on mode: skill without skill field', () => {
      const yaml = `
mode: skill
description: "Missing skill"
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`;
      const filepath = join(tmpDir, 'skill-no-name.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow();
    });

    it('rejects contains without value (would otherwise pass every output)', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
`;
      const filepath = join(tmpDir, 'contains-no-value.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/value/i);
    });

    it('rejects contains with empty value', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: ""
`;
      const filepath = join(tmpDir, 'contains-empty.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/value/i);
    });

    it('rejects regex without pattern (value is not a substitute)', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: regex
        value: "hello"
`;
      const filepath = join(tmpDir, 'regex-no-pattern.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/pattern/i);
    });

    it('rejects llm-judge without rubric', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: llm-judge
`;
      const filepath = join(tmpDir, 'judge-no-rubric.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/rubric/i);
    });

    it('rejects file_exists without file', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: file_exists
`;
      const filepath = join(tmpDir, 'file-exists-no-file.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/file/i);
    });

    it('rejects file_contains without value or pattern', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: file_contains
        file: "out.txt"
`;
      const filepath = join(tmpDir, 'file-contains-empty.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/value|pattern/i);
    });

    it('rejects guideline-check without source', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: guideline-check
`;
      const filepath = join(tmpDir, 'guideline-no-source.eval.yaml');
      writeFileSync(filepath, yaml);
      expect(() => loadEvalSpec(filepath)).toThrow(/source/i);
    });

    it('accepts agents-md-check with file as an alias for source', () => {
      const yaml = `
agent: my-agent
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: agents-md-check
        file: "docs/AGENTS.md"
`;
      const filepath = join(tmpDir, 'agents-md-file.eval.yaml');
      writeFileSync(filepath, yaml);
      const spec = loadEvalSpec(filepath);
      const def = spec.test_cases[0].assert[0];
      expect(def.type).toBe('agents-md-check');
      expect(def.file ?? def.source).toBe('docs/AGENTS.md');
    });

    it('accepts skill with repeats and pass_threshold', () => {
      const yaml = `
skill: code-review
mode: skill
repeats: 3
pass_threshold: 0.8
description: "Skill eval with repeats"
test_cases:
  - id: tc_rep_01
    prompt: "Review code"
    assert:
      - type: contains
        value: "review"
`;
      const filepath = join(tmpDir, 'skill-repeats.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);

      expect(spec.skill).toBe('code-review');
      expect(spec.mode).toBe('skill');
      expect(spec.repeats).toBe(3);
      expect(spec.pass_threshold).toBe(0.8);
      expect(spec.agent).toBeUndefined();
    });

    it('parses parent + runner.isolation for hidden-subagent delegation', () => {
      const yaml = `
agent: test-wizard-qualify
parent: test-wizard
mode: subagent
runner:
  timeout: 300
  isolation: worktree
  parallel: 3
test_cases:
  - id: tc_delegate
    prompt: "Qualify this"
    assert:
      - type: invocation
        expect_subagents: [test-wizard-qualify]
`;
      const filepath = join(tmpDir, 'parent.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);
      expect(spec.parent).toBe('test-wizard');
      expect(spec.mode).toBe('subagent');
      expect(spec.runner?.isolation).toBe('worktree');
      expect(spec.runner?.parallel).toBe(3);
    });

    it('keeps test-case repeats and pass_threshold (not stripped by Zod)', () => {
      const yaml = `
agent: test-wizard
repeats: 1
test_cases:
  - id: tc_rep
    repeats: 5
    pass_threshold: 0.6
    prompt: "hello"
    assert:
      - type: contains
        value: "hello"
`;
      const filepath = join(tmpDir, 'case-repeats.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);
      expect(spec.repeats).toBe(1);
      expect(spec.test_cases[0].repeats).toBe(5);
      expect(spec.test_cases[0].pass_threshold).toBe(0.6);
    });

    it('parses file_exists and file_contains assertions with file/value/pattern', () => {
      const yaml = `
agent: writer
level: e2e
test_cases:
  - id: tc_files
    prompt: "Write output.txt"
    assert:
      - type: file_exists
        file: "output.txt"
      - type: file_contains
        file: "output.txt"
        value: "ISOLATED"
      - type: file_contains
        file: "output.txt"
        pattern: "(?i)isolated"
`;
      const filepath = join(tmpDir, 'file-assert.eval.yaml');
      writeFileSync(filepath, yaml);

      const spec = loadEvalSpec(filepath);
      expect(spec.test_cases[0].assert).toHaveLength(3);
      expect(spec.test_cases[0].assert[0]).toMatchObject({ type: 'file_exists', file: 'output.txt' });
      expect(spec.test_cases[0].assert[1]).toMatchObject({
        type: 'file_contains',
        file: 'output.txt',
        value: 'ISOLATED',
      });
      expect(spec.test_cases[0].assert[2]).toMatchObject({
        type: 'file_contains',
        file: 'output.txt',
        pattern: '(?i)isolated',
      });
    });

    it('throws on level: integration (only e2e | unit are valid)', () => {
      const yaml = `
agent: example-agent
level: integration
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`;
      const filepath = join(tmpDir, 'bad-level.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow(/e2e|unit|integration/i);
    });

    it('throws when parent is set without mode: subagent', () => {
      const yaml = `
agent: test-wizard
parent: test-wizard
mode: standalone
test_cases:
  - id: tc001
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`;
      const filepath = join(tmpDir, 'parent-standalone.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow();
    });

    it('throws on empty test_cases', () => {
      const yaml = `
agent: test-agent
test_cases: []
`;
      const filepath = join(tmpDir, 'empty-cases.eval.yaml');
      writeFileSync(filepath, yaml);

      expect(() => loadEvalSpec(filepath)).toThrow(/failed in empty-cases\.eval\.yaml/i);
    });
  });

  describe('loadEvalSpecs', () => {
    it('loads only .eval.yaml and .eval.yml files', () => {
      writeFileSync(join(tmpDir, 'one.eval.yaml'), validYaml);
      writeFileSync(
        join(tmpDir, 'two.eval.yml'),
        `
agent: second-agent
test_cases:
  - id: tc_two
    prompt: "Hello"
    assert:
      - type: contains
        value: "hi"
`,
      );
      // These should be ignored
      writeFileSync(join(tmpDir, 'readme.md'), '# Readme');
      writeFileSync(join(tmpDir, 'config.yaml'), 'key: value');
      writeFileSync(join(tmpDir, 'not-eval.yaml'), 'agent: ignored');

      const specs = loadEvalSpecs(tmpDir);

      expect(specs).toHaveLength(2);
      const agents = specs.map((s) => s.agent).sort();
      expect(agents).toEqual(['my-agent', 'second-agent']);
    });

    it('records each spec source file name', () => {
      writeFileSync(join(tmpDir, 'one.eval.yaml'), validYaml);
      const specs = loadEvalSpecs(tmpDir);
      expect(specs[0].sourceFile).toBe('one.eval.yaml');
    });
  });

  describe('filterBySpec', () => {
    const specs: EvalSpec[] = [
      { agent: 'alpha', sourceFile: 'alpha.eval.yaml', test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }] },
      { skill: 'review', mode: 'skill', sourceFile: 'review.eval.yaml', test_cases: [{ id: '2', prompt: 'p', assert: [{ type: 'contains', value: 'y' }] }] },
      { command: 'greet', mode: 'command', sourceFile: 'greet-command.eval.yaml', test_cases: [{ id: '3', prompt: 'p', assert: [{ type: 'contains', value: 'z' }] }] },
    ];

    it('matches by file name with the .eval.yaml suffix', () => {
      expect(filterBySpec(specs, 'alpha.eval.yaml')).toHaveLength(1);
      expect(filterBySpec(specs, 'alpha.eval.yaml')[0].agent).toBe('alpha');
    });

    it('matches by file name without the suffix', () => {
      expect(filterBySpec(specs, 'alpha')[0].agent).toBe('alpha');
    });

    it('falls back to agent / skill / command name', () => {
      expect(filterBySpec(specs, 'review')).toHaveLength(1);
      expect(filterBySpec(specs, 'review')[0].skill).toBe('review');
      expect(filterBySpec(specs, 'greet')[0].command).toBe('greet');
    });

    it('returns empty array when nothing matches', () => {
      expect(filterBySpec(specs, 'nope')).toEqual([]);
    });
  });

  describe('filterByCase', () => {
    const specs: EvalSpec[] = [
      {
        agent: 'a',
        test_cases: [
          { id: 'keep', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] },
          { id: 'drop', prompt: 'p', assert: [{ type: 'contains', value: 'y' }] },
        ],
      },
      {
        agent: 'b',
        test_cases: [{ id: 'other', prompt: 'p', assert: [{ type: 'contains', value: 'z' }] }],
      },
    ];

    it('narrows to a single case by id and drops non-matching specs', () => {
      const result = filterByCase(specs, 'keep');
      expect(result).toHaveLength(1);
      expect(result[0].agent).toBe('a');
      expect(result[0].test_cases).toHaveLength(1);
      expect(result[0].test_cases[0].id).toBe('keep');
    });

    it('does not mutate the input specs', () => {
      filterByCase(specs, 'keep');
      expect(specs[0].test_cases).toHaveLength(2);
    });

    it('returns empty array when the id is not found', () => {
      expect(filterByCase(specs, 'missing')).toEqual([]);
    });
  });

  describe('filterByAgent', () => {
    it('returns specs matching the agent name', () => {
      const specs: EvalSpec[] = [
        { agent: 'alpha', test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }] },
        { agent: 'beta', test_cases: [{ id: '2', prompt: 'p', assert: [{ type: 'contains', value: 'y' }] }] },
        { agent: 'alpha', test_cases: [{ id: '3', prompt: 'p', assert: [{ type: 'contains', value: 'z' }] }] },
      ];

      const result = filterByAgent(specs, 'alpha');
      expect(result).toHaveLength(2);
      expect(result.every((s) => s.agent === 'alpha')).toBe(true);
    });

    it('returns empty array when no match', () => {
      const specs: EvalSpec[] = [
        { agent: 'alpha', test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }] },
      ];
      expect(filterByAgent(specs, 'nope')).toEqual([]);
    });
  });

  describe('filterByTag', () => {
    it('keeps only matching test cases, dropping untagged cases in the same spec', () => {
      const specs: EvalSpec[] = [
        {
          agent: 'a',
          test_cases: [
            { id: 'smoke-case', prompt: 'p', assert: [{ type: 'contains', value: 'x' }], tags: ['smoke', 'fast'] },
            { id: 'other-case', prompt: 'p', assert: [{ type: 'contains', value: 'x' }], tags: ['slow'] },
            { id: 'untagged', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] },
          ],
        },
        {
          agent: 'b',
          test_cases: [
            { id: '2', prompt: 'p', assert: [{ type: 'contains', value: 'y' }], tags: ['regression'] },
          ],
        },
        {
          agent: 'c',
          test_cases: [
            { id: '3', prompt: 'p', assert: [{ type: 'contains', value: 'z' }] },
          ],
        },
      ];

      const result = filterByTag(specs, 'smoke');
      expect(result).toHaveLength(1);
      expect(result[0].agent).toBe('a');
      expect(result[0].test_cases.map((tc) => tc.id)).toEqual(['smoke-case']);
    });

    it('returns empty array when no test case has the tag', () => {
      const specs: EvalSpec[] = [
        {
          agent: 'a',
          test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }], tags: ['other'] }],
        },
      ];
      expect(filterByTag(specs, 'missing')).toEqual([]);
    });
  });

  describe('filterByLevel', () => {
    it('returns specs matching the level', () => {
      const specs: EvalSpec[] = [
        { agent: 'a', level: 'e2e', test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }] },
        { agent: 'b', level: 'unit', test_cases: [{ id: '2', prompt: 'p', assert: [{ type: 'contains', value: 'y' }] }] },
        { agent: 'c', test_cases: [{ id: '3', prompt: 'p', assert: [{ type: 'contains', value: 'z' }] }] },
      ];

      expect(filterByLevel(specs, 'e2e')).toHaveLength(1);
      expect(filterByLevel(specs, 'e2e')[0].agent).toBe('a');
      expect(filterByLevel(specs, 'unit')).toHaveLength(1);
      expect(filterByLevel(specs, 'unit')[0].agent).toBe('b');
    });

    it('returns empty array when no spec matches', () => {
      const specs: EvalSpec[] = [
        { agent: 'a', test_cases: [{ id: '1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }] }] },
      ];
      expect(filterByLevel(specs, 'e2e')).toEqual([]);
    });
  });
});

describe('committed example specs', () => {
  it('loads evals/example-file-assertions.eval.yaml (level e2e + file assertions)', () => {
    const spec = loadEvalSpec(join(process.cwd(), 'evals/example-file-assertions.eval.yaml'));
    expect(spec.level).toBe('e2e');
    const types = spec.test_cases.flatMap((c) => c.assert.map((a) => a.type));
    expect(types).toContain('file_exists');
    expect(types).toContain('file_contains');
  });

  it('loads evals/example-subagent.eval.yaml as parent-delegate', () => {
    const spec = loadEvalSpec(join(process.cwd(), 'evals/example-subagent.eval.yaml'));
    expect(spec.agent).toBe('calc-helper');
    expect(spec.parent).toBe('orchestrator');
    expect(spec.mode).toBe('subagent');
    expect(spec.test_cases[0].assert.map((a) => a.type)).toEqual([
      'trajectory',
      'invocation',
      'contains',
    ]);
  });

  it('loads evals/gauge-code-guard.eval.yaml as a skill eval with llm-judge', () => {
    const spec = loadEvalSpec(join(process.cwd(), 'evals/gauge-code-guard.eval.yaml'));
    expect(spec.skill).toBe('gauge-code-guard');
    expect(spec.mode).toBe('skill');
    expect(spec.agent).toBeUndefined();
    expect(spec.test_cases.map((c) => c.id)).toEqual([
      'skill_detects_argN',
      'skill_approves_good_code',
    ]);
    expect(spec.test_cases[0].assert.map((a) => a.type)).toEqual(['llm-judge', 'regex']);
    expect(spec.test_cases[1].assert.map((a) => a.type)).toEqual([
      'llm-judge',
      'regex',
      'not_contains',
    ]);
    expect(spec.test_cases[0].assert[1].pattern).toMatch(/renam|descriptive|placeholder/);
    expect(spec.test_cases[1].assert[1].pattern).toContain('compliant');
    expect(spec.test_cases[1].assert[1].pattern).not.toMatch(/\|ok\)/);
  });

  it('loadEvalSpecs(evals) succeeds for every committed spec', () => {
    const specs = loadEvalSpecs(join(process.cwd(), 'evals'));
    expect(specs.length).toBeGreaterThan(0);
  });
});
