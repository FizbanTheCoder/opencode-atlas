import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AtlasGraph } from 'opencode-atlas';
import { filterSpecsForProject, checkSpecTargets } from '../../src/eval/spec-filter.js';
import { buildProjectGraph } from '../../src/discovery/atlas-adapter.js';
import type { EvalSpec } from '../../src/types.js';

function spec(partial: Partial<EvalSpec> & Pick<EvalSpec, 'test_cases'>): EvalSpec {
  return { description: 't', ...partial };
}

const hello = { id: 'tc1', prompt: 'hi', assert: [{ type: 'contains' as const, value: 'x' }] };
const expectSub = (names: string[], id = 'tc1') => ({ id, prompt: 'hi', assert: [{ type: 'invocation' as const, expect_subagents: names }] });
const expectSkill = (names: string[], id = 'tc1') => ({ id, prompt: 'hi', assert: [{ type: 'invocation' as const, expect_skills: names }] });

/**
 * Project with a nested subagent (short name resolves through the atlas alias),
 * a delegation declared via permission.task, one skill referenced by the wizard
 * and one skill nobody references.
 */
describe('filterSpecsForProject (atlas-backed)', () => {
  let dir: string;
  let graph: AtlasGraph;

  beforeAll(async () => {
    dir = join(tmpdir(), `spec-filter-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(join(dir, '.opencode', 'agents', 'test-wizard'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'skills', 'gauge-code-guard'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'skills', 'lonely-skill'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'commands'), { recursive: true });
    writeFileSync(
      join(dir, '.opencode', 'agents', 'test-wizard.md'),
      '---\ndescription: wizard\npermission:\n  task:\n    "test-wizard-qualify": allow\n---\nUse the `gauge-code-guard` skill. Delegate to @test-wizard-qualify.\n',
    );
    writeFileSync(join(dir, '.opencode', 'agents', 'test-wizard', 'test-wizard-qualify.md'), '---\ndescription: qualify\nmode: subagent\n---\n# qualify\n');
    writeFileSync(join(dir, '.opencode', 'agents', 'greeter.md'), '---\ndescription: greeter\n---\n# greeter\n');
    writeFileSync(join(dir, '.opencode', 'skills', 'gauge-code-guard', 'SKILL.md'), '---\nname: gauge-code-guard\ndescription: g\n---\n');
    writeFileSync(join(dir, '.opencode', 'skills', 'lonely-skill', 'SKILL.md'), '---\nname: lonely-skill\ndescription: l\n---\n');
    writeFileSync(join(dir, '.opencode', 'commands', 'greet.md'), '---\ndescription: hi\nagent: greeter\n---\nHello $ARGUMENTS\n');
    writeFileSync(join(dir, '.opencode', 'commands', 'orphan.md'), '---\ndescription: hi\nagent: nobody\n---\nHello\n');
    graph = await buildProjectGraph(dir);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every spec when no project dir is given', async () => {
    const r = await filterSpecsForProject([spec({ agent: 'example-agent', test_cases: [hello] }), spec({ agent: 'test-wizard', test_cases: [hello] })]);
    expect(r.specs).toHaveLength(2);
    expect(r.skipped).toHaveLength(0);
    expect(r.warnings).toHaveLength(0);
  });

  it('skips specs whose agent is not in the project, with a did-you-mean hint for typos', async () => {
    const r = await filterSpecsForProject(
      [spec({ agent: 'example-agent', test_cases: [hello] }), spec({ agent: 'test-wizrd', test_cases: [hello] }), spec({ agent: 'test-wizard', test_cases: [hello] })],
      dir,
      graph,
    );
    expect(r.specs.map((s) => s.agent)).toEqual(['test-wizard']);
    expect(r.skipped).toEqual([
      { name: 'example-agent', reason: 'agent "example-agent" not found in project' },
      { name: 'test-wizrd', reason: 'agent "test-wizrd" not found in project (did you mean "test-wizard"?)' },
    ]);
  });

  it('resolves nested agents by short name and by canonical name (the legacy file check could not)', async () => {
    const r = await filterSpecsForProject(
      [
        spec({ agent: 'test-wizard-qualify', parent: 'test-wizard', mode: 'subagent', test_cases: [hello] }),
        spec({ agent: 'test-wizard/test-wizard-qualify', test_cases: [hello] }),
      ],
      dir,
      graph,
    );
    expect(r.specs).toHaveLength(2);
    expect(r.skipped).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('skips a missing parent and warns when the parent never delegates to the agent', async () => {
    const r = await filterSpecsForProject(
      [
        spec({ agent: 'test-wizard-qualify', parent: 'ghost-parent', mode: 'subagent', test_cases: [hello] }),
        spec({ agent: 'greeter', parent: 'test-wizard', mode: 'subagent', test_cases: [hello] }),
      ],
      dir,
      graph,
    );
    expect(r.skipped).toEqual([{ name: 'test-wizard-qualify', reason: 'parent agent "ghost-parent" not found in project' }]);
    expect(r.specs.map((s) => s.agent)).toEqual(['greeter']);
    expect(r.warnings).toEqual([{ name: 'greeter', message: expect.stringContaining('parent "test-wizard" never delegates to "greeter"') }]);
  });

  it('checks skill-mode and command-mode targets (including the command frontmatter agent)', async () => {
    const r = await filterSpecsForProject(
      [
        spec({ mode: 'skill', skill: 'gauge-code-guard', test_cases: [hello] }),
        spec({ mode: 'skill', skill: 'gauge-guard', test_cases: [hello] }),
        spec({ mode: 'command', command: 'greet', test_cases: [hello] }),
        spec({ mode: 'command', command: 'greet', agent: 'nope', test_cases: [hello] }),
        spec({ mode: 'command', command: 'orphan', test_cases: [hello] }),
        spec({ mode: 'command', command: 'deploy', test_cases: [hello] }),
      ],
      dir,
      graph,
    );
    expect(r.specs.map((s) => s.skill ?? s.command)).toEqual(['gauge-code-guard', 'greet']);
    expect(r.skipped.map((s) => s.reason)).toEqual([
      'skill "gauge-guard" not found in project (did you mean "gauge-code-guard"?)',
      'command agent "nope" not found in project',
      expect.stringContaining('command agent "nobody" (from .opencode/commands/orphan.md) not found in project'),
      'command "deploy" not found in project',
    ]);
  });

  it('warns about expect_subagents / expect_skills that are unreachable statically or do not exist', async () => {
    const r = await filterSpecsForProject(
      [
        spec({ agent: 'test-wizard', test_cases: [expectSub(['test-wizard-qualify']), expectSkill(['gauge-code-guard'], 'tc2')] }),
        spec({ agent: 'greeter', test_cases: [expectSub(['test-wizard-qualify']), expectSkill(['lonely-skill'], 'tc2'), expectSub(['phantom'], 'tc3')] }),
      ],
      dir,
      graph,
    );
    expect(r.specs).toHaveLength(2);
    expect(r.warnings.map((w) => `${w.name}: ${w.message}`)).toEqual([
      'greeter: tc1: expect_subagents "test-wizard-qualify" is not reachable from "greeter" in the static graph (no delegates-to edge)',
      'greeter: tc2: expect_skills "lonely-skill" is not referenced by "greeter" in the static graph (no uses-skill edge)',
      'greeter: tc3: expect_subagents "phantom" is not an agent of this project — the assertion can never pass',
    ]);
  });

  it('builds the graph itself when none is passed', async () => {
    const r = await filterSpecsForProject([spec({ agent: 'greeter', test_cases: [hello] })], dir);
    expect(r.specs).toHaveLength(1);
  });

  it('checkSpecTargets exposes errors and warnings for one spec', () => {
    const c = checkSpecTargets(spec({ agent: 'greeter', parent: 'test-wizard', mode: 'subagent', test_cases: [expectSub(['test-wizard-qualify'])] }), graph);
    expect(c.errors).toEqual([]);
    expect(c.warnings).toHaveLength(2);
  });
});
