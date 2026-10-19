---
name: agent-eval-sessions
description: >-
  Turn recorded OpenCode sessions into findings, savings advice, eval drafts and fix prompts with agent-eval, without
  running a model. Use when someone has session exports (or session ids) and asks what went wrong in a run, why it was
  slow or expensive, which problems keep coming back, or wants evals built from real failures.
---
<!-- agent-eval-pack 0.1.0 91b5f990ab06 b97421c6 -->

# Analysing recorded sessions

agent-eval can read exports of OpenCode sessions and report problems (rule-based, no model): a raw-JSON answer to the user, a confused user, a
failed tool call, repeated or unchanged retries, a subagent that broke its contract, a wrong reply language, leaked secrets, large outputs, idle
gaps, wasteful delegation. Findings are **hypotheses with evidence**, not verdicts. Nothing leaves the machine and no model is needed.

Setup: CLI `agent-eval`, project `the current directory`, evals directory `./evals`, database `./agent-eval.db` (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)).
Set the database once, otherwise `import` writes to one store and the dashboard reads another.

## 1. Get the sessions in

An export is the file `opencode export <sessionId> > session.json` (OpenCode 1) or `opencode session export <sessionId> > session.json`
(OpenCode 2); the TUI's markdown export (`/export`) also works but has no token counts. **Never use `--sanitize`**: it blanks the tool inputs
and the structure cannot be rebuilt.

```bash
agent-eval sessions import path/to/exports --set "run 1" --project .   # files and folders; subagents are linked automatically
agent-eval sessions import --id ses_abc123 --project .                  # fetch by id with the local opencode (children too)
agent-eval sessions fetch-missing --list --project .                    # which subagent sessions are referenced but not stored
agent-eval sessions list --project .
```

## 2. Analyse

```bash
agent-eval sessions analyze --project .                    # the 10 newest main sessions; add ids to choose
agent-eval sessions analyze --project . --format md --out report.md
agent-eval sessions advice  --project .                    # fewer tokens / faster: suggestions with a range and a confidence
agent-eval sessions compare <idA> <idB> --project .        # or: --tags before after
```

Read the report like a reviewer: for each finding look at the evidence and the agent / stage it happened in before believing it. A finding
you judge a false alarm can be dismissed for good with `sessions triage`.

## 3. Turn findings into action

```bash
agent-eval sessions fix-prompt --project . --format issue --out issue.md   # a prompt / issue text that asks for the fix
agent-eval sessions evals --project .                                      # eval drafts into ./evals/drafts/
```

`sessions evals` never overwrites and **nothing runs until you move a draft up** into the evals directory. Treat a draft as a start: open it,
check that the assertions would fail on the original problem and pass on a fixed answer (the `agent-eval-author` skill has the rules), then run it
with `agent-eval-verify`. What no assertion can express is listed in the draft as not covered.

## Rules

- Do not paste session text with secrets anywhere: secret-looking strings are masked on import, but check what you share.
- The store is keyed by the **absolute project path**; moving the data to another machine means importing the export files again.
- A project marked `readOnly` in `agent-eval.projects.json` gets nothing written into it: keep `evalsDir` outside the repository.
- `sessions export <ids…> --out sessions.zip` writes a Markdown set (tree, one file per session, the analysis) for people.
