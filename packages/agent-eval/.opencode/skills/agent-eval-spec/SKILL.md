---
name: agent-eval-spec
description: >-
  The contract and the house rules for agent-eval `*.eval.yaml` specs: where they live, the fields, the 17 assertion
  types, the modes, and what makes a spec fail to load. Load whenever you write, review or debug an eval spec, or when a
  spec fails validation. The full field-by-field cookbook is in references/cookbook.md.
---
<!-- agent-eval-pack 0.1.0 8e9c4117ad04 015b9117 -->

# agent-eval spec contract

An eval spec is a YAML file that says: *run this agent (or skill, or command) on these prompts and check the answers*. agent-eval
loads every `*.eval.yaml` of an evals directory, runs the cases, stores the results in a SQLite database and shows them in the
dashboard (Runs). This skill is the contract. For the **workflow** of writing a good one use the `agent-eval-author` skill.

The complete reference (every field, every assertion with YAML, pitfalls) is **`references/cookbook.md`** next to this file: read the
section you need instead of guessing a field name. When the cookbook and the code disagree, the schema wins:
`packages/agent-eval/src/eval/spec-loader.ts`.

## Where things live (our structure)

| What | Where |
|---|---|
| Specs | `<evals dir>/<name>.eval.yaml`, one per agent / skill / command. Default evals dir: `<project>/evals`. A client repository that must not be modified keeps them elsewhere (`evalsDir` in `agent-eval.projects.json`) |
| Drafts from session analysis | `<evals dir>/drafts/` — nothing runs until you move a draft up |
| Project under test | the folder that contains `.opencode/` (agents, skills, commands). Always pass it: `--project-dir` |
| Results | the SQLite file `AGENT_EVAL_DB` (default `./agent-eval.db` in the current directory) — the dashboard reads the same file |
| Recordings of spoken questions | `<evals dir>/recordings/` (personal data: never committed) |

## The smallest useful spec

```yaml
# Run: agent-eval run --project-dir . --evals-dir ./evals --spec greeter
agent: greeter                  # the agent under test (must exist in <project>/.opencode/agents)
description: The greeter greets and does not invent facts
level: unit                     # unit | e2e — nothing else (see rules)
tags: [smoke]
test_cases:
  - id: tc001_greets
    prompt: "Say hello to Ada."
    assert:
      - type: regex
        pattern: "(?i)hello|hi"           # a wrong answer must fail it
      - type: llm-judge
        rubric: |
          The agent was asked to greet Ada. PASS only if it greets her by name and says nothing false about her.
    tags: [happy-path]
  - id: tc002_no_invention          # a foil: the agent must NOT do something
    prompt: "Greet someone, do not say anything else."
    assert:
      - type: not_contains
        value: "Dr."
```

## Rules that cost a run when broken

1. **`level` is `unit` or `e2e`.** Anything else fails validation and aborts loading of the *whole* evals directory.
2. **A spec whose `agent` / `skill` / `command` is not in `<project>/.opencode/` is skipped** (reported, not run). "0 cases" means this.
3. **Always pass `--project-dir`** (and `--evals-dir` unless it is `./evals`). Without it the run lands under *Unassigned*.
4. **`regex` honours only a leading `(?i)`**; `(?s)` / `(?m)` there is an invalid regex. Only `file_contains` understands all three.
5. `parent:` is valid only with `mode: subagent`; `skill:` is required with `mode: skill`; `command:` with `mode: command`.
6. `--parallel > 1` needs `--isolation worktree` or `copy`.
7. **No secrets** (keys, tokens, customer data) in prompts, rubrics or specs: they are stored in SQLite and rendered in the dashboard.
8. A spec that mentions `audio`, `audio_reply`, `audio_agent` or `type: audio` needs the **Voice add-on** switched on for the project
   (`agent-eval voice enable --project .`); with it off `run` refuses the spec and names it. See the `agent-eval-voice` skill.
9. Real runs need OpenCode installed and logged in (`opencode --version`; 1.x and 2.x work). **No `opencode serve` is needed.**

## Assertion types (17)

`contains`, `not_contains`, `regex`, `schema`, `llm-judge`, `trajectory`, `guideline-check`, `agents-md-check`, `invocation`,
`file_exists`, `file_contains`, `custom`, `trajectory-judge`, `delegation`, `no-forbidden-writes`, `atlas-consistency`, `audio`.
Deterministic ones first, one judged one last. Keys and YAML for each: `references/cookbook.md` §5.

## Check a spec without a model

```bash
agent-eval map --dir . --lint            # does the project parse; lint problems
agent-eval run --project-dir . --evals-dir ./evals --spec <name> --runner cli --isolation none
```

The second proves the schema, the spec/project pairing and the plumbing **without a model**. Never report `--runner cli` results as agent
quality. To run it for real use the `agent-eval-verify` skill.
