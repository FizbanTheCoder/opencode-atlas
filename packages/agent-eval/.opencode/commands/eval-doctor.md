---
description: Diagnose why an agent-eval run is skipped, erroring or invisible in the dashboard
agent: eval-writer
---

Diagnose the agent-eval setup for: $ARGUMENTS (a project directory, or the
current one).

Check in this order and report each as OK / PROBLEM with the fix:

1. **Build** — does `dist/` exist? (`npm run build`)
2. **OpenCode** — `opencode --version`, and
   `curl -sS http://127.0.0.1:4096/global/health`. Down = every case is stored as
   `error`, not `fail`.
3. **Project** — does `<PROJECT_DIR>/.opencode/` exist, and which agents / skills
   / commands does `node bin/agent-eval.js map --dir <PROJECT_DIR>` find?
4. **Spec/project pairing** — for each `*.eval.yaml` in the evals directory, is
   its `agent:` / `skill:` present in that project? Mismatches are skipped
   silently and are the usual cause of "0 cases".
5. **Schema** — load the directory (`--runner cli`) and report any Zod error;
   remember one bad file aborts the whole directory.
6. **Database** — which file will the run write to (`AGENT_EVAL_DB`, else
   `<cwd>/agent-eval.db`), and is it the same one `dashboard` would read from
   this cwd? A mismatch is why a green run is invisible in the UI.
7. **Isolation** — do any specs write files while running with `isolation: none`,
   or use `parallel > 1` without `worktree`/`copy`?

End with a short prioritised list of what to fix first.
