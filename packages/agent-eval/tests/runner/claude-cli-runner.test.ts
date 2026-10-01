import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildClaudeCliArgs,
  formatClaudeFailure,
  hasClaudeAgent,
  isClaudeAvailable,
  loadOpenCodeAgents,
  mapClaudeModel,
  parseClaudeStreamEvents,
  planClaudeInvocation,
  prepareClaudePrompt,
  resolveClaudeExecutable,
  resolvePermissionMode,
} from '../../src/runner/claude-cli-runner.js';
import type { RunConfig } from '../../src/types.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf-8');

describe('parseClaudeStreamEvents', () => {
  it('maps a Read tool use to file_read with the path, output and tokens from result', () => {
    const parsed = parseClaudeStreamEvents(fixture('claude-stream-read.jsonl'), { rootAgent: 'reader' });
    expect(parsed.isError).toBe(false);
    expect(parsed.output).toBe('The secret word is **PINEAPPLE**.');
    expect(parsed.sessionId).toBe('f1199c22-3927-4067-b0bb-6c5fb56f09ed');
    const read = parsed.trace.find((t) => t.type === 'file_read');
    expect(read).toMatchObject({ name: 'Read', agent: 'reader', input: 'C:\\proj\\hello.txt' });
    expect(read!.output).toContain('PINEAPPLE');
    expect(read!.duration).toBeGreaterThan(0);
    // result.usage: input_tokens 18 + cache_creation 9331 (cache reads excluded), output 376
    expect(parsed.tokens).toEqual({ input: 18 + 9331, output: 376 });
    expect(parsed.cost).toBeCloseTo(0.0250714, 6);
    expect(parsed.durationMs).toBe(7005);
    expect(parsed.numTurns).toBe(2);
  });

  it('emits one model_call per message id with cost spread from modelUsage', () => {
    const parsed = parseClaudeStreamEvents(fixture('claude-stream-read.jsonl'));
    const calls = parsed.trace.filter((t) => t.type === 'model_call');
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.model === 'claude-haiku-4-5-20251001')).toBe(true);
    const cost = calls.reduce((s, c) => s + (c.cost ?? 0), 0);
    expect(cost).toBeCloseTo(parsed.cost, 6);
  });

  it('maps Agent/Task tool uses to subagent entries with caller, callee, prompt and summary', () => {
    const parsed = parseClaudeStreamEvents(fixture('claude-stream-task.jsonl'), { rootAgent: 'orchestrator' });
    const sub = parsed.trace.filter((t) => t.type === 'subagent');
    expect(sub).toHaveLength(1);
    expect(sub[0]).toMatchObject({
      name: 'calc-helper',
      agent: 'calc-helper',
      parentAgent: 'orchestrator',
      input: 'Calculate 17 + 25',
      output: '42',
      duration: 3030,
    });
    // nested assistant message (parent_tool_use_id set) is attributed to the subagent
    const nested = parsed.trace.filter((t) => t.type === 'model_call' && t.agent === 'calc-helper');
    expect(nested.length).toBeGreaterThan(0);
    // two result events: the last (cumulative) one wins; tokens from modelUsage include the subagent turn
    expect(parsed.cost).toBeCloseTo(0.04362725, 6);
    expect(parsed.tokens).toEqual({ input: 38 + 21847, output: 750 });
    expect(parsed.output).toContain('42');
    expect(parsed.output).toContain('DONE');
    expect(parsed.output).not.toContain('Async agent launched');
  });

  it('reads the final text when --agent is used', () => {
    const parsed = parseClaudeStreamEvents(fixture('claude-stream-agent.jsonl'), { rootAgent: 'greeter' });
    expect(parsed.output).toMatch(/^Hello! I'm Greeter/);
    expect(parsed.trace.filter((t) => t.type === 'model_call')[0]!.agent).toBe('greeter');
  });

  it('flags error results and ignores non-JSON lines', () => {
    const stdout = [
      'warning: something on stdout',
      JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'], usage: { input_tokens: 1, output_tokens: 2 } }),
    ].join('\n');
    const parsed = parseClaudeStreamEvents(stdout);
    expect(parsed.isError).toBe(true);
    expect(parsed.errorMessage).toBe('boom');
    expect(parsed.tokens).toEqual({ input: 1, output: 2 });
  });

  it('maps Write/Edit to file_write and Bash to tool_call with the command, summing tokens without a result', () => {
    const stdout = [
      JSON.stringify({ type: 'assistant', message: { id: 'm1', model: 'claude-x', usage: { input_tokens: 5, output_tokens: 7 }, content: [
        { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'C:\\p\\out.txt', content: 'x' } },
        { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'C:\\p\\a.ts', old_string: 'a', new_string: 'b' } },
        { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'npm test' } },
      ] }, parent_tool_use_id: null, session_id: 's' }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: 'ok', is_error: false }] } }),
    ].join('\n');
    const parsed = parseClaudeStreamEvents(stdout, { rootAgent: 'w' });
    expect(parsed.trace.map((t) => `${t.type}:${t.name}`)).toEqual(['file_write:Write', 'file_write:Edit', 'tool_call:Bash', 'model_call:claude-x']);
    expect(parsed.trace[0]!.input).toBe('C:\\p\\out.txt');
    expect(parsed.trace[2]!).toMatchObject({ input: 'npm test', output: 'ok' });
    expect(parsed.tokens).toEqual({ input: 5, output: 7 });
    expect(parsed.cost).toBe(0);
  });
});

describe('mapClaudeModel', () => {
  it('passes aliases and ids, strips anthropic/, drops other providers', () => {
    expect(mapClaudeModel('haiku')).toBe('haiku');
    expect(mapClaudeModel('claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
    expect(mapClaudeModel('anthropic/claude-haiku-4-5')).toBe('claude-haiku-4-5');
    expect(mapClaudeModel('opencode/gpt-5.5')).toBeUndefined();
    expect(mapClaudeModel(undefined)).toBeUndefined();
  });
});

describe('agents from .opencode', () => {
  let dir: string;
  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), 'agent-eval-claude-'));
    mkdirSync(join(dir, '.opencode', 'agents', 'nested'), { recursive: true });
    writeFileSync(join(dir, '.opencode', 'agents', 'orchestrator.md'), '---\ndescription: Coordinator\n---\n\n# Orchestrator\n\nDelegate to calc-helper.\n');
    writeFileSync(join(dir, '.opencode', 'agents', 'nested', 'calc-helper.md'), '---\ndescription: Calc\nmode: subagent\nmodel: anthropic/claude-haiku-4-5\n---\nReply with the number.\n');
    writeFileSync(join(dir, '.opencode', 'agents', 'bare.md'), 'No frontmatter body.');
    return dir;
  };

  it('builds the --agents map keyed by basename with description, prompt and mapped model', () => {
    setup();
    try {
      const agents = loadOpenCodeAgents(dir);
      expect(Object.keys(agents).sort()).toEqual(['bare', 'calc-helper', 'orchestrator']);
      expect(agents['orchestrator']).toEqual({ description: 'Coordinator', prompt: '# Orchestrator\n\nDelegate to calc-helper.' });
      expect(agents['calc-helper']).toEqual({ description: 'Calc', prompt: 'Reply with the number.', model: 'claude-haiku-4-5' });
      expect(agents['bare']).toMatchObject({ description: 'OpenCode agent bare', prompt: 'No frontmatter body.' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('plans --agents + --agent for a standalone agent and the parent for parent/subagent mode', () => {
    setup();
    try {
      const standalone = planClaudeInvocation('hi', { cwd: dir, agent: 'orchestrator', mode: 'standalone' });
      expect(standalone.agentFlag).toBe('orchestrator');
      expect(Object.keys(standalone.agents!)).toContain('calc-helper');
      expect(standalone.prompt).toBe('hi');

      const delegate = planClaudeInvocation('add', { cwd: dir, agent: 'calc-helper', parentAgent: 'orchestrator', mode: 'subagent' });
      expect(delegate.agentFlag).toBe('orchestrator');
      expect(delegate.prompt).toContain('subagent_type: "calc-helper"');

      // a `mode: subagent` without parent runs the subagent itself (Claude has no primary/subagent split)
      const direct = planClaudeInvocation('x', { cwd: dir, agent: 'calc-helper', mode: 'subagent' });
      expect(direct.agentFlag).toBe('calc-helper');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers native .claude/agents and skips --agents', () => {
    setup();
    try {
      mkdirSync(join(dir, '.claude', 'agents'), { recursive: true });
      writeFileSync(join(dir, '.claude', 'agents', 'orchestrator.md'), '---\nname: orchestrator\n---\nx');
      expect(hasClaudeAgent(dir, 'orchestrator')).toBe(true);
      const plan = planClaudeInvocation('hi', { cwd: dir, agent: 'orchestrator' });
      expect(plan.agents).toBeUndefined();
      expect(plan.agentFlag).toBe('orchestrator');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('inlines the agent definition only when it cannot be passed as --agents', () => {
    setup();
    try {
      const inlined = prepareClaudePrompt('hi', { cwd: dir, agent: 'orchestrator' }, false);
      expect(inlined).toContain('You are the agent "orchestrator"');
      expect(prepareClaudePrompt('hi', { cwd: dir, agent: 'orchestrator' }, true)).toBe('hi');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildClaudeCliArgs', () => {
  const config: RunConfig = { cwd: 'C:/tmp/ws', model: 'anthropic/claude-haiku-4-5', timeout: 60, allowedTools: ['Read', 'Bash(git *)'] };

  it('uses print mode, stream-json, verbose, no persistence, permission mode and allowed tools; prompt last', () => {
    const args = buildClaudeCliArgs('Say hi', config, { prompt: 'Say hi' }, {});
    expect(args.slice(0, 7)).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-mode', 'bypassPermissions']);
    expect(args).toContain('--allowedTools');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Bash(git *)');
    expect(args[args.indexOf('--model') + 1]).toBe('claude-haiku-4-5');
    expect(args[args.length - 1]).toBe('Say hi');
    expect(args).not.toContain('--agents');
    expect(args).not.toContain('--agent');
  });

  it('adds --agents JSON and --agent from the plan', () => {
    const plan = { prompt: 'p', agents: { greeter: { description: 'd', prompt: 'g' } }, agentFlag: 'greeter' };
    const args = buildClaudeCliArgs('p', { cwd: 'C:/x' }, plan, {});
    expect(JSON.parse(args[args.indexOf('--agents') + 1]!)).toEqual(plan.agents);
    expect(args[args.indexOf('--agent') + 1]).toBe('greeter');
  });

  it('resolves permission mode from config, env, then default', () => {
    expect(resolvePermissionMode({ permissionMode: 'acceptEdits' }, { AGENT_EVAL_CLAUDE_PERMISSION_MODE: 'plan' })).toBe('acceptEdits');
    expect(resolvePermissionMode({}, { AGENT_EVAL_CLAUDE_PERMISSION_MODE: 'plan' })).toBe('plan');
    expect(resolvePermissionMode({}, {})).toBe('bypassPermissions');
  });
});

describe('resolveClaudeExecutable / isClaudeAvailable', () => {
  it('honours explicit and env overrides and falls back to the bare name', () => {
    expect(resolveClaudeExecutable('/opt/claude', 'linux', {})).toBe('/opt/claude');
    expect(resolveClaudeExecutable(undefined, 'linux', { AGENT_EVAL_CLAUDE_BIN: '/x/claude' })).toBe('/x/claude');
    expect(resolveClaudeExecutable(undefined, 'linux', { PATH: '/nonexistent' })).toBe('claude');
    expect(resolveClaudeExecutable(undefined, 'win32', { PATH: 'C:\\nonexistent' })).toBe('claude.exe');
  });

  it('finds the binary on PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-eval-claude-bin-'));
    try {
      const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
      writeFileSync(join(dir, name), '');
      const env = { PATH: `${tmpdir()}${process.platform === 'win32' ? ';' : ':'}${dir}` };
      expect(resolveClaudeExecutable(undefined, process.platform, env)).toBe(join(dir, name));
      expect(isClaudeAvailable(process.platform, env)).toBe(true);
      expect(isClaudeAvailable(process.platform, { PATH: dir + '-missing' })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('formatClaudeFailure', () => {
  it('prefers stderr and strips ANSI', () => {
    expect(formatClaudeFailure(1, '\u001b[31mbad\u001b[0m', 'out')).toBe('claude exited 1: bad');
    expect(formatClaudeFailure(2, '', '')).toBe('claude exited 2: (no output)');
  });
});
