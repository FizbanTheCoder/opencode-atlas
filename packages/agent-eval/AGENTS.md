# agent-eval

Evaluation framework for OpenCode agents and skills.

If you are an agent **using** agent-eval (running evals, writing specs, viewing the dashboard), read **[AGENT.md](AGENT.md)** first, then [README2.md](README2.md) ([Polski](README2.pl.md)) to author YAML. This file is for **developing** agent-eval (Cursor Cloud / this checkout).

See `README.md` for the user-facing CLI reference.

## Cursor Cloud specific instructions

This repo has two components:

1. Root CLI package (`agent-eval`) — TypeScript, compiled with `tsc` to `dist/`.
2. Dashboard — a Next.js app in `src/dashboard/` with its own `package.json` / lockfile.

Dependencies for both are installed automatically by the environment update script (`npm install` at the repo root and in `src/dashboard/`). `better-sqlite3` is a native module compiled during install.

Standard commands (defined in `package.json`):

- Build the CLI: `npm run build` (`tsc`). Watch mode: `npm run dev`.
- Lint / typecheck: `npm run lint` (`tsc --noEmit`).
- Tests: `npm test` (`vitest run`).

Non-obvious notes:

- `bin/agent-eval.js` imports from `dist/`, so you must run `npm run build` (or keep `npm run dev` running) before invoking the CLI. A fresh checkout has no `dist/`.
- Launch the dashboard from the repo root with `node bin/agent-eval.js dashboard --port <port>` (runs `next dev --hostname 127.0.0.1` in `src/dashboard`). The SQLite path is `AGENT_EVAL_DB` if set, otherwise `config.storage`, otherwise `<cwd>/agent-eval.db`. The first `dashboard` invocation runs `npm install` inside `src/dashboard` if `node_modules` is missing.
- **Dashboard dev performance:** `next dev --turbopack` (already configured) compiles API routes on-demand (~500ms first hit, cached after). `serverExternalPackages: ['better-sqlite3']` in `next.config.ts` prevents bundling the native module. First compile shows ~650 modules (Next.js + deps) — normal. Production (`next build`) pre-compiles everything.
- The `run` command invokes an external agent runner. With `runner.type: opencode` (the default) it runs `opencode run` itself (OpenCode 1.x or 2.x installed and logged in); **no `opencode serve` is needed** (only with `runner.server`, or the legacy `runner.exec: server`). Without OpenCode, `agent-eval run` still executes the full pipeline but records runs with status `error` and the reason (e.g. `spawn opencode ENOENT`, `provider.auth: This API key has expired`).

### Running the real OpenCode runner

- Install the OpenCode CLI (one-time; not in the update script — it is a large external runtime, expected to persist via the environment snapshot): `curl -fsSL https://opencode.ai/install | bash`. It installs to `~/.opencode/bin/opencode` and adds that dir to `~/.bashrc`.
- Optional: start a server to reuse across runs (long-running; its own terminal/tmux session): `opencode serve --port 4096`, and set `runner.server` below. Not needed for a normal run.
- Point the config at it: `runner.type: opencode` and `runner.server: http://localhost:4096` in `agent-eval.config.yaml`.
- Non-obvious: `OpenCodeRunner` does NOT forward `runner.model` from the eval spec to OpenCode. The model is whatever OpenCode's own default is. Set it in `~/.config/opencode/opencode.json`, e.g. `{ "model": "opencode/claude-sonnet-4-5" }`.
- Provider auth: OpenCode reads provider keys from env when `serve` starts.
  - **OpenCode Zen** (recommended gateway, provider id `opencode`): set `OPENCODE_API_KEY` (alias `ZEN_API_KEY`). Models use the form `opencode/<model>` (e.g. `opencode/claude-sonnet-4-5`, `opencode/gpt-5.5`, `opencode/gemini-3.7-flash`); live list at `https://opencode.ai/zen/v1/models`.
  - **Direct Anthropic**: set `ANTHROPIC_API_KEY` and use `anthropic/<model>`.
  - OpenCode also ships free Zen models (e.g. `opencode/deepseek-v4-flash-free`) usable without any key for smoke-testing the integration.
  - After adding/rotating a key, restart what holds the environment: OpenCode 2 `opencode service restart`; OpenCode 1 or a manual `opencode serve`: restart it.
- `runner.cwd` (in the config / spec) is the directory OpenCode opens the session in; the committed config points at a Windows path, so override it locally.

### Testing multiple project locations + running from the dashboard

- `agent-eval run` accepts `--project-dir <path>` (alias `--cwd`) to point at any project root containing `.opencode/`, and `--evals-dir <path>` to point at its eval specs. Both are resolved to absolute paths and validated. Storage honors the `AGENT_EVAL_DB` env var so dashboard-driven runs write to the DB the dashboard reads.
- Dashboard "Run" page: pick/add a project location (persisted server-side in `agent-eval.projects.json`, gitignored) and run its evals. Backed by `POST /api/run` (spawns the CLI as a child process, async job + polling via `GET /api/run?jobId=`) and `GET/POST/DELETE /api/projects`. The "Map" page uses the same picker. API routes derive the repo root / CLI path / projects file from `AGENT_EVAL_DB` (or `AGENT_EVAL_ROOT`).
- Running evals from the dashboard needs what the CLI needs (OpenCode installed and logged in; no `opencode serve`). OpenCode picks the agent from `<project-dir>/.opencode/agents/<agent>.md` (injected into the prompt).
- `examples/greeter-project` and `examples/calculator-project` are ready-made OpenCode fixtures for exercising location switching and dashboard runs.

### Project-scoped data

- Runs are attributed to a project via `runs.project` (display name) and `runs.project_path` (absolute, the canonical scoping key). The CLI tags runs from `--project-dir` automatically; `--project-name` overrides the display name. A run without `--project-dir` is "Unassigned". `initDatabase` migrates older DBs by adding the columns (`PRAGMA table_info` + `ALTER TABLE`).
- The dashboard's global **Project** switcher (nav) sets a single shared "current project" (`src/dashboard/lib/current-project.ts`, localStorage) that scopes stats and drives Run/Map. API routes filter via `project` param → `src/dashboard/lib/project-filter.ts` (`'unassigned'` → `project_path IS NULL`). Changing the switcher reloads so every page re-reads the scope.
- Runs are also tagged with the git branch/commit of the project (`getGitInfo(projectDir)` in `src/cli/run.ts`), so results map to the branch's changes. A **Branch** switcher in the nav scopes stats by `git_branch` (`branchFilter`/`buildRunScope` in `project-filter.ts`, `branch` param on `/api/runs|agents|trends`). `/api/branches?project=<path>` returns the branches that have runs plus the project's live current branch (via `git -C <dir> rev-parse --abbrev-ref HEAD`). The Runs table has a Branch column. `listRuns` supports a `branch` filter (`'none'` → `git_branch IS NULL`).

### Human review / manual override

- `test_cases` stores the `prompt` (input preview) plus `manual_status` (`pass`/`fail`/null), `manual_note`, `reviewed_at` (migrated on open). The run detail page shows the input and per-test-case **Mark pass / Mark fail / Clear override** controls.
- Overrides are saved via the writable `POST /api/review` (`{ testCaseId, status, note }`), which calls `reviewTestCase` → `recomputeRunStatus`: `runs.status` is rewritten from the EFFECTIVE statuses (`manual_status ?? status`), so Overview/Runs/Trends/pass-rate reflect overrides while the automated per-test status is preserved. `computeRunStatus` mirrors the runner (error > all-pass > fail).

### Isolation & parallel runs

- Each test-case execution can run in an isolated workspace so an agent that writes/edits code cannot leak into the project, the agent-eval repo, or another run (incl. `repeats`). `src/runner/isolation.ts` `prepareWorkspace(dir, mode, ref?)`: `none` (in place), `worktree` (detached `git worktree` at HEAD, or at `ref` when given; requires git), `copy` (fs copy excluding `.git`/`node_modules`). Flags `--isolation`, config `runner.isolation`. `--ref <branch|tag|sha>` (#35) evaluates a ref in a throwaway worktree without touching the project's checkout; it requires `--isolation worktree` (the CLI errors otherwise, it never silently falls back to the working tree) and an unresolvable ref fails the run instead of using HEAD. The ref is validated with `git rev-parse --verify <ref>^{commit}` before anything is created. Dashboard Run page: "Ref / branch (optional)" → `POST /api/run` `{ ref }` → `--ref <ref> --isolation worktree`.
- `--parallel <n>` / spec `runner.parallel` / config `runner.parallel`: `src/cli/parallel.ts` `mapWithConcurrency` runs test-case executions concurrently, each with its own workspace. `--parallel > 1` requires isolation != none (guarded). The dashboard does not pass `--parallel`; specs that need concurrency must set `runner.parallel` (and `runner.isolation`). Isolation `none` lets `repeats` share a dirty tree. `expandExecutions` in `src/eval/run-plan.ts` schedules one isolated execution per repeat (`repeatCountFor`: CLI > test-case `repeats` > spec `repeats` > 1).
- The opencode agent now runs IN the workspace via `opencode run --dir` (`src/runner/opencode-cli-runner.ts` `OpenCodeCliRunner`, attaching to `runner.server` when set) — this fixes the old bug where the shared server always ran in its own cwd. `parseRunEvents` parses the `--format json` JSONL stream (text/tokens/cost + tool trace via `parseOpenCodeTrace`). On Windows the runner invokes `opencode.cmd` (Node `spawn('opencode')` cannot see the npm shim). Override with `AGENT_EVAL_OPENCODE_BIN` (also used to inject a stub `opencode` for tests). `--agent` is only passed for primary/standalone agents; `mode: subagent` inlines the agent definition so OpenCode does not reject hidden subagents. Set `parent: <primary>` on a subagent spec to run the orchestrator instead (`--agent <parent>`) and require a `task` delegation to `@<agent>` — that matches real wiring. Invocation tracking also treats `task` tool payloads (`subagent_type` / `@name`) as subagent calls. Specs whose agent/skill is missing from `--project-dir/.opencode` are skipped. The legacy fixed-cwd server runner stays available with `runner.exec: 'server'`.

### Copilot runner

- `runner.type: copilot` evaluates GitHub Copilot agents via the Copilot CLI (`@github/copilot`): `src/runner/copilot-runner.ts` `CopilotRunner` shells `copilot -p <prompt> --output-format json --allow-all-tools -C <cwd> [--model] [--agent] --no-color`. It honors `runConfig.cwd` (via `-C`), so it composes with `--isolation`/`--parallel` like the OpenCode CLI runner. `parseCopilotEvents` parses the JSONL stream (assistant text → output, tool events → trace, usage → tokens/cost). Inject a stub via `AGENT_EVAL_COPILOT_BIN` for tests.
- Auth: needs `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN` with Copilot access (install the CLI with `npm i -g @github/copilot`). The `llm-judge`/`guideline-check` assertions still use the OpenCode server, so point `runner.server` at a running `opencode serve` if a Copilot eval needs them.

### LLM-backed assertions

- `llm-judge`, `guideline-check`, and `agents-md-check` call a real model through the `judge` role (`src/cli/run.ts` `createJudge`): by default a `ClientJudge` from the llm-providers library (the OpenCode harness runs `opencode run`, no server needed; or another provider you configure), and the `OpenCodeJudge` over `opencode serve` only when `runner.server` is set (and always for the Claude runner). They are NOT stubs: without a usable judge (e.g. `runner.type: cli`) they fail with a clear message rather than auto-passing.
- Per-assertion `model` is honored; otherwise the default model of the judge provider (for OpenCode: OpenCode's own default) is used. The judge expects a JSON verdict (`{pass,score,reason}` for llm-judge; `GuidelineCheckResult` for the others); `extractJson` tolerates prose/```json fences.

### CLI runner (no external model)

- To exercise the eval pipeline end-to-end without any model, set `runner.type: cli` in `agent-eval.config.yaml` and put an executable named `opencode` on `PATH` that echoes deterministic output; assertions (`contains`, `regex`, etc.) then run against that output and can pass.
- SQLite DB files (`agent-eval.db`) are gitignored; the repo also tracks empty `agent-eval.db-shm` / `agent-eval.db-wal` sidecar files.
- The committed `agent-eval.config.yaml` has a Windows `runner.cwd` path; override it (or pass `--project-dir`) when running locally. Prefer `--evals-dir` in this repo (`./evals`) together with `--project-dir` pointing at the Weles checkout that contains `.opencode/`.

### GitHub Copilot runner

- `runner.type: copilot` or CLI `--runner copilot` (also `all` to run OpenCode + Copilot). Specs may set `runners: [opencode]`, `[copilot]`, or both; omit = every selected backend.
- Invokes Copilot CLI non-interactively: `copilot -p … -C <workspace> --allow-all-tools --output-format json` (`CopilotCliRunner`). Override binary with `AGENT_EVAL_COPILOT_BIN`.
- **Auth:** Copilot Pro subscription + `copilot login`, or fine-grained PAT with **Copilot Requests** via `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN`. There is no separate completions API key. https://github.com/settings/copilot/features is for enabling product features, not storing keys. PAT create: https://github.com/settings/personal-access-tokens/new
- OpenCode agent defs are inlined into the prompt (Copilot does not read `.opencode/agents` natively). Token/cost parsing is best-effort. LLM judges stay OpenCode-only.
- Runs store `runner` (`opencode`/`copilot`/`cli`) in SQLite and show it in the CLI report + dashboard.

<comet-ambient-resume>
<!-- Managed by Comet. Edits inside this block may be replaced by comet init/update. -->
<!-- Contract: comet.resume_probe.v2 -->

## Comet Ambient Resume

In this repository, before starting work that may need code changes or investigation, pass the current user request to the read-only probe when a Comet workflow may already be active: `comet resume-probe . --stdin --json`.

- If the user explicitly invokes any Comet Skill through the host (for example, `@comet`, `/comet`, `@comet-native`, or `/comet-hotfix`), that explicit invocation takes precedence over this resume protocol; do not run the resume probe, and enter the invoked Skill directly.
- Trust only the returned `workflow`, `skill`, and `entrySource`; project configuration or the no-config compatibility fallback alone selects them. Do not scan or switch to the other workflow.
- If the probe returns `auto_resume`, briefly state the selected active change and enter the permanent entry in `nextCommand`. Do not treat a state command as the resume entry or advance it blindly.
- If the probe returns `ask_user`, ask one short question and wait.
- If the current request did not explicitly invoke a Comet Skill and the probe returns `out_of_scope` or `none`, do not enter the Comet workflow.
- If configuration or state is invalid and `nextCommand` is absent, stop and report the reason; do not guess another workflow.
- Never attach unrelated work merely because an active change exists. The Native entry inspects uncommitted work; the probe does not attribute it automatically.
</comet-ambient-resume>
