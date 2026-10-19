# `.opencode/` — the eval-authoring crew (generated)

The skills, agents and commands that operate **agent-eval** itself, loaded by OpenCode when this package is the working directory and
discoverable by `agent-eval map --dir .`.

> **Do not edit these files.** They are the output of the agent-eval pack (`../pack/`), one source that is also installed for Claude Code and
> into any project (`agent-eval skill install`). Change the source, then `pnpm --filter agent-eval skills:sync` and commit; a test
> (`tests/pack/dev-copy.test.ts`) fails when this folder drifts from the pack, and `skills:check` validates the pack against the code.

## Contents

| Path | Kind | Purpose |
|------|------|---------|
| `agents/eval-writer.md` | primary agent | Discovers a project's agents/skills, drafts `*.eval.yaml`, validates, runs, repairs, reports |
| `agents/eval-critic.md` | subagent | Adversarial review of a drafted spec; returns a verdict and numbered defects, never rewrites |
| `skills/agent-eval-spec/` | skill | The spec contract and house rules; `references/cookbook.md` is `README2.md` (all fields, all 17 assertion types) |
| `skills/agent-eval-author/` | skill | The workflow of writing evals that mean something |
| `skills/agent-eval-verify/` | skill | Run evals and check regressions (`agent-eval verify`) |
| `skills/agent-eval-diagnose/` | skill | A failed run: eval bug, agent bug or judge/environment, with the fix |
| `skills/agent-eval-sessions/` | skill | Recorded sessions → findings → advice → eval drafts |
| `skills/agent-eval-voice/` | skill | Spoken evals (Voice add-on) |
| `skills/agent-eval-skill-kit/` | skill | How to add or change an item of the pack |
| `commands/` | commands | `/write-eval`, `/verify-evals`, `/diagnose-run`, `/eval-doctor` |

`eval-writer` delegates to `eval-critic` through the `task` tool, which is the same wiring the evals below assert.
The commands in these files are written `agent-eval …` (this copy is portable: no path of any machine): put the CLI on `PATH` or define the
alias from `docs/SETUP.md`.

## Using it

```bash
pnpm install --frozen-lockfile && pnpm build     # once, in the repository
opencode                                         # in packages/agent-eval, then: /write-eval greeter examples/greeter-project
```

The agent works against **any** project that has a `.opencode/` directory: point it at a product repo and it writes specs into that repo's
`evals/`. Real model runs need OpenCode installed and logged in (`opencode --version`); no `opencode serve` is needed.

## Evaluating the crew itself

Both agents are covered by specs in this package's `evals/`:

```bash
# eval-writer: schema knowledge, real file output, review judgement (2 foils)
node bin/agent-eval.js run --project-dir . --evals-dir ./evals \
  --spec eval-writer --case tc001_explains_schema --isolation none
# eval-critic: reached via parent delegation (task -> @eval-critic)
node bin/agent-eval.js run --project-dir . --evals-dir ./evals \
  --spec eval-critic --isolation none
```

`evals/eval-writer.eval.yaml` case `tc002_writes_runnable_spec` writes a file, so the full spec needs `--isolation worktree` (commit
`.opencode/` first: a worktree only contains committed files) or `--isolation copy` on a dirty tree.

Results: `node bin/agent-eval.js dashboard --port 3003` (same working directory as the run, or the same `AGENT_EVAL_DB`).

## Conventions this repo enforces

- `.opencode/agents/<name>.md` (plural), `.opencode/skills/<name>/SKILL.md`, `.opencode/commands/<name>.md`: that is what
  `src/discovery/scanner.ts` scans and what the runners read.
- A spec whose `agent:` / `skill:` is absent from the `--project-dir` is skipped silently.
- `level:` accepts only `e2e` and `unit`; one invalid file aborts loading of the whole evals directory.
