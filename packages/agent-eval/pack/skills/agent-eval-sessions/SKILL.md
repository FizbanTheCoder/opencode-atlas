---
name: agent-eval-sessions
description: >-
  Turn recorded OpenCode sessions into findings, savings advice, eval drafts and fix prompts with agent-eval, without
  running a model. Use when someone has session exports (or session ids) and asks what went wrong in a run, why it was
  slow or expensive, which problems keep coming back, or wants evals built from real failures.
---

# Analysing recorded sessions

agent-eval can read exports of OpenCode sessions and report problems (rule-based, no model): a raw-JSON answer to the user, a confused user, a
failed tool call, repeated or unchanged retries, a subagent that broke its contract, a wrong reply language, leaked secrets, large outputs, idle
gaps, wasteful delegation. Findings are **hypotheses with evidence**, not verdicts. Nothing leaves the machine and no model is needed.

Setup: CLI `{{CLI}}`, project `{{PROJECT_PATH}}`, evals directory `{{EVALS_PATH}}`, database `{{DB}}` ({{DB_ENV}}).
Set the database once, otherwise `import` writes to one store and the dashboard reads another.

## 1. Get the sessions in

An export is the file `opencode export <sessionId> > session.json` (OpenCode 1) or `opencode session export <sessionId> > session.json`
(OpenCode 2); the TUI's markdown export (`/export`) also works but has no token counts. **Never use `--sanitize`**: it blanks the tool inputs
and the structure cannot be rebuilt.

```bash
{{CLI}} sessions import path/to/exports --set "run 1" --project {{PROJECT}}   # files and folders; subagents are linked automatically
{{CLI}} sessions import --id ses_abc123 --project {{PROJECT}}                  # fetch by id with the local opencode (children too)
{{CLI}} sessions fetch-missing --list --project {{PROJECT}}                    # which subagent sessions are referenced but not stored
{{CLI}} sessions list --project {{PROJECT}}
```

## 2. Analyse

```bash
{{CLI}} sessions analyze --project {{PROJECT}}                    # the 10 newest main sessions; add ids to choose
{{CLI}} sessions analyze --project {{PROJECT}} --format md --out report.md
{{CLI}} sessions advice  --project {{PROJECT}}                    # fewer tokens / faster: suggestions with a range and a confidence
{{CLI}} sessions compare <idA> <idB> --project {{PROJECT}}        # or: --tags before after
```

Read the report like a reviewer: for each finding look at the evidence and the agent / stage it happened in before believing it. A finding
you judge a false alarm can be dismissed for good with `sessions triage`.

## 3. Turn findings into action

```bash
{{CLI}} sessions fix-prompt --project {{PROJECT}} --format issue --out issue.md   # a prompt / issue text that asks for the fix
{{CLI}} sessions evals --project {{PROJECT}}                                      # eval drafts into {{EVALS_PATH}}/drafts/
```

`sessions evals` never overwrites and **nothing runs until you move a draft up** into the evals directory. Treat a draft as a start: open it,
check that the assertions would fail on the original problem and pass on a fixed answer (the `agent-eval-author` skill has the rules), then run it
with `agent-eval-verify`. What no assertion can express is listed in the draft as not covered.

## Rules

- Do not paste session text with secrets anywhere: secret-looking strings are masked on import, but check what you share.
- The store is keyed by the **absolute project path**; moving the data to another machine means importing the export files again.
- A project marked `readOnly` in `agent-eval.projects.json` gets nothing written into it: keep `evalsDir` outside the repository.
- `sessions export <ids…> --out sessions.zip` writes a Markdown set (tree, one file per session, the analysis) for people.
