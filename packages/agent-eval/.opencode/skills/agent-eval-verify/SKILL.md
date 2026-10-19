---
name: agent-eval-verify
description: >-
  Run the project's evals with agent-eval and tell whether they pass and whether a fix broke anything that passed before.
  Use right after you create or edit an eval (to run it), and after you change an agent, skill, command or prompt
  (regression check).
---
<!-- agent-eval-pack 0.1.0 6f5978561273 df0500f2 -->

# Running evals with agent-eval

Use this skill in two situations:

1. **You just wrote or changed an eval** (a `*.eval.yaml` file in the evals directory): run it and see whether it passes.
2. **You just fixed something** (an agent, skill, command, prompt or tool): run the evals that cover it and check that nothing that
   passed before stopped passing (a *regression*).

Do not run the whole suite for a small change: it is slow and costs tokens. Choose the narrowest selection below.

## Setup

| What | Value |
|---|---|
| CLI | `agent-eval` |
| Project under test | `the current directory` |
| Evals directory | `./evals` |
| Eval database (baselines live here) | `./agent-eval.db` |

Set the database once per shell so baselines are found whatever directory you are in: set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`).

Every command below prints **one JSON document** on stdout and sets the exit code:
`0` everything passes · `1` a case fails or regressed · `2` the evals could not run / nothing selected / bad usage.

## 1. After writing or editing an eval — run it

```
agent-eval verify --project-dir . --evals-dir ./evals --json --changed
```

`--changed` selects the eval files that are new or modified in git. If the evals directory is not in git, name the file with
`--suite <file-name-without-.eval.yaml>`. Add `--case <id>` (with `--suite`) to run one test case while you refine it. To see what would run
without running anything: add `--list`.

## 2. After a fix — regression check

Run the eval files that cover what you changed (the agent / skill name is usually in the file name):

```
agent-eval verify --project-dir . --evals-dir ./evals --json --suite <name>
agent-eval verify --project-dir . --evals-dir ./evals --json --suite <name-one> --suite <name-two>
```

The result is compared with the previous run of the same eval file (`--baseline last`, the default). Use `--baseline last-pass` to compare
with the last run that passed, which is stricter when the previous run was already red. Before a bigger change is merged you may run
everything with `--all` (tell the user first: it can take long). Select by tag with `--tag <tag>`.

## Reading the result

`verdict` is one of:

| verdict | meaning | what to do |
|---|---|---|
| `pass` | everything selected passes, nothing regressed | report it, done |
| `regression` | a case that passed before fails now | your change broke it: fix the change, not the eval |
| `fail` | no regression, but a case does not pass (a new eval not passing yet, or one that was already failing) | decide whether the agent or the eval is wrong (the `agent-eval-diagnose` skill does this) |
| `error` | the evals could not run (runner error, timeout, nothing recorded) | says nothing about the agent: see "When it cannot run" |

Per case (`suites[].cases[]`): `change` is `regression`, `fixed`, `new`, `still-failing` or `pass`; `failedAssertions` lists what was
expected and what happened; `outputPreview` is the beginning of what the agent actually answered. `flags` mention a big jump in tokens
or time against the baseline: report them, they do not change the verdict. `next` in the output repeats the advice.

## Rules

- **Never weaken an eval just to make it pass.** Change an expectation only when it is wrong (it asserts something the agent was never
  supposed to do, or it is vaguer than what you meant), and say so in your report.
- A regression is fixed in the agent / skill / prompt you changed. If you cannot tell which change did it, look at `git diff`.
- After each fix run the same selection again. **At most three attempts**; then stop and report what still fails and what you tried.
- Do not edit files under the project's `.opencode/` that you were not asked to change in order to get a green result.
- Evals call a model and cost tokens. Do not repeat a run without having changed something.
- Quote the numbers in your report: how many cases passed, which regressed, which were fixed.

## When it cannot run (verdict `error`)

- Exit code `2` with `problems` naming a missing evals directory or an unknown file: fix the path or the file name.
- `the run of … exited with code …`: run `agent-eval providers doctor` and make sure the `opencode` CLI works (`opencode --version`, logged in; an
  expired key shows as `provider.auth`); then retry once. No `opencode serve` is needed.
- `no run was recorded`: the run failed before it stored anything; read the lines the command printed on stderr.

## Looking at older results

`agent-eval history --limit 10` lists runs; `agent-eval compare <baselineRunId> <currentRunId>` compares two. The dashboard
(`agent-eval dashboard --prod --port 3003`, then http://127.0.0.1:3003) shows the same runs with every assertion.
