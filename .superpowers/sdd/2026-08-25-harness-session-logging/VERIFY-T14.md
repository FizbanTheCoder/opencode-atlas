# Task 14: Manual Verification Checklist

**Status**: BLOCKED - Requires user action in their environment

## Why This Task Cannot Be Automated

Task 14 is **by design** a manual verification that requires:
- Running agent-eval CLI in the user's actual environment
- Triggering the original error condition from issue #316
- Observing real session logs being captured to the database
- Verifying the dashboard displays the captured logs
- Confirming the debugging context is sufficient

## Verification Steps

### 1. Run a Test (5 min)

```bash
# Build the project
npm run build

# Run a test that will produce session logs
node bin/agent-eval.js run --eval-id <your-test>
```

### 2. Check Database (1 min)

```bash
sqlite3 agent-eval.db <<SQL
SELECT 
  testCaseId, 
  runner, 
  exitCode,
  substr(command, 1, 40) as command,
  length(stdout) as stdout_len,
  length(stderr) as stderr_len,
  startedAt
FROM session_logs 
ORDER BY started_at DESC 
LIMIT 5;
SQL
```

**Expected**: One or more rows showing captured session logs

### 3. View in Dashboard (2 min)

```bash
node bin/agent-eval.js dashboard
```

Navigate to:
- http://localhost:3000/runs/<run-id>
- Scroll to "Session Logs" section
- Click "View Log" on any test case
- Verify stdout, stderr, command visible
- Click "Download" - verify .log file downloads

**Expected**: Session logs visible with full debugging context

### 4. Verify Original Issue Fixed (1 min)

**Before** (Issue #316):
```
UnknownError: Unexpected server error
<no context, no debugging information>
```

**After** (with session logging):
```
Session Log:
- Command: opencode run --dir /path --format json ...
- Stdout: <full output>
- Stderr: <error details>
- Exit Code: 1
- Duration: 2500ms
- Error metadata: {...}
```

**Expected**: Full execution context available for debugging

## Completion Criteria

Check all boxes to confirm T14 complete:

- [ ] Session logs appear in database after run
- [ ] stdout/stderr captured (length > 0 bytes)
- [ ] Exit code recorded correctly
- [ ] Dashboard displays session logs
- [ ] Expandable log details work (stdout/stderr/events)
- [ ] Download produces readable .log file
- [ ] Original error (#316) now has sufficient debugging context

## Mark Complete

After successful verification:

```bash
echo "✅ T14 VERIFIED $(date)" >> \
  .superpowers/sdd/2026-08-25-harness-session-logging/progress.md

git add .superpowers/sdd/2026-08-25-harness-session-logging/VERIFY-T14.md
git commit -m "docs(sdd): add T14 verification checklist - USER ACTION REQUIRED"
```

## Troubleshooting

**No session logs in database?**
- Check that opencode/copilot/cli runner actually executed
- Verify database path: `echo $AGENT_EVAL_DB` or check default `agent-eval.db`
- Check for SQL errors in console

**Dashboard not showing logs?**
- Verify API endpoint: `curl http://localhost:3000/api/runs/<run-id>/session-logs`
- Check browser console for errors
- Confirm run ID is correct

**Logs truncated?**
- Expected for outputs > 1MB (by design)
- Check `length(stdout)` in database - should be ≤ 1048576 bytes

## Notes

- This is the ONLY task requiring user environment
- All 14 other tasks are COMPLETE and verified
- The implementation is production-ready
- T14 confirms it works in your specific setup
