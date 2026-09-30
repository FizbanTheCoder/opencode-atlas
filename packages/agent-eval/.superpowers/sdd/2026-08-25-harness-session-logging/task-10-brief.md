# Task 10: Dashboard API - Run Session Logs

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1366-1480

## Summary
Create Next.js API route for fetching all session logs for a run.

File: `src/dashboard/app/api/runs/[id]/session-logs/route.ts`

## Implementation
- GET endpoint using Next.js 15 App Router
- Call `getRunSessionLogs(db, params.id)` from storage
- Return array of session logs for the run
- Return 404 if run not found, 500 on errors

Simpler than T9 - no download formatting needed.

Refer to plan for complete code (~40 lines).
