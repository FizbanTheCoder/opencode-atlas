import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns defaults when no config file exists', () => {
    const config = loadConfig(tmpDir);
    expect(config.evals_dir).toBe('./evals');
    expect(config.storage).toBe('./agent-eval.db');
    expect(config.runner.type).toBe('opencode');
    expect(config.dashboard.port).toBe(3000);
    expect(config.ci.threshold).toBe(90);
  });

  it('merges partial config with defaults', () => {
    writeFileSync(
      join(tmpDir, 'agent-eval.config.yaml'),
      'dashboard:\n  port: 8080\n  host: 0.0.0.0\n'
    );
    const config = loadConfig(tmpDir);
    expect(config.dashboard.port).toBe(8080);
    expect(config.dashboard.host).toBe('0.0.0.0');
    expect(config.runner.type).toBe('opencode');
  });

  it('reads full config file', () => {
    const yaml = [
      'evals_dir: ./my-evals',
      'storage: ./data/eval.db',
      'runner:',
      '  type: opencode',
      '  model: anthropic/claude-haiku-4-20250801',
      '  timeout: 120',
      'dashboard:',
      '  port: 9000',
      '  host: 0.0.0.0',
      'ci:',
      '  junit: false',
      '  threshold: 80',
      '  budget_tokens: 50000',
    ].join('\n');
    writeFileSync(join(tmpDir, 'agent-eval.config.yaml'), yaml);

    const config = loadConfig(tmpDir);
    expect(config.evals_dir).toBe('./my-evals');
    expect(config.runner.model).toBe('anthropic/claude-haiku-4-20250801');
    expect(config.ci.budget_tokens).toBe(50000);
  });
});
