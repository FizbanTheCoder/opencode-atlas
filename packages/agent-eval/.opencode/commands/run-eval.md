---
description: Run an existing eval spec and explain every failure
agent: eval-writer
---

Run the eval spec: $ARGUMENTS

Interpret the arguments as `<spec-name> [project-dir] [case-id]`.

1. Confirm the harness is ready: `dist/` exists (`npm run build` if not) and
   `curl -sS http://127.0.0.1:4096/global/health` returns healthy. If OpenCode is
   not serving, say so and stop — every case would be stored as `error`.
2. Run with explicit `--project-dir` and `--evals-dir`; narrow with `--case` when
   one was given. Use `--isolation worktree` if the agent writes files,
   otherwise `none`.
3. Report per-case status. For each failure, state whether the **agent**
   misbehaved or the **spec** is wrong, quoting the assertion that failed and
   the relevant part of the output.
4. Propose the smallest fix. Do not edit the spec to make a real agent failure
   disappear.

Mention `node bin/agent-eval.js dashboard --port 3003` (run from the same cwd)
if the user should inspect traces and session logs.
