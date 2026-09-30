import { describe, it, expect } from 'vitest';
import { quoteWindowsCmdForTest, runTimedProcess } from '../../src/runner/process.js';

describe('quoteWindowsCmdForTest', () => {
  it('quotes every token so cmd metacharacters stay inside the prompt argument', () => {
    const line = quoteWindowsCmdForTest('copilot.cmd', ['-p', 'hello & calc.exe']);
    expect(line).toBe('"copilot.cmd" "-p" "hello & calc.exe"');
  });
});

describe('runTimedProcess', () => {
  it('kills a hung process on timeout and rejects with timed out after', async () => {
    await expect(
      runTimedProcess(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], 200),
    ).rejects.toThrow(/timed out after/i);
  }, 10_000);

  it('rejects when the abort signal fires', async () => {
    const ac = new AbortController();
    const pending = runTimedProcess(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30_000)'],
      30_000,
      ac.signal,
    );
    setTimeout(() => ac.abort(), 50);
    await expect(pending).rejects.toThrow(/cancelled/i);
  }, 10_000);
});
