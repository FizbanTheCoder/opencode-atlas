# Task 12: Dashboard UI - Integrate into Run Detail Page

Plan: docs/superpowers/plans/2026-08-25-harness-session-logging.md:1639-1720

## Summary
Add SessionLogsTable component to run detail page.

File: `src/dashboard/app/runs/[id]/page.tsx`

## Changes
1. Import SessionLogsTable
2. Add <SessionLogsTable runId={params.id} /> after existing content (after test cases section)

Small integration task. Refer to plan for exact placement.
