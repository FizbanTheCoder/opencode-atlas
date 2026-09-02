# `.opencode/` — the eval-authoring crew

OpenCode agents that operate **agent-eval** itself. Loaded by OpenCode when this
repo is the working directory, and discoverable by
`node bin/agent-eval.js map --dir .`.

## Contents

| Path | Kind | Purpose |
|------|------|---------|
| `agents/eval-writer.md` | primary agent | Discovers a project's agents/skills, drafts `*.eval.yaml`, validates, runs, repairs, reports |
| `agents/eval-critic.md` | subagent | Adversarial review of a drafted spec; returns a verdict and numbered defects, never rewrites |
| `skills/agent-eval-spec/SKILL.md` | skill | The full spec contract: every field, all 12 assertion types, the three modes, CLI flags, pitfalls |
| `commands/write-eval.md` | command | `/write-eval <agent-or-skill> [project-dir]` — the full author→run→review loop |
| `commands/run-eval.md` | command | `/run-eval <spec> [project-dir] [case-id]` — run and explain every failure |
| `commands/eval-doctor.md` | command | Diagnose skipped specs, `error` statuses, and runs missing from the dashboard |

`eval-writer` delegates to `eval-critic` through the `task` tool, which is the
same wiring the specs below assert.

## Using it

```bash
npm run build
opencode serve --port 4096
opencode            # then: /write-eval greeter examples/greeter-project
```

The agent works against **any** project that has a `.opencode/` directory —
point it at a product repo and it writes specs into that repo's `evals/`.

## Evaluating the crew itself

Both agents are covered by specs in this repo's `evals/`:

```bash
# eval-writer: schema knowledge, real file output, review judgement (2 foils)
node bin/agent-eval.js run --project-dir . --evals-dir ./evals \
  --spec eval-writer --case tc001_explains_schema --isolation none

# eval-critic: reached via parent delegation (task -> @eval-critic)
node bin/agent-eval.js run --project-dir . --evals-dir ./evals \
  --spec eval-critic --isolation none
```

`evals/eval-writer.eval.yaml` case `tc002_writes_runnable_spec` writes a file, so
the full spec needs `--isolation worktree` (commit `.opencode/` first — a
worktree only contains committed files) or `--isolation copy` on a dirty tree.

Results:

```bash
node bin/agent-eval.js dashboard --port 3003   # same cwd as the run
```

## Conventions this repo enforces

- `.opencode/agents/<name>.md` (plural), `.opencode/skills/<name>/SKILL.md`,
  `.opencode/commands/<name>.md` — that is what `src/discovery/scanner.ts`
  scans and what the runners read.
- A spec whose `agent:` / `skill:` is absent from the `--project-dir` is skipped
  silently.
- `level:` accepts only `e2e` and `unit`; one invalid file aborts loading of the
  whole evals directory.
