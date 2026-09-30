---
name: helper-tools
description: Shell helpers wrapped as a skill. Referenced from AGENTS.md, orchestrator prompt include, worker-a and the deploy command.
allowed-tools: Bash, Read
---
# Helper tools

Run the checker: `node .opencode/skills/helper-tools/scripts/check.js --strict`
Formatting is handled by `.opencode/scripts/format.sh` (a script that lives outside this skill).
State is kept in `.opencode/state/progress.log`.
