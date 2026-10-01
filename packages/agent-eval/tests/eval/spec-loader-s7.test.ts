import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadEvalSpec, filterByBackend } from '../../src/eval/spec-loader.js';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-eval-s7-spec-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function spec(name: string, assertYaml: string, extra = ''): string {
  const file = join(dir, `${name}.eval.yaml`);
  writeFileSync(
    file,
    `agent: orchestrator\n${extra}test_cases:\n  - id: tc\n    prompt: hi\n    assert:\n${assertYaml}\n`,
  );
  return file;
}

describe('spec-loader — S7 assertion types', () => {
  it('accepts trajectory-judge with reference/criteria/threshold/max_chars', () => {
    const s = loadEvalSpec(
      spec(
        'tj',
        `      - type: trajectory-judge
        rubric: "Delegates arithmetic"
        reference: ["delegate to calc-helper", "report 42"]
        criteria: plan-adherence
        threshold: 0.7
        max_chars: 20000`,
      ),
    );
    expect(s.test_cases[0]!.assert[0]).toMatchObject({ type: 'trajectory-judge', criteria: 'plan-adherence', threshold: 0.7 });
  });

  it('rejects trajectory-judge without rubric and bad criteria / threshold', () => {
    expect(() => loadEvalSpec(spec('tj-bad', `      - type: trajectory-judge`))).toThrow(/trajectory-judge requires rubric/);
    expect(() => loadEvalSpec(spec('tj-crit', `      - type: trajectory-judge\n        rubric: r\n        criteria: vibes`))).toThrow(/criteria/);
    expect(() => loadEvalSpec(spec('tj-thr', `      - type: trajectory-judge\n        rubric: r\n        threshold: 2`))).toThrow(/threshold/);
  });

  it('accepts delegation rules and rejects an empty delegation / min > max', () => {
    const s = loadEvalSpec(
      spec(
        'dl',
        `      - type: delegation
        expect_delegations:
          - { from: orchestrator, to: calc-helper, min: 1, max: 2 }
          - { to: validator }
        forbid_delegations:
          - { from: orchestrator, to: deployer }`,
      ),
    );
    expect(s.test_cases[0]!.assert[0]!.expect_delegations).toHaveLength(2);
    expect(() => loadEvalSpec(spec('dl-empty', `      - type: delegation`))).toThrow(/expect_delegations or forbid_delegations/);
    expect(() =>
      loadEvalSpec(spec('dl-minmax', `      - type: delegation\n        expect_delegations:\n          - { to: x, min: 3, max: 1 }`)),
    ).toThrow(/min must be <= max/);
  });

  it('accepts no-forbidden-writes with or without forbid_paths and atlas-consistency options', () => {
    const s = loadEvalSpec(
      spec(
        'nf',
        `      - type: no-forbidden-writes
      - type: no-forbidden-writes
        forbid_paths: ["src/core/**", "*.lock"]
      - type: atlas-consistency
      - type: atlas-consistency
        check: [subagents, skills]
        allow_mentions: true`,
      ),
    );
    expect(s.test_cases[0]!.assert).toHaveLength(4);
    expect(() => loadEvalSpec(spec('ac-bad', `      - type: atlas-consistency\n        check: [plugins]`))).toThrow(/check/);
  });

  it('accepts runners: [claude] and claude runner options', () => {
    const s = loadEvalSpec(
      spec(
        'cl',
        `      - type: contains\n        value: hi`,
        `runners: [claude]\nrunner:\n  allowed_tools: [Read, "Bash(git *)"]\n  permission_mode: acceptEdits\n`,
      ),
    );
    expect(s.runners).toEqual(['claude']);
    expect(s.runner).toEqual({ allowed_tools: ['Read', 'Bash(git *)'], permission_mode: 'acceptEdits' });
    expect(filterByBackend([s], 'claude')).toEqual([s]);
    expect(filterByBackend([s], 'opencode')).toEqual([]);
  });

  it('keeps unmarked parent/subagent specs for the claude backend', () => {
    const s = loadEvalSpec(spec('par', `      - type: contains\n        value: hi`, `parent: orchestrator\nmode: subagent\n`));
    expect(filterByBackend([s], 'claude')).toEqual([s]);
    expect(filterByBackend([s], 'copilot')).toEqual([]);
  });
});
