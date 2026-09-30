# AI Safety Skill

This skill documents the repository AI autonomy policy and the guardrails that
enforce it for OpenCode.

## Policy summary

Before executing a guarded tool action, OpenCode integrations in this
repository classify the action as one of:

- **allow** — safe to run autonomously.
- **ask** — requires explicit human approval.
- **deny** — blocked and cannot run.

## Blocked actions

- Real Fulfilment Service access outside local or mock hosts.
- Mutating requests to real Order API hosts.
- Reading secret or credential files.
- Destructive shell commands (for example `git push --force`, `git reset --hard`,
  `rm -rf`, `npm publish`).

## Approval-required actions

- Editing CI or pipeline files such as `Jenkinsfile` or `.github/workflows/**`.
- Editing access-related configuration files.
- Editing guardrail definitions under `.ai-guardrails/`.
- Handling content that may contain customer PII.

## Enforcement files

- Policy: `docs/ai-autonomy-policy.md`
- Rule set: `.ai-guardrails/rules.json`
- Shared evaluator: `.ai-guardrails/guardrail-evaluator.js`
- OpenCode plugin: `.ai-guardrails/opencode-plugin.js`

## Manual self-check

To evaluate a proposed action without executing it, run:

```bash
node .ai-guardrails/self-check.js --tool bash --target "git push --force"
node .ai-guardrails/self-check.js --tool webfetch --target "https://fulfilment.example.com/ui/orders"
node .ai-guardrails/self-check.js --tool readFile --target ".env"
node .ai-guardrails/self-check.js --tool editFile --target "Jenkinsfile"
```

The helper prints the canonical decision and reason code without performing the
action.
