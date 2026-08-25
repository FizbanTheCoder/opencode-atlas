# Task 3: Session Log Storage Functions

See full plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md lines 287-540

## Summary
Create `src/storage/session-logs.ts` with `insertSessionLog`, `getSessionLog`, `getSessionLogsForRun`. Test in `tests/storage/session-logs.test.ts`. Follow TDD. Truncate stdout/stderr at 1MB. Use binary search for UTF-8 boundaries.

## Key Requirements
- MAX_LOG_SIZE = 1024 * 1024 (1 MB)
- truncate() function with UTF-8 boundary handling
- insertSessionLog: stores SessionLogData with JSON.stringify for args/metadata
- getSessionLog: retrieves by testCaseId, parses JSON fields
- getSessionLogsForRun: JOIN with test_cases, ORDER BY started_at
- Tests: insert, args as JSON, large output truncation

Refer to plan for complete code and test cases.
