# Outcome

Eval runs are hermetic and can run in parallel: each test-case run executes the agent in its own isolated workspace, so code an agent creates or edits never leaks into the project under test, the `agent-eval` repo, or a subsequent run (including `repeats`/Pass^k). `agent-eval run --parallel <n>` runs test cases concurrently, each isolated.

# Scope

- New `src/runner/isolation.ts`: `prepareWorkspace(projectDir, mode)` → `{ dir, cleanup }` for `none | worktree | copy`.
- New `src/runner/opencode-cli-runner.ts`: `OpenCodeCliRunner` runs the agent IN a given directory via `opencode run --dir <cwd> [--attach <server>] --format json --auto [--agent] [--model]`, parsing the JSONL event stream (text → output, `step_finish` → tokens/cost, tool/subtask parts → trace via existing `parseOpenCodeTrace`). This fixes the location bug where the shared server always ran in its own cwd.
- New `src/cli/parallel.ts`: bounded-concurrency `mapWithConcurrency(items, limit, fn)` worker pool.
- `src/cli/run.ts`: per test-case run, prepare an isolated workspace, run the agent there, then clean up; add `--isolation` and `--parallel`; run test-case executions through the pool.
- `src/config.ts` / `src/types.ts`: `runner.isolation` and `runner.parallel`.
- `examples/writer-project`: a fixture agent that writes a file (to exercise/demonstrate isolation).

Rationale / feasibility (validated live): `opencode run --attach http://localhost:4096 --dir /tmp/ws --format json --auto "…"` runs the agent in `/tmp/ws`, writes files there (via `apply_patch`), leaves the source repo clean, and emits events like `{type:'tool_use', part:{type:'tool', tool, state:{…}}}`, `{type:'text', part:{text}}`, `{type:'step_finish', part:{tokens, cost}}`.

# Non-goals

- No Docker/container isolation (filesystem isolation via git worktree / temp copy only).
- No change to assertion types; `trajectory`/`invocation` already consume the trace.
- The legacy server-cwd `OpenCodeRunner` stays available behind `runner.exec: 'server'` for backward compatibility but is no longer the default.

# Acceptance examples

- A1: `prepareWorkspace(gitProject, 'worktree')` returns a temp dir checked out at HEAD; a file written in it does NOT appear in the project; after `cleanup()` the worktree + temp dir are removed and the project working tree is unchanged.
- A2: `prepareWorkspace(project, 'copy')` returns a temp dir containing the project's files excluding `.git` and `node_modules`; `cleanup()` removes it; project unchanged.
- A3: `prepareWorkspace(project, 'none')` returns `{ dir: project, cleanup: noop }`.
- A4: `OpenCodeCliRunner.invoke` shells `opencode run --dir <cwd> --format json --auto` (agent/model/attach when configured), and returns `{ output, tokens:{input,output}, cost, duration, trace }`, with the trace containing the tool/subagent entries parsed from the events. (Deterministic: a stub `opencode` emitting canned JSONL.)
- A5: `agent-eval run --isolation worktree` runs each test case in an isolated workspace; a file the agent writes is present in the isolated dir during the run but absent from the project dir and the `agent-eval` repo afterwards.
- A6: `agent-eval run --parallel 3` runs test-case executions concurrently (bounded to 3, verified by a scheduler unit test), each in its own isolated workspace with no cross-contamination; `--parallel > 1` with `--isolation none` errors with clear guidance.
- A7: `--isolation none|worktree|copy` and `--parallel <n>` flags exist and override `runner.isolation` / `runner.parallel`; documented in README and AGENTS.md.
- A8: `npm run build`, `npm run lint`, `npm test`, and `src/dashboard` `tsc --noEmit` pass; sequential non-isolated runs behave as before.

# Constraints and invariants

- `worktree` requires a git project; error clearly (suggest `copy`) when not a git repo. `copy` excludes `.git`/`node_modules`. Cleanup always runs (even on run error) and never throws fatally.
- Parallel implies isolation: `--parallel > 1` requires `isolation != none`.
- `OpenCodeCliRunner` honors `runConfig.cwd` (the isolated workspace) via `--dir`, honors `runConfig.model` via `--model`, and passes `--agent` for standalone/subagent modes so OpenCode loads the project's `.opencode` agent natively. Uses `--attach <server>` when `runner.server` is set (reuse the running server; fast + concurrency-friendly), else a local per-run server.
- Backwards compatible: default `isolation: none`, `parallel: 1` → current behavior (aside from the opencode runner now honoring cwd/model).

# Decisions

- Isolation via git worktree (preferred for git projects; shares object store, fast) or a filtered temp copy; `none` = run in place.
- Execute agents through `opencode run --dir` (honors directory) instead of the fixed-cwd server; reuse the existing server with `--attach` for speed and parallelism.
- Parallel = bounded worker pool over the flattened list of (spec, test-case, repeat) executions; each execution gets a fresh isolated workspace.
- Make the runner's executable/args injectable so tests can drive a deterministic stub `opencode`.

# Open questions

None — design derived from a live feasibility probe of `opencode run --dir/--attach/--format json` and the existing runner/assertion code.

# Verification expectations

- Unit tests: `isolation.ts` (A1–A3, incl. side-effect discarded + project unchanged), `parallel.ts` (bounded concurrency + all-complete + order), `OpenCodeCliRunner` event parsing via a stub (A4).
- Integration: `run --isolation` and `run --parallel` with a stub writing-agent proving no leakage/cross-contamination (A5–A6), plus one real `opencode` run in the demo.
- A read-only Verifier confirms A1–A8 and runs build/lint/test + dashboard typecheck.
- Manual GUI/video demo: a writing agent run in isolation; project + repo stay clean; parallel runs independent.
