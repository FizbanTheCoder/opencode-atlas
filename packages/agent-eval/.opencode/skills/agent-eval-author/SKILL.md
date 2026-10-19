---
name: agent-eval-author
description: >-
  Write good agent-eval evals for an OpenCode agent, skill or command, following our structure: discover the target,
  choose the mode, design happy-path and foil cases, write the spec, validate it, run it, review it. Use when someone
  asks to "write evals", "add a test for agent X", "cover skill Y", "generate an eval suite", or to repair an eval that
  is green for the wrong reason.
---
<!-- agent-eval-pack 0.1.0 afd73d127883 ec953b68 -->

# Writing evals that mean something

Your deliverable is a `*.eval.yaml` file **that has been run** and whose verdicts you can defend. A YAML draft handed over unrun is not a
deliverable. The field contract is in the `agent-eval-spec` skill (and its `references/cookbook.md`); running and regressions are in
`agent-eval-verify`. Spoken evals (a question as audio, an answer as audio) are in `agent-eval-voice`.

Setup: CLI `agent-eval`, project `the current directory`, evals directory `./evals`, database `./agent-eval.db` (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)).

## 1. Recon the target

```bash
agent-eval map --dir .              # agents, skills, commands, who delegates to whom, lint
agent-eval map --dir . --graph      # the same as a Mermaid graph
```

Then read the definition under test: `<project>/.opencode/agents/<name>.md`, `.opencode/skills/<name>/SKILL.md` or
`.opencode/commands/<name>.md`. Extract:

- the **contract** — what it must always do (answer format, required tool calls, forbidden behaviour);
- the **failure modes** — where a weak model would cut corners;
- the **wiring** — does it delegate to a named subagent, write files, load a skill?

If `<project>/AGENTS.md` exists, its hard invariants are eval material (`agents-md-check`).

## 2. Pick the mode and the level

| Situation | `mode` | Extra |
|---|---|---|
| Normal agent, invoked directly | `standalone` | — |
| Hidden subagent, real `task` wiring | `subagent` | `parent: <orchestrator>` |
| Hidden subagent, prompt-level behaviour only | `subagent` | no `parent` (the definition is inlined) |
| Skill (`SKILL.md`) | `skill` | `skill: <name>`, `agent:` optional |
| Command (`.opencode/commands/<name>.md`) | `command` | `command: <name>`, `agent:` optional |
| A chat agent behind an audio API | any | `audio_agent:` (Voice add-on, see `agent-eval-voice`) |

`level: unit` = one narrow behaviour, cheap. `level: e2e` = the real end-to-end flow. Nothing else is valid.

## 3. Design the cases (this is the part that matters)

Aim for 3–6 cases. Every suite needs **both** directions:

- **happy path** — the agent does the thing;
- **foil / negative** — clean input where the agent must NOT invent a defect, must NOT call a forbidden tool, must NOT emit a forbidden phrase.

A suite of happy paths only passes for an agent that says "yes" to everything.

**Assertion design laws**

1. *Never assert on text that is already in the prompt.* If the prompt contains `arg1`, `contains: "arg1"` proves nothing: the model can echo
   it. Assert the **judgement the agent added**.
2. *Deterministic first, judge last.* Cheap `regex` / `contains` / `file_exists` pin the shape; one `llm-judge` pins the contract.
3. *Grade wiring with `trajectory`, `invocation` and `delegation`*, never with prose. Delegation is real only if `task` was called and the
   subagent's name shows up.
4. *Assert side effects on disk with `file_exists` / `file_contains`.* "I created the file" in the answer is not evidence.
5. *Write regexes that a wrong answer fails.* `(?i)hello|hi` is a real assertion for a greeter; `(?i)the` is not.
6. *Disambiguate negations in rubrics*: say that "no violations found" is a PASS, so the judge does not fail on the word "violation".
7. *Mind the flag asymmetry*: `regex` honours only a leading `(?i)`; `file_contains` also `(?s)` and `(?m)`.

**`llm-judge` rubric template** (copy the shape):

```yaml
- type: llm-judge
  rubric: |
    <one sentence: what the agent was given>

    PASS only if ALL of the following are true:
    1. <observable behaviour>
    2. <observable behaviour>
    3. It does NOT <the tempting wrong answer>.

    FAIL if it only restates the input, or if <specific failure mode>.
```

Rubrics are checklists, not vibes: every clause must be checkable from the output alone.

**Flakiness**: for judged or generative behaviour use `repeats: 3` with `pass_threshold: 0.67`. Do not paper over a wrong assertion with repeats.
**Budgets**: add `metrics.token_budget` / `metrics.time_budget` so a runaway tool loop fails loudly instead of being merely slow.

## 4. Write the file

Path: `./evals/<name>.eval.yaml`, one spec per agent / skill / command. Open it with a comment that holds the exact command to
reproduce the run. Stable, descriptive ids: `tc001_flags_argN`, `tc002_approves_clean`. Tag every case (`smoke`, `happy-path`, `foil`) so
`--tag` works.

## 5. Validate cheaply, then for real

```bash
# schema + pairing + plumbing, no model (never report these results as agent quality):
agent-eval run --project-dir . --evals-dir ./evals --spec <name> --runner cli --isolation none
# one case for real, then the spec (the agent-eval-verify skill explains the verdicts):
agent-eval verify --project-dir . --evals-dir ./evals --suite <name> --case <id> --json
agent-eval verify --project-dir . --evals-dir ./evals --suite <name> --json
```

Isolation: `none` for read-only specs, `worktree` for git projects whose agent writes files, `copy` for other trees.

## 6. Repair — and know which side is wrong

Read the failure before touching the YAML. If a case fails, decide: is the **agent** wrong or the **spec**? (`agent-eval-diagnose` does this
systematically.)

| Symptom | Likely cause | Fix |
|---|---|---|
| "0 cases", "skipping …" | agent/skill not in `<project>/.opencode` | fix `--project-dir` or the `agent:` name |
| `status: error` everywhere | OpenCode missing / not logged in / timeout | `opencode --version`, `agent-eval providers doctor`, raise `runner.timeout` |
| `Invalid enum value … 'integration'` | bad `level` | `unit` or `e2e` |
| judge fails a correct answer | ambiguous rubric, or it punishes a negation | tighten the rubric, add the disambiguation clause |
| passes on an obviously wrong answer | the assertion matches a prompt echo | assert the judgement, not the input |
| flaky across repeats | real model variance | `repeats` + `pass_threshold`, or narrow the prompt |
| the dashboard shows nothing after a green run | a different `AGENT_EVAL_DB` | set it once (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)) |

**A green suite is not the goal.** Before handing a spec over ask: *would it still pass if the agent replied "looks fine"?* If yes the spec is
broken, even though it is green.

## 7. Review and report

Have the draft reviewed adversarially — the `eval-critic` agent if you can delegate, otherwise go through its checklist yourself (prompt-echo
assertions, missing foil, vague rubric, schema violations, untested wiring). Apply what it finds. Then report:

- the file written, its cases and tags;
- the exact command you ran;
- per-case status (`pass` / `fail` / `error` / `unstable`) and, for failures, whether the **agent** or the **spec** was at fault;
- what you deliberately did not cover.

## Patterns to imitate (in the agent-eval repository)

| Pattern | File |
|---|---|
| standalone smoke | `examples/greeter-project/evals/greeter.eval.yaml` |
| numeric answer | `examples/calculator-project/evals/calculator.eval.yaml` |
| files on disk + isolation | `examples/writer-project/evals/writer.eval.yaml` |
| parent delegating to a hidden subagent | `examples/orchestrator-project/evals/orchestrator.eval.yaml` |
| structural checks (delegation, writes, atlas) | `examples/orchestrator-project/evals/orchestrator-delegation.eval.yaml` |
| spoken evals against an audio API | `examples/audio-chat-project/evals/shop-assistant.eval.yaml` |
