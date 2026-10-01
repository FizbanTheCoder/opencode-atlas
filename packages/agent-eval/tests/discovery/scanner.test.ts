import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { scanProject } from '../../src/discovery/scanner.js';

/**
 * `scanProject` now delegates to opencode-atlas. These tests keep the legacy
 * ProjectMap expectations (agents, skills, commands, AGENTS.md, dependencies)
 * and add the fields the adapter provides on top (ids, scripts, issues, graph).
 */
describe('scanProject (atlas-backed)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-discovery-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function setupOpencode() {
    mkdirSync(join(tmpDir, '.opencode', 'agents'), { recursive: true });
    mkdirSync(join(tmpDir, '.opencode', 'skills', 'my-skill'), { recursive: true });
    mkdirSync(join(tmpDir, '.opencode', 'commands'), { recursive: true });
  }

  it('discovers agents from .opencode/agents/*.md with permission, @mentions and skill:// refs', async () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'agents', 'coder.md'),
      [
        '---',
        'description: A coding agent',
        'mode: primary',
        'permission:',
        '  edit: allow',
        '  bash: deny',
        '---',
        '',
        'This agent uses @code-reviewer for code reviews.',
        'It also invokes skill://typescript for type checks.',
      ].join('\n'),
    );

    const map = await scanProject(tmpDir);

    expect(map.agents).toHaveLength(1);
    const agent = map.agents[0]!;
    expect(agent.id).toBe('agent:coder');
    expect(agent.name).toBe('coder');
    expect(agent.description).toBe('A coding agent');
    expect(agent.mode).toBe('primary');
    expect(agent.filepath).toBe(resolve(tmpDir, '.opencode', 'agents', 'coder.md'));
    // unresolved references are kept by raw name (they are `external` nodes in the graph)
    expect(agent.subagents).toContain('code-reviewer');
    expect(agent.skills).toContain('typescript');
    expect(agent.permissions).toEqual({ edit: 'allow', bash: 'deny' });
  });

  it('discovers skills from .opencode/skills/*/SKILL.md', async () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'skills', 'my-skill', 'SKILL.md'),
      ['---', 'name: my-skill', 'description: Does cool things', '---', '', 'Skill body content.'].join('\n'),
    );

    const map = await scanProject(tmpDir);

    expect(map.skills).toHaveLength(1);
    const skill = map.skills[0]!;
    expect(skill.id).toBe('skill:my-skill');
    expect(skill.name).toBe('my-skill');
    expect(skill.description).toBe('Does cool things');
    expect(skill.filepath).toBe(resolve(tmpDir, '.opencode', 'skills', 'my-skill', 'SKILL.md'));
    expect(skill.triggers).toEqual([]);
  });

  it('discovers commands from .opencode/commands/*.md (with their agent)', async () => {
    setupOpencode();
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'deployer.md'), '---\ndescription: deploys\n---\n# Deployer\n');
    writeFileSync(join(tmpDir, '.opencode', 'commands', 'deploy.md'), '---\ndescription: Deploy\nagent: deployer\n---\nRun deployment.');
    writeFileSync(join(tmpDir, '.opencode', 'commands', 'lint.md'), '# Lint\nRun linter.');

    const map = await scanProject(tmpDir);

    expect(map.commands.map((c) => c.name).sort()).toEqual(['deploy', 'lint']);
    const deploy = map.commands.find((c) => c.name === 'deploy')!;
    expect(deploy.agent).toBe('deployer');
    expect(deploy.description).toBe('Deploy');
    // command → agent is a dependency too (atlas D10)
    expect(map.dependencies).toContainEqual(expect.objectContaining({ from: 'deploy', to: 'deployer', type: 'subagent' }));
  });

  it('parses AGENTS.md invariants and commands', async () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, 'AGENTS.md'),
      [
        '# Project Agents',
        '',
        '## Hard invariants',
        '',
        '1. Never delete production data',
        '2. All changes must pass CI',
        '3. Follow semantic versioning',
        '',
        '## Commands',
        '',
        '- npm test',
        '- npm run build',
        '',
        '## Architecture',
        '',
        'The system uses a layered architecture with services, controllers, and models.',
      ].join('\n'),
    );

    const map = await scanProject(tmpDir);

    expect(map.agentsMd).not.toBeNull();
    expect(map.agentsMd!.hardInvariants).toEqual([
      'Never delete production data',
      'All changes must pass CI',
      'Follow semantic versioning',
    ]);
    expect(map.agentsMd!.commands).toEqual(['npm test', 'npm run build']);
    expect(map.agentsMd!.architecture).toContain('layered architecture');
  });

  it('builds the dependency graph from agent references with evidence', async () => {
    setupOpencode();
    mkdirSync(join(tmpDir, '.opencode', 'skills', 'code-review'), { recursive: true });
    mkdirSync(join(tmpDir, '.opencode', 'skills', 'testing'), { recursive: true });
    writeFileSync(join(tmpDir, '.opencode', 'skills', 'code-review', 'SKILL.md'), '---\nname: code-review\ndescription: r\n---\n');
    writeFileSync(join(tmpDir, '.opencode', 'skills', 'testing', 'SKILL.md'), '---\nname: testing\ndescription: t\n---\n');
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'builder.md'), '---\ndescription: builds\nmode: subagent\n---\n');
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'tester.md'), '---\ndescription: tests\nmode: subagent\n---\n');
    writeFileSync(
      join(tmpDir, '.opencode', 'agents', 'orchestrator.md'),
      ['---', 'description: Main orchestrator', '---', '', 'Delegates to @builder and @tester.', 'Uses skill://code-review and skill://testing.'].join('\n'),
    );

    const map = await scanProject(tmpDir);

    const fromOrch = map.dependencies.filter((d) => d.from === 'orchestrator');
    expect(fromOrch).toHaveLength(4);
    const subagentDeps = fromOrch.filter((d) => d.type === 'subagent');
    const skillDeps = fromOrch.filter((d) => d.type === 'skill');
    expect(subagentDeps.map((d) => d.to).sort()).toEqual(['builder', 'tester']);
    expect(skillDeps.map((d) => d.to).sort()).toEqual(['code-review', 'testing']);
    for (const d of fromOrch) {
      expect(d.source).toBe('static');
      expect(d.evidence).toMatch(/orchestrator\.md:\d+/);
      expect(d.rule).toMatch(/^D\d+$/);
    }
    const orch = map.agents.find((a) => a.name === 'orchestrator')!;
    expect(orch.subagents.sort()).toEqual(['builder', 'tester']);
    expect(orch.skills.sort()).toEqual(['code-review', 'testing']);
  });

  it('returns an empty map (with an atlas graph) when .opencode/ does not exist', async () => {
    const map = await scanProject(tmpDir);

    expect(map.agents).toEqual([]);
    expect(map.skills).toEqual([]);
    expect(map.commands).toEqual([]);
    expect(map.scripts).toEqual([]);
    expect(map.agentsMd).toBeNull();
    expect(map.dependencies).toEqual([]);
    expect(map.graph).toMatchObject({ version: 1, nodes: [], edges: [] });
  });

  it('surfaces atlas lint issues (agent without frontmatter/description is an error)', async () => {
    setupOpencode();
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'simple.md'), 'Just a plain agent file with @helper-agent mention.');

    const map = await scanProject(tmpDir);

    expect(map.agents).toHaveLength(1);
    const agent = map.agents[0]!;
    expect(agent.name).toBe('simple');
    expect(agent.description).toBe('');
    expect(agent.subagents).toContain('helper-agent');
    expect(agent.permissions).toEqual({});
    expect(map.issues.some((i) => i.severity === 'error' && i.nodeId === 'agent:simple')).toBe(true);
    // errors come first
    expect(map.issues[0]!.severity).toBe('error');
  });

  it('uses the directory name when SKILL.md has no name in frontmatter and reports it', async () => {
    setupOpencode();
    writeFileSync(join(tmpDir, '.opencode', 'skills', 'my-skill', 'SKILL.md'), ['---', 'description: A skill without explicit name', '---', '', 'Body.'].join('\n'));

    const map = await scanProject(tmpDir);

    expect(map.skills).toHaveLength(1);
    expect(map.skills[0]!.name).toBe('my-skill');
    expect(map.issues.some((i) => i.rule === 'skill-missing-name')).toBe(true);
  });

  it('names nested agents the way OpenCode does and keeps the short name', async () => {
    setupOpencode();
    mkdirSync(join(tmpDir, '.opencode', 'agents', 'wizard'), { recursive: true });
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'wizard.md'), '---\ndescription: orchestrator\npermission:\n  task:\n    "wizard-qualify": allow\n---\nDelegate to @wizard-qualify.\n');
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'wizard', 'wizard-qualify.md'), '---\ndescription: qualifies\nmode: subagent\n---\n');

    const map = await scanProject(tmpDir);

    const nested = map.agents.find((a) => a.name === 'wizard/wizard-qualify')!;
    expect(nested).toBeDefined();
    expect(nested.shortName).toBe('wizard-qualify');
    const wizard = map.agents.find((a) => a.name === 'wizard')!;
    expect(wizard.subagents).toEqual(['wizard/wizard-qualify']);
    expect(wizard.permissions['task']).toBe(JSON.stringify({ 'wizard-qualify': 'allow' }));
  });

  it('lists scripts referenced by prompts and reports missing ones as issues', async () => {
    setupOpencode();
    mkdirSync(join(tmpDir, '.opencode', 'scripts'), { recursive: true });
    writeFileSync(join(tmpDir, '.opencode', 'scripts', 'check.js'), 'console.log(1)\n');
    writeFileSync(join(tmpDir, '.opencode', 'agents', 'runner.md'), '---\ndescription: runs\n---\nRun `node .opencode/scripts/check.js` then `node .opencode/scripts/missing.js`.\n');

    const map = await scanProject(tmpDir);

    expect(map.scripts.map((s) => s.name)).toEqual(['.opencode/scripts/check.js']);
    expect(map.scripts[0]!.filepath).toBe(resolve(tmpDir, '.opencode', 'scripts', 'check.js'));
    // a missing script is a lint issue (atlas referenced-script-missing), not a node
    expect(map.issues).toContainEqual(expect.objectContaining({ rule: 'referenced-script-missing', nodeId: 'agent:runner' }));
    expect(map.dependencies).toContainEqual(expect.objectContaining({ from: 'runner', to: '.opencode/scripts/check.js', type: 'script' }));
  });
});
