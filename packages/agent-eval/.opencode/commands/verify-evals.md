---
description: Run the evals for what changed and report pass / regression (uses the agent-eval-verify skill)
---
<!-- agent-eval-pack 0.1.0 73ca9577f6c1 1f8dc510 -->

Load the `agent-eval-verify` skill and follow it.

Task: $ARGUMENTS

If no task is given, verify the eval files that are new or modified in git (`verify --changed`). Then report the verdict, the cases that regressed or
fail (with what was expected and what happened), and what you changed.
