import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertCustom } from '../../src/assertions/custom.js';

describe('assertCustom', () => {
  it('loads a module relative to cwd, not process.cwd()', async () => {
    const dir = join(tmpdir(), `custom-assert-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'check.mjs');
    writeFileSync(
      file,
      'export default function (output) { return { type: "custom", expected: "ok", actual: output, passed: output === "ok" }; }\n',
    );
    try {
      const result = await assertCustom('ok', 'check.mjs', dir);
      expect(result.passed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a module path that escapes the workspace', async () => {
    const dir = join(tmpdir(), `custom-assert-ws-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const result = await assertCustom('ok', '../outside.mjs', dir);
      expect(result.passed).toBe(false);
      expect(result.message).toMatch(/escapes workspace/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
