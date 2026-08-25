# Task 4: SessionLogRecorder Class

See full plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md lines 543-700

## Summary
Create `src/storage/session-log-recorder.ts` with `SessionLogRecorder` class. Wraps insertSessionLog with graceful error handling. Recording failures log warnings but don't throw. Support null database for no-op mode.

## Implementation
- Constructor takes `Database | null`
- `record(data: SessionLogData): void` method
- If db is null, return early (no-op)
- Try insertSessionLog, catch errors → console.warn, don't throw
- Warning format: "Failed to record session log for test case {id}: {error}"

## Tests (3)
- Records successfully with valid db
- Handles DB errors gracefully (no throw, warns to console)
- Allows null database (no-op, no throw)

Refer to plan for complete code.
