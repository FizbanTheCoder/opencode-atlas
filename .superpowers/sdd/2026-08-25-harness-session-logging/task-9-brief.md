# Task 9: Dashboard API - Single Session Log

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1232-1350

## Summary
Create Next.js API route for fetching single test case session log.

File: `src/dashboard/app/api/test-cases/[id]/session-log/route.ts`

## Implementation
- GET endpoint using Next.js 15 App Router
- Call `getSessionLog(db, params.id)` from storage
- Support `?download=true` for file download
- Format download as plain text with sections (command, stdout, stderr, events, metadata)
- Return 404 if not found, 500 on errors

Refer to plan for complete code (route.ts ~70 lines).
