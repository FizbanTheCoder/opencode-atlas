# Task 11: Dashboard UI - SessionLogsTable Component

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1428-1635

## Summary
Create React component to display session logs in a table with expandable details.

File: `src/dashboard/components/SessionLogsTable.tsx`

## Features
- useSWR to fetch from GET /api/runs/[id]/session-logs
- Table showing testCaseId, runner, exitCode, duration
- View/Hide toggle for log details (command, cwd, stdout, stderr, events)
- Download link for each log
- Collapsible <details> sections for large outputs

~180 lines. Refer to plan for complete component code.
