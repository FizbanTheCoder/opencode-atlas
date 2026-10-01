import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Config } from './types.js';

const DEFAULT_CONFIG: Config = {
  evals_dir: './evals',
  storage: './agent-eval.db',
  runner: {
    type: 'opencode',
    timeout: 300,
    isolation: 'none',
    parallel: 1,
    exec: 'cli',
  },
  dashboard: {
    port: 3000,
    host: 'localhost',
  },
  ci: {
    junit: true,
    threshold: 90,
  },
};

const CONFIG_FILENAMES = ['agent-eval.config.yaml', 'agent-eval.config.yml'];

/**
 * Load configuration from agent-eval.config.yaml in `cwd`.
 * Falls back to defaults for any missing fields.
 */
export function loadConfig(cwd?: string): Config {
  const dir = cwd ?? process.cwd();

  for (const filename of CONFIG_FILENAMES) {
    const filepath = join(dir, filename);
    if (existsSync(filepath)) {
      const raw = readFileSync(filepath, 'utf-8');
      const parsed = parse(raw) as Partial<Config>;
      return mergeConfig(DEFAULT_CONFIG, parsed);
    }
  }

  return { ...DEFAULT_CONFIG };
}

function mergeConfig(defaults: Config, overrides: Partial<Config>): Config {
  return {
    evals_dir: overrides.evals_dir ?? defaults.evals_dir,
    storage: overrides.storage ?? defaults.storage,
    runner: { ...defaults.runner, ...overrides.runner },
    dashboard: { ...defaults.dashboard, ...overrides.dashboard },
    ci: { ...defaults.ci, ...overrides.ci },
    ...(overrides.llm ? { llm: overrides.llm } : {}),
  };
}
