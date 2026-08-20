import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanProject } from '../../src/discovery/scanner.js';

describe('scanProject', () => {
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

  it('discovers agents from .opencode/agents/*.md', () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'agents', 'coder.md'),
      [
        '---',
        'description: A coding agent',
        'permissions:',
        '  file_write: allowed',
        '  shell: denied',
        '---',
        '',
        'This agent uses @reviewer for code reviews.',
        'It also invokes skill://typescript for type checks.',
      ].join('\n'),
    );

    const map = scanProject(tmpDir);

    expect(map.agents).toHaveLength(1);
    const agent = map.agents[0]!;
    expect(agent.name).toBe('coder');
    expect(agent.description).toBe('A coding agent');
    expect(agent.subagents).toContain('reviewer');
    expect(agent.skills).toContain('typescript');
    expect(agent.permissions).toEqual({ file_write: 'allowed', shell: 'denied' });
  });

  it('discovers skills from .opencode/skills/*/SKILL.md', () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'skills', 'my-skill', 'SKILL.md'),
      [
        '---',
        'name: my-skill',
        'description: Does cool things',
        'triggers:',
        '  - /cool',
        '  - cool stuff',
        '---',
        '',
        'Skill body content.',
      ].join('\n'),
    );

    const map = scanProject(tmpDir);

    expect(map.skills).toHaveLength(1);
    const skill = map.skills[0]!;
    expect(skill.name).toBe('my-skill');
    expect(skill.description).toBe('Does cool things');
    expect(skill.triggers).toEqual(['/cool', 'cool stuff']);
  });

  it('discovers commands from .opencode/commands/*.md', () => {
    setupOpencode();
    writeFileSync(join(tmpDir, '.opencode', 'commands', 'deploy.md'), '# Deploy\nRun deployment.');
    writeFileSync(join(tmpDir, '.opencode', 'commands', 'lint.md'), '# Lint\nRun linter.');

    const map = scanProject(tmpDir);

    expect(map.commands).toHaveLength(2);
    const names = map.commands.map((c) => c.name).sort();
    expect(names).toEqual(['deploy', 'lint']);
  });

  it('parses AGENTS.md invariants and commands', () => {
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

    const map = scanProject(tmpDir);

    expect(map.agentsMd).not.toBeNull();
    expect(map.agentsMd!.hardInvariants).toEqual([
      'Never delete production data',
      'All changes must pass CI',
      'Follow semantic versioning',
    ]);
    expect(map.agentsMd!.commands).toEqual(['npm test', 'npm run build']);
    expect(map.agentsMd!.architecture).toContain('layered architecture');
  });

  it('builds dependency graph from agent references', () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'agents', 'orchestrator.md'),
      [
        '---',
        'description: Main orchestrator',
        '---',
        '',
        'Delegates to @builder and @tester.',
        'Uses skill://code-review and skill://testing.',
      ].join('\n'),
    );

    const map = scanProject(tmpDir);

    expect(map.dependencies).toHaveLength(4);
    const subagentDeps = map.dependencies.filter((d) => d.type === 'subagent');
    const skillDeps = map.dependencies.filter((d) => d.type === 'skill');

    expect(subagentDeps).toHaveLength(2);
    expect(subagentDeps.map((d) => d.to).sort()).toEqual(['builder', 'tester']);
    expect(subagentDeps.every((d) => d.from === 'orchestrator')).toBe(true);

    expect(skillDeps).toHaveLength(2);
    expect(skillDeps.map((d) => d.to).sort()).toEqual(['code-review', 'testing']);
  });

  it('returns empty map when .opencode/ does not exist', () => {
    const map = scanProject(tmpDir);

    expect(map.agents).toEqual([]);
    expect(map.skills).toEqual([]);
    expect(map.commands).toEqual([]);
    expect(map.agentsMd).toBeNull();
    expect(map.dependencies).toEqual([]);
  });

  it('handles agent md without frontmatter', () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'agents', 'simple.md'),
      'Just a plain agent file with @helper mention.',
    );

    const map = scanProject(tmpDir);

    expect(map.agents).toHaveLength(1);
    const agent = map.agents[0]!;
    expect(agent.name).toBe('simple');
    expect(agent.description).toBe('');
    expect(agent.subagents).toContain('helper');
    expect(agent.permissions).toEqual({});
  });

  it('uses directory name when skill SKILL.md has no name in frontmatter', () => {
    setupOpencode();
    writeFileSync(
      join(tmpDir, '.opencode', 'skills', 'my-skill', 'SKILL.md'),
      [
        '---',
        'description: A skill without explicit name',
        '---',
        '',
        'Body.',
      ].join('\n'),
    );

    const map = scanProject(tmpDir);

    expect(map.skills).toHaveLength(1);
    expect(map.skills[0]!.name).toBe('my-skill');
  });
});
