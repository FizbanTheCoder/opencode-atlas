# agent-eval — Next Steps

> **Historical (written 2026-09).** Not the current backlog: see `docs/PLAN-next.md` (banner) and the release tags. Kept for the record.

Completed in the eval-result-credibility work:

- [x] `--project-dir` / `--evals-dir` on `agent-eval run`
- [x] GitHub Actions: `npm test` + dashboard typecheck/`next build`
- [x] `llm-judge` / `guideline-check` / `agents-md-check` call a real OpenCode judge (not stubs)
- [x] Regex `(?i)` prefix (other inline flags are not supported)
- [x] Trajectory is an ordered subsequence of `expect_tools`
- [x] Parallel + isolation (`--parallel`, `--isolation worktree|copy`)
- [x] Dashboard Compare field mapping, review overrides, project allowlist
- [x] Config knobs actually used: `ci.threshold`, `runner.timeout`, `AGENT_EVAL_DB`

## Still open

### Runner

- [ ] Exercise agent-definition loading with a smaller agent (timeouts with 13KB test-wizard)
- [ ] CLI `--model` to pick a cheaper/faster model without editing YAML
- [ ] Truncate agent markdown to key sections instead of the full file

### CLI

- [ ] Allow `agent-eval.config.yaml` in the project under test (not only the harness repo)
- [ ] `agent-eval init --dir <path>` to initialize somewhere other than cwd

### Dashboard

- [ ] Trends with multi-day data
- [ ] Invocation heatmap on overview

### Publish

- [ ] `npx agent-eval` as a published CLI
- [ ] Jenkinsfile example in README

### Known issues

1. **Agent definition size** — test-wizard.md is ~13KB and times out on cheaper models.
2. **No prune command** — old broken runs stay in SQLite until deleted by hand.
3. **gauge-code-guard** — `skill_approves_good_code` can fail because the model still says "violation" in "no violations found".
