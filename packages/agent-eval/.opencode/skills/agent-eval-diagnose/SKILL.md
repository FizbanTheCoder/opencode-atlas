---
name: agent-eval-diagnose
description: >-
  Find out why an eval run failed and fix the right side. Given a run id, a dashboard run URL, or the JSON of a verify
  result, classify every failed case as an eval bug, an agent/skill bug or a judge/environment problem, and propose the
  exact edit. Use when someone pastes a run URL or id, asks why an assertion failed or why the pass rate is low, or wants
  a failing eval or skill repaired.
---
<!-- agent-eval-pack 0.1.0 3db76c194c8f 75b38103 -->

# Diagnosing a failed eval run

An eval fails for one of three reasons, and the fix lives in a different place for each. Your job is to say which, with evidence, and
only then to propose an edit. **Do not edit anything before the user confirms**, and never "fix" a failure by weakening an assertion
unless the assertion is really wrong.

Setup: CLI `agent-eval`, dashboard http://127.0.0.1:3003, database `./agent-eval.db` (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)).

## 1. Get the run

Accept: a run id (a UUID, or `voice-…` for a run of a spoken eval), a dashboard URL (`http://127.0.0.1:3003/runs/<id>`), a list of them, or the JSON
printed by `agent-eval verify --json`.

- Dashboard API (needs `agent-eval dashboard` running): `GET http://127.0.0.1:3003/api/runs/<id>`. It returns the run with `eval_spec`, `agent`,
  `project_path` and `testCases[]` (`case_id`, `status`, `prompt`, `output`, `assertions[]` with `type`, `expected`, `actual`, `passed`,
  `message`). If the dashboard is not running, say so and use the CLI instead.
- CLI: `agent-eval history --limit 10` to find the id, `agent-eval compare <baseline> <current>` to see what changed between two runs.
- A `verify --json` result already holds `suites[].cases[]` with `failedAssertions` and `outputPreview`.

For a case with audio (spoken question / spoken answer) the case view of the dashboard plays both; `GET http://127.0.0.1:3003/api/test-cases/<case id>/audio`
returns what was said and what was heard.

## 2. Find the files

From the run: `eval_spec` (the spec's file name stem) and `project_path`. Read
`<evals dir>/<eval_spec>.eval.yaml` (default `<project>/evals`, or the project's `evalsDir` in `agent-eval.projects.json`) and the definition
that was tested: `<project>/.opencode/agents/<agent>.md`, `skills/<name>/SKILL.md` or `commands/<name>.md`. Say plainly if one is missing.

## 3. Classify every failed case (`status` is not `pass`, or an assertion has `passed: false`)

**eval-bug** — the assertion is wrong or too strict and the answer looks right:
- the answer satisfies the prompt but a `regex` / `contains` rejects an equally valid wording or format;
- the expected value contradicts other cases or the skill's own instructions;
- the assertion needs a flag it does not support (`regex` honours only a leading `(?i)`).

**agent-bug** (or **skill-bug**) — the answer violates the definition:
- it skips a required step, calls a forbidden tool, edits files it should not, uses the wrong format or language;
- the instructions are ambiguous and the model always picks the wrong reading (then the fix is the instruction, not the eval).

**judge-env** — nothing can be concluded about the agent:
- an `llm-judge` / `guideline-check` could not produce a verdict ("could not parse a JSON verdict", timeout, connection, `provider.auth: API key
  has expired`);
- `status: error` / `timeout` with no assertions: the run did not happen (OpenCode missing, key expired, runner timeout).
  Fix the environment (`agent-eval providers doctor`), then re-run before judging anything.

For a spoken eval add one more suspect: **the recogniser**. Transcripts come from a speech recogniser and can mishear (a different word, a
dropped repeated phrase). Listen to the audio before blaming the agent or the assertion.

For each case write: `case_id`, the classification, a confidence (high / medium / low), the **evidence** (which assertion, what was expected,
what the output was) and the proposed edit (file and the exact change).

## 4. Report, then ask

Print a report: a table of cases (status, classification, one line why), then the proposed edits grouped by file. Ask which to apply. Apply
only what was approved, then re-run the **same selection** with the `agent-eval-verify` skill and report the numbers. At most three attempts.

## Rules

- Evidence first: quote the failed assertion and the relevant part of the output.
- One cause per case; if two are plausible, say so and propose the cheaper check first.
- A flaky case (passes on a re-run) is a finding on its own: propose `repeats` + `pass_threshold`, not a looser assertion.
- Never delete a failing case to get green.
