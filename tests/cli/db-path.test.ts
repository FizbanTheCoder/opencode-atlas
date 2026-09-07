import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { resolveCliThresholdPct, resolveDbPath, resolveRunTimeout } from '../../src/cli/db-path.js';

describe('resolveDbPath', () => {
  it('prefers AGENT_EVAL_DB over config storage', () => {
    const p = resolveDbPath({
      env: { AGENT_EVAL_DB: '/tmp/from-env.db' },
      configStorage: './from-config.db',
      cwd: '/workspace',
    });
    expect(p).toBe(resolve('/tmp/from-env.db'));
  });

  it('uses config storage when env is unset', () => {
    const p = resolveDbPath({
      env: {},
      configStorage: 'data/eval.db',
      cwd: '/workspace',
    });
    expect(p).toBe(resolve('/workspace', 'data/eval.db'));
  });
});

describe('resolveCliThresholdPct', () => {
  it('uses --threshold when provided', () => {
    expect(resolveCliThresholdPct({ threshold: '70', ci: true }, 90)).toBe('70');
  });

  it('uses config ci.threshold when --ci is set and --threshold is omitted', () => {
    expect(resolveCliThresholdPct({ ci: true }, 80)).toBe('80');
  });

  it('does not apply config threshold without --ci', () => {
    expect(resolveCliThresholdPct({}, 90)).toBeUndefined();
  });
});

describe('resolveRunTimeout', () => {
  it('prefers spec timeout over config', () => {
    expect(resolveRunTimeout(60, 300)).toBe(60);
    expect(resolveRunTimeout(undefined, 300)).toBe(300);
    expect(resolveRunTimeout(undefined, undefined)).toBeUndefined();
  });
});
