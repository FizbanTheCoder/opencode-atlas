---
description: Draft, validate and run an agent-eval spec for one agent, skill or command
agent: eval-writer
---
<!-- agent-eval-pack 0.1.0 301e731c28dd 4e97c485 -->

Write an eval spec for: $ARGUMENTS

Interpret the arguments as `<agent-or-skill-name> [project-dir]`. If no project directory is given, use the current one.

Load the `agent-eval-author` skill and follow it end to end: recon the target, design 3–6 cases including at least one foil (negative) case, write
`<evals dir>/<name>.eval.yaml` with the reproduction command in its header, validate it without a model, run it for real with the `agent-eval-verify`
skill, have it reviewed (`eval-critic`, or its checklist) and apply the blocking findings.

Report the file, the exact command, and per-case status, saying for each failure whether the agent or the spec was at fault.
Do not report a spec as done until it has actually been executed.
