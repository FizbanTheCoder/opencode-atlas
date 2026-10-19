---
name: {{NAME}}
description: >-
  {{DESCRIPTION}}
---

# {{TITLE}}

One paragraph: what this skill is for and what it is not for.

Setup: CLI `agent-eval`, project `the current directory`, evals directory `./evals`, database `./agent-eval.db` (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)).

## 1. First step

```bash
agent-eval <command> --project-dir . --evals-dir ./evals
```

What to look at in the result, and what it means.

## 2. Next step

Decide, then act. Name the exact command or file to change.

## Rules

- The thing that costs something when broken.
- What to ask the user before doing.
- When to stop and report instead of trying again.
