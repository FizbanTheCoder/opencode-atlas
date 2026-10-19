# AGENT.md — how agents should use agent-eval

You are an agent operating **agent-eval**: a CLI + SQLite + dashboard that runs YAML eval specs against OpenCode (or Copilot) agents and records pass/fail, traces, and session logs.

This file is the operational playbook. Do not guess flags or spec fields.

| Goal | Read |
|------|------|
| Run / view results | this file |
| CLI / dashboard reference | [README.md](README.md) |
| Write or edit `*.eval.yaml` | [README2.md](README2.md) / [README2.pl.md](README2.pl.md) (every field and assertion has a YAML snippet) |
| Change agent-eval itself (this repo) | [AGENTS.md](AGENTS.md) |

Invoke the CLI as `node bin/agent-eval.js …` from the **agent-eval repo root** after `npm run build`. `bin/agent-eval.js` loads `dist/`; a fresh tree has no `dist/`.

---

## 1. Non-negotiable rules

1. **Always pass `--project-dir`** (absolute path to the project that contains `.opencode/`). Never rely on committed `runner.cwd` — it may be a Windows path that does not exist here.
2. **Always pass `--evals-dir`** when specs are not `./evals` relative to cwd.
3. **Same SQLite file as the dashboard.** Dashboard sets `AGENT_EVAL_DB` to `<cwd>/agent-eval.db`. If you run evals into `/tmp/...` or another cwd, the UI will not show the run.
4. **OpenCode must be installed** (1.x or 2.x: `opencode --version`) and logged in for real model runs. The default runner starts `opencode run` itself, so **no `opencode serve` is needed**; `opencode serve` plus `runner.server` is only an option to reuse one server across runs. Without OpenCode, or with an expired key, `run` still finishes but cases are stored as `error` with the reason (for example `provider.auth: This API key has expired`).
5. **Specs whose `agent` / `skill` / `command` is missing** from `--project-dir/.opencode` are **skipped**. Stub `evals/example.eval.yaml` (`agent: example-agent`) never hits a real model.
6. **`level` is only `e2e` or `unit`.** `integration` fails Zod and aborts `loadEvalSpecs` for the whole directory.
7. Do not put secrets in specs, logs, or this file. OpenCode keys live in the environment (`OPENCODE_API_KEY` / `ZEN_API_KEY`) or in OpenCode's own login (`opencode auth`); OpenCode 2 keeps a background service, so after rotating a key run `opencode service restart` (OpenCode 1 with `opencode serve`: restart it).

---

## 2. First-time / environment checklist

```bash
pnpm install --frozen-lockfile                 # from the repository root (pnpm 11, Node >= 22.13)
pnpm build
# OpenCode CLI once: curl -fsSL https://opencode.ai/install | bash
opencode --version                              # 1.x or 2.x; that is all the runner needs
opencode auth login                             # once, or set OPENCODE_API_KEY
# optional: `opencode serve --port 4096` + `runner.server: http://localhost:4096` reuses one server across runs
```

Config: `agent-eval.config.yaml` (`runner.type: opencode`, `runner.server: http://localhost:4096`). Override model with spec `runner.model` or OpenCode’s own default (`~/.config/opencode/opencode.json`). The CLI **does** forward `--model` via `OpenCodeCliRunner`.

Smoke that the harness works (no Weles checkout required):

```bash
node bin/agent-eval.js run \
  --project-dir examples/greeter-project \
  --evals-dir examples/greeter-project/evals \
  --spec greeter \
  --isolation none
```

Expect `status: pass` and a greeting that matches `(?i)hello|hi` and `(?i)greeter`.

---

## 3. How to run evals (copy-paste)

Single spec / single case:

```bash
node bin/agent-eval.js run \
  --project-dir <ABS_PROJECT_WITH_.opencode> \
  --evals-dir <ABS_OR_REL_EVALS> \
  --spec <name> \
  --case <yaml_case_id> \
  --isolation none
```

`--spec` is file basename (`greeter` or `greeter.eval.yaml`) or agent/skill name. `--case` is the YAML `id`.

JSON for machines:

```bash
node bin/agent-eval.js run ... --json
```

Isolation (agents that write files):

| Mode | When |
|------|------|
| `none` | Read-only / smoke; dirty tree shared across repeats |
| `worktree` | Git project; prefer this |
| `copy` | Non-git trees; `--parallel > 1` requires `worktree` or `copy` |

```bash
node bin/agent-eval.js run --project-dir <path> --isolation worktree --parallel 3
```

CI-style:

```bash
node bin/agent-eval.js run --ci --junit results.xml --threshold 90 --project-dir <path> --evals-dir ./evals
```

Backends: `--runner opencode` (default) | `copilot` | `all` | `cli`. LLM assertions (`llm-judge`, `guideline-check`, `agents-md-check`) need OpenCode as judge even for Copilot runs.

---

## 4. How to write a spec (minimum)

Full field list: [README2.md](README2.md). Minimum standalone smoke:

```yaml
agent: greeter
level: e2e
mode: standalone
runner:
  timeout: 60
test_cases:
  - id: tc001_greeting
    prompt: "Please introduce yourself."
    assert:
      - type: regex
        pattern: "(?i)hello|hi"
    tags: [smoke]
```

**Subagent (real wiring)** — OpenCode rejects `--agent` on hidden subagents. Set `parent:` so the harness runs the orchestrator and requires `task` → `@<agent>`:

```yaml
agent: calc-helper
parent: orchestrator
mode: subagent
level: e2e
test_cases:
  - id: tc_delegate_add
    prompt: "Compute 17 + 25 by delegating to @calc-helper. Report only the result."
    assert:
      - type: trajectory
        expect_tools: [task]
      - type: invocation
        expect_subagents: [calc-helper]
      - type: contains
        value: "42"
```

Run that pattern:

```bash
node bin/agent-eval.js run \
  --project-dir examples/orchestrator-project \
  --evals-dir ./evals \
  --spec example-subagent \
  --isolation none
```

**Files on disk** (not just model text) — `file_exists` / `file_contains`, paths relative to the run cwd (isolated workspace when isolation ≠ none). Example: `examples/writer-project/evals/writer.eval.yaml`.

Put new specs in the target project’s `evals/` or this repo’s `evals/` and always pair them with the matching `--project-dir`.

---

## 5. Dashboard (seeing the run)

```bash
# same cwd (or AGENT_EVAL_DB) as the run
node bin/agent-eval.js dashboard --port 3003
```

- **Project** switcher: pick the absolute `--project-dir` you used, or the run is hidden. No `--project-dir` → **Unassigned**.
- Open a run → assertions, prompt, output, **Session logs** (command, stdout/stderr, JSONL events). Logs key off the test-case **UUID** (`test_cases.id`), not the YAML `id` (`case_id`).
- Human override: Mark pass / fail / clear; effective status drives Overview stats.

If the UI is empty after a green CLI: wrong DB, wrong project filter, or session log recorded against YAML id (current CLI uses UUID — rebuild `dist/` if you are on an old build).

---

## 6. Interpreting outcomes

| Status | Meaning |
|--------|---------|
| `pass` | All assertions (and budgets) passed; or enough repeats hit `pass_threshold` |
| `fail` | An assertion or budget failed |
| `error` | Runner threw (often OpenCode down, timeout, missing binary) |
| `unstable` | Repeats mixed below threshold |
| skipped spec | Agent/skill not in `--project-dir/.opencode` |

Session log `exit_code != 0` or empty stdout with `error` status: inspect stderr on the run detail page before rewriting the spec.

---

## 7. Do / don’t

**Do**

- Build before `run` / `dashboard`.
- Check `opencode --version` and the login first (`opencode serve` is optional, only for `runner.server`).
- Use fixtures under `examples/` to prove the harness before pointing at a large product repo.
- Keep evals hermetic: isolation for writers; do not eval against this agent-eval checkout unless that is the project under test.

**Don’t**

- Run without `--project-dir` and then look for the run under a named project.
- Use `level: integration`.
- Expect dashboard to show another machine’s or `/tmp` database.
- Pass `--agent` yourself for `mode: subagent` — the harness inlines or uses `parent`.
- Treat `cli` runner results as model quality (stub path).

---

## 8. Command index

```text
node bin/agent-eval.js run       [--project-dir|--cwd] [--evals-dir] [--spec] [--case]
                                 [--isolation none|worktree|copy] [--parallel n]
                                 [--runner opencode|copilot|all|cli] [--json] [--ci]
node bin/agent-eval.js dashboard [--port]
node bin/agent-eval.js history   [--agent] [--limit]
node bin/agent-eval.js compare   <runId1> <runId2>
node bin/agent-eval.js map       [--dir]
node bin/agent-eval.js init      [--from-opencode]
node bin/agent-eval.js generate  [--agent]
```

Env: `AGENT_EVAL_DB`, `AGENT_EVAL_OPENCODE_BIN`, `AGENT_EVAL_COPILOT_BIN`, `OPENCODE_API_KEY` / `ZEN_API_KEY`.
