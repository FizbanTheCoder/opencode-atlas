import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    // the memory guard of `agent-eval train` waits for free RAM; a test must not depend on how much the machine has right now
    env: { AGENT_EVAL_MIN_FREE_MEM: '0' },
    // Slower machines (shared CI runners, WSL on a Windows disk, a colleague's laptop) stall on disk / SQLite work and on starting
    // the CLI while many test files run in parallel: db-schema took 7 s once against the 5 s default, and four tests timed out on
    // a fresh Ubuntu in WSL while passing on the same commit elsewhere. The limit only decides when a *hung* test is reported,
    // so a generous value everywhere costs nothing.
    testTimeout: 30_000,
    include: ['tests/**/*.test.ts'],
  },
});
