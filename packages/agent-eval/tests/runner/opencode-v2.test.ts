import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OpenCodeCliRunner, buildOpenCodeCliArgs, finishedDespiteExit, formatOpenCodeFailure, openCodePromptOnStdin, withInlinedSkill } from '../../src/runner/opencode-cli-runner.js';
import { buildInvocationReport } from '../../src/instrument/invocation-tracker.js';
import { parseSession } from '../../src/sessions/parse.js';

/** OpenCode 2 has no `run --dir` / `--attach`: the process directory and `--server` replace them. */
describe('OpenCode 2 command line', () => {
  it('omits --dir and attaches with --server', () => {
    const args = buildOpenCodeCliArgs('hi', { cwd: '/work', model: 'opencode/gpt-5-nano' }, 'localhost:4096', undefined, 2);
    expect(args).not.toContain('--dir');
    expect(args).not.toContain('--attach');
    expect(args).toEqual(['run', '--format', 'json', '--auto', '--server', 'localhost:4096', '--model', 'opencode/gpt-5-nano']);
  });

  it('records a skill inlined by the runner as loaded (mode: skill)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inl-skill-'));
    const skillPath = join(dir, '.opencode', 'skills', 'my-skill', 'SKILL.md');
    mkdirSync(join(dir, '.opencode', 'skills', 'my-skill'), { recursive: true });
    writeFileSync(skillPath, '# skill');
    try {
      const trace = withInlinedSkill([], { cwd: dir, mode: 'skill', skillPath });
      expect(buildInvocationReport(trace, 'a', ['my-skill'], []).skillsMissing).toEqual([]);
      expect(withInlinedSkill([], { cwd: dir, mode: 'standalone' })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends the prompt on stdin, not in the argv (quotes survive on Windows)', () => {
    expect(openCodePromptOnStdin(2)).toBe(true);
    expect(openCodePromptOnStdin(1)).toBe(false);
    expect(buildOpenCodeCliArgs('say "hi"', { cwd: '/work' }, undefined, undefined, 2)).not.toContain('say "hi"');
  });

  it('keeps the v1 flags by default', () => {
    const args = buildOpenCodeCliArgs('hi', { cwd: '/work' }, 'localhost:4096');
    expect(args).toEqual(['run', '--format', 'json', '--auto', '--dir', '/work', '--attach', 'localhost:4096', 'hi']);
  });

  it('reads the v2 error shape and ignores a mid-run "aborted"', () => {
    const aborted = JSON.stringify({ type: 'error', error: { type: 'aborted', message: 'Step interrupted' } });
    const fatal = JSON.stringify({ type: 'error', error: { type: 'provider.no-route', message: 'Model unavailable: x/y' } });
    expect(formatOpenCodeFailure(1, '', `${aborted}\n${fatal}`)).toContain('provider.no-route: Model unavailable: x/y');
    expect(formatOpenCodeFailure(1, '', aborted)).not.toContain('aborted: Step interrupted');
  });

  it('finishedDespiteExit: only a stream that ends with a stop and has text counts', () => {
    const text = JSON.stringify({ type: 'text', part: { type: 'text', text: 'done' } });
    const stop = JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop' } });
    const tools = JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'tool-calls' } });
    expect(finishedDespiteExit(`${text}\n${stop}`)).toBe(true);
    expect(finishedDespiteExit(`${text}\n${tools}`)).toBe(false);
    expect(finishedDespiteExit(stop)).toBe(false);
  });
});

describe('OpenCodeCliRunner against an OpenCode 2 stub', () => {
  let tmp: string;
  let stub: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'occli2-'));
    stub = join(tmp, 'opencode-stub.mjs');
    writeFileSync(
      stub,
      [
        'import { writeFileSync } from "node:fs";',
        'const args = process.argv.slice(2);',
        'if (args[0] === "--version") { console.log("opencode v2.0.27"); process.exit(0); }',
        'if (args.includes("--dir") || args.includes("--attach")) { console.error("Unrecognized flag"); process.exit(1); }',
        'writeFileSync("stub-created.txt", "created\\n");', // relative: lands in the process cwd
        'console.log(JSON.stringify({type:"error",error:{type:"aborted",message:"Step interrupted"}}));',
        'console.log(JSON.stringify({type:"text",part:{type:"text",text:"DONE"}}));',
        'console.log(JSON.stringify({type:"step_finish",part:{type:"step-finish",reason:"stop",tokens:{input:10,output:2},cost:0.01}}));',
        'process.exit(1);', // v2 exits 1 after an interrupted step even though the run finished
      ].join('\n'),
      'utf-8',
    );
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('starts the process in the target dir, drops --dir, and accepts a finished run that exited 1', async () => {
    const work = mkdtempSync(join(tmp, 'ws-'));
    const out = await new OpenCodeCliRunner({ executable: stub }).invoke('do it', { cwd: work, timeout: 30 });
    expect(existsSync(join(work, 'stub-created.txt'))).toBe(true);
    expect(out.output).toBe('DONE');
    expect(out.tokens).toEqual({ input: 10, output: 2 });
  });
});

describe('OpenCode 2 session export', () => {
  const model = { id: 'gpt-5-nano', providerID: 'opencode' };
  const tokens = (input: number, output: number) => ({ input, output, reasoning: 0, cache: { read: 0, write: 0 } });
  const v2 = {
    info: { id: 'ses_v2', title: 'Listing files', model, cost: 0.001, tokens: tokens(5, 3), time: { created: 1000, updated: 5000 }, location: { directory: '/work' } },
    messages: [
      { id: 'm1', type: 'user', time: { created: 1000 }, text: 'list the files', files: [] },
      {
        id: 'm2',
        type: 'assistant',
        agent: 'build',
        model,
        time: { created: 1100, completed: 2000 },
        finish: 'tool-calls',
        cost: 0.0004,
        tokens: tokens(5, 1),
        content: [
          { type: 'reasoning', text: 'think', time: { created: 1100, completed: 1200 } },
          { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'marker.txt\n' }] }, time: { created: 1300, completed: 1900 } },
          { type: 'tool', id: 'call_2', name: 'task', state: { status: 'completed', input: { subagent_type: 'helper' }, content: [{ type: 'text', text: '<task id="ses_child1">' }] }, time: { created: 1300, completed: 1900 } },
        ],
      },
      { id: 'm3', type: 'assistant', agent: 'build', model, time: { created: 2100, completed: 3000 }, finish: 'stop', cost: 0.0001, tokens: tokens(1, 2), content: [{ type: 'text', text: 'marker.txt' }] },
      { id: 'm4', type: 'idle', time: { created: 3100 }, outcome: 'succeeded' },
    ],
  };

  it('parses turns, tools, subagent link, tokens and directory', () => {
    const s = parseSession(JSON.stringify(v2));
    expect(s.id).toBe('ses_v2');
    expect(s.directory).toBe('/work');
    expect(s.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(s.turns[0]!.text).toBe('list the files');
    expect(s.turns[1]!.agent).toBe('build');
    expect(s.turns[1]!.toolCalls.map((c) => c.tool)).toEqual(['shell', 'task']);
    expect(s.turns[1]!.toolCalls[0]!.outputText).toContain('marker.txt');
    expect(s.turns[1]!.toolCalls[1]!.subagent).toBe('helper');
    expect(s.children).toEqual(['ses_child1']);
    expect(s.turns[2]!.text).toBe('marker.txt');
    expect(s.totals.tokens.input).toBe(6);
  });

  it('refuses an export whose messages it cannot read instead of returning an empty session', () => {
    const odd = { info: { id: 'ses_x' }, messages: [{ id: 'm', type: 'something-new', content: [] }] };
    expect(() => parseSession(JSON.stringify(odd))).toThrow(/no readable messages/);
  });
});
