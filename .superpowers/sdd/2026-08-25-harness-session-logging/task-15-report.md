# Task 15 Report: Documentation Update

## Status: COMPLETE

## Changes

### 1. README.md — Added "Session Logging" section
Inserted before "CI Integration" (line 249). Covers: automatic capture across all runners, graceful error handling, 1 MB truncation, and dashboard browsability.

### 2. docs/architecture/session-logging.md — Created architecture doc
New file (~90 lines) documenting:
- Storage layer (table, functions, recorder)
- Runner integration (all three runners)
- API endpoints (two routes)
- Dashboard UI (SessionLogsTable component)
- Data flow (CLI → runner → recorder → DB → API → UI)
- Full database schema (DDL + indexes)
- Storage considerations (sizing, truncation, retention, cascading deletes)

## Verification
- README section is accurate against the implemented code in `src/storage/`, `src/runner/`, and `src/dashboard/`.
- Architecture doc cross-references actual file paths and matches the schema in `src/storage/database.ts`.
