import { Command } from 'commander';
import { attachProvidersCli, resolveSettings, type CliOverrides, type ExtraLayer, type ResolvedSettings } from 'llm-providers';
import { loadConfig } from '../config.js';
import type { Config } from '../types.js';

export { createClient, createClientFor, listModels, resolveSettings, testProvider, doctor, setRoleBinding, setProvider, publicView, readUsage, summarizeUsage, redact, maskSecret, LlmError } from 'llm-providers';
export type { ResolvedSettings, ResolvedProvider, ResolvedRole, LlmClient, LlmSettingsInput, Role, Tool, UsageRecord, PublicSettingsView } from 'llm-providers';

/**
 * Project-level layers that live in `agent-eval.config.yaml` rather than in `.agent-eval/agent-eval.llm.yaml`:
 *  - `llm:` section (same shape as the settings file) — recommended;
 *  - legacy `runner.model` → `roles.runner.model` (still works; `providers list` shows the origin so it can be migrated).
 */
export function configLlmLayers(config: Config, source = 'agent-eval.config.yaml'): ExtraLayer[] {
  const layers: ExtraLayer[] = [];
  if (config.runner.model) {
    layers.push({ layer: 'project', source: `${source}#runner.model (legacy — move to llm.roles.runner.model)`, settings: { roles: { runner: { provider: 'opencode', model: config.runner.model } } } });
  }
  if (config.llm) layers.push({ layer: 'project', source: `${source}#llm`, settings: config.llm });
  return layers;
}

export interface AgentEvalLlmOptions {
  projectRoot?: string;
  /** Loaded config (default: `loadConfig()` from cwd). */
  config?: Config;
  cli?: CliOverrides;
}

/** agent-eval's resolved LLM settings: files + `agent-eval.config.yaml` layers + env + CLI flags. */
export function resolveAgentEvalLlm(options: AgentEvalLlmOptions = {}): ResolvedSettings {
  const config = options.config ?? loadConfig();
  return resolveSettings({ tool: 'agent-eval', projectRoot: options.projectRoot ?? process.cwd(), extraLayers: configLlmLayers(config), ...(options.cli ? { cli: options.cli } : {}) });
}

/** `agent-eval providers list|doctor|models|set|test|usage` — the shared implementation bound to agent-eval's files and roles. */
export const providersCommand: Command = attachProvidersCli(new Command(), {
  tool: 'agent-eval',
  extraLayers: () => {
    try {
      return configLlmLayers(loadConfig());
    } catch {
      return [];
    }
  },
});
