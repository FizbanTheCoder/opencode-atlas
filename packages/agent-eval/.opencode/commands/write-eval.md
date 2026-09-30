---
description: Draft, validate and run an agent-eval spec for one agent or skill
agent: eval-writer
---

Write an eval spec for: $ARGUMENTS

Interpret the arguments as `<agent-or-skill-name> [project-dir]`. If no project
directory is given, use the current one.

Follow your workflow end to end:

1. `node bin/agent-eval.js map --dir <PROJECT_DIR>` and read the target
   definition under `.opencode/`.
2. Design 3–6 cases including at least one foil (negative) case.
3. Write `<PROJECT_DIR>/evals/<name>.eval.yaml` with a reproduction command in
   the header comment.
4. Validate the schema with `--runner cli`, then run for real against
   `opencode serve`.
5. Send the draft to `@eval-critic` and apply the blocking findings.
6. Report the file, the exact command, and per-case status — saying for each
   failure whether the agent or the spec was at fault.

Do not report a spec as done until it has actually been executed.
