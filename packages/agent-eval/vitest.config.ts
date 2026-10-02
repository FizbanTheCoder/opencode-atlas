import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    // Shared CI runners (Windows especially) stall on synchronous disk / SQLite work while many test files run in parallel:
    // db-schema took 7 s once against the 5 s default and passed on the very next run of the same commit (tag v0.9.3). The
    // limit only decides when a *hung* test is reported, so a generous value on CI costs nothing.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    include: ['tests/**/*.test.ts'],
  },
});
