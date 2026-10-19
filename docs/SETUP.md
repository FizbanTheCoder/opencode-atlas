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
| **OpenCode CLI** | optional | only to *run* evals, to import a session by id (`opencode export` on OpenCode 1, `opencode session export` on OpenCode 2 — the tool detects the version), or to use the default `judge` model without an API key. OpenCode 1.x and 2.x are supported (2.0.27 was run end to end) |
| `d2` | optional | only for `atlas render --format d2` |
| C/C++ build tools | **not needed** | `better-sqlite3` ships prebuilt binaries for Windows / macOS / Linux (x64 and arm64) inside the package and this repository does not compile it, so a fresh machine without `make` / `g++` / Visual Studio installs fine. Only on a platform without a prebuilt binary: install build tools and run `pnpm rebuild better-sqlite3` (§10) |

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

### Where to run the CLI from (read this once)

The CLI file is **`packages/agent-eval/bin/agent-eval.js`**, not `bin/agent-eval.js` in the repository root. These three forms are
equivalent; use any of them:

```bash
# 1. from the repository root, with the package path (works from any directory if you give the absolute path)
node packages/agent-eval/bin/agent-eval.js --version
# 2. from the repository root, through the root script
pnpm agent-eval --version
# 3. from the package folder
cd packages/agent-eval && node bin/agent-eval.js --version
```

`node bin/agent-eval.js …` in the repository root fails with `Cannot find module '…/bin/agent-eval.js'` — that is this mistake
(§10). The same holds for atlas: `node packages/atlas/bin/atlas.js …` or `pnpm atlas …`.

### Check the installation

```bash
node packages/agent-eval/bin/agent-eval.js --version
node packages/agent-eval/bin/agent-eval.js sessions --help
pnpm test                     # optional, a few minutes; on a heavily loaded machine a test that starts the CLI may time out — run it alone to confirm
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
  is repeated automatically when sources changed (after `git pull`). On Windows the build may end with a note that copying into
  `.next/standalone` failed (symlink permission): the dashboard does not need that folder, so it is dropped and the start
  continues — nothing to do.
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
| `opencode export <sessionId> > session.json` (OpenCode 1) or `opencode session export <sessionId> > session.json` (OpenCode 2), run on the machine where OpenCode ran | JSON with tokens, cost, timings, tool inputs, child-session ids; both versions' files are read | **best** |
| TUI markdown export (`/export` in OpenCode, saved as `.md`) | readable, no token counts / timings — numbers are estimated and shown with `~` | good |
| **Import by id** (`sessions import --id ses_…`, or the field in the dashboard) | runs the local export command (the right one for your OpenCode version) for the session **and its subagent sessions** | best, needs `opencode` on `PATH` |

Do **not** use `--sanitize` with the export: it blanks tool inputs and metadata, so the structure cannot be rebuilt.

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
  with the local OpenCode export command (read-only; at most 40 sessions per click). CLI: `sessions fetch-missing [--list]`. Needs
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

Runs of voice specs (`*.voice.yaml`) are listed under **Runs** as well (runner `voice`), and the Run page can start them; in a run's case
view **Audio** plays the question that was sent and the answer that came back. `agent-eval voice sync` adds voice runs made earlier.
Your own microphone recordings are never committed (`.gitignore`): they are personal data.

### E3. Skills, agents and commands for OpenCode and Claude Code
`agent-eval skill install` installs a ready-made set that lets an agent write evals the way this repository does, run them, check for regressions
and diagnose a failed run (skills `agent-eval-spec`, `-author`, `-verify`, `-diagnose`, `-sessions`, `-voice`, `-skill-kit`; agents `eval-writer`,
`eval-critic`; commands `/write-eval`, `/verify-evals`, `/diagnose-run`, `/eval-doctor`). One source, rendered for both tools:

```bash
node packages/agent-eval/bin/agent-eval.js skill install --project-dir <project> --evals-dir <evals>    # into the project (.opencode/ and / or .claude/)
node packages/agent-eval/bin/agent-eval.js skill install --global                                      # user-level: every project, nothing written into one
node packages/agent-eval/bin/agent-eval.js skill list                                                  # what is installed where, up to date or outdated
```

`--target opencode|claude|all` chooses the tool (default: the ones whose folder already exists, else OpenCode); `--update` refreshes after `git pull`.
A read-only client project gets nothing written into it (use `--global`). Start a new session afterwards: the tools read skills, agents and commands
when they start. Set `AGENT_EVAL_DB` (§4) so what the agent runs and the baselines live in the same database as the dashboard. To add or change a skill:
the `agent-eval-skill-kit` skill and `agent-eval skill new` / `skill check`. Details: [packages/agent-eval/README.md](../packages/agent-eval/README.md#letting-an-agent-run-the-evals-verify--opencode-skill).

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
| `AGENT_EVAL_OPENCODE_MAJOR` | `1` or `2`: force the OpenCode command line instead of detecting it with `opencode --version` |
| `AGENT_EVAL_CLAUDE_PERMISSION_MODE` | permission mode of the Claude Code runner (default `bypassPermissions`) |
| `AGENT_EVAL_SPEECH` | speech engine for audio in evals: `local` (default), `mock`, `openai` (opt-in); otherwise the Voice add-on's `provider` |
| `VOICE_LAB_HOME` | where the local speech stack lives (Python venv, voices, models, kept eval audio); default `~/src/voice-lab` |
| `VOICE_PYTHON` | Python of the local speech stack, if not the one in `VOICE_LAB_HOME/venv` |
| `AGENT_EVAL_VOICE` | directory of the Voice add-on's run reports (default: beside the DB, `agent-eval.voice/`) |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | only for the opt-in `openai` speech engine (sends audio and text to a third party) |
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
| `gyp ERR! … not found: make` while installing `better-sqlite3` | an older checkout that still compiled it. `git pull` (the repository no longer compiles it; a prebuilt binary ships in the package), then `pnpm install --frozen-lockfile` |
| `Could not locate the bindings file` / "no prebuilt binary" when starting | your Node/OS/arch has no prebuilt binary. Install build tools — Windows: Visual Studio Build Tools "Desktop development with C++" + Python; Linux: `build-essential python3`; macOS: `xcode-select --install` — then `pnpm rebuild better-sqlite3` |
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
| `Cannot find module '…/bin/agent-eval.js'` | the command was run from the repository root with a relative `bin/…` path. The file is `packages/agent-eval/bin/agent-eval.js`: use `pnpm agent-eval …`, `node packages/agent-eval/bin/agent-eval.js …`, or `cd packages/agent-eval` first (§2) |
| `opencode run exited 1: Unrecognized flag: --dir` | a checkout from before the OpenCode 2 support (release `v0.21.3`) used with OpenCode 2. `git pull`, `pnpm build` (OpenCode 1 and 2 are supported) |
| *audio in evals … belongs to the Voice add-on, which is off* | the spec uses `audio` / `audio_agent` / `type: audio`; switch the add-on on for the project (§6 E2) |
| A test fails or times out in `pnpm test` | a test that starts the CLI or builds a large log can be slow on a loaded machine; re-run that file alone, e.g. `pnpm --filter agent-eval exec vitest run tests/dashboard/graph-events.test.ts` |
| `pnpm install` picks another pnpm than 11.1.1 | run it inside the repository (Corepack reads `packageManager` from `package.json`); outside it Corepack uses its own default |
| `git`: "detected dubious ownership" in a worktree | the `.git` directory belongs to another user than the current one; add an exception: `git config --global --add safe.directory <path>` |

## 11. Uninstall
Stop the dashboard, delete the cloned folder, and (optionally) `~/.config/agent-eval`, `~/.config/opencode-atlas`. The analysed
projects are untouched.

## 12. How this guide was verified
On **2026-10-19** the procedure of §2–§5 was run from a fresh `git clone` of `main`, with no `AGENT_EVAL_*` variables, on two systems:

| | Windows 11 | Ubuntu 24.04 (WSL2), a machine **without** Node, `make` and `g++` |
|---|---|---|
| Node / pnpm | 24.18 / 11.1.1 | 22.23 through nvm / 11.1.1 through Corepack |
| `pnpm install --frozen-lockfile` | 27 s | 32 s (5 s with a warm package store) |
| `pnpm build` | 25 s | 11 s |
| the three CLI forms of §2 and the `Cannot find module` mistake | as described | as described |
| demo of §5 (import, analyse, fix prompt) | works | works |
| `pnpm test` | agent-eval 911, atlas 225, llm-providers 58 passed | agent-eval 912, atlas 224, llm-providers 58 passed, ≈ 1 min (a few tests are platform-specific, so the counts differ) |
| `dashboard --prod`, first start | builds, ends with the standalone note of §3, **Ready**; `/`, `/sessions`, `/runs`, `/run`, `/voice` answer 200 | builds, **Ready**; `/`, `/sessions`, `/runs`, `/run`, `/map`, `/voice`, `/settings/providers` answer 200 |

This check found and fixed three problems of a fresh machine: installing without a C++ toolchain failed (the repository no longer
compiles `better-sqlite3`), four tests timed out on the slower disk (the test limit is 30 s now), and the first `--prod` start on
Windows needed a manual step (now automatic). OpenCode 2.0.27 was also run for real (an eval run in a workspace directory, a session
import, a judge call); that is not part of this guide's smoke test, which needs no OpenCode. Not exercised: macOS, Node 20
(unsupported), installing without a package cache (no network), and a model call through the guide itself.
