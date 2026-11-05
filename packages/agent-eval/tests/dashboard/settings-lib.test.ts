import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordUsage } from 'llm-providers';
import { HttpError, agentEvalConfigLayers, applySettingsUpdate, parseProject, parseTool, settingsPayload, usagePayload } from '../../src/dashboard/app/api/settings/lib.js';

describe('dashboard settings lib', () => {
  let tmp: string;
  let project: string;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dash-settings-'));
    project = join(tmp, 'proj');
    mkdirSync(project);
    const projectsFile = join(tmp, 'agent-eval.projects.json');
    writeFileSync(projectsFile, JSON.stringify([{ id: '1', name: 'p', path: project }]));
    for (const [k, v] of Object.entries({ AGENT_EVAL_PROJECTS: projectsFile, AGENT_EVAL_ROOT: tmp, XDG_CONFIG_HOME: join(tmp, 'cfg'), ANTHROPIC_API_KEY: 'sk-ant-SECRET0123456789abcd', AGENT_EVAL_LLM_PROVIDER: '', ATLAS_LLM_PROVIDER: '', ATLAS_MODEL: '' })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  it('parseTool / parseProject validate query params', () => {
    expect(parseTool('atlas')).toBe('atlas');
    expect(() => parseTool('x')).toThrow(HttpError);
    expect(parseProject(null)).toBe(tmp);
    expect(parseProject(project)).toBe(project);
    expect(() => parseProject(join(tmp, 'elsewhere'))).toThrow(/Invalid project/);
  });

  it('never writes a settings file into a read-only project; the user file still works', () => {
    writeFileSync(process.env['AGENT_EVAL_PROJECTS']!, JSON.stringify([{ id: '1', name: 'p', path: project, readOnly: true }]));
    expect(settingsPayload('agent-eval', project, tmp).projectReadOnly).toBe(true);
    expect(() => applySettingsUpdate('agent-eval', project, { scope: 'project', roles: { runner: { model: 'github-copilot/gpt-6-luna' } } })).toThrow(/read-only/);
    expect(existsSync(join(project, '.agent-eval'))).toBe(false);
    const res = applySettingsUpdate('agent-eval', project, { scope: 'user', roles: { runner: { provider: 'opencode', model: 'github-copilot/gpt-6-luna' } } });
    expect(res.changed).toEqual(['role runner']);
    expect(settingsPayload('agent-eval', project, tmp).settings.roles.runner).toMatchObject({ model: 'github-copilot/gpt-6-luna', origin: { layer: 'user' } });
  });

  it('sets and clears the default model of a harness provider (the model its Test uses)', () => {
    const def = { id: 'opencode', type: 'harness', credential: { kind: 'harness', harness: 'opencode' } };
    applySettingsUpdate('agent-eval', project, { scope: 'user', providers: [{ ...def, defaultModel: 'github-copilot/gpt-6-luna' } as never] });
    expect(settingsPayload('agent-eval', project, tmp).settings.providers.find((x) => x.id === 'opencode')).toMatchObject({ defaultModel: 'github-copilot/gpt-6-luna' });
    applySettingsUpdate('agent-eval', project, { scope: 'user', providers: [{ ...def, defaultModel: '' } as never] });
    expect(settingsPayload('agent-eval', project, tmp).settings.providers.find((x) => x.id === 'opencode')?.defaultModel).toBeUndefined();
  });

  it('settingsPayload masks keys, lists the tool roles and doctor findings', () => {
    expect(settingsPayload('atlas', project, tmp).settings.roles.enrich).toMatchObject({ provider: 'opencode', origin: { layer: 'default' } }); // D-13
    // Bind the roles to Anthropic for the key/doctor assertions: whether the default OpenCode harness is usable depends on the machine's login
    process.env['ATLAS_LLM_PROVIDER'] = 'anthropic';
    const atlas = settingsPayload('atlas', project, tmp);
    expect(atlas.roles).toEqual(['enrich', 'group-suggest']);
    const anth = atlas.settings.providers.find((p) => p.id === 'anthropic')!;
    expect(anth.status).toMatchObject({ available: true, masked: 'sk-…abcd' });
    expect(JSON.stringify(atlas)).not.toContain('SECRET');
    expect(atlas.settings.files.project.path).toBe(join(project, '.opencode-atlas', 'atlas.llm.yaml'));
    expect(atlas.doctor.some((d) => d.level === 'error')).toBe(false);

    const ae = settingsPayload('agent-eval', project, tmp);
    expect(ae.roles).toEqual(['runner', 'judge', 'generate', 'optimize']);
    expect(ae.settings.roles.judge).toMatchObject({ provider: 'opencode', origin: { layer: 'default' } });
  });

  it('agent-eval.config.yaml llm: section and legacy runner.model are project layers', () => {
    writeFileSync(join(tmp, 'agent-eval.config.yaml'), ['runner:', '  type: opencode', '  model: opencode/gpt-5.5', 'llm:', '  roles:', '    judge: { provider: anthropic, model: claude-haiku-4-5 }', ''].join('\n'));
    const layers = agentEvalConfigLayers(tmp);
    expect(layers.map((l) => l.source)).toEqual([expect.stringContaining('runner.model (legacy'), expect.stringContaining('agent-eval.config.yaml#llm')]);
    const ae = settingsPayload('agent-eval', project, tmp);
    expect(ae.settings.roles.runner).toMatchObject({ model: 'opencode/gpt-5.5', origin: { layer: 'project' } });
    expect(ae.settings.roles.judge).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' });
    expect(agentEvalConfigLayers(join(tmp, 'nowhere'))).toEqual([]);
    writeFileSync(join(tmp, 'agent-eval.config.yaml'), 'runner: [\n');
    expect(agentEvalConfigLayers(tmp)).toEqual([]);
  });

  it('applySettingsUpdate writes roles and providers to the chosen scope and rejects masked inline keys / bad roles', () => {
    const r = applySettingsUpdate('agent-eval', project, { scope: 'project', roles: { judge: { provider: 'anthropic', model: 'claude-haiku-4-5' } } });
    expect(r).toEqual({ file: join(project, '.agent-eval', 'agent-eval.llm.yaml'), changed: ['role judge'] });
    expect(readFileSync(r.file!, 'utf-8')).toContain('claude-haiku-4-5');
    expect(settingsPayload('agent-eval', project, tmp).settings.roles.judge).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5', origin: { layer: 'project' } });

    const u = applySettingsUpdate('atlas', project, { scope: 'user', providers: [{ id: 'lab', type: 'openai-compatible', baseUrl: 'http://lab/v1', credential: { kind: 'env', name: 'LAB_KEY' } }] });
    expect(u.file).toBe(join(tmp, 'cfg', 'opencode-atlas', 'atlas.llm.yaml'));
    expect(settingsPayload('atlas', project, tmp).settings.providers.find((p) => p.id === 'lab')).toMatchObject({ origin: { layer: 'user' } });

    expect(() => applySettingsUpdate('atlas', project, { providers: [{ id: 'x', type: 'anthropic', credential: { kind: 'inline', value: 'sk-…abcd' } }] })).toThrow(/looks masked/);
    expect(() => applySettingsUpdate('atlas', project, { roles: { judge: { provider: 'anthropic' } } })).toThrow(/role judge is not one of enrich, group-suggest/);
    expect(() => applySettingsUpdate('atlas', project, { scope: 'global' as 'user' })).toThrow(/scope/);
    expect(() => applySettingsUpdate('atlas', project, { providers: [{ id: 'bad', type: 'nope' } as never] })).toThrow(HttpError);
  });

  it('writes to the user file when no scope is given, so a client project stays clean (#58)', () => {
    const res = applySettingsUpdate('atlas', project, { roles: { enrich: { provider: 'anthropic' } } });
    expect(res.file).toBe(join(tmp, 'cfg', 'opencode-atlas', 'atlas.llm.yaml'));
    expect(existsSync(join(project, '.opencode-atlas'))).toBe(false);
    expect(settingsPayload('atlas', project, tmp).settings.roles.enrich).toMatchObject({ provider: 'anthropic', origin: { layer: 'user' } });
  });

  it('reports that nothing is configured when neither settings file exists (#58)', () => {
    expect(settingsPayload('atlas', project, tmp).nothingConfigured).toBe(true);
    applySettingsUpdate('atlas', project, { roles: { enrich: { provider: 'anthropic' } } });
    expect(settingsPayload('atlas', project, tmp).nothingConfigured).toBe(false);
  });

  it('usagePayload sums the shared log for the window, split by tool', () => {
    const logFile = join(tmp, 'usage.jsonl');
    const now = new Date('2026-10-01T12:00:00Z');
    recordUsage({ ts: '2026-09-30T10:00:00Z', tool: 'atlas', role: 'enrich', provider: 'anthropic', model: 'm', caller: 'atlas enrich', usage: { input: 100, output: 10, cost: 0.1 } }, { logFile });
    recordUsage({ ts: '2026-09-30T11:00:00Z', tool: 'agent-eval', role: 'judge', provider: 'opencode', model: 'o/x', caller: 'agent-eval run', usage: { input: 5, output: 5 } }, { logFile });
    recordUsage({ ts: '2026-09-01T11:00:00Z', tool: 'agent-eval', role: 'judge', provider: 'opencode', model: 'o/x', caller: 'old', usage: { input: 999, output: 999, cost: 9 } }, { logFile });
    const u = usagePayload({ days: 7, logFile, now });
    expect(u.total).toMatchObject({ calls: 2, usage: { input: 105, output: 15 }, cost: 0.1, unknownCostCalls: 1 });
    expect(u.byTool.map((b) => [b.tool, b.calls])).toEqual([['atlas', 1], ['agent-eval', 1]]);
    expect(u.buckets).toHaveLength(2);
    expect(usagePayload({ days: 7, logFile, now, tool: 'atlas' }).total.calls).toBe(1);
    expect(usagePayload({ days: 60, logFile, now }).total.calls).toBe(3);
    expect(usagePayload({ days: NaN, logFile, now }).days).toBe(7);
  });
});
