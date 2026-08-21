# agent-eval

Evaluation framework for OpenCode agents and skills.

## Quick Start

```bash
npm install
npm run build
agent-eval init                # scaffold evals/ directory and config
agent-eval run                 # execute all eval specs
agent-eval dashboard           # launch results dashboard
```

## Commands

| Command | Description | Key Flags |
|---------|-------------|-----------|
| `run` | Run eval specs against agents | `--agent`, `--tag`, `--level`, `--project-dir <path>` / `--cwd <path>`, `--project-name <name>`, `--evals-dir <path>`, `--isolation <mode>`, `--parallel <n>`, `--ci`, `--junit <path>`, `--threshold <pct>`, `--repeats <n>`, `--budget-tokens <n>`, `--json` |
| `history` | List previous eval runs | `--agent`, `--limit <n>` |
| `compare` | Compare two runs side-by-side | `<runId1> <runId2>` |
| `init` | Initialize project structure | `--from-opencode` |
| `generate` | Generate eval specs from project analysis | `--agent` |
| `map` | Discover and map project agents and skills | `--dir <path>` |
| `dashboard` | Launch the eval results dashboard | `--port <port>` |

## Eval Spec Format

Eval specs are YAML files in the `evals/` directory (e.g. `evals/my-agent.eval.yaml`).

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

## Isolation & Parallelism

Agents that create or edit code can otherwise leak side effects into the project under test — or into a subsequent run (including `repeats`/Pass^k) — producing misleading, non-reproducible results. Each test-case execution can run in its own isolated workspace:

- `--isolation none` (default) — run in the project directory in place.
- `--isolation worktree` — a detached `git worktree` at HEAD (fast; requires a git project).
- `--isolation copy` — a filesystem copy excluding `.git`/`node_modules` (works for any project, incl. sub-directories).

`--parallel <n>` runs up to N test-case executions concurrently; each gets its own isolated workspace, so parallel runs never contaminate each other. Because concurrent runs sharing one directory are unsafe, `--parallel > 1` requires `--isolation worktree|copy`.

Under the hood the OpenCode agent runs IN the (isolated) workspace via `opencode run --dir` (attaching to a running `opencode serve` when `runner.server` is set). Config equivalents: `runner.isolation`, `runner.parallel`. The legacy fixed-cwd server runner remains available with `runner.exec: server`.

## Runners

- `runner.type: opencode` (default) — runs the agent via `opencode run --dir` (honors isolation).
- `runner.type: copilot` — evaluates GitHub Copilot agents via the Copilot CLI (`@github/copilot`): `copilot -p --output-format json --allow-all-tools -C <cwd>`. Honors isolation/parallel; auth via `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`.
- `runner.type: cli` — a minimal fallback that shells `opencode run` (no token/trace capture).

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
| `regex` | Output matches a regular expression | `pattern` |
| `schema` | Output conforms to a JSON schema | `schema` |
| `llm-judge` | LLM evaluates output against a rubric (real, via the OpenCode judge) | `rubric`, `model` |
| `trajectory` | Validates the sequence of tool calls | `expect_tools` |
| `guideline-check` | Checks adherence to project guidelines | `source`, `sections` |
| `agents-md-check` | Validates AGENTS.md compliance | `file`, `sections` |
| `invocation` | Verifies skill/subagent invocations | `expect_skills`, `forbid_skills`, `expect_subagents`, `forbid_subagents` |
| `custom` | User-defined assertion via external script | `value` |

## Dashboard

The results dashboard is a Next.js application for browsing eval runs, comparing results, and tracking regressions.

```bash
agent-eval dashboard --port 3000
```

From the dashboard you can also **manage project locations** and **run evals directly from the UI**:

- Open the **Run** page, add one or more project locations (each a folder containing `.opencode/`), select one, and click **Run evals**. The run status and log stream live, and new runs link straight into the Runs list.
- The **Map** page uses the same location picker to inspect any project's agents, skills, and dependencies.
- Running from the dashboard shells out to `agent-eval run --project-dir <path>` and therefore needs the OpenCode server (`opencode serve`) running, just like the CLI.

### Project & branch scoping

Every run is attributed to a project (the `.opencode` location it targets) and to the git branch it ran on. Use the **Project** and **Branch** dropdowns in the top nav to scope all statistics — Overview, Runs, Trends, and Compare — to a single project and/or branch (including "the branch you're on now"), or to "All".

- Projects: runs are tagged automatically from `--project-dir`; override the display name with `--project-name <name>`. Runs without `--project-dir` appear under "Unassigned".
- Branches: the branch/commit are captured from the project's git repo, so results map to the changes on that branch. The Runs table shows a Branch column, and the Branch dropdown lists branches that have runs plus the project's live current branch.

Try it against the bundled fixtures in `examples/greeter-project` and `examples/calculator-project`.

### Human review & manual override

Open a run's detail page to review each test case with its **input (prompt)**, output, and assertions in view. If the automated verdict is wrong, use **Mark pass / Mark fail / Clear override** (with an optional note) to set the saved verdict. The automated result is kept for the audit trail, while the **effective** status (manual override when present) drives the run status and all statistics.

## Project Discovery

Scan a project to discover agents, skills, and eval coverage:

```bash
agent-eval map --dir .
```

## CI Integration

Run evals in CI with non-zero exit codes on failure and JUnit output:

```bash
agent-eval run --ci --junit results.xml --threshold 90
```

- `--ci` enables non-zero exit on any failure.
- `--junit <path>` writes a JUnit XML report for CI consumption.
- `--threshold <pct>` sets the pass-rate threshold (0-100).

## License

[MIT](LICENSE)
