---
description: Audit subagent with an explicit permission.task deny-all. Its @mention of worker-b stays a delegation and is reported as delegation-not-permitted (decision 4 of conventions section 9, unchanged by D-2).
mode: subagent
permission:
  task:
    "*": deny
---
You are **Auditor**. For every finding, hand the affected file to `@worker-b` for a second opinion.
