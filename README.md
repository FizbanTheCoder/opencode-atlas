<p align="center"><img src="docs/assets/hall-of-trials.svg" alt="Hall of Trials pixel logo" width="128" height="128"></p>

# Hall of Trials

> Where your agents are mapped, put to the test and proven. *(repo: `opencode-atlas`)*

[![CI](https://github.com/FizbanTheCoder/opencode-atlas/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/FizbanTheCoder/opencode-atlas/actions/workflows/ci.yml)

The Hall of Trials is a monorepo for understanding and hardening [OpenCode](https://opencode.ai) agent configurations. Built for the solution
architect who designs multi-agent workflows (`.opencode/agents`, `skills`, `commands`) and needs to see, on one map:

- **what the prompts declare** — static dependency graph with evidence per edge and a lint of structural problems
  (`packages/atlas`),
- **what really happens** — runtime invocations and eval results recorded by `agent-eval` (`packages/agent-eval`),
- **what is (not) covered by evals** — coverage overlay, `eval-failing` / `declared-never-invoked` /
  `runtime-undeclared-call` signals, an interactive dashboard map.

| Package | Role | Docs |
|---|---|---|
| `packages/atlas` | `atlas scan \| lint \| render (d2, mermaid, obsidian, json) \| diff \| watch \| enrich (LLM) \| overlay \| coverage` | [README](packages/atlas/README.md), [conventions](docs/conventions.md) |
| `packages/agent-eval` | YAML evals for OpenCode (1.x and 2.x) / GitHub Copilot / Claude Code agents, SQLite results, `verify` (run evals and regression checks, with an OpenCode skill that does it for you), analysis of recorded sessions (findings, savings advice, eval drafts), optional **Voice** add-on and audio in evals (speak to an agent, check what it says back), ready-made **skills, agents and commands for OpenCode and Claude Code** (`agent-eval skill install`: write evals our way, run them, diagnose a failed run), `export-atlas`, Next.js dashboard with the atlas map | [README](packages/agent-eval/README.md), [YAML cookbook](packages/agent-eval/README2.md), [Voice add-on](docs/voice-addon.md) |
| `packages/llm-providers` | one library for every LLM call (credentials, providers, usage) | [README](packages/llm-providers/README.md) |

## Quick start

```bash
pnpm install --frozen-lockfile && pnpm build && pnpm test      # no C/C++ toolchain needed
pnpm agent-eval --version                                       # the CLI; the file is packages/agent-eval/bin/agent-eval.js

# static map + lint of any project with .opencode/
cd packages/atlas
node bin/atlas.js lint  C:/path/to/project
node bin/atlas.js render C:/path/to/project --format mermaid --out ../../out/map.mmd

# run evals, export what happened, overlay it on the map
cd ../agent-eval
node bin/agent-eval.js run --project-dir examples/orchestrator-project --evals-dir examples/orchestrator-project/evals --runner opencode
node bin/agent-eval.js export-atlas --project examples/orchestrator-project --out ../../out/atlas-runtime.json
cd ../atlas
node bin/atlas.js scan     ../agent-eval/examples/orchestrator-project --out ../../out/g.json
node bin/atlas.js overlay  ../../out/g.json ../../out/atlas-runtime.json --out ../../out/g.rt.json
node bin/atlas.js coverage ../../out/g.rt.json --format md

# dashboard with the interactive map (http://localhost:3003/map)
cd ../agent-eval && node bin/agent-eval.js dashboard --port 3003
```

Run the CLIs from the repository root as `pnpm agent-eval …` / `pnpm atlas …` / `pnpm dashboard …`, or with their package path
(`node packages/agent-eval/bin/agent-eval.js …`) — **not** `node bin/agent-eval.js` in the root (`Cannot find module`).

Requirements: Node ≥ 22.13 (22 LTS or 24), pnpm 11 (Corepack: `corepack enable`). Windows 11 and Linux (Ubuntu) were run from a
fresh clone — install, build, tests, demo and dashboard — on 2026-10-19; macOS is expected to work (prebuilt binaries exist) but is
not covered. OpenCode (optional, only to run evals or import sessions by id): 1.x and 2.x. Step-by-step setup, configurations and
troubleshooting: [docs/SETUP.md](docs/SETUP.md) ([po polsku](docs/SETUP.pl.md)).

## Credentials & models

Every LLM call made by atlas (`enrich`) or agent-eval (`runner`, `judge`, `generate`) goes through
[`packages/llm-providers`](packages/llm-providers/README.md): one library, **separate settings per tool**. Credentials can
come from the harness you already use (OpenCode's `auth.json`, Claude Code's login — no API key at all), an env var, a
key file, or (discouraged) an inline value; providers: `anthropic`, `opencode`, `claude-code`, `openrouter`, `opencode-zen`,
any OpenAI-compatible endpoint. Settings are layered (built-in → `~/.config/<tool>/…llm.yaml` → `<project>/.<tool>/…llm.yaml`
→ env → flags) and every value shows where it came from.

```bash
node packages/atlas/bin/atlas.js providers list          # atlas: roles enrich, group-suggest
node packages/agent-eval/bin/agent-eval.js providers list  # agent-eval: roles runner, judge, generate
node packages/atlas/bin/atlas.js providers set --role enrich --provider opencode --scope user   # enrich on OpenCode tokens
node packages/atlas/bin/atlas.js providers test
node packages/atlas/bin/atlas.js providers usage --all-tools   # tokens + cost per tool/role/provider/model
```

Dashboard: `/settings/providers` (sections Atlas / Agent-eval: credential status, test, model dropdown, save to the
project or user file) and the "LLM usage (7 days)" tile on the overview. Keys are masked everywhere (`sk-…abcd`) and
never written to graphs, exports or logs — `providers doctor --scan graph.json` checks.

## How work is organised

- **`docs/PLAN-next.md` — start here to resume work**: current state, resume checklist, prioritised backlog (S12+), pending decisions, verification checklist, known pitfalls.
- `docs/PLAN-parallel.md` — decisions (D-1..D-12), work streams (S1..S11) with statuses, contracts between packages, merge order.
- `docs/tasks/*.md` — self-contained briefs for each stream; the worker's **Status** section is the report.
- `docs/REPORT-*.md` — session reports with verified facts and restore points (git tags).
- `docs/research/` — evaluations of third-party tools (openevals, graphify).

License: MIT.
