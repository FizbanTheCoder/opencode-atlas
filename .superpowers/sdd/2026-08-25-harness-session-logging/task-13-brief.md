# Task 13: Integration Test - OpenCodeCliRunner

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1692-1799

## Summary
Create integration test verifying OpenCodeCliRunner records session logs end-to-end.

File: `tests/runner/opencode-cli-runner.integration.test.ts`

## Test Coverage
1. Successful run → session log created with stdout/stderr/exitCode
2. Error run → session log created with error metadata
3. Verify database persistence (query getSessionLog)

Uses :memory: database, mock OpenCode executable (echo or stub).

Refer to plan for complete test code (~80 lines).
