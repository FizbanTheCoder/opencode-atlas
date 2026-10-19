# Setup guide — running opencode-atlas / agent-eval on another machine

*(Po polsku: [SETUP.pl.md](SETUP.pl.md).)*

This guide takes you from an empty machine to a working installation, then walks through the configurations people actually
use. Every step was exercised on a clean clone with an empty home directory (see [§12 Verification](#12-how-this-guide-was-verified)).

**What you get**

| Piece | What it is | You use it for |
|---|---|---|
| `agent-eval` CLI | `node packages/agent-eval/bin/agent-eval.js …` | run evals, analyse recorded sessions (`sessions …`), providers |
| Dashboard | local web app (Next.js) on `127.0.0.1:<port>` | runs, map of the agents, **Sessions** analysis, settings |
| `atlas` CLI | `node packages/atlas/bin/atlas.js …` | static map / lint of a `.opencode/` project |

> **Session analysis needs no LLM, no API key and no OpenCode.** You can import exported sessions and get findings,
> comparisons, eval drafts and fix prompts on a machine that has nothing but Node. Models are only needed for *running* evals
> and for the optional "double-check with a model" button.

---

## 1. Requirements

| Needed | Version | Notes |
|---|---|---|
| **Node.js** | **22.13 or newer** (22 LTS or 24) | The repo uses pnpm 11, which refuses to start on older Node. Node 20 does **not** work for installing from source. Check: `node -v` |
| **pnpm** | **11.1.1** (pinned in `package.json`) | Easiest through Corepack, see §2. Check: `pnpm -v` |
| **git** | any recent | for `git clone`; evals with `isolation: worktree` also use it |
| Disk / RAM | ~1 GB disk, ≥ 2 GB free RAM | the first production build of the dashboard is the heavy step (about 2 minutes) |
| **OpenCode CLI** | optional | only to *run* evals, to import a session by id (`opencode export`), or to use the default `judge` model without an API key |
| `d2` | optional | only for `atlas render --format d2` |
| C/C++ build tools | only if no prebuilt binary matches | `better-sqlite3` ships prebuilt binaries for Windows / macOS / Linux on current Node versions, so normally nothing is compiled. If `pnpm install` fails in `better-sqlite3`, see §10 |

Operating systems: **Windows 11** (used daily by the author), **Linux** (Ubuntu in CI), **macOS** (code is cross-platform;
not covered by CI).

## 2. Install

### Windows (PowerShell)

```powershell
# 1. Node 22.13+ : https://nodejs.org (LTS) or  winget install OpenJS.NodeJS.LTS
node -v                       # v22.13.0 or newer

# 2. pnpm 11.1.1 — either Corepack ...
corepack enable               # may need an elevated PowerShell if Node is in Program Files
# ... or, if that is not allowed:
npm install -g pnpm@11.1.1

# 3. get the code and build
git clone https://github.com/FizbanTheCoder/opencode-atlas.git
cd opencode-atlas
pnpm install --frozen-lockfile
pnpm build
```

### Linux / macOS

```bash
node -v                       # v22.13.0 or newer (nvm: `nvm install 22`, brew: `brew install node@22`)
corepack enable               # or: npm install -g pnpm@11.1.1   (sudo if the global prefix is system-wide)
git clone https://github.com/FizbanTheCoder/opencode-atlas.git
cd opencode-atlas
pnpm install --frozen-lockfile
pnpm build
```

If the repository is private, clone with whatever credentials you normally use (`gh auth login`, an SSH key, a token).

### Check the installation

```bash
node packages/agent-eval/bin/agent-eval.js --version
node packages/agent-eval/bin/agent-eval.js sessions --help
pnpm test                     # optional, ~3 minutes; one timing-sensitive test may fail on a heavily loaded machine
```

Tip: define a shell alias for the long form, e.g. `alias agent-eval='node /abs/path/opencode-atlas/packages/agent-eval/bin/agent-eval.js'`
(PowerShell: add `function agent-eval { node C:\abs\path\opencode-atlas\packages\agent-eval\bin\agent-eval.js @args }` to `$PROFILE`).
The examples below use the long form, which always works.

## 3. Start the dashboard

```bash
# from the repository root (any directory works)
node packages/agent-eval/bin/agent-eval.js dashboard --prod --port 3003
# or: pnpm dashboard --prod --port 3003
```

* The **first** `--prod` start runs `next build` (about 2 minutes) and prints progress. Later starts take seconds; the build
  is repeated automatically when sources changed (after `git pull`).
* Without `--prod` it runs a development server (slower, grows over time) — use it only when changing the dashboard.
* Open <http://127.0.0.1:3003>. Stop it with `Ctrl+C`.
* **Security:** the dashboard listens on `127.0.0.1` only and has **no authentication**. Do not publish the port. For remote
  use, see §7.

### Add your project (first run)

The dashboard only touches projects you add explicitly (an allowlist).

1. Open **Sessions** (or Map / Editor) — with no project selected a box *"Add the folder that contains your `.opencode/`"*
   appears.
2. Type the **absolute path** of the project (the folder that contains `.opencode/`), optionally a name, press **Add**.
   Use forward slashes on Windows if you like (`C:/work/my-project`).
3. The project is saved in `agent-eval.projects.json` and selected in the selector at the top right.

Settings (⚙, top right) show which LLM providers and models are used for each role and let you change them.

## 4. Where data lives (important if you use the CLI **and** the dashboard)

Everything is stored **relative to the directory the data belongs to**, so the CLI and the dashboard must agree on one place.
The rule that always works: **set `AGENT_EVAL_DB` once** (shell profile / system environment) to an absolute path; the other
files follow it.

| What | Default location | Override |
|---|---|---|
| Eval database (SQLite) | `./agent-eval.db` in the **current directory** of the command | `AGENT_EVAL_DB=/abs/path/agent-eval.db` |
| Project allowlist | `agent-eval.projects.json` next to the DB | `AGENT_EVAL_PROJECTS=/abs/path/file.json` |
| Imported sessions | `agent-eval.sessions/` next to the DB | `AGENT_EVAL_SESSIONS=/abs/dir` |
| LLM settings (user) | `~/.config/agent-eval/agent-eval.llm.yaml` (Windows: `C:\Users\<you>\.config\…`) | `XDG_CONFIG_HOME` |
| LLM settings (project) | `<project>/.agent-eval/agent-eval.llm.yaml` or `llm:` in `agent-eval.config.yaml` | — |
| LLM usage log | `~/.config/opencode-atlas/usage.jsonl` | `LLM_USAGE_LOG` |
| Dashboard build | `packages/agent-eval/src/dashboard/.next` | delete to force a rebuild |

Two practical consequences:

* Run CLI commands and the dashboard from the **same directory** (the repo's `packages/agent-eval`, or via the root scripts
  `pnpm agent-eval …` / `pnpm dashboard …`), **or** set `AGENT_EVAL_DB`. Otherwise `sessions import` writes to one store and the
  dashboard reads another, and the Sessions page looks empty.
* Imported sessions are filed under a key derived from the **absolute path of the project**. Moving the data folder to
  another machine where the project lives at a different path makes the sessions invisible there — simply import the export
  files again (takes seconds).

Nothing is ever written into the analysed project, except when you explicitly write eval drafts or stubs (see §6, read-only
projects).

## 5. Getting sessions in

Session analysis works on **exports** of OpenCode sessions:

| Source | How | Quality |
|---|---|---|
| `opencode export <sessionId> > session.json` (run on the machine where OpenCode ran) | JSON with tokens, cost, timings, tool inputs, child-session ids | **best** |
| TUI markdown export (`/export` in OpenCode, saved as `.md`) | readable, no token counts / timings — numbers are estimated and shown with `~` | good |
| **Import by id** (`sessions import --id ses_…`, or the field in the dashboard) | runs the local `opencode export` for the session **and its subagent sessions** | best, needs `opencode` on `PATH` |

Do **not** use `opencode export --sanitize`: it blanks tool inputs and metadata, so the structure cannot be rebuilt.

**Add a whole set at once** (a main session and its subagents, any order, any depth): in the dashboard use **Add a set of files**
or **Add a folder** on the Sessions page (optionally a set name); in the CLI:

```bash
node packages/agent-eval/bin/agent-eval.js sessions import path/to/folder --set "run 1" --project /abs/path/to/project
```

The tree agent → subagents → their subagents is rebuilt automatically (child ids in the exports, `parentID`, or the title
"… (@agent subagent)" plus the delegation time). What cannot be placed unambiguously is reported, never guessed — attach it
by hand ("Make subagent of…" or `sessions attach <child> <parent>`).

### 5a. Missing subagent sessions, folding, export, savings advice

* **Missing subagent sessions.** When a session points to a child that is not stored, the row shows "N not imported" and a **fetch**
  button; above the list there is **Fetch N missing subagent session(s)**. The tool pulls the missing ones itself, level by level,
  with the local `opencode export <id>` (read-only; at most 40 sessions per click). CLI: `sessions fetch-missing [--list]`. Needs
  `opencode` on `PATH` and the sessions present in the local OpenCode.
* **Folding.** Every session with children has a ▼ / ▶ button, plus **Fold all** / **Unfold all**. With more than 3 main sessions
  they start folded; the state is remembered in the browser.
* **Export as ZIP (md).** Tick main sessions and click **Export N as ZIP (md)**: per session a folder with a tree overview, one
  Markdown file per session and `analysis.md`. CLI: `sessions export <ids…> --out sessions.zip [--no-analysis]`.
* **Savings and speed.** The analysis has a **Savings & speed** card: suggestions (merge repeated calls, start independent
  delegations together, shrink the fixed context …) with the gain as a **range**, a confidence and cautions. CLI:
  `sessions advice [ids] [--prices prices.json]`. A price table is optional (§6, `sessionPrices`).

### Smoke test with the bundled demo (2 minutes, no OpenCode, no network)

```bash
cd packages/agent-eval            # keeps CLI and dashboard on the same data (see §4)
node bin/agent-eval.js sessions import examples/sessions-demo --set demo --project examples/orchestrator-project
node bin/agent-eval.js sessions analyze --project examples/orchestrator-project
node bin/agent-eval.js sessions fix-prompt --project examples/orchestrator-project --format issue
```

You should see a tree of 2 sessions (an orchestrator and a `calc-helper` subagent) and findings such as *Reply to the user is
raw JSON*, *User had to ask "what?"*, *Script failed* and *Retried a failing call unchanged*. Then add
`examples/orchestrator-project` as a project in the dashboard and open **Sessions**.

## 6. Configurations

All per-project options live in `agent-eval.projects.json` (the file the dashboard writes when you add a project). Edit it while
the dashboard is stopped, or use the dashboard for name/path and edit the rest by hand:

```json
[
  {
    "id": "…",
    "name": "my-project",
    "path": "C:/work/my-project",
    "readOnly": false,
    "evalsDir": "C:/work/my-project-evals",
    "atlasConfig": "C:/work/my-project-evals/atlas.config.mjs",
    "sessionThresholds": { "largeToolOutputChars": 50000, "slowTurnMs": 120000, "reworkRounds": 3, "idleGapMs": 600000, "fanout": 8 },
    "sessionPrices": { "my-model-id": { "input": 1.0, "output": 4.0, "cacheRead": 0.1 }, "cheaper-model-id": { "input": 0.2, "output": 0.8 } },
    "sessionExpect": {
      "validateAfterWrite": { "validators": ["gauge-spec-validator", "gauge validate"] },
      "stages": ["PLAN", "CHECKPOINT_A", "CHECKPOINT_B", "DONE"],
      "mineInstructions": true,
      "agents": {
        "orchestrator": { "requireSkills": ["guard"], "requireDelegations": ["team/validator"], "forbidTools": ["bash"] }
      }
    }
  }
]
```

| Key | Meaning |
|---|---|
| `path` | absolute path of the project (folder with `.opencode/`) — must match what you select exactly |
| `readOnly` | the dashboard never writes into the project (stubs, drafts) |
| `evalsDir` | where the project's `*.eval.yaml` live when they are kept **outside** the repo (absolute, or relative to `path`); drafts from session analysis go to `<evalsDir>/drafts/` |
| `atlasConfig` | atlas config kept outside the repo (groups, lint severities) |
| `sessionThresholds` | overrides of the rule thresholds (unknown / invalid keys are reported, never applied) |
| `sessionExpect` | expected behaviour: stage order, required skills / delegations / tools per agent, forbidden tools, `validateAfterWrite` (validator agent / tool / shell-command text that must follow the last write) |
| `sessionPrices` | optional price table, USD per million tokens per model id (`input`, `output`, optional `cacheRead`); without it the advice speaks in tokens only, with it the `cheaper-model` suggestion can appear |

### A. Your own project, everything on one machine
Install (§2), start the dashboard (§3), add the project, import sessions (§5). Nothing else to configure.

### B. A client / read-only repository you must not modify
Mark it `readOnly: true` and keep evals and atlas config **outside**:

```json
{ "name": "client-x", "path": "D:/clients/x", "readOnly": true, "evalsDir": "D:/my-evals/client-x", "atlasConfig": "D:/my-evals/client-x/atlas.config.mjs" }
```

Optionally also set `AGENT_EVAL_READONLY_PATHS="D:/clients"` (separator `;` on Windows, `:` or `;` on Linux/macOS) so the
dashboard refuses any write under those paths regardless of the projects file. Sessions are stored in `agent-eval.sessions/`,
**not** in the client repo; eval drafts need `evalsDir` outside the repo, otherwise writing them is refused with an explanation.

### C. A machine without OpenCode (analysis only)
Copy the export files there (§5) and import them. Session analysis, comparison, triage, eval drafts and fix prompts all work.
Importing by id, running evals and the default `judge` role need OpenCode or an API key (see E).

### D. Headless server / CI (no browser)
Everything in the CLI:

```bash
node packages/agent-eval/bin/agent-eval.js sessions import ./exports --set nightly --project /srv/project
node packages/agent-eval/bin/agent-eval.js sessions analyze --project /srv/project --format md --out report.md
node packages/agent-eval/bin/agent-eval.js sessions fix-prompt --project /srv/project --format issue --out issue.md
```

Set `AGENT_EVAL_DB` so the store survives between jobs. Use `--thresholds file.json` / `--expect file.json` instead of the
projects file if you do not run the dashboard.

### E. Choosing the model for runs and the optional review
Roles: `runner` (runs the agent in evals), `judge` (LLM assertions **and** the "double-check with a model" review), `generate`.
By default all three use the **OpenCode harness** (your existing OpenCode login, no API key). To use another provider:

```bash
node packages/agent-eval/bin/agent-eval.js providers list      # what is configured, where each value comes from
node packages/agent-eval/bin/agent-eval.js providers doctor    # problems with credentials / PATH
# Anthropic API key from the environment:
export ANTHROPIC_API_KEY=sk-ant-…                              # PowerShell: $env:ANTHROPIC_API_KEY = "sk-ant-…"
node packages/agent-eval/bin/agent-eval.js providers set --role judge --provider anthropic --scope user
node packages/agent-eval/bin/agent-eval.js providers test
```

Other providers: `claude-code`, `openrouter` (`OPENROUTER_API_KEY`), `opencode-zen` (`OPENCODE_API_KEY` or `opencode auth login`),
any OpenAI-compatible endpoint. Details: [packages/llm-providers/README.md](../packages/llm-providers/README.md). The review
button always shows what it would send and to which provider/model, and sends nothing until you confirm.

### E2. Evals for a voice agent (optional add-on)
Off by default; per project. Switch it on in the dashboard (**Add-ons**) or `agent-eval voice enable --project …`, then follow
[voice-addon.md](voice-addon.md) (a one-time local speech setup: Python 3.13, ~1 GB, Polish and English voices, Whisper).

Voice samples and audio assertions also work in ordinary evals (`audio:` / `audio_reply:` / `type: audio` in a `*.eval.yaml`) when the Voice add-on is on for the project (it is off, and audio in evals is refused, otherwise); `audio_agent:` points an eval at a chat agent behind an API that takes and returns sound: README section *Audio in classic evals*, example `packages/agent-eval/examples/audio-chat-project`.

### E3. Let OpenCode run the evals itself (verify + skill)
`agent-eval skill install --project-dir <project> --evals-dir <evals> --with-command` writes an OpenCode skill (and `/verify-evals`) that tells
an agent to run an eval it has just written (`agent-eval verify --changed`) and to run the regression check after a fix
(`agent-eval verify --suite <name>`). For a read-only client project use `--global` (nothing is written into the project). Details and
the verdicts: [packages/agent-eval/README.md](../packages/agent-eval/README.md#letting-an-agent-run-the-evals-verify--opencode-skill).
Set `AGENT_EVAL_DB` (§4) so the agent's runs and the baselines live in the same database as the dashboard.

### F. OpenCode / Claude / Copilot installed in a non-standard place
```bash
export AGENT_EVAL_OPENCODE_BIN=/path/to/opencode     # Windows: $env:AGENT_EVAL_OPENCODE_BIN = "C:\tools\opencode.cmd"
# also AGENT_EVAL_CLAUDE_BIN, AGENT_EVAL_COPILOT_BIN
```

### G. Several projects, several people
* Many projects: add each one; the selector (top right) switches between them; sessions are kept per project.
* A team sharing results: share the **export files** (or a folder of them) and let everyone import — the store itself is
  tied to local absolute paths (§4). Share `agent-eval.projects.json` snippets for `sessionThresholds` / `sessionExpect` so
  everyone analyses with the same rules.

### H. Reaching the dashboard from another computer
The dashboard has no login, so do not bind it to a public address. Use an SSH tunnel:
`ssh -L 3003:127.0.0.1:3003 user@server`, then open <http://127.0.0.1:3003> locally. On a trusted private network you can put a
reverse proxy with authentication in front; the dashboard itself must stay on `127.0.0.1`.

## 7. Environment variables

| Variable | Purpose |
|---|---|
| `AGENT_EVAL_DB` | absolute path of the eval database; the projects file and the session store follow it |
| `AGENT_EVAL_PROJECTS` | absolute path of the projects allowlist file |
| `AGENT_EVAL_SESSIONS` | directory of the imported-session store |
| `AGENT_EVAL_ROOT` | set by the dashboard command (directory the projects file lives in) |
| `AGENT_EVAL_READONLY_PATHS` | paths the dashboard must never write to (`;`-separated) |
| `AGENT_EVAL_OPENCODE_BIN`, `AGENT_EVAL_CLAUDE_BIN`, `AGENT_EVAL_COPILOT_BIN` | explicit CLI binaries |
| `AGENT_EVAL_LLM_*` | override LLM settings (same shape as the settings file; see llm-providers README) |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY` | provider credentials |
| `XDG_CONFIG_HOME` | base of the user-level LLM settings (default `~/.config`) |
| `LLM_USAGE_LOG` | usage log file |
| `ATLAS_RUNTIME_FILE`, `ATLAS_MODEL` | atlas overlay input / model for `atlas enrich` |

## 8. Updating

```bash
git pull
pnpm install --frozen-lockfile
pnpm build
# restart the dashboard: Ctrl+C, then start it again (a changed source triggers the production rebuild)
```
After an update, do a hard refresh in the browser (Ctrl+Shift+R) — the old page may still be cached.

## 9. Data safety and privacy

* Session text is stored locally; secret-looking strings (API keys, tokens, passwords) are masked **on import** and the number
  of masked strings is shown per session. The original export file is not copied.
* Nothing leaves the machine unless you press **Send** in the review box or run `providers`/`run` commands that call a model.
* Delete a session with **Remove** (or `sessions rm <id>`); delete everything by removing `agent-eval.sessions/`.

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `ERR_PNPM_UNSUPPORTED_ENGINE` or "Unsupported engine" | Node older than 22.13. Install Node 22 LTS or 24 and reopen the terminal |
| `pnpm: command not found` | run `corepack enable` (elevated shell on Windows) or `npm install -g pnpm@11.1.1` |
| `corepack enable` → permission denied / EPERM | use `npm install -g pnpm@11.1.1` instead, or run the terminal as administrator once |
| `better-sqlite3` fails to install / "no prebuilt binary" | your Node/OS/arch has no prebuilt binary. Install build tools — Windows: Visual Studio Build Tools "Desktop development with C++" + Python; Linux: `build-essential python3`; macOS: `xcode-select --install` — then `pnpm install` again |
| `Dashboard not found at: …` | old version of the command; update. (Current versions find the dashboard from any directory) |
| "Failed to build the dashboard" with `EPERM … symlink` (Windows) | delete `packages/agent-eval/src/dashboard/.next/standalone` and start again; or enable Windows developer mode (symlinks without admin) |
| Port already in use (`EADDRINUSE`) | pick another port `--port 3010`, or stop the other process |
| First `--prod` start looks stuck | it is running `next build` (≈ 2 min, needs ~2 GB RAM). Wait for "Ready" |
| Page is blank / old UI after an update | hard refresh (Ctrl+Shift+R); if still old, stop the dashboard, delete `packages/agent-eval/src/dashboard/.next` and start again |
| *Not an allowlisted project directory* | the project is not added, or the path differs (slashes, trailing slash, case on Windows). Add it again in the dashboard |
| Sessions page empty although `sessions import` succeeded | CLI and dashboard use different stores (§4). Set `AGENT_EVAL_DB`, or run both from the same directory |
| Sessions imported on another machine are invisible | the store is keyed by the absolute project path (§4) — import the export files again |
| `sessions import --id` fails: `opencode` not found | install OpenCode or set `AGENT_EVAL_OPENCODE_BIN`; or export on the machine that has it and import the file |
| `unrecognised session file` | not an `opencode export` JSON or TUI markdown; or `--sanitize` was used (§5) |
| "declared but never used" findings missing | they need the project graph (`.opencode/` or `atlasConfig`) and at least two main sessions |
| Review / `judge` fails with a credential error | `providers doctor`; configure a provider (§6 E) or log in to OpenCode |
| PowerShell: scripts disabled | you do not need scripts; use the `node …` forms, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| One test fails in `pnpm test` ("job log keeps only its tail") | timing-sensitive; re-run it alone: `pnpm --filter agent-eval exec vitest run -t "job log"` |

## 11. Uninstall
Stop the dashboard, delete the cloned folder, and (optionally) `~/.config/agent-eval`, `~/.config/opencode-atlas`. The analysed
projects are untouched.

## 12. How this guide was verified
On 2026-10-06 a fresh `git clone` of `main` was installed with `pnpm install --frozen-lockfile` and built with `pnpm build`
(about 35 s and 20 s with a warm package cache) using an **empty home directory** and no `AGENT_EVAL_*` variables, then:
the CLI imported a three-level demo set (tree rebuilt automatically), analysed it and produced the fix prompt; the production
dashboard started from the clone (first start ≈ 2 min), a project was added through `/api/projects`, and the Sessions API
(batch import, analyse, fix prompt, review preview) and the pages `/`, `/sessions`, `/map`, `/runs`, `/settings/providers`
answered correctly. Not exercised: macOS, Node 20 (unsupported), installing without a package cache (network), and a real
model call.
