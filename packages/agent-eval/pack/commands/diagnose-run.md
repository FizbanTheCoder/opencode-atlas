---
description: >-
  Find out why an eval run failed and propose the fix on the right side (uses the agent-eval-diagnose skill)
argument-hint: "<run id or dashboard run URL> [...]"
---

Load the `agent-eval-diagnose` skill and follow it.

Runs to diagnose: $ARGUMENTS

For every failed case say whether it is an eval bug, an agent/skill bug or a judge/environment problem, with the evidence. Propose the exact edits and
ask before changing any file.
