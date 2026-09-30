---
mode: primary
model: anthropic/claude-opus-5
temperature: 0
color: accent
steps: 40
prompt: "{file:../prompts/orchestrator.txt}"
permission:
  edit: deny
  bash: deny
  task:
    "*": deny
    "worker-*": allow
    "inline-reviewer": ask
---
This body is short because the real prompt is included from `prompts/orchestrator.txt` via the `prompt` field.
It still mentions `@worker-a` explicitly and asks the analyst to take over for deep dives.
