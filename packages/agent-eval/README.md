# agent-eval

Evaluation framework for OpenCode agents and skills.

**Agents using this tool:** start with [AGENT.md](AGENT.md) (how to run evals, OpenCode, dashboard, pitfalls). **Writing tests:** field-by-field YAML cookbook is in [README2.md](README2.md) ([Polski](README2.pl.md)). This README is the CLI / dashboard reference.

## Quick Start

```bash
npm install
npm run build
npm link                       # optional: puts the `agent-eval` command on your PATH
agent-eval init                # scaffold evals/ directory and config
agent-eval run                 # execute all eval specs
agent-eval dashboard           # launch results dashboard
```

> **Invoking the CLI.** `npm run build` compiles the CLI to `dist/`, but the bare `agent-eval` command is only on your `PATH` after a global install. Either run `npm link` once (creates the `agent-eval` / `agent-eval.cmd` shim), prefix the examples with `npx` (`npx agent-eval run`), or call it directly with `node bin/agent-eval.js …`. All three work on Windows, macOS, and Linux.

## Requirements

- **Node.js ≥ 22.13** (22 LTS or 24) and **git** available on your `PATH`. Setup guide: [docs/SETUP.md](../../docs/SETUP.md) ([po polsku](../../docs/SETUP.pl.md)).
- `npm install` compiles the native `better-sqlite3` module. Prebuilt binaries cover common platforms/Node versions; if none matches your setup you also need C/C++ build tools (on Windows: Visual Studio "Desktop development with C++" or `npm i -g windows-build-tools`, plus Python).
- To run agents against a real model you also need the **OpenCode** and/or **GitHub Copilot** CLI — see [Runner backends](#runner-backends-opencode-vs-copilot).

### Windows

agent-eval is cross-platform (portable filesystem copies, `git`/`git worktree` via `execFile`, and dashboard spawning through `cmd /c`). A few Windows-specific notes:

- Invoke the CLI with `node bin\agent-eval.js …`, `npx agent-eval …`, or after `npm link`. Forward slashes in `--project-dir` paths are fine (e.g. `C:/Users/you/project`).
- `agent-eval dashboard` auto-installs the dashboard's dependencies and launches `next` through `cmd /c`, so it works from PowerShell or `cmd`.
- `opencode` / `copilot` are resolved via their `.cmd` shims; override the binary with `AGENT_EVAL_OPENCODE_BIN` / `AGENT_EVAL_COPILOT_BIN` if they are not on `PATH`.

## Commands

| Command | Description | Key Flags |
|---------|-------------|-----------|
| `run` | Run eval specs against agents | `--agent`, `--tag`, `--level`, `--spec <name>`, `--case <id>`, `--runner` / `--backend` (`opencode`, `copilot`, `all`, `cli`), `--runner-model <id>`, `--judge-provider <id>`, `--judge-model <id>`, `--project-dir <path>` / `--cwd <path>`, `--project-name <name>`, `--evals-dir <path>`, `--isolation <mode>`, `--parallel <n>`, `--ci`, `--junit <path>`, `--threshold <pct>`, `--repeats <n>`, `--budget-tokens <n>`, `--json` |
| `providers` | LLM providers, credentials and model per role (`runner`, `judge`, `generate`) — see [Credentials & models](#credentials--models) | `list`, `doctor`, `models`, `set`, `test`, `usage` |
| `history` | List previous eval runs | `--agent`, `--limit <n>` |
| `compare` | Compare two runs side-by-side | `<runId1> <runId2>` |
| `init` | Initialize project structure | `--from-opencode` |
| `generate` | Generate eval specs from agent definitions with the LLM bound to the `generate` role (no `opencode serve`) | `--agent`, `--all`, `--append`, `--provider`, `--model` |
| `map` | Discover and map project agents and skills | `--dir <path>` |
| `dashboard` | Launch the eval results dashboard (dev server by default; `--prod` for a long-running one) | `--port <port>`, `--prod` |

### Running a single spec or test case

Narrow a run to exactly one spec file or one test case — handy while iterating:

```bash
# one spec (by file name, with or without .eval.yaml, or by agent/skill name)
agent-eval run --project-dir <path> --spec calculator
# one test case by id (across the loaded specs)
agent-eval run --project-dir <path> --case tc002_multiply
# combine to pin a single case in a single spec
agent-eval run --project-dir <path> --spec calculator --case tc001_add
```

`--spec` and `--case` compose with `--agent` / `--tag` / `--level`. `--tag` keeps only matching test cases (other cases in the same spec are skipped). In the dashboard, the **Editor** page has a **Run this spec** button that runs the spec you have open.

## Eval Spec Format

Eval specs are YAML files in the `evals/` directory (e.g. `evals/my-agent.eval.yaml`). For a field-by-field cookbook with a YAML snippet per field and per assertion type, see [README2.md](README2.md).

```yaml
agent: my-agent
description: "Verify the agent handles greetings"
level: e2e                    # e2e | unit
mode: standalone              # standalone | subagent | skill
repeats: 3                    # run each case N times
pass_threshold: 0.8           # 80% of repeats must pass

runner:
  model: anthropic/claude-sonnet-4-20250514
  timeout: 60

# Optional: restrict which backends may run this spec.
# Omit to allow every selected backend (opencode and/or copilot).
# runners: [opencode]
# runners: [copilot]
# runners: [opencode, copilot]

test_cases:
  - id: tc001_hello
    description: "Agent responds to a greeting"
    prompt: "Say hello and introduce yourself."
    assert:
      - type: contains
        value: "hello"
    tags: [smoke]

  - id: tc002_skill_load
    description: "Agent loads the required skill"
    prompt: "Use the typescript skill to check types."
    assert:
      - type: invocation
        expect_skills: [typescript]
    tags: [skill-check]

metrics:
  token_budget: 10000
  time_budget: 30
```

### Mode

- **`standalone`** — the agent runs as a top-level process (default).
- **`subagent`** — the agent runs as a delegated subagent.
- **`skill`** — evaluates a skill directly; `agent` field is optional.
- **`command`** — evaluates an OpenCode slash-command (`.opencode/commands/<name>.md`); `agent` may be omitted or taken from the command frontmatter.

## Isolation & Parallelism

Agents that create or edit code can otherwise leak side effects into the project under test — or into a subsequent run (including `repeats`/Pass^k) — producing misleading, non-reproducible results. Each test-case execution can run in its own isolated workspace:

- `--isolation none` (default) — run in the project directory in place.
- `--isolation worktree` — a detached `git worktree` at HEAD (fast; requires a git project).
- `--isolation copy` — a filesystem copy excluding `.git`/`node_modules` (works for any project, incl. sub-directories).

`--ref <branch|tag|sha>` runs the evals against that git ref **without checking it out**: the run happens in a throwaway `git worktree` at the ref's commit, and the project's own checkout, branch and dirty working tree are left exactly as they were. Use it to compare a candidate branch against your current one. It requires `--isolation worktree`; with `none` or `copy` the CLI refuses the run instead of silently evaluating your current working tree. An unknown ref fails the run up front (it never falls back to HEAD). The dashboard's Run page exposes the same field as "Ref / branch (optional)".

`--parallel <n>` runs up to N test-case executions concurrently; each gets its own isolated workspace, so parallel runs never contaminate each other. Because concurrent runs sharing one directory are unsafe, `--parallel > 1` requires `--isolation worktree|copy` (CLI or spec `runner.isolation`). Isolation `none` lets repeats share a dirty tree — created files remain in the real project.

Each `repeats` execution is a separate `prepareWorkspace()` call. Specs can set `runner.isolation` and `runner.parallel` (the dashboard does not pass `--parallel`; the runner takes the max spec `parallel`). CLI flags still win.

Under the hood the OpenCode agent runs IN the (isolated) workspace via `opencode run --dir` (attaching to a running `opencode serve` when `runner.server` is set). **OpenCode 2** is supported: it has no `--dir` / `--attach`, so the process is started in the workspace (with `$PWD` set to it — v2 reads its directory from there) and `--server` is used instead; the version is detected with `opencode --version` (override: `AGENT_EVAL_OPENCODE_MAJOR=1|2`). Session import uses `opencode session export <id>` on v2 and reads both export formats. Judges that use `opencode serve` over HTTP (`runner.server` + `llm-judge`) talk to the v1 API and are not verified against v2 — use the library judge (`opencode run`) instead. Config equivalents: `runner.isolation`, `runner.parallel`. The legacy fixed-cwd server runner remains available with `runner.exec: server`.

On Windows, `opencode run` is invoked as `opencode.cmd` (Node cannot spawn the extensionless npm shim). Override with `AGENT_EVAL_OPENCODE_BIN`. Specs whose agent or skill is missing from `--project-dir/.opencode` are skipped, so stubs like `example-agent` never run against a real project.

## Runner backends (OpenCode, Copilot, Claude Code)

Choose the agent harness with `--runner` / `--backend` (or `runner.type` in `agent-eval.config.yaml`):

| Selection | Behavior |
|-----------|----------|
| `opencode` (default) | Existing OpenCode CLI/server path |
| `copilot` | GitHub Copilot CLI (`copilot -p … --allow-all-tools`) |
| `claude` | Claude Code (`claude -p … --output-format stream-json --verbose`) |
| `all` | Run matching specs once per backend; `claude` is included only when the binary is on PATH; each stored run records `runner` |
| `cli` | Deterministic stub path (no live model) |

```bash
agent-eval run --runner opencode --project-dir <path> --evals-dir ./evals
agent-eval run --runner copilot  --project-dir <path> --evals-dir ./evals
agent-eval run --runner claude   --project-dir <path> --evals-dir ./evals
agent-eval run --runner all      --project-dir <path> --evals-dir ./evals
```

Mark a spec for specific backends with top-level `runners:` (omit = every backend):

```yaml
agent: my-agent
runners: [copilot]          # Copilot-only
# runners: [opencode]       # OpenCode-only
# runners: [claude]         # Claude Code only
# runners: [opencode, copilot, claude]
```

### Claude Code runner

`--runner claude` spawns `claude -p <prompt> --output-format stream-json --verbose --no-session-persistence
--permission-mode <mode> [--allowedTools …] [--model …] [--agents <json>] [--agent <name>]` **in the run cwd**
(Claude Code has no cwd flag; isolation `worktree`/`copy` works as with the other runners). Verified against
Claude Code 2.1.286 (`claude --help`, 2026-10-01).

- **Agents.** Claude Code does not read `.opencode/`. The runner converts every `.opencode/agents/**.md`
  (frontmatter `description`, body = prompt, `model` only when it is a Claude model) into the `--agents` JSON and
  selects the primary with `--agent <name>`; orchestrators then delegate natively through the `Task`/`Agent` tool,
  so `mode: subagent` + `parent:` specs work (unlike Copilot). If the project ships `.claude/agents/<name>.md`,
  Claude loads it itself and only `--agent` is passed. Skill and command modes inline the markdown like the other
  runners.
- **Trace.** `tool_use` blocks become trace entries: `Task`/`Agent` → `subagent` (name = `subagent_type`, prompt,
  `task_notification` summary and duration; `parentAgent` = the caller from the `parent_tool_use_id` chain),
  `Read` → `file_read`, `Write`/`Edit`/`MultiEdit`/`NotebookEdit` → `file_write` (input = path), everything else
  `tool_call` (Bash input = the command). One `model_call` per assistant message with the model id and tokens;
  cost is spread from the final `result.modelUsage`.
- **Tokens & cost.** From the last `result` event: `input = input_tokens + cache_creation_input_tokens` (cache
  *reads* are excluded, matching OpenCode's `tokens.input`), `output = output_tokens`, cost = `total_cost_usd`.
- **Permissions.** Evals are unattended, so the default is `--permission-mode bypassPermissions`. Override per spec
  (`runner.permission_mode: acceptEdits`, `runner.allowed_tools: [Read, "Bash(git *)"]`) or globally with
  `AGENT_EVAL_CLAUDE_PERMISSION_MODE`.
- **Model.** `runner.model` / config `runner.model` is passed to `--model` when it is a Claude alias or id
  (`haiku`, `anthropic/claude-sonnet-5-5` → `claude-sonnet-5-5`); another provider's id (`opencode/gpt-5.5`) is
  dropped so the Claude Code default applies.
- **Auth & binary.** Whatever `claude` is logged in with (OAuth or `ANTHROPIC_API_KEY`); no keys are added. The
  binary is found on PATH (`claude.exe`/`claude.cmd` on Windows), then `~/.local/bin/claude`; override with
  `AGENT_EVAL_CLAUDE_BIN`.
- **LLM-backed assertions** (`llm-judge`, `guideline-check`, `agents-md-check`, `trajectory-judge`) still use the
  OpenCode judge: set `runner.server` and start `opencode serve`.
- Live smoke (spends a few cents): `AGENT_EVAL_LIVE=1 pnpm test -- tests/runner/claude-live.smoke.test.ts`.

```bash
node bin/agent-eval.js run --runner claude --project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --isolation none
node bin/agent-eval.js run --runner claude --project-dir examples/orchestrator-project --evals-dir examples/orchestrator-project/evals --spec orchestrator-delegation --isolation none
```

### Copilot Pro auth (no completions API key)

There is **no** classic OpenAI-style Copilot completions API key. Auth is your GitHub Copilot Pro subscription plus either:

1. `copilot login` (stores credentials under `~/.copilot`), or
2. A fine-grained PAT with Account permission **Copilot Requests**, exported as `COPILOT_GITHUB_TOKEN` (also accepts `GH_TOKEN` / `GITHUB_TOKEN`). Create at https://github.com/settings/personal-access-tokens/new

The product page https://github.com/settings/copilot/features enables Copilot **features in the UI** — it is not an API key store.

Override the binary with `AGENT_EVAL_COPILOT_BIN` (Windows prefers the npm `copilot.cmd` shim).

**Limitations:** Copilot does not load OpenCode `.opencode/agents` natively; agent-eval inlines the agent/skill markdown into the prompt. Token/cost metrics are best-effort from Copilot JSONL (often `0` if the CLI does not emit usage). LLM-backed assertions (`llm-judge`, `guideline-check`, `agents-md-check`) still need an OpenCode judge: set `runner.server` (a running `opencode serve`) and they are wired for both `--runner opencode` and `--runner copilot`. Live CLI smoke is opt-in: `AGENT_EVAL_LIVE_COPILOT=1 npm test -- tests/runner/copilot-live.smoke.test.ts` (skipped unless the binary resolves and auth looks available).

For Weles (git repo → prefer `worktree`; use `copy` only for non-git subdirs):

```bash
node bin/agent-eval.js run --project-dir C:/Users/lzie2/src/1und1/weles-js --evals-dir ./evals --isolation worktree --parallel 3
# 10 isolated create-path threads, concurrency 3 (spec already sets both):
node bin/agent-eval.js run --project-dir C:/Users/lzie2/src/1und1/weles-js --evals-dir ./evals --tag create-cart
# smoke one thread:
node bin/agent-eval.js run --project-dir C:/Users/lzie2/src/1und1/weles-js --evals-dir ./evals --tag create-cart --repeats 1
```

## Statistical Evaluation

When `repeats` is set (at spec or test-case level), each test case is executed N times. Results are aggregated:

- **pass** — pass rate meets or exceeds `pass_threshold` (default: 100%).
- **unstable** — some repeats passed but the rate is below the threshold.
- **fail** — zero repeats passed.

Use `--repeats <n>` on the CLI to override the repeat count, and `--threshold <pct>` to override the pass threshold (0-100).

## Assertion Types

| Type | Description | Key Fields |
|------|-------------|------------|
| `contains` | Output contains a substring | `value` |
| `not_contains` | Output does not contain a substring | `value` |
| `regex` | Output matches a regular expression (inline `(?i)` only) | `pattern` |
| `schema` | Output conforms to a JSON schema | `schema` |
| `llm-judge` | LLM evaluates output against a rubric (judge = role `judge` of the LLM settings: OpenCode harness by default, or Anthropic / OpenRouter / OpenCode Zen) | `rubric`, `model` |
| `trajectory` | Ordered subsequence of tool names in the trace | `expect_tools` |
| `guideline-check` | Checks adherence to project guidelines | `source`, `sections` |
| `agents-md-check` | Validates AGENTS.md compliance | `file`, `sections` |
| `invocation` | Verifies skill/subagent invocations | `expect_skills`, `forbid_skills`, `expect_subagents`, `forbid_subagents` |
| `file_exists` | Path exists and is a file (resolved against project cwd) | `file` |
| `file_contains` | File contains a substring or matches a regex | `file`, `value` and/or `pattern` |
| `custom` | User-defined assertion via external module (default export) | `file` |
| `trajectory-judge` | LLM grades the whole trajectory (tools, writes, delegations) against a rubric and optional reference steps; openevals-style prompts (`accuracy`, `correctness`, `plan-adherence`, `laziness`) | `rubric`, `reference`, `criteria`, `threshold`, `max_chars`, `model` |
| `delegation` | Who delegated to whom, with min/max counts; message prints the actual pairs | `expect_delegations`, `forbid_delegations` |
| `no-forbidden-writes` | No `file_write` matches a forbidden glob; defaults to the agent's atlas `deniedWrites` | `forbid_paths` |
| `atlas-consistency` | Every runtime subagent/skill/script call has a static atlas edge from its caller (`runtime-undeclared-call` per test) | `check`, `allow_mentions` |

Details and YAML for every type: `README2.md` §5.

## Credentials & models

agent-eval has its **own** LLM settings (independent of atlas — only the library [`packages/llm-providers`](../llm-providers/README.md)
is shared). Roles: `runner` (the agent under test), `judge` (`llm-judge`, `guideline-check`, `agents-md-check`), `generate`.
Layers, weakest first: built-in (everything on the OpenCode harness — no key, the tokens `opencode run` already uses) →
`~/.config/agent-eval/agent-eval.llm.yaml` → `<project>/.agent-eval/agent-eval.llm.yaml` or the `llm:` section of
`agent-eval.config.yaml` (legacy `runner.model` still works and is shown with its origin) → `AGENT_EVAL_LLM_PROVIDER`,
`AGENT_EVAL_LLM_JUDGE_MODEL`, `AGENT_EVAL_LLM_<PROVIDER>_API_KEY`, … → `--runner-model`, `--judge-provider`, `--judge-model`.

`agent-eval generate` (S13) uses the `generate` role the same way: `--provider` / `--model` override the binding for one
run, the reply is requested as JSON (schema-enforced where the provider supports it, otherwise extracted from the text),
each file header records `# Model: <provider>/<model>`, and every call is usage-logged under `agent-eval generate`.
The legacy `runner.model` is **not** used for generation — it describes the agent under test, not the model writing its
tests. Items the model returns without a `prompt` are reported and skipped; a credential/model error stops the run
instead of failing once per agent.

```yaml
# agent-eval.config.yaml
llm:
  providers:
    - { id: openrouter, type: openrouter, credential: { kind: env, name: OPENROUTER_API_KEY } }
  roles:
    runner: { provider: opencode, model: opencode/gpt-5.5 }          # == runner.model, passed as `opencode run --model`
    judge:  { provider: openrouter, model: anthropic/claude-haiku-4.5 } # judge through OpenRouter instead of the harness
```

```bash
agent-eval providers list            # providers, credential source/status (masked keys), role bindings and their origin
agent-eval providers doctor          # inline keys, key files in the repo, missing credentials for bound roles
agent-eval providers set --role judge --provider anthropic --model claude-haiku-4-5 --scope user
agent-eval providers test            # one "pong" completion per bound provider
agent-eval providers usage --days 7  # tokens and cost from ~/.config/opencode-atlas/usage.jsonl (shared log with atlas)
```

Judge selection: the default binding (`opencode`, no explicit model) with `runner.server` configured keeps today's path
(`OpenCodeJudge` over `opencode serve`); otherwise the judge is a `ClientJudge` from the library — `opencode run` for
the harness, or the provider's API — and every call is appended to the usage log. The dashboard page
`/settings/providers` edits the same files (sections Atlas / Agent-eval), tests a provider and lists models; the overview
shows an "LLM usage (7 days)" tile from `/api/usage`.

## Dashboard

The results dashboard is a Next.js application for browsing eval runs, comparing results, tracking regressions, authoring specs, and launching runs.

```bash
agent-eval dashboard --port 3000
```

**Long-running dashboard: use `--prod` (S15).** `next dev` keeps compilation and HMR caches and its memory only goes up — a
dashboard left open for a day reached 5.4 GB RSS and starved the machine. `agent-eval dashboard --prod` runs the production
server (`next start`), which stays flat; it builds on demand when there is no usable build, when `next dev` has overwritten
`.next` (otherwise `next start` dies with `routesManifest.dataRoutes is not iterable`) or when the sources are newer than the
build. Measured with the same load (3 SSE map clients, two of them stalled, one file change per second, 4 min, weles-js
`.opencode` copy): dev 650 → 950 MB and still rising, `--prod` 250 → 320 MB and flat from the second minute; an idle dev
server stays at 600 MB. The map's SSE stream keeps only the newest graph for a client that stopped reading and serialises
each rebuild once for all clients; job logs keep their last 400 000 characters.

The dashboard binds `127.0.0.1` (not `0.0.0.0`). The default port is `config.dashboard.port` (3000). The SQLite path is `AGENT_EVAL_DB` if set, otherwise `config.storage`, otherwise `./agent-eval.db`.

From the dashboard you can also **manage project locations**, **author eval specs**, and **run evals directly from the UI**:

- Open the **Run** page, add one or more project locations (each a folder containing `.opencode/`), select one, and click **Run evals**. The run status and log stream live, and new runs link straight into the Runs list.
- The **Editor** page lets you author eval specs in the browser (see [Spec editor](#spec-editor) below).
- The **Map** page draws the project's atlas (agents, skills, commands, scripts, files…) as an interactive graph with lint issues, runtime calls and eval coverage (see [Atlas map](#atlas-map) below).
- Running from the dashboard shells out to `agent-eval run --project-dir <path>`, so it needs what the CLI needs: OpenCode installed and logged in (`opencode --version`). No `opencode serve` is required (only with `runner.server`).

### Spec editor

The **Editor** page creates and edits eval specs directly in the browser, so you can add test cases without leaving the dashboard:

- Pick a project location, then **open an existing spec** or start a **new spec** from a template.
- Edit the YAML, click **Validate** for an instant structural check (YAML parses, an `agent`/`skill`/`command` is set, and every case has an `id`, `prompt`, and non-empty `assert`), then **Save**.
- Saved files land in `<project>/evals/<name>.eval.yaml` (filenames are sanitized) and are immediately runnable from the **Run** page or the CLI.

The editor performs a lightweight validation for fast feedback; the CLI still applies the full schema at run time.

### Atlas map

`/map?project=<path>` renders the `opencode-atlas` graph of a saved project location with **cytoscape** (dagre layout, left → right: orchestrators → subagents → skills/scripts), so an architect sees in one place what agents *declare*, what *really happens* in eval runs and what is *covered by evals*:

- **Nodes**: colour + shape per kind (agent, skill, command, script, plugin, MCP server, files), compound boxes per `group`. Border = eval coverage: green solid = covered (spec of its own), **amber dashed = indirect only** (no spec of its own, expected by another spec), grey dashed = no spec, red double = last run not green. A red/amber halo = lint error/warning on the node. Size and the `×N` label = runtime invocations from agent-eval runs.
- **Edges**: static solid (with `path:line` evidence), `llm` dashed violet, `runtime`-only orange dotted (undeclared call), greyed-out = declared but never invoked in observed runs.
- **Filters** (kind, group, edge source, *only problems* = nodes with issues + neighbours, *only uncovered* with an *include indirect* option, name search) live in the URL (`uncovered=1&indirect=1`), so a view can be linked; `node=<id>` preselects a node.
- **Node panel**: frontmatter (`mode`, `model`, `permission`…), summary, issues, incoming/outgoing relations with evidence links (`vscode://file/<root>/<path>:<line>`), runtime invocations with run links, eval specs with the last run status, **Run evals for this node** (`/api/run` with `--spec`/`--agent`) or **Generate eval stub** (writes `evals/<name>.eval.yaml`, same stub as `agent-eval init --from-opencode`, via `POST /api/map/stub`).
- **Issues panel**: every lint/overlay issue, most severe first, filter by rule; click centres the node. **Coverage panel**: `X% own · N indirect · M uncovered`, per group / kind `total / covered / indirect / uncovered / % / failing / never-invoked`, lists of failing, uncovered and indirect-only elements (each with **Generate eval stub** where a spec is missing).

**Four coverage states** (S10/S22, the same semantics as `atlas coverage` — `coverageState(node)` in `lib/atlas-client.ts`): **stub** = every own spec is a smoke stub (all cases tagged `stub` — `init --from-opencode`, the map's stub button): violet dotted, its own column, never counted as covered, its declared calls stay *info*, not dead; **covered** = a real spec targets the node; **indirect** = no spec of its own, only expected by another spec (`expect_subagents` / `expect_skills` / `expect_commands`, `parent`, a command's agent) — tested only through the orchestrator, so it is shown as its own amber state and warning (`eval-coverage-indirect`), never as covered and never as uncovered; **uncovered** = neither. The percentage counts own specs only; `failing` overrides both when the last run is red. Rule: visible beats silent.
- **Live**: `/api/map/events?project=` is an SSE stream fed by `watchProject` of opencode-atlas — editing a prompt in the project redraws the map within ~2 s (one watcher per project, closed 30 s after the last client). The **Overview** page shows an **Atlas coverage** tile for the selected project.

Data sources: `GET /api/map?project=<path>` returns `{ graph, runtime?, overlayApplied }`. The runtime overlay (`atlas-runtime.json`, written by `agent-eval export-atlas`) is looked up in `<project>/atlas-runtime.json`, `<project>/out/atlas-runtime.json`, `<agent-eval root>/out/atlas-runtime.json` or `ATLAS_RUNTIME_FILE`; without it every agent/command/skill counts as uncovered and the Coverage panel says so. `GET /api/map?synthetic=300` serves a deterministic 300-node graph for performance checks.

### Project & branch scoping

Every run is attributed to a project (the `.opencode` location it targets) and to the git branch it ran on. Use the **Project** and **Branch** dropdowns in the top nav to scope all statistics — Overview, Runs, Trends, and Compare — to a single project and/or branch (including "the branch you're on now"), or to "All".

Overview, Runs, and Trends are grouped by **eval suite** (the YAML filename stem, e.g. `twu-caveman`), not by agent. Each row lists the declared target (`agent:` / `skill:` / `command:`), the agents, skills, and commands actually used in the traces, and the models from `model_call` events plus declared `runner.model`. Specs that share one agent (or omit `agent` in skill/command mode) stay as separate suites. Filter Runs and Trends by model. Compare shows the models used by each run.

The **Runs** page pages through every matching run (default 50 per page) and filters by suite, status, runner, agent, skill, command, or a search box (suite / run id / description / target). Agent, skill, and command filters match the declared target or the used-inventory lists. Filters live in the URL (`?suite=&status=&page=`).

Archive a run to hide it from Overview, Trends, Compare, branch facets, and the main Runs list without deleting it. **Archived** (`/archived`) lists those runs so you can inspect or restore them. Delete removes the run (and its session logs) permanently. Archived runs never count in statistics.

- Projects: runs are tagged automatically from `--project-dir`; override the display name with `--project-name <name>`. Runs without `--project-dir` appear under "Unassigned".
- `agent-eval.projects.json` (allowlist the dashboard may read, scan and run): `{ id, name, path, readOnly?, evalsDir?, atlasConfig? }`.
  `readOnly: true` (or `AGENT_EVAL_READONLY_PATHS`) blocks every write into the project; `evalsDir` (absolute or relative
  to `path`) points at `*.eval.yaml` kept **outside** the repo. The map, the spec editor, **Generate eval stub** and
  dashboard-started runs all use it (S17: a client repo stays untouched, the evals belong to the architect). CLI
  equivalent: `run --evals-dir`, `export-atlas --evals-dir`. `atlasConfig` (absolute or relative to `path`) is an `atlas.config.*`
  kept outside the repo — explicit `groups`, lint severities — used by the map, the spec editor and the live watcher (S18).
- Branches: the branch/commit are captured from the project's git repo, so results map to the changes on that branch. The Runs table shows a Branch column, and the Branch dropdown lists branches that have runs plus the project's live current branch.

Try it against the bundled fixtures in `examples/greeter-project` and `examples/calculator-project`.

### Human review & manual override

Open a run's detail page to review each test case with its **input (prompt)**, output, and assertions in view. If the automated verdict is wrong, use **Mark pass / Mark fail / Clear override** (with an optional note) to set the saved verdict. The automated result is kept for the audit trail, while the **effective** status (manual override when present) drives the run status and all statistics.

## Static map & atlas export

agent-eval has **one** static scanner: [opencode-atlas](../atlas/README.md) (`buildGraph`, workspace
dependency). `map`, the dashboard `/api/map` route, `init --from-opencode` and the spec validation all read the same
`AtlasGraph`, so they agree with `atlas scan` / `atlas lint` / `atlas render`. Nested agents are named the way OpenCode
registers them (`test-wizard/test-wizard-qualify`); eval specs may keep using the short name — it resolves through the
atlas alias (`meta.shortName`), ambiguous short names are reported.

```bash
agent-eval map --dir <project>              # agents (mode, delegations, skills), skills, commands, scripts, lint summary
agent-eval map --dir <project> --lint       # every atlas lint issue; exit code 1 when there are errors
agent-eval map --dir <project> --graph      # Mermaid — byte-identical to `atlas render <project> --format mermaid --fence`
agent-eval map --dir <project> --json       # ProjectMap (agents/skills/commands/scripts/dependencies/issues)
agent-eval map --dir <project> --atlas-json # raw graph.json
```

### `export-atlas` — runtime + eval coverage for the atlas map

```bash
agent-eval export-atlas --project <path|name> [--branch <name>|all] [--since <iso>] \
                        [--evals-dir <dir>] [--db <sqlite> [--db <older.sqlite> ...]] [--out atlas-runtime.json|-]
# then, in packages/atlas:
atlas scan <project> --out g.json && atlas overlay g.json atlas-runtime.json --out g.rt.json && atlas coverage g.rt.json
```

`--db` can be repeated (S23): runs of all databases are merged, de-duplicated by run id and sorted newest first — use it to keep
historical runs (an older database, another machine's export) in the window. A database that knows nothing about the project only warns.

Writes `atlas-runtime.json` (contract in `docs/tasks/overlay-coverage.md`):

- `nodes[<atlas id>].runtime` — `{ invocations, lastSeen, runIds }`: runs in the window in which the agent / skill /
  command was used (`runs.used_*` plus traces: subtask parts, `task` tool payloads, `SKILL.md` / command reads).
- `edges["<from>-><to>"]` — calls observed in traces: primary agent → subagent / skill / command (the primary is the
  spec's `parent` for subagent specs and the command's frontmatter agent for command specs).
- `nodes[<id>].evals` — `{ specs, cases, lastRun: { runId, status, passRate, timestamp, cases, passed, spec } }` for the
  spec's declared target. Nodes reached only through `parent`, `expect_subagents` / `expect_skills` / `expect_commands`
  or a command's agent get `specs: []`, `indirect: true` + `indirectSpecs` — atlas and the map show them as the separate
  state **indirect** (not covered, not uncovered); nodes whose own specs are all stubs (every case tagged `stub`) get
  `stub: true` — the state **stub** (S22). `passRate` honours manual review overrides. The CLI prints
  `coverage: a own, s stub, b indirect, c none`.
- `unmatched[]` — names from runs or specs that do not exist in the graph (`{ name, kind, invocations, source, specs }`).
- `window` — `{ runs, from, to, branch?, since? }`. Default window: all active runs of the project **on the project's
  current git branch**; when that is empty the command lists the branches that do have runs. `--branch all` disables
  the filter. `--project` accepts a directory or a project name recorded in the DB (path matching is separator- and
  case-tolerant). Evals directory: `--evals-dir` → `<project>/evals` → config `evals_dir`. Missing DB, missing evals
  dir, invalid specs and unmatched names are printed, never swallowed.

### Spec validation

`run` (via `filterSpecsForProject`) and the dashboard editor (`/api/specs`, `validateSpecContent(content, known)`)
check specs against the graph: an `agent` / `skill` / `command` / `parent` that does not exist is an error with a
*did you mean …?* hint; a `parent` that never delegates to the agent, or `expect_subagents` / `expect_skills` /
`expect_commands` the agent's prompt and `permission.task` never reference, are warnings (the run proceeds, the
assertion will most likely fail).

### Dashboard `/api/map`

`GET /api/map?project=<path>[&branch=<name>|all]` → `{ graph: AtlasGraph, runtime: AtlasRuntime, summary, warnings }`
(`summary` = runs, `nodesCovered` (real own specs only), `nodesStubOnly`, `nodesIndirectOnly`, failing / uncovered nodes, unmatched names). The map page (S6) renders it.

## Letting an agent run the evals (`verify` + OpenCode skill)

`agent-eval verify` answers two questions in a form an agent can act on: **do the evals pass**, and **did anything that passed before stop passing** (a regression after a fix)? It runs the selected eval files with the normal `run`, then compares each run with the previous run of the same eval file in the same project.

```bash
agent-eval verify --project-dir ./proj --evals-dir ./evals --changed --json     # after writing / editing an eval: run the new or modified files
agent-eval verify --project-dir ./proj --evals-dir ./evals --suite checkout     # after a fix: the eval file(s) that cover it
agent-eval verify ... --suite checkout --baseline last-pass                     # compare with the last green run instead of the last run
agent-eval verify ... --suite checkout --no-run                                 # no run: newest stored run vs the one before it
agent-eval verify ... --all --list                                              # what would run
```

Selection: `--suite <name…>` (file stem), `--changed [ref]` (new / modified in git, plus changed since `<ref>`), `--new` (never ran for this project), `--all`; narrow with `--case <id>` / `--tag`. Other flags go to `run` (`--runner`, `--runner-model`, `--judge-*`, `--repeats`, `--isolation`, `--parallel`).
Result: `verdict` = `pass` · `regression` (a case that passed fails now) · `fail` (no regression, a case does not pass: a new eval, or one already red) · `error` (could not run — says nothing about the agent). Per case: `change` (`regression` / `fixed` / `new` / `still-failing` / `pass`), `failedAssertions` (expected vs actual) and `outputPreview`; flags for big jumps in tokens or time; `next` tells the agent what to do. Exit code: `0` pass, `1` fail / regression, `2` could not run or bad usage. With `--json`, stdout is one JSON document and the progress of the runs goes to stderr.

**Skills, agents and commands for OpenCode and Claude Code.** One source (`pack/`) holds what an agent needs to write, run and diagnose evals the way this repository does, and `agent-eval skill install` puts it where each tool reads it:

| Item | Kind | What it does |
|---|---|---|
| `agent-eval-spec` | skill | the contract and house rules of a `*.eval.yaml` (with the full cookbook, `README2`, as a reference file) |
| `agent-eval-author` | skill | the workflow of writing evals that mean something: recon, modes, happy path + foil, validate, run, review |
| `agent-eval-verify` | skill | run evals and check for regressions (`verify`), reading the verdicts |
| `agent-eval-diagnose` | skill | a failed run: eval bug, agent bug or judge/environment, with the exact fix |
| `agent-eval-sessions` | skill | recorded sessions → findings → advice → eval drafts → fix prompts |
| `agent-eval-voice` | skill | spoken evals (Voice add-on): `audio_agent`, recordings, the checks that hear |
| `agent-eval-skill-kit` | skill | how to add or change an item of the pack |
| `eval-writer` / `eval-critic` | agents | writes and runs a spec / reviews one adversarially |
| `/write-eval`, `/verify-evals`, `/diagnose-run`, `/eval-doctor` | commands | the same, one keystroke |

```bash
agent-eval skill install                       # into this project, for the tools whose folder is already here (else OpenCode)
agent-eval skill install --target all          # .opencode/ and .claude/ of the project
agent-eval skill install --global              # user-level: ~/.config/opencode and ~/.claude, works in every project, writes nothing into one
agent-eval skill install --target claude --only agent-eval-spec agent-eval-author   # a selection
agent-eval skill install --dest ./try --dry-run   # look first
agent-eval skill list                          # what is installed where: up to date / outdated / edited by hand
agent-eval skill install --update              # after `git pull`, or after moving the project / the database
agent-eval skill uninstall
agent-eval skill check                         # the pack against the code: front matter, commands and flags, assertion types, files
agent-eval skill new agent-eval-triage --description "What it does. Use when …"   # a new skill from the template
```

Skills are the same format in both tools; agents and commands are rendered per tool (`mode` / `temperature` for OpenCode, `name` / `tools` for Claude Code). The text has the paths of this machine filled in (the CLI, the project, the evals directory, the database); `--portable` writes none, for files you commit into a repository (the CLI is then written `agent-eval`). A user-level install says "the current directory" instead of a project.

Installing never writes into a project marked `readOnly` in `agent-eval.projects.json` (use `--global` or `--dest`), never overwrites a file that is not from the pack or was edited by hand without `--force`, and writes nothing at all when one of the files is blocked. Every installed file carries a stamp, so `skill list` and `--update` know an older pack from your own edit. This repository's own `.opencode/` (used by the evals of `eval-writer` / `eval-critic`) is generated the same way: `pnpm --filter agent-eval skills:sync`, and a test fails when it drifts.

## Audio in classic evals (part of the Voice add-on)

A classic eval can **send a voice sample to the agent** and / or **check audio the agent produces** — for example someone speaks and gets the answer as text. Nothing changes for specs that do not use these fields. It needs a speech engine (local Piper + Whisper, `mock` for dry runs, opt-in OpenAI): see [docs/voice-addon.md](../../docs/voice-addon.md) for the one-time local setup. **Audio in evals is part of the Voice add-on**: it works only in projects where the add-on is on (`agent-eval voice enable --project <dir>`, or Settings → Add-ons in the dashboard); the add-on's `provider` is the default speech engine. With the add-on off, `agent-eval run` refuses the specs that use audio (and names them) instead of ignoring the fields; specs without audio are never affected. Check the engine with `agent-eval voice doctor`, make a sample with `agent-eval voice say "…" --out q.wav --lang pl`, hear one with `agent-eval voice hear q.wav`.

```yaml
test_cases:
  - id: spoken-add
    audio:                          # the input: a sentence to speak ...
      say: "Ile to jest siedemnaście plus dwadzieścia pięć?"
      lang: pl
      # file: recordings/question.wav   # ... or a recording (looked up in the evals directory, then the project)
      # deliver: transcript             # transcript (default) | attach | both
      # prompt: 'The customer said: "{{transcript}}". Reply briefly.'
    audio_reply:                    # optional: a file the agent must produce (relative to its working directory)
      file: out/answer.wav
      lang: pl
    assert:
      - type: contains              # classic checks on the agent's text reply
        value: "42"
      - type: audio                 # checks on the sample that was sent ...
        audio_check: input_intelligible
      - type: audio                 # ... and on the audio the agent produced
        audio_check: transcript_contains
        any: ["42", "czterdzieści dwa"]
      - { type: audio, audio_check: language, is: pl }
      - { type: audio, audio_check: duration_s, max: 8 }
```

* **Input.** By default the agent receives the **transcript as text** (what a voice front-end does; `prompt` of the case, if given, comes first). `deliver: attach` sends the audio file itself with `opencode run --file` (the model must accept audio; other runners get the file path in the prompt), `both` does both. The prompt that was really sent is stored as the case's prompt.
* **Reply audio.** `audio_reply.file` is read after the agent finished, from its working directory (the isolated copy when isolation is on). A missing or unreadable file fails every reply check with the reason; text checks are unaffected.
* **`type: audio` checks** (`audio_check`) are the voice add-on's: `transcript_contains` (`value` / `any` / `all`), `transcript_regex`, `language`, `same_language_as_input`, `input_intelligible`, `text_audio_wer` (the agent's text reply vs what the audio says), `duration_s`, `max_words`, `silence_ratio`, `longest_pause_ms`, `audible`, `no_clipping`, `no_machine_speech`, `latency_ms` (the agent's run time) and `llm_judge` (`rubric` / `preset` / `facts` — the classic judge model). A check that cannot apply is shown as `skipped: …` and passes.
* **Listen to the result.** The sample sent to the agent and the audio it answered with are kept (`<voice lab>/eval-audio/<test case id>/`, next to the add-on's files) and the run view of the dashboard plays both for a case that has audio — with what was said, what the speech engine heard in each, and (for an `audio_agent`) the agent's own text and what it says it understood — so you can check that a case that passed really did. Recordings are personal data: they stay on this machine and are not removed with the run.
* `provider` (`local` | `mock` | `openai`) per input / reply, default `AGENT_EVAL_SPEECH`, else the add-on's provider, else `local`; the local engine starts a Python worker once per run. Recordings of real people are personal data: keep them out of the repository.

### An agent you speak to: `audio_agent`

For a chat agent whose input and output are both **sound** — an HTTP service, a command or a module — name where the recording goes and where the answer comes from; the case then only says what to say:

```yaml
agent: shop-assistant            # just a label
audio_agent:
  type: http
  url: http://127.0.0.1:8787/chat
  requestAs: json                # POST { "audio": "<base64 wav>", "language": "pl" }   (wav = the raw recording as audio/wav)
  replyAs: json                  # answer: { "audio": "<base64 wav>", "reply_text": "...", "heard": "...", "meta": { ... } }
  replyAudioPath: audio
  replyTextPath: reply_text      # optional: the words the service says it spoke
  heardPath: heard               # optional: what the service understood (enables heard_wer)
  metaPath: meta                 # optional: an object about its work (enables meta_includes)
test_cases:
  - id: pl-hours
    audio: { say: "O której godzinie jesteście otwarci?", lang: pl }
    assert:
      - { type: audio, audio_check: heard_wer, max: 0.4 }
      - { type: audio, audio_check: transcript_contains, any: ["ósmej", "8"] }
      - { type: audio, audio_check: latency_ms, max: 20000 }
      - { type: contains, value: "poniedziałku" }     # ordinary assertions read the spoken words
```

The adapters are the Voice add-on's (`http` | `command` with `{in}` `{out}` `{lang}` | `module` exporting `createAgent`). The recording itself is sent (never only its transcript); the agent's spoken answer is transcribed by the speech engine and is the `output` the text assertions see (or `reply_text`, when the service returns it). Every case needs `audio:`, `audio_reply` is not needed, the agent is not looked up in the atlas graph, and no OpenCode run happens. A complete example with a small service to run: [`examples/audio-chat-project`](examples/audio-chat-project/README.md).

## Session analysis

Recorded OpenCode sessions (the `opencode export <id>` JSON, or the markdown export from the TUI) can be imported and analysed: rule-based findings, 33 rules (raw JSON as the final reply, confused or repeating or correcting user, answer in the wrong language, tool errors and malformed tool calls, repeated calls, ping-pong, retries without change, subagent contract breaks, success claimed after a failure, files reported but never written, secrets / denied permissions / destructive commands, truncated or aborted turns, large outputs, fat baseline context, context bloat, slow turns, declared-but-unused skills/delegations ...), the stage and agent each one happened in, real token/cost/time per agent, stage and delegation, and eval drafts built from the findings (assertions for raw-JSON replies, forbidden delegations, loops, wrong reply language, leaked internal markup, secrets, missing required steps, skipped stages and files reported but never written; what no assertion can express is listed as not covered). Findings are hypotheses with evidence and a recommendation, not verdicts. Rule catalogue and design: `docs/tasks/session-analysis.md`.

```bash
agent-eval sessions import session.json session.md --project ./my-project   # files, or: --id ses_xxx (runs `opencode export`, subagents included)
agent-eval sessions list --project ./my-project
agent-eval sessions analyze --project ./my-project [ids...] [--format table|md|json] [--out report.md]
agent-eval sessions name <id> "run name"                                      # also: import --name "..."
agent-eval sessions attach <child> <parent> [--detach]                       # treat a session as a subagent of another: analysed as one whole (also: import --parent)
agent-eval sessions tag <id> before-fix v2                                   # tags group sessions (filter in the dashboard, comparison later)
agent-eval sessions triage dismiss <rule> [--agent a] [--tool t] [--note why]   # false alarm: hidden from analyses and evals; `accept` marks a known problem; `list` / `clear <key>`
agent-eval sessions similar                                                  # which stored sessions look like the same task
agent-eval sessions compare <id> <id> ...   |   compare --tags before after       # metrics, rules, stages, agents, path divergence; tag groups use medians
agent-eval sessions import dir/ a.json b.md --set "Order flow run 1"            # a whole set (files or folders): tagged, and the agent -> subagent tree is rebuilt and printed
agent-eval sessions autolink                                                 # link loose subagent sessions to the delegation that started them (any depth)
agent-eval sessions analyze --expect expect.json                              # expected behaviour, see below
agent-eval sessions fix-prompt [ids] --format prompt|issue [--lang pl] [--min-severity error]   # paste-ready prompt for Claude/OpenCode, or an issue description for Jira
agent-eval sessions review [ids] [--mode verify|opinion] [--send]            # optional model double-check; shows what would be sent, sends nothing without --send
agent-eval sessions evals --project ./my-project [ids...] [--dry-run]       # writes <evals>/drafts/<agent>.from-sessions.eval.yaml
agent-eval sessions advice [ids] [--prices prices.json] [--format md]       # savings and speed suggestions: gain as a range, how sure, what could go wrong
agent-eval sessions fetch-missing [--list]                                  # pull the subagent sessions that stored sessions reference (every level, local `opencode export`)
agent-eval sessions export <ids...> --out sessions.zip                      # Markdown files per session (tree overview, conversation, analysis) in one ZIP
```

**Flow rules and savings advice (S26).** Besides the problem rules, the analysis finds *rework* (the same subagent called round after round for one request), *idle gaps* (pauses; waiting for the human is only info), *independent delegations run one after the other*, *delegations without an imported session*, *fan-out* and — when `sessionExpect.validateAfterWrite` is set — *a last change nobody validated*. From the measurements it builds **Savings & speed** suggestions: merge repeated calls, start independent delegations together, shrink the fixed context of an agent, limit big tool output, cut reasoning, share repeated payloads, try a cheaper model (only with a price table). Every suggestion has an estimated gain as a **range**, a confidence (`measured` / `estimated` / `hypothesis`), cautions and a check to run afterwards; suggestions resting on the same turns are shown as alternatives and never added up twice.

The dashboard has the same flow on the **Sessions** page (add 1-10 sessions, timeline per session, structure/delegation/stage tables, eval drafts). Adding a set: pick several files or a whole folder (dashboard: "Add a set of files" / "Add a folder", CLI: `import --set`). Any order, any depth: the tree is rebuilt from the child ids in the exports, `parentID`, and title + delegation time; what cannot be placed is reported as not placed / ambiguous, never guessed. A set name tags all its sessions (`set-<name>`), so two sets can be compared with `compare --tags`. Comparison (dashboard: Compare selected / Find similar sessions / Compare tags) sets sessions or tag groups side by side: where their paths part, which steps one takes and the other skips, token and rule differences, and steps most similar sessions take that one skipped (needs 4 similar sessions). "Similar" is computed from the first request, the agent/skill/delegation path and the stages; the root agent is a dimension, so different agents can be compared on one task. Each session has a date added and an optional name; costs are not shown, only tokens. Sessions are stored beside the eval DB (`agent-eval.sessions/`, override with `AGENT_EVAL_SESSIONS`), secrets are masked on import, nothing is written into the analysed project, and drafts go to `drafts/`, which the runner ignores until you move a file up. Markdown exports carry no token counts or tool timings: those numbers are estimated and marked `~`. Rule thresholds can be overridden per project (`sessionThresholds` in `agent-eval.projects.json`, or `analyze --thresholds file.json`; unknown or invalid keys are reported, not applied). The number of masked secrets is recorded per session. Optional model review (`judge` role, off by default): `verify` asks a model whether a warning or error is a real problem or a false alarm, `opinion` whether the final reply served the request. The dashboard first previews exactly what would be sent and to which model; only "Send" calls it (at most 10 items, secrets masked, session text passed as data). Answers are shown as the opinion of a model and never change a finding. Fix prompt / issue: for the warnings and errors found, the dashboard (and `sessions fix-prompt`) writes a compact text - one entry per problem (rule x agent) with where (agent file from the graph, stage, session, turn), what was seen, a short evidence excerpt, cost and the direction to take - either as a prompt for Claude / OpenCode (with the rules of the job: smallest edit, verify the hypothesis, add an eval) or as an issue description with acceptance criteria. Per finding too ("Prompt / issue for this"). Nothing is sent anywhere. Expected behaviour: besides mining unconditional requirements from the agents' own instructions ("always load the skill X", "you must delegate to Y" - only for skills and delegations the agent declares), `sessionExpect` in `agent-eval.projects.json` (or `--expect file.json`) states the stage order and, per agent, `requireSkills`, `requireDelegations`, `requireTools`, `forbidTools`; `"mineInstructions": false` turns mining off. Findings: `expected-step-missing`, `forbidden-tool-used`, `stage-skipped`, `stage-out-of-order`. Up to 50 main sessions are analysed together; subagent sessions at any depth (a main agent, its subagents, theirs ...) belong to the session that started them, are rolled up into it and never count towards the limit; the Hierarchy table shows where in the tree the tokens went. Structure rules need the project graph (`.opencode/` or an external `atlasConfig`) and at least two root sessions before declaring something "never used".

## Voice add-on (optional, experimental)

Evals for **voice agents**: a spoken question goes in (generated from text, or a recording), the spoken reply is listened to and judged — Polish and English. Exact checks for the voice (language, latency, silence, nothing read out like data) plus `llm_judge`, where a model grades the *meaning* against a rubric and facts, because an agent never words an answer the same way twice (`repeats` + `passRate` per case). Off by default and enabled **per project** (`agent-eval voice enable --project …` or dashboard → Add-ons): only then do the **Voice** page and the API exist for that project; nothing else changes. Local speech (Piper + Whisper, offline, no keys) needs a one-time setup. Guide, spec format and adapters for the real agent: [docs/voice-addon.md](../../docs/voice-addon.md); example project: `examples/voice-promo`.

## Budgets

Token and time budgets are enforced: a test case that exceeds its budget fails with a `budget` assertion (e.g. `Token budget exceeded: 105 > 50`), even if its other assertions pass. The token budget is resolved with precedence `--budget-tokens` > spec `metrics.token_budget` > `ci.budget_tokens`; the time budget comes from spec `metrics.time_budget` (seconds).

## Session Logging

Every test-case execution automatically captures a full session log — the exact command, arguments, working directory, stdout, stderr, JSONL event stream (OpenCode / Copilot), exit code, and timing. Logs are stored in the SQLite database alongside the run results.

- **Automatic** — all runners (OpenCode, Copilot, CLI) record exactly one session log per invocation, including timeouts and spawn failures.
- **Graceful** — recording errors are logged as warnings and never cause a test to fail.
- **Truncated** — stdout and stderr are capped at 1 MB with UTF-8-safe truncation, keeping the database manageable.
- **Browsable** — open a run's detail page in the dashboard to expand stdout/stderr/events inline, or download the full log as JSON. Each log is keyed by the test-case **UUID** (`test_cases.id`), not the YAML `id` (that value is stored as `case_id`).

## CI Integration

Run evals in CI with non-zero exit codes on failure and JUnit output:

```bash
agent-eval run --ci --junit results.xml --threshold 90
```

- `--ci` enables non-zero exit on any failure. When `--threshold` is omitted, `--ci` uses `config.ci.threshold` (percent 0–100).
- `--junit <path>` writes a JUnit XML report for CI consumption. Runner `error`/`timeout` cases are emitted as `<error>`, not as green skips.
- `--threshold <pct>` sets the pass-rate threshold (0-100). `0` is a valid "always pass" bar. Spec timeout falls back to `config.runner.timeout`.
- `runner.exec: server` cannot be combined with `--parallel > 1` (`process.chdir` is global).

## License

[MIT](LICENSE)
