---
description: Diagnose why an agent-eval run is skipped, erroring or invisible in the dashboard
---
<!-- agent-eval-pack 0.1.0 6a1fb8de9c41 df0eca8a -->

Diagnose the agent-eval setup for: $ARGUMENTS (a project directory, or the current one).

Check in this order and report each as OK / PROBLEM with the fix:

1. **Build** — does the agent-eval CLI run (`agent-eval --version`)? If not: `pnpm install --frozen-lockfile && pnpm build` in the agent-eval repository.
2. **OpenCode** — `opencode --version` (1.x or 2.x) and that it is logged in (`agent-eval providers doctor`). Missing or an expired key = every case is stored as
   `error`, not `fail`. No `opencode serve` is needed.
3. **Project** — does `<project>/.opencode/` exist, and which agents, skills and commands does `agent-eval map --dir <project>` find?
4. **Spec/project pairing** — for each `*.eval.yaml` in the evals directory, is its `agent:` / `skill:` / `command:` present in that project? Mismatches are
   skipped and are the usual cause of "0 cases".
5. **Schema** — load the directory (`run --runner cli`) and report any validation error; one bad file aborts the whole directory.
6. **Database** — which file will the run write to (`AGENT_EVAL_DB`, else `<cwd>/agent-eval.db`), and is it the one the dashboard reads? A mismatch is why a green
   run is invisible in the UI.
7. **Isolation** — do any specs write files while running with `isolation: none`, or use `parallel > 1` without `worktree` / `copy`?
8. **Voice** — if a spec uses `audio` / `audio_agent`: is the Voice add-on on for the project, and is the speech engine ready (`agent-eval voice doctor`)?

End with a short prioritised list of what to fix first.
