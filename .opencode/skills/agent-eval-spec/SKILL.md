---
name: agent-eval-spec
description: >
  The complete field-by-field contract for agent-eval `*.eval.yaml` specs —
  every top-level field, every runner and metrics key, all 12 assertion types
  with copy-paste YAML, the four modes, and the CLI flags that run them. Load
  when writing, reviewing or debugging an eval spec, or when a spec fails Zod
  validation.
triggers:
  - eval spec
  - eval.yaml
  - agent-eval
  - write evals
  - assertion type
---

# agent-eval spec contract

Authority: the Zod schema in `src/eval/spec-loader.ts` and `AssertionDef` in
`src/types.ts`. If this file and the schema disagree, the schema wins.

Specs live in an evals directory as `*.eval.yaml` / `*.eval.yml`. A spec whose
`agent:` / `skill:` / `command:` is missing from `<project-dir>/.opencode/` is **skipped**.
One invalid file aborts loading of the whole directory.

---

## 1. Top-level fields

Everything is optional except `test_cases` (non-empty) and a target:
`agent` unless `mode: skill` or `mode: command`.

```yaml
agent: my-agent            # required unless mode: skill or command
skill: my-skill            # required when mode: skill (agent may be omitted)
command: greet             # required when mode: command (agent may be omitted)
parent: orchestrator       # only valid with mode: subagent
description: "One-line summary shown in reports and the dashboard"
level: e2e                 # e2e | unit  — nothing else validates
mode: standalone           # standalone (default) | subagent | skill | command
repeats: 3                 # repeat every case N times (CLI --repeats overrides)
pass_threshold: 0.8        # fraction of repeats that must pass (0–1)
runners: [opencode]        # restrict backends; omit = all selected on the CLI

runner:
  model: opencode/gpt-5.5        # forwarded as: opencode run --model
  cwd: /abs/project              # prefer --project-dir instead
  timeout: 120                   # seconds
  command: opencode              # unused by the OpenCode CLI runner
  isolation: worktree            # none | worktree | copy
  parallel: 2                    # requires isolation != none
  continue_on_checkpoint: true   # auto-continue the session at human checkpoints
  max_continues: 5               # default 5

metrics:
  token_budget: 20000      # fail the case if input+output tokens exceed this
  time_budget: 60          # seconds; fail if the case runs longer

test_cases:
  - id: tc001
    prompt: "Say hello"
    assert:
      - type: contains
        value: "hello"
```

`pass_threshold` here is a fraction (0–1); the CLI `--threshold` is a percentage
(0–100). Budgets are enforced as extra assertions on every case.

## 2. Test-case fields

```yaml
test_cases:
  - id: tc001_hello                 # required, unique within the spec
    description: "Greets the user"  # optional; shown in the dashboard
    prompt: |                       # required; sent to the agent
      Please introduce yourself.
    assert:                         # required, min 1 item
      - type: regex
        pattern: "(?i)hello|hi"
    tags: [smoke, e2e]              # optional; CLI --tag filters on these
    repeats: 5                      # optional; overrides spec-level repeats
    pass_threshold: 0.6             # optional; overrides spec-level threshold
```

`id` is stored as `case_id`. The harness also assigns a UUID as `test_cases.id`
— session logs and dashboard download URLs key off that UUID, not `id`.

## 3. Modes

**standalone** (default) — the agent in `agent:` is passed as
`opencode run --agent`.

```yaml
agent: greeter
mode: standalone
test_cases:
  - id: tc001
    prompt: "Please introduce yourself."
    assert:
      - type: regex
        pattern: "(?i)greeter"
```

**subagent, parent-delegate** — OpenCode refuses `--agent` on a hidden subagent.
`parent:` makes the harness run the orchestrator and require a `task` call to
`@<agent>`. This is the mode that tests real wiring.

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

**subagent, inline** — without `parent`, the harness inlines
`.opencode/agents/<agent>.md` into the prompt and passes no `--agent`. Tests the
prompt, not the wiring.

**skill** — inlines `.opencode/skills/<skill>/SKILL.md`.

```yaml
mode: skill
skill: my-skill
test_cases:
  - id: tc_skill
    prompt: "Follow the skill and summarise the steps."
    assert:
      - type: llm-judge
        rubric: "The reply follows the skill."
```

**command** — inlines `.opencode/commands/<name>.md`, substitutes `$ARGUMENTS`
with the case prompt, and passes `--agent` from the spec or command frontmatter.

```yaml
mode: command
command: greet
test_cases:
  - id: tc_cmd
    prompt: "Alice"
    assert:
      - type: regex
        pattern: "(?i)hello|hi"
```

## 4. Assertion types (all 12)

Each case needs at least one. An unknown `type` fails Zod before the run starts.

```yaml
- type: contains          # substring, case-sensitive
  value: "hello"
```
```yaml
- type: not_contains
  value: "traceback"
```
```yaml
- type: regex             # ONLY a leading (?i) is honoured here;
  pattern: "(?i)hello|hi"  # (?s) / (?m) raise "Invalid regex" and fail the case
```
```yaml
- type: schema            # output is JSON matching this simple map
  schema:
    name: string
    count: number
    ok: boolean
```
```yaml
- type: llm-judge         # needs opencode serve (the judge)
  rubric: |
    PASS only if ALL of the following are true:
    1. ...
    FAIL if ...
  model: opencode/gpt-5.5
```
```yaml
- type: trajectory        # trace contains every listed tool, order-free
  expect_tools: [write, task]
```
```yaml
- type: guideline-check   # LLM grades output/trace against a guideline file
  source: "docs/guidelines.md"
  sections: [Testing, Naming]
```
```yaml
- type: agents-md-check   # same, against AGENTS.md
  file: "AGENTS.md"
  sections: [Testing]
```
```yaml
- type: invocation        # task payloads (subagent_type / @name) count as subagent calls
  expect_skills: [typescript]
  forbid_skills: [deploy]
  expect_commands: [write-eval]
  forbid_commands: [eval-doctor]
  expect_subagents: [calc-helper]
  forbid_subagents: [unrelated-bot]
```
```yaml
- type: file_exists       # resolved against the run cwd (isolated workspace)
  file: "output.txt"
```
```yaml
- type: file_contains     # pattern wins if both value and pattern are set;
  file: "login.feature"    # leading (?s) / (?i) / (?m) ARE honoured here
  pattern: "Feature:\\s*Login"
```
```yaml
- type: custom            # module default-exports (output: string) => AssertionResult
  file: "./evals/helpers/assert-json-keys.mjs"
```

## 5. Running

```bash
npm run build
opencode serve --port 4096

node bin/agent-eval.js run \
  --project-dir <ABS_PROJECT_WITH_.opencode> \
  --evals-dir <EVALS_DIR> \
  --spec <name> \
  --case <yaml_case_id> \
  --isolation none
```

`--spec` matches the file basename (with or without `.eval.yaml`) or the
agent/skill name. Other useful flags: `--agent`, `--tag`, `--level`,
`--runner opencode|copilot|all|cli`, `--parallel <n>`, `--repeats <n>`,
`--budget-tokens <n>`, `--json`, `--ci --junit results.xml --threshold 90`,
`--project-name`.

`--runner cli` is a stub backend: it validates the schema and plumbing without a
model. Never read it as agent quality.

The dashboard reads `<cwd>/agent-eval.db` (or `AGENT_EVAL_DB`); start it from the
same cwd as the run or the run will not appear:

```bash
node bin/agent-eval.js dashboard --port 3003
```

## 6. Pitfalls

| Symptom | Cause |
|---------|-------|
| `Invalid enum value … 'integration'` | `level` must be `e2e` or `unit` |
| Spec never runs (0 cases) | agent/skill not in `--project-dir/.opencode` |
| Everything `error`, nothing `fail` | `opencode serve` down, or timeout/missing binary |
| Dashboard empty after a green CLI run | different `AGENT_EVAL_DB` / cwd, or Project switcher on another path |
| `parent` rejected | set `mode: subagent` |
| `--parallel > 1` rejected | set `--isolation worktree` or `copy` |
| `llm-judge` fails with no OpenCode | judge assertions are not stubbed |
| Windows path in `runner.cwd` on Linux | override with `--project-dir` |
| `Invalid regex: … Invalid group` | `(?s)` / `(?m)` in a `regex` assertion — only `file_contains` supports them |
