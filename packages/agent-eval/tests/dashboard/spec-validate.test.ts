import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { loadEvalSpec } from '../../src/eval/spec-loader.js';
import { ASSERTION_TYPES } from '../../src/addons/voice/assertions.js';
import {
  validateSpecContent,
  specFileName,
  isValidSpecName,
  knownTargetsFromGraph,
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

describe('validateSpecContent with known targets (atlas graph)', () => {
  const graph = {
    nodes: [
      { id: 'agent:test-wizard', kind: 'agent', name: 'test-wizard', meta: {} },
      { id: 'agent:test-wizard/test-wizard-qualify', kind: 'agent', name: 'test-wizard/test-wizard-qualify', meta: { shortName: 'test-wizard-qualify' } },
      { id: 'agent:greeter', kind: 'agent', name: 'greeter', meta: {} },
      { id: 'skill:gauge-code-guard', kind: 'skill', name: 'gauge-code-guard', meta: { dirName: 'gauge-code-guard' } },
      { id: 'skill:conventions', kind: 'skill', name: 'conventions', meta: { dirName: 'dir-vs-name' } },
      { id: 'command:greet', kind: 'command', name: 'greet', meta: { agent: 'greeter' } },
    ],
    edges: [
      { from: 'agent:test-wizard', to: 'agent:test-wizard/test-wizard-qualify', kind: 'delegates-to' },
      { from: 'agent:test-wizard', to: 'skill:gauge-code-guard', kind: 'uses-skill' },
      { from: 'command:greet', to: 'agent:greeter', kind: 'delegates-to' },
    ],
  };
  const known = knownTargetsFromGraph(graph);

  it('knownTargetsFromGraph collects names, aliases and static edges', () => {
    expect(known.agents).toEqual(['greeter', 'test-wizard', 'test-wizard/test-wizard-qualify']);
    expect(known.aliases).toEqual({ 'test-wizard-qualify': 'test-wizard/test-wizard-qualify', 'dir-vs-name': 'conventions' });
    expect(known.delegates).toEqual({ 'test-wizard': ['test-wizard/test-wizard-qualify'] });
    expect(known.usesSkills).toEqual({ 'test-wizard': ['gauge-code-guard'] });
    expect(known.commands).toEqual(['greet']);
  });

  it('accepts existing targets, short names and skill directory names', () => {
    expect(validateSpecContent(`agent: test-wizard-qualify\nparent: test-wizard\nmode: subagent\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`, known)).toEqual({ ok: true, errors: [], warnings: [] });
    expect(validateSpecContent(`mode: skill\nskill: dir-vs-name\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`, known).ok).toBe(true);
  });

  it('rejects unknown agent / skill / command / parent with did-you-mean hints', () => {
    const r = validateSpecContent(`agent: test-wizrd\nparent: wizard-parent\nmode: subagent\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`, known);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([
      'agent "test-wizrd" does not exist in this project (did you mean "test-wizard"?).',
      'parent agent "wizard-parent" does not exist in this project.',
    ]);
    expect(validateSpecContent(`mode: skill\nskill: gauge-guard\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`, known).errors[0]).toBe('skill "gauge-guard" does not exist in this project (did you mean "gauge-code-guard"?).');
    expect(validateSpecContent(`mode: command\ncommand: deploy\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`, known).errors[0]).toBe('command "deploy" does not exist in this project.');
  });

  it('warns about statically unreachable expectations and parent delegation', () => {
    const r = validateSpecContent(`agent: greeter\nparent: test-wizard\nmode: subagent\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: invocation\n        expect_subagents: [test-wizard-qualify]\n        expect_skills: [gauge-code-guard]\n        expect_commands: [nope]\n`, known);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual(['test_cases[0].assert[0].expect_commands: command "nope" does not exist in this project.']);
    expect(r.warnings).toEqual([
      'parent "test-wizard" never delegates to "greeter" according to the static graph (no @mention / permission.task) — the delegation will probably not happen.',
      'test_cases[0].assert[0].expect_subagents: "test-wizard-qualify" is not reachable from "greeter" in the static graph (no @mention / permission.task delegates-to edge).',
      'test_cases[0].assert[0].expect_skills: "gauge-code-guard" is not referenced by "greeter" in the static graph (no uses-skill edge).',
    ]);
  });

  it('without known targets behaves as before (no existence checks) and reports parent outside subagent mode', () => {
    const r = validateSpecContent(`agent: anything\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`);
    expect(r).toEqual({ ok: true, errors: [], warnings: [] });
    expect(validateSpecContent(`agent: greeter\nparent: test-wizard\ntest_cases:\n  - id: a\n    prompt: p\n    assert:\n      - type: contains\n        value: x\n`).errors).toEqual(['`parent` is only valid when mode is "subagent".']);
  });
});

describe('validateSpecContent: audio', () => {
  const HEAD = ['description: d', 'test_cases:'];
  const spec = (...lines: string[]): string => [...lines].join(String.fromCharCode(10));

  it('a spoken case needs no prompt, and an audio_agent spec needs no agent', () => {
    const v = validateSpecContent(spec('agent: helper', ...HEAD, '  - id: a', '    audio: { say: "hi" }', '    assert: [{ type: contains, value: x }]'));
    expect(v.errors).toEqual([]);
    const w = validateSpecContent(spec('audio_agent: { type: http, url: "http://x/y" }', ...HEAD, '  - id: a', '    audio: { say: "hi" }', '    assert: [{ type: audio, audio_check: audible }]'));
    expect(w.errors).toEqual([]);
  });

  it('reports the audio mistakes the runner would reject', () => {
    const v = validateSpecContent(
      spec('audio_agent: { type: http }', ...HEAD, '  - id: a', '    prompt: hi', '    assert: [{ type: audio, audio_check: nope }]', '  - id: b', '    audio: { say: "x", file: "y.wav" }', '    assert: [{ type: audio, audio_check: audible }]'),
    );
    expect(v.errors.join(' | ')).toMatch(/audio_agent\.url/);
    expect(v.errors.join(' | ')).toMatch(/test_cases\[0\]\.audio is required/);
    expect(v.errors.join(' | ')).toMatch(/audio_check must be one of/);
    expect(v.errors.join(' | ')).toMatch(/exactly one of/);
  });

  it('reply checks need audio_reply or an audio_agent; the known audio checks match the Voice add-on', () => {
    const v = validateSpecContent(spec('agent: helper', ...HEAD, '  - id: a', '    audio: { say: "hi" }', '    assert: [{ type: audio, audio_check: audible }]'));
    expect(v.errors.join(' | ')).toMatch(/need `audio_reply`/);
    const withReply = validateSpecContent(spec('agent: helper', ...HEAD, '  - id: a', '    audio: { say: "hi" }', '    audio_reply: { file: out/a.wav }', '    assert: [{ type: audio, audio_check: audible }]'));
    expect(withReply.errors).toEqual([]);
    for (const c of ASSERTION_TYPES) {
      const ok = validateSpecContent(spec('agent: helper', ...HEAD, '  - id: a', '    audio: { say: "hi" }', '    audio_reply: { file: out/a.wav }', `    assert: [{ type: audio, audio_check: ${c} }]`));
      expect(ok.errors.filter((e) => /audio_check must be one of/.test(e)), c).toEqual([]);
    }
  });
});

describe('the audio template of the editor', () => {
  it('is valid for the editor validator and for the real spec loader', () => {
    const page = readFileSync(join(__dirname, '../../src/dashboard/app/editor/page.tsx'), 'utf8');
    const m = /const AUDIO_TEMPLATE = `([^`]*)`/.exec(page);
    expect(m).not.toBeNull();
    const template = m![1]!;
    expect(validateSpecContent(template).errors).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'audio-template-'));
    try {
      const f = join(dir, 't.eval.yaml');
      writeFileSync(f, template);
      expect(loadEvalSpec(f).audio_agent).toMatchObject({ type: 'http' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
