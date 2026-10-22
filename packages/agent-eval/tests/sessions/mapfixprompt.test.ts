import { describe, expect, it } from 'vitest';
import type { LintIssue } from 'opencode-atlas';
import { buildMapFixText, lintIssuesToFindings, summariseByRule, unknownRules } from '../../src/sessions/mapfixprompt.js';

const issue = (over: Partial<LintIssue> = {}): LintIssue => ({
  rule: 'unresolved-reference',
  severity: 'error',
  message: 'agent "tc-001" is referenced by skill:vend-system-tests but does not exist in the project',
  nodeId: 'external:agent:tc-001',
  ...over,
});

describe('lintIssuesToFindings', () => {
  it('adapts a real atlas signal (vend_system_tests) with its file location', () => {
    const [f] = lintIssuesToFindings([issue({ path: '.opencode/skills/vend-system-tests/SKILL.md', line: 12 })]);
    expect(f).toMatchObject({ rule: 'unresolved-reference', severity: 'error', sessionId: 'atlas' });
    expect(f.detail).toContain('.opencode/skills/vend-system-tests/SKILL.md:12');
    expect(f.recommendation).not.toBe('');
    // A lint signal has no recorded output, so there must be no invented quote.
    expect(f.evidence).toBeUndefined();
  });

  it('gives each signal a stable id, so the same issue can be selected across runs', () => {
    const a = lintIssuesToFindings([issue(), issue({ nodeId: 'external:agent:tc-002' })]);
    const b = lintIssuesToFindings([issue(), issue({ nodeId: 'external:agent:tc-002' })]);
    expect(a.map((f) => f.id)).toEqual(b.map((f) => f.id));
    expect(new Set(a.map((f) => f.id)).size).toBe(2);
  });

  it('reports a missing file rather than inventing a path', () => {
    const [f] = lintIssuesToFindings([issue({ path: undefined })]);
    expect(f.detail).toContain('(no file)');
  });

  it('is deterministic and does not mangle quotes in the message', () => {
    const iss = [issue({ message: 'agent "a \\"quoted\\"" is referenced' })];
    const a = buildMapFixText(lintIssuesToFindings(iss), { format: 'prompt' }).text;
    const b = buildMapFixText(lintIssuesToFindings(iss), { format: 'prompt' }).text;
    expect(a).toBe(b);
    expect(a).toContain('"a \\"quoted\\""');
  });
});

describe('buildMapFixText — no false claims about sessions', () => {
  const atlasOnly = (): ReturnType<typeof lintIssuesToFindings> =>
    lintIssuesToFindings([issue({ path: '.opencode/skills/vend-system-tests/SKILL.md', line: 12 })]);

  it('does not invent a session: no "in 1 session", no "session atlas", no analysed-sessions line', () => {
    const { text } = buildMapFixText(atlasOnly(), { format: 'prompt', project: 'vend_system_tests' });
    expect(text).not.toContain('in 1 session');
    expect(text).not.toContain('session atlas');
    expect(text).not.toContain('Sessions analysed');
    expect(text).toContain('vend_system_tests');
    expect(text).toContain('static atlas');
  });

  it('does not print `agent `skill:x`` — the node is named the way the lint message names it', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue({ nodeId: 'skill:vend-system-tests' })]), { format: 'prompt' });
    expect(text).not.toContain('agent `skill:');
    expect(text).toContain('skill "vend-system-tests"');
  });

  it('keeps a real session when one is in the report', () => {
    const sessionFinding = {
      id: 'tool-error:ses_a:4:call',
      rule: 'tool-error',
      category: 'reliability' as const,
      severity: 'warning' as const,
      sessionId: 'ses_a',
      turnIndex: 4,
      title: 'Tool failed: bash',
      detail: 'bash printed an error.',
      evidence: 'Error: boom',
      recommendation: 'Fix the cause.',
    };
    const { text, problems } = buildMapFixText([...atlasOnly(), sessionFinding], { format: 'prompt', project: 'vend_system_tests' });
    expect(problems).toBe(2);
    expect(text).toContain('ses_a');
    expect(text).toContain('Error: boom');
  });

  it('says so plainly when the atlas is clean', () => {
    expect(buildMapFixText([], { format: 'prompt' })).toEqual({ text: 'No problems at the chosen severity.\n', problems: 0, omitted: 0 });
    expect(buildMapFixText([], { format: 'prompt', lang: 'pl' }).text).toContain('Brak problemów');
  });
});

describe('the rules the atlas emits', () => {
  it('every rule vend_system_tests reports today gets its own direction, not the generic fallback', () => {
    const real: LintIssue[] = [
      issue({ rule: 'unresolved-reference' }),
      issue({ rule: 'orphan-skill', severity: 'warning', nodeId: 'skill:qa', message: 'skill "qa" is not referenced by anything' }),
      issue({ rule: 'referenced-path-missing', severity: 'warning', nodeId: 'skill:qa' }),
      issue({ rule: 'duplicate-name', nodeId: 'skill:playwright-cli' }),
      issue({ rule: 'npm-script-unknown', severity: 'warning', nodeId: 'skill:vend-system-tests' }),
    ];
    for (const i of real) {
      const [f] = lintIssuesToFindings([i]);
      expect(f.recommendation, `${i.rule} must have a direction`).toBeTruthy();
      expect(f.recommendation, `${i.rule} should not fall back to "just open it"`).not.toMatch(/^(Otwórz|Open external)/);
    }
  });

  it('an unknown rule still gets an honest direction that names the node', () => {
    const [f] = lintIssuesToFindings([issue({ rule: 'some-rule-from-the-future' })]);
    // `external:` nodes are rendered as "external <name>" (no quotes — there is no declared name to quote).
    expect(f.recommendation).toContain('external agent:tc-001');
    expect(f.recommendation).toMatch(/^Open /);
  });

  it('unknownRules names the rules that fell back to the generic advice', () => {
    const fs = [
      ...lintIssuesToFindings([issue(), issue({ nodeId: 'external:agent:tc-2' })]),
      ...lintIssuesToFindings([issue({ rule: 'orphan-skill', severity: 'warning' })]),
    ];
    // no `some-rule-from-the-future` in this fixture → every rule is known
    expect(unknownRules(fs)).toEqual([]);
    expect(unknownRules(lintIssuesToFindings([issue({ rule: 'some-rule-from-the-future' })], 'pl'), 'pl')).toEqual(['some-rule-from-the-future']);
  });

  // Every rule name `packages/atlas/src` emits. Anchored patterns with `^…$` silently missed the hyphenated names
  // (`orphan-skill`, `declared-never-invoked`), which is how four of the forty slipped through to the generic advice.
  const ATLAS_RULES = [
    'agent-mentioned-by-short-name', 'agent-missing-description', 'agent-missing-frontmatter', 'command-missing-description',
    'config-parse-error', 'declared-file-missing', 'declared-never-invoked', 'delegation-not-permitted',
    'delegation-permission-unspecified', 'delegation-without-task-permission', 'duplicate-name', 'eval-coverage-indirect',
    'eval-coverage-stub', 'eval-failing', 'frontmatter-parse-error', 'hidden-primary-agent', 'llm-analysis-failed',
    'llm-unresolved-reference', 'no-eval-coverage', 'npm-script-unknown', 'orphan-agent', 'orphan-script', 'orphan-skill',
    'plugin-missing', 'plugin-not-declared', 'prompt-file-missing', 'referenced-path-missing', 'referenced-script-missing',
    'runtime-undeclared-call', 'runtime-unmatched-name', 'script-import-missing', 'skill-invalid-name',
    'skill-missing-description', 'skill-missing-frontmatter', 'skill-missing-name', 'skill-name-mismatch',
    'skill-outside-skills-dir', 'skill-shared-across-groups', 'unresolved-reference', 'unused-task-permission',
  ];

  it('every rule the atlas emits has its own direction, in both languages', () => {
    for (const lang of ['en', 'pl'] as const) {
      const fs = lintIssuesToFindings(ATLAS_RULES.map((r) => ({ rule: r, severity: 'warning' as const, message: `x ${r}`, nodeId: 'skill:qa' })), lang);
      expect(unknownRules(fs, lang), `rules with no specific direction in ${lang}`).toEqual([]);
    }
  });
});

describe('summariseByRule', () => {
  it('counts the repeats, so 26 identical signals become one line', () => {
    const many = Array.from({ length: 26 }, (_, n) => issue({ nodeId: `external:agent:tc-${String(n).padStart(3, '0')}` }));
    const s = summariseByRule([...many, issue({ rule: 'orphan-skill', severity: 'warning' })]);
    expect(s[0]).toEqual({ rule: 'unresolved-reference', count: 26, severity: 'error' });
    expect(s[1]).toEqual({ rule: 'orphan-skill', count: 1, severity: 'warning' });
  });
});

describe('Polish', () => {
  it('the whole report is in Polish, including the direction', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue({ path: '.opencode/skills/qa/SKILL.md', line: 3 })], 'pl'), {
      format: 'prompt',
      lang: 'pl',
      project: 'vend_system_tests',
    });
    expect(text).toContain('Napraw');
    expect(text).toContain('w statycznym atlasie');
    // no English direction leaked into the Polish report
    expect(text).not.toMatch(/Either wire/);
    expect(text).not.toMatch(/^Open external/m);
    expect(text).not.toMatch(/^Open skill/m);
  });

  // The four defects below were found by running the generator over the real issues vend_system_tests reports,
  // not by the tests above: the Polish intro and the Polish session counter were both left untouched.
  it('rewrites the Polish intro (it promised an analysis of recorded sessions, which never happened)', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue()], 'pl'), { format: 'prompt', lang: 'pl' });
    expect(text).toContain('w statycznym atlasie');
    expect(text).not.toContain('w analizie nagranych sesji');
  });

  it('drops the Polish session counter "1× w 1 sesji" too', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue()], 'pl'), { format: 'prompt', lang: 'pl' });
    expect(text).not.toMatch(/1× w 1 sesji/);
    expect(text).not.toMatch(/sesja atlas/);
  });

  it('does not double-parenthesise the "(no file)" marker', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue({ path: undefined })]), { format: 'prompt' });
    expect(text).not.toContain('((no file))');
    expect(text).toContain('(no file)');
  });

  it('does not wrap a quoted node label in backticks', () => {
    const { text } = buildMapFixText(lintIssuesToFindings([issue({ nodeId: 'skill:qa' })]), { format: 'prompt' });
    expect(text).toContain('node skill "qa"');
    expect(text).not.toContain('node `skill "qa"`');
  });
});