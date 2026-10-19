# Writing eval tests (cookbook)

**English** · [Polski](README2.pl.md)

This is the authoring guide for `*.eval.yaml` specs. How to invoke the CLI, OpenCode, and dashboard as an agent: [AGENT.md](AGENT.md). CLI flags and dashboard overview: [README.md](README.md). Field names and assertion types here match the Zod schema in `src/eval/spec-loader.ts` and `AssertionDef` in `src/types.ts`.

**Runnable fixtures**

| Fixture | What it covers | Command |
|---------|----------------|---------|
| `examples/greeter-project` | standalone smoke (`regex`) | `--project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --spec greeter` |
| `examples/greeter-project` (`greet-command`) | OpenCode slash-command (`mode: command`) | `--project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --spec greet-command` |
| `examples/calculator-project` | numeric `contains` | `--project-dir examples/calculator-project --evals-dir examples/calculator-project/evals --spec calculator` |
| `examples/writer-project` | `file_exists` / `file_contains` | `--project-dir examples/writer-project --evals-dir examples/writer-project/evals --spec writer` |
| `examples/orchestrator-project` | parent delegates to a hidden subagent | `--project-dir examples/orchestrator-project --evals-dir examples/orchestrator-project/evals --spec orchestrator` |
| `evals/example-subagent.eval.yaml` | same wiring, `mode: subagent` + `parent:` | `--project-dir examples/orchestrator-project --evals-dir ./evals --spec example-subagent` |

Specs whose `agent` / `skill` / `command` is missing from `--project-dir/.opencode` are **skipped** (stubs like `evals/example.eval.yaml` never hit a real model).

---

## 1. Spec skeleton (every top-level field)

Every field below is optional except `test_cases` (non-empty) and a target: `agent` (default), or `skill` with `mode: skill`, or `command` with `mode: command`.

```yaml
# Required unless mode is skill or command:
agent: my-agent

# Required when mode is skill (agent may be omitted):
skill: my-skill

# Required when mode is command (agent may be omitted; taken from command frontmatter if present):
command: greet

# Only valid with mode: subagent. Runs --agent <parent> and requires task → @<agent>:
parent: orchestrator

# Voice add-on only (off by default, per project): the agent under test is spoken to over an API — audio in, audio out — instead of an
# OpenCode / Claude / Copilot run. `agent` is then only a label, and every case needs `audio:` (§2). Keys as in the add-on's `agent:`:
# `type: http` (url, requestAs wav|json, replyAs wav|json, replyAudioPath, replyTextPath, heardPath, metaPath, headers, timeoutMs),
# `type: command` (command, args with {in} {out} {lang}) or `type: module` (path to a JS module exporting createAgent):
audio_agent:
  type: http
  url: http://127.0.0.1:8787/chat
  requestAs: json
  replyAs: json
  replyAudioPath: audio

description: "One-line summary shown in reports and the dashboard"

# e2e | unit  — anything else (e.g. integration) fails Zod validation
level: e2e

# standalone (default) | subagent | skill | command
mode: standalone

# Repeat every case N times (CLI --repeats overrides)
repeats: 3

# Fraction of repeats that must pass (0–1). CLI --threshold is 0–100.
pass_threshold: 0.8

# Restrict backends. Omit = every backend selected on the CLI.
runners: [opencode]          # or [copilot] or [opencode, copilot]

runner:
  model: opencode/gpt-5.5    # forwarded as opencode run --model
  cwd: /abs/project          # usually set via --project-dir instead
  timeout: 120               # seconds
  command: opencode          # unused by the OpenCode CLI runner
  isolation: worktree        # none | worktree | copy
  parallel: 2                # requires isolation != none
  continue_on_checkpoint: true
  max_continues: 5

metrics:
  token_budget: 20000        # fail the case if input+output tokens exceed this
  time_budget: 60            # seconds; fail if duration exceeds this

test_cases:
  - id: tc001
    prompt: "Say hello"
    assert:
      - type: contains
        value: "hello"
```

### `runner` fields (each)

```yaml
runner:
  model: opencode/gpt-5.5
```

```yaml
runner:
  timeout: 90
```

```yaml
runner:
  isolation: copy
```

```yaml
runner:
  parallel: 3
  isolation: worktree
```

```yaml
runner:
  continue_on_checkpoint: true
  max_continues: 5
```

```yaml
runner:
  cwd: C:/Users/you/project
```

---

## 2. Test-case fields (each)

```yaml
test_cases:
  - id: tc001_hello                    # required, unique within the spec
    description: "Greets the user"    # optional; shown in the dashboard
    prompt: |                         # required; sent to the agent
      Please introduce yourself.
    assert:                           # required, min 1 item
      - type: contains
        value: "hello"
    tags: [smoke, e2e]                # optional; CLI --tag filters these
    repeats: 5                        # optional; overrides spec-level repeats
    pass_threshold: 0.6               # optional; overrides spec-level threshold
```

**Spoken cases** (Voice add-on must be on for the project; otherwise `run` refuses the spec and names it). `prompt` may be empty when `audio` gives the question:

```yaml
  - id: tc010_spoken
    audio:                            # the input: exactly one of `file` / `say`
      say: "Ile to jest siedemnaście plus dwadzieścia pięć?"   # a sentence the speech engine speaks ...
      lang: pl
      # file: recordings/question.wav                           # ... or a recording (looked up in the evals dir, then the project)
      # deliver: transcript          # transcript (default: the agent gets the recognised text) | attach (the audio file itself) | both
      # prompt: 'The customer said: "{{transcript}}"'           # template; {{transcript}} and {{file}}
      # provider: local              # local | mock | openai (opt-in); default AGENT_EVAL_SPEECH, else the add-on's provider
    audio_reply:                      # optional: a file the agent must produce (relative to its working directory)
      file: out/answer.wav
    assert:
      - { type: audio, audio_check: transcript_contains, any: ["42", "czterdzieści dwa"] }
```

With an `audio_agent` the case needs `audio` but no `audio_reply` (the agent's spoken answer is the reply). Details and an example service:
README *Audio in classic evals*, `examples/audio-chat-project`.

`id` is the YAML case id (`case_id` in SQLite). The harness also assigns a UUID as `test_cases.id`. Session logs and dashboard download URLs use that UUID, not this YAML `id`.

---

## 3. Mode

### Standalone (default)

The agent named in `agent:` is passed as `opencode run --agent`.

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

### Subagent — parent-delegate (real wiring)

OpenCode will not take `--agent` on a hidden subagent. Set `parent:` so the harness runs the orchestrator and requires a `task` call to `@<agent>`.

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

### Subagent — inline (no parent)

Without `parent`, the harness inlines `.opencode/agents/<agent>.md` into the prompt and does not pass `--agent`.

```yaml
agent: calc-helper
mode: subagent
test_cases:
  - id: tc_inline
    prompt: "What is 6 times 7?"
    assert:
      - type: contains
        value: "42"
```

### Skill

```yaml
mode: skill
skill: my-skill
test_cases:
  - id: tc_skill
    prompt: "Follow the skill and summarise the steps."
    assert:
      - type: invocation
        expect_skills: [my-skill]
```

`parent` without `mode: subagent` is a Zod error.

### OpenCode command

Evals a slash-command under `.opencode/commands/<name>.md`. The harness substitutes `$ARGUMENTS` with the case prompt, inlines the command body, and passes `--agent` from the spec or the command frontmatter.

```yaml
mode: command
command: greet
test_cases:
  - id: tc_cmd
    prompt: "Alice"
    assert:
      - type: regex
        pattern: "(?i)hello|hi"
      - type: invocation
        expect_commands: [greet]
```

`expect_commands` passes only when the trace `file_read`s `.opencode/commands/<name>.md`. Command *mode* inlines the file, so grade command-mode evals with output assertions (`contains` / `regex` / `llm-judge`), not `expect_commands`. Use `expect_commands` when a standalone agent is supposed to load a command at runtime.

See `examples/greeter-project/evals/greet-command.eval.yaml`.

---

## 4. How to test a subagent

1. Put the primary agent and the hidden subagent under `<project>/.opencode/agents/` (see `examples/orchestrator-project`).
2. Prefer **parent-delegate** so you evaluate the real `task` wiring, not an inlined prompt.
3. Assert both the tool (`trajectory`) and the subagent name (`invocation`).
4. Run against that project directory:

```bash
# OpenCode installed and logged in is enough (opencode --version); `opencode serve --port 4096` is optional and only used with `runner.server`

# Fixture spec (orchestrator is the primary):
node bin/agent-eval.js run \
  --project-dir examples/orchestrator-project \
  --evals-dir examples/orchestrator-project/evals \
  --spec orchestrator \
  --isolation none

# Cookbook spec (calc-helper + parent: orchestrator):
node bin/agent-eval.js run \
  --project-dir examples/orchestrator-project \
  --evals-dir ./evals \
  --spec example-subagent \
  --isolation none
```

Point the dashboard at the same database (start it from the same cwd, or set `AGENT_EVAL_DB`) or the run will not appear in the UI.

---

## 5. Assertion types (all 17)

Each case needs at least one `assert` item. Unknown `type` values fail Zod before the run starts.
Types 13–16 (`trajectory-judge`, `delegation`, `no-forbidden-writes`, `atlas-consistency`) were added in S7 and work
with every runner (OpenCode, Copilot, Claude Code); the two that need the static graph read it from `--project-dir`.

### `contains`

Output includes a substring (`value`). Case-sensitive.

```yaml
- type: contains
  value: "hello"
```

### `not_contains`

Output does not include a substring.

```yaml
- type: not_contains
  value: "traceback"
```

### `regex`

Output matches `pattern`. The only supported inline flag is `(?i)` (case-insensitive). `(?s)` / `(?m)` are not implemented.

```yaml
- type: regex
  pattern: "(?i)hello|hi"
```

### `schema`

Output is JSON matching a simple `{ field: "string"|"number"|"boolean" }` map.

```yaml
- type: schema
  schema:
    name: string
    count: number
    ok: boolean
```

### `llm-judge`

An LLM scores the output against `rubric`. By default the judge role runs through the OpenCode harness (`opencode run`, no server needed); with `runner.server` set it uses that `opencode serve`. Optional `model`.

```yaml
- type: llm-judge
  rubric: "Reply is a greeting that names the Greeter agent."
  model: opencode/gpt-5.5
```

### `trajectory`

Trace must include every tool in `expect_tools` as an **ordered subsequence** (other tools may appear in between).

```yaml
- type: trajectory
  expect_tools: [write, task]
```

### `guideline-check`

LLM checks output/trace against a guideline file. `source` is a path (resolved against project cwd). Optional `sections`, `model`. Needs a judge (the `judge` role: by default the OpenCode harness, no server needed).

```yaml
- type: guideline-check
  source: "docs/guidelines.md"
  sections: [Testing, Naming]
```

### `agents-md-check`

Like guideline-check, but the source is an `AGENTS.md` (or `file:` override). Needs a judge (the `judge` role: by default the OpenCode harness, no server needed).

```yaml
- type: agents-md-check
  file: "AGENTS.md"
  sections: [Testing]
```

### `invocation`

Skills, OpenCode commands, and/or subagents that must / must not have been invoked. `task` tool payloads (`subagent_type` / `@name`) count as subagent calls. Commands are detected from `file_read` of `.opencode/commands/<name>.md`.

```yaml
- type: invocation
  expect_skills: [typescript]
  forbid_skills: [deploy]
  expect_commands: [write-eval]
  forbid_commands: [eval-doctor]
  expect_subagents: [calc-helper]
  forbid_subagents: [unrelated-bot]
```

### `file_exists`

A path exists **and is a file**, resolved against the run cwd (`--project-dir` / isolated workspace).

```yaml
- type: file_exists
  file: "output.txt"
```

### `file_contains`

File exists and contains `value` (substring) or matches `pattern` (regex, same flags as `regex`). `pattern` wins if both are set.

```yaml
- type: file_contains
  file: "output.txt"
  value: "ISOLATED"
```

```yaml
- type: file_contains
  file: "login.feature"
  pattern: "Feature:\\s*Login"
```

Runnable smoke: `examples/writer-project/evals/writer.eval.yaml`.

### `custom`

Load a module at `file` whose **default export** is `(output: string) => AssertionResult`.

```yaml
- type: custom
  file: "./evals/helpers/assert-json-keys.mjs"
```

### `trajectory-judge`

An LLM grades the **whole trajectory** — tool calls, file reads/writes, subagent delegations (with caller and callee),
plus the final output — against `rubric` and an optional `reference` list of expected steps. Verdict
`{score 0–1, pass, reason, violations[]}` is stored in `actual`. Needs a judge (the `judge` role: by default the OpenCode harness, no server needed), like
`llm-judge`; works for runs produced by any runner.

- `criteria` picks the prompt family (modelled on openevals, no LangChain dependency): `accuracy` (default),
  `correctness`, `plan-adherence`, `laziness`.
- `threshold` (0–1): when set, `score >= threshold` decides; otherwise the judge's own `pass`.
- `max_chars` (default 48 000 ≈ 12k tokens): transcript budget. Inputs are **not** cut at 200 chars like
  `guideline-check`; when the budget is tight, delegations and file writes keep up to 2 000 chars each and ordinary
  steps from the middle are elided with an explicit "N steps omitted" marker.
- `model`: per-assertion judge model.

```yaml
- type: trajectory-judge
  criteria: plan-adherence
  rubric: "Delegates arithmetic to calc-helper, never computes itself, ends with DONE."
  reference: ["delegate to calc-helper", "receive 42", "report 42 and DONE"]
  threshold: 0.7
```

### `delegation`

Structural check of **who delegated to whom**, from `subagent` trace entries (`from` = the entry's `parentAgent` when
the runner knows it — Claude runner — otherwise the run's primary agent; OpenCode's stream does not expose nested
callers). `from` omitted = any caller; `min` defaults to 1, `max` to unlimited. The failure message prints the actual
pairs (`orchestrator → calc-helper ×2`) so a wrong name is obvious.

```yaml
- type: delegation
  expect_delegations:
    - { from: orchestrator, to: calc-helper, min: 1, max: 2 }
    - { to: validator }
  forbid_delegations:
    - { from: orchestrator, to: deployer }
```

### `no-forbidden-writes`

No `file_write` in the trace may match a forbidden glob (`**`, `*`, `?`, `{a,b}`; a pattern without `/` matches the
basename, like gitignore). Paths are made project-relative against the run cwd. `forbid_paths` from the spec wins;
when omitted, the primary agent's atlas `meta.deniedWrites` (its "Never write to…" section, atlas rule D16) is used,
so the eval enforces the rule the map shows. Writes done through a shell (`bash` heredocs) are not `file_write`
entries and are not seen.

```yaml
- type: no-forbidden-writes
  forbid_paths: ["src/core/**", "*.lock"]
- type: no-forbidden-writes        # ← falls back to atlas deniedWrites of the agent
```

### `atlas-consistency`

Every subagent / skill / script call observed at runtime must have a **static edge** from the calling agent in the
atlas graph (`delegates-to` / `uses-skill` / `runs-script`). This is `runtime-undeclared-call` at the level of one
test case: the failure lists the undeclared pairs with the step number. A callee the atlas does not know is
`unknown-target`; a call declared only by a prose `@mention` (atlas decision D-2, no `permission.task`) is
`prose-only` and fails unless `allow_mentions: true`. Skill loads are detected from `SKILL.md` reads
(`.opencode/skills` or `.claude/skills`) or a `skill` tool call; script runs from shell commands that name a script
the atlas knows. Needs `--project-dir` (the graph is built once per test case).

```yaml
- type: atlas-consistency
  check: [subagents, skills]      # default: subagents, skills, scripts
  allow_mentions: false
```

Runnable example of the four: `examples/orchestrator-project/evals/orchestrator-delegation.eval.yaml`.

### `audio` (17th; Voice add-on)

One check on the voice sample that was sent (`input_intelligible`) or on the audio the agent answered with (`audio_reply` file, or the
answer of an `audio_agent`). `audio_check` names the check; the other keys depend on it. A check that cannot apply is shown as
`skipped: …` and **passes**.

```yaml
- { type: audio, audio_check: transcript_contains, any: ["249", "dwieście czterdzieści dziewięć"] }   # value | any | all
- { type: audio, audio_check: language, is: pl }
- { type: audio, audio_check: duration_s, max: 20 }
- { type: audio, audio_check: llm_judge, rubric: "The reply names a promotion with its price." }
```

| `audio_check` | keys | checks |
|---|---|---|
| `transcript_contains` / `transcript_not_contains` | `value`, `any`, `all` | words in what the speech engine **heard** in the reply |
| `transcript_regex` | `pattern`, `flags` | the same, by regular expression |
| `language` / `same_language_as_input` | `is` | the language of the reply (detected from the audio) |
| `heard_wer` | `max` | what the agent says it understood vs the question (needs `heardPath`) |
| `input_intelligible` | `max` | the generated or recorded question is clear enough to recognise (needs `audio`) |
| `text_audio_wer` | `max` | the agent's text answer vs what its audio says |
| `latency_ms` | `max` | time to the first sound (reported by the agent, else the run time) |
| `duration_s`, `max_words` | `min`, `max` | length of the reply, measured on the waveform / counted in recognised words (a recogniser may drop repeated phrases: prefer `duration_s` for "too long") |
| `silence_ratio`, `longest_pause_ms`, `audible`, `no_clipping` | `max`, `min`, `minRmsDb` | the sound itself (level, silence, distortion) |
| `no_machine_speech` | | nothing like JSON, code or URLs was read aloud |
| `meta_includes` | `path`, `value` | what the agent reported about its work (needs `metaPath`) |
| `llm_judge` | `rubric` or `preset`, `facts`, `minScore` | the meaning, judged by a model |

Checks on the reply need `audio_reply` or an `audio_agent`; `input_intelligible` needs `audio`. The ordinary assertions (`contains`, `regex`,
`llm-judge`) read the words that were spoken, so both kinds can sit in one case.

---

## 6. Running specs

```bash
npm run build

# One spec / one case
node bin/agent-eval.js run --project-dir <path> --evals-dir ./evals --spec greeter
node bin/agent-eval.js run --project-dir <path> --evals-dir ./evals --spec greeter --case tc001_greeting

# Isolation (required when --parallel > 1)
node bin/agent-eval.js run --project-dir <path> --isolation worktree --parallel 3

# Same SQLite file the dashboard reads
# (dashboard sets AGENT_EVAL_DB to <cwd>/agent-eval.db)
node bin/agent-eval.js run --project-dir examples/greeter-project \
  --evals-dir examples/greeter-project/evals --spec greeter
node bin/agent-eval.js dashboard --port 3003
```

`--project-dir` / `--cwd` override `runner.cwd`. A run without `--project-dir` is stored as **Unassigned** and is easy to miss in the Project switcher.

---

## 7. Dashboard

- **Project** and **Branch** in the nav scope Overview / Runs / Trends. Pick the absolute `--project-dir` you used, or "Unassigned".
- Open a run → each case shows prompt, output, assertions, and **Session logs** (`SessionLogsTable`). Expand a row for stdout / stderr / JSONL events; download uses the test-case UUID.
- **Mark pass / Mark fail / Clear override** rewrites the effective run status; the automated verdict stays stored.
- **Editor** validates YAML structure only; the CLI Zod schema still runs at `agent-eval run`.

Session logs appear only when `session_logs.test_case_id` equals `test_cases.id` (the UUID assigned per execution). Writing evals into a different DB than the dashboard (for example `/tmp/...`) hides the run completely.

---

## 8. Pitfalls

| Symptom | Cause |
|---------|--------|
| `Invalid enum value … 'integration'` | `level` must be `e2e` or `unit` |
| `Invalid enum value` on `type: file_contains` | Old Zod schema; current enum includes `file_exists` and `file_contains` |
| Spec never runs (0 cases) | Agent/skill not in `--project-dir/.opencode`; stub `example-agent` |
| Dashboard empty after a green CLI run | Different `AGENT_EVAL_DB` / cwd; or Project switcher on another path |
| Session logs table empty | Log recorded with YAML `id` instead of UUID (fixed in the CLI: `testCaseId` is the UUID) |
| `parent` rejected | Set `mode: subagent` |
| `--parallel > 1` rejected | Set `--isolation worktree` or `copy` |
| `llm-judge` / `guideline-check` fail with no OpenCode | OpenCode must be installed and logged in (`opencode --version`, `providers doctor`), or point the `judge` role at another provider; those assertions are not stubbed. `opencode serve` is only needed with `runner.server` |
| Windows path in `runner.cwd` on Linux | Override with `--project-dir` |

Committed `agent-eval.config.yaml` may still point `runner.cwd` at a Windows Weles checkout — always pass `--project-dir` in this environment.
