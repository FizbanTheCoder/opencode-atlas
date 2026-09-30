# Task 2: TypeScript Interfaces

**From Plan:** docs/superpowers/plans/2026-08-25-harness-session-logging.md

## Files

- Modify: `src/types.ts:1-50`
- Test: Manual (type checking via `npm run lint`)

## Interfaces

- Consumes: None
- Produces: `SessionLogData`, extended `RunConfig` with `testCaseId`

## Steps

### Step 1: Add SessionLogData interface

```typescript
// src/types.ts
// Add after existing interfaces (around line 350)

/**
 * Complete session log data captured during harness execution.
 */
export interface SessionLogData {
  /** Unique identifier for this session log */
  id?: string;
  /** Test case this log belongs to */
  testCaseId: string;
  /** Runner backend: 'opencode' | 'copilot' | 'cli' */
  runner: string;
  /** OpenCode session ID (if available) */
  sessionId?: string;
  /** Base executable name (e.g., 'opencode', 'copilot') */
  command: string;
  /** Command-line arguments */
  args: string[];
  /** Working directory where command executed */
  cwd?: string;
  /** Complete stdout capture */
  stdout: string;
  /** Complete stderr capture */
  stderr: string;
  /** JSONL event stream (OpenCode/Copilot --format json) */
  events?: string;
  /** Process exit code */
  exitCode?: number;
  /** Execution start timestamp (ISO 8601) */
  startedAt: string;
  /** Execution completion timestamp (ISO 8601) */
  completedAt?: string;
  /** Execution duration in milliseconds */
  durationMs?: number;
  /** Extensibility: truncation markers, error info, etc. */
  metadata?: Record<string, unknown>;
}
```

### Step 2: Extend RunConfig with testCaseId

```typescript
// src/types.ts
// In RunConfig interface (around line 70)

export interface RunConfig {
  cwd?: string;
  agent?: string;
  agentMode?: 'primary' | 'skill' | 'subagent';
  parent?: string;
  model?: string;
  timeout?: string;
  continueOnCheckpoint?: boolean;
  maxContinues?: number;
  /** Test case ID for session log correlation */
  testCaseId?: string;
}
```

### Step 3: Run type check

Run: `npm run lint`
Expected: No type errors

### Step 4: Commit

```bash
git add src/types.ts
git commit -m "feat(types): add SessionLogData interface and extend RunConfig

- Add SessionLogData interface for session log storage
- Extend RunConfig with optional testCaseId field
- Enable correlation between runs and session logs
"
```
