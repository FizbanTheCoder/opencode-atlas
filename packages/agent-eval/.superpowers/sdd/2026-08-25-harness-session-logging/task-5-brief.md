# Task 5: OpenCodeCliRunner Integration

See plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:704-917

## Summary
Integrate SessionLogRecorder into OpenCodeCliRunner. Add recorder to constructor options, wrap invoke method with session recording at all exit points (success, JSON error, exit code error, catch-all).

## Key Changes
1. Import SessionLogRecorder
2. Add `recorder?: SessionLogRecorder` to OpenCodeCliOptions interface
3. Store `this.recorder` in constructor
4. Wrap invoke method in try/catch
5. Record session at 4 points:
   - Before throwing on JSON error (line 786-801)
   - Before throwing on non-zero exit (line 806-819)
   - On successful completion (line 852-866)
   - In catch block for any error (line 882-895)

## Critical Details
- Track overallStartTime (Date.now()) separate from hrtime
- Accumulate allStderr across loop iterations
- Store lastExitCode for catch block
- Use config.testCaseId ?? 'unknown'
- Record includes: command, args, cwd, stdout, stderr, exitCode, timing, metadata

## Testing
Type check only (npm run lint). Integration tests in Task 13.

Refer to plan for complete replacement invoke method code.
