---
description: Deploy the service for environment $1 with a release note
agent: worker-a
model: anthropic/claude-sonnet-5
subtask: true
---
Deploy to environment `$1` using the notes in $ARGUMENTS.

Current config: @deploy/config.yaml
Recent commits:
!`git log --oneline -5`

Follow the `helper-tools` skill and, if anything fails, invoke `/rollback`.
