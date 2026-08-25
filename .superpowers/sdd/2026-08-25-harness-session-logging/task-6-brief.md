# Task 6: Pass testCaseId from CLI

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:921-1007

## Changes
1. Import SessionLogRecorder at top of src/cli/run.ts
2. In runCommand: create `const recorder = new SessionLogRecorder(db)` after db init
3. Find executeTestCase function, add `testCaseId: testCaseId` to RunConfig creation
4. Pass `recorder` to OpenCodeCliRunner constructor options
5. Type check (npm run lint)

## Key Points
- testCaseId must be in scope where RunConfig is created
- recorder instantiated once per run, passed to all runner instances
- Only OpenCodeCliRunner gets recorder for now (T7-8 handle other runners)

Refer to plan for code snippets.
