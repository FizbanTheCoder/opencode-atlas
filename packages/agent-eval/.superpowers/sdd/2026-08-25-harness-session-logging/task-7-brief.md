# Task 7: CopilotCliRunner Integration

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1011-1138

## Summary
Similar to T5 (OpenCodeCliRunner). Add recorder to CopilotCliOptions, wrap invoke in try/catch, record on success + error paths. Pass recorder from CLI.

## Changes
1. Import SessionLogRecorder
2. Add `recorder?: SessionLogRecorder` to CopilotCliOptions
3. Store this.recorder in constructor
4. Wrap invoke in try/catch
5. Record success path before return
6. Record error path in catch before re-throw
7. Update src/cli/run.ts to pass recorder to CopilotCliRunner

Simpler than T5 - no loop, just 2 recording points (success + error).

Refer to plan for complete code.
