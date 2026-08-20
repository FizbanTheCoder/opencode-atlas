# agent-eval

Evaluation framework for OpenCode agents and skills. See `README.md` for the user-facing CLI reference and eval-spec format.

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
- Launch the dashboard from the repo root with `node bin/agent-eval.js dashboard --port <port>` (runs `next dev` in `src/dashboard`). It sets `AGENT_EVAL_DB` to `<cwd>/agent-eval.db`, so run it from the directory containing the SQLite DB you want to view. The first `dashboard` invocation runs `npm install` inside `src/dashboard` if `node_modules` is missing.
- The `run` command invokes an external agent runner. With `runner.type: opencode` (the default) it needs an OpenCode server (default `http://localhost:4096`) or the `opencode` CLI, plus a model API key (e.g. Anthropic). Without those, `agent-eval run` still executes the full pipeline but records runs with status `error`.
- To exercise the eval pipeline end-to-end without a paid model, set `runner.type: cli` in `agent-eval.config.yaml` and put an executable named `opencode` on `PATH` that echoes deterministic output; assertions (`contains`, `regex`, etc.) then run against that output and can pass.
- SQLite DB files (`agent-eval.db`) are gitignored; the repo also tracks empty `agent-eval.db-shm` / `agent-eval.db-wal` sidecar files.
- The committed `agent-eval.config.yaml` has a Windows `runner.cwd` path; override it (or the config) when running locally.
