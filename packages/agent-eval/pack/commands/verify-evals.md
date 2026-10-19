---
description: >-
  Run the evals for what changed and report pass / regression (uses the agent-eval-verify skill)
argument-hint: "[what changed, or an eval name]"
---

Load the `agent-eval-verify` skill and follow it.

Task: $ARGUMENTS

If no task is given, verify the eval files that are new or modified in git (`verify --changed`). Then report the verdict, the cases that regressed or
fail (with what was expected and what happened), and what you changed.
