---
name: agent-eval-skill-kit
description: >-
  How to add or change a skill, agent or command in the agent-eval pack so it installs for both OpenCode and Claude Code
  and cannot drift from the code. Use when someone wants to create a new eval-related skill, fix a stale one, or
  understand how `agent-eval skill new / check / install / list` work.
---
<!-- agent-eval-pack 0.1.0 d3678f6285d7 6f685d11 -->

# Making and maintaining skills of the agent-eval pack

The pack is **one source** of skills, agents and commands (`packages/agent-eval/pack/`). `agent-eval skill install` renders it for OpenCode and for
Claude Code, so nobody copies files by hand (hand-made copies go stale: that is how a global skill ended up describing 12 assertion types when
there were 17). You change the source; `skill check` proves it is sound; `skill install` puts it where the tool reads it.

Setup: CLI `agent-eval`.

## Layout

```
pack/
  pack.json                       name, version, "include": files copied into the pack at install (e.g. the cookbook)
  skills/<name>/SKILL.md          a skill; extra files in skills/<name>/references/ are installed with it
  agents/<name>.md                an agent (neutral front matter, rendered per tool)
  commands/<name>.md              a slash command
```

## Add a skill in three steps

```bash
agent-eval skill new my-skill --description "What it does. Use when <the situation that should trigger it>."
# edit pack/skills/my-skill/SKILL.md (and references/*.md for long material)
agent-eval skill check                      # fails on a bad name, description, unknown command / flag, or a missing file
agent-eval skill install --target all --dest ./try   # look at the result; then install for real
```

`skill new --agent <name>` and `skill new --command <name>` scaffold an agent or a command the same way.

## What makes a skill good

- **The description decides whether it is used.** One or two sentences: *what it does* and *when to use it*, with the words a person would say.
  Both tools show only the name and description until the skill is loaded. Maximum 1024 characters.
- **Name**: lowercase letters, digits and single hyphens, at most 64, equal to the folder name. Prefix `agent-eval-`.
- **Body**: short and procedural (steps, commands, rules). Put long reference material in `references/*.md` and say when to read it — it is
  loaded only on demand. Keep `SKILL.md` under about 300 lines.
- **Commands must be copy-pasteable.** Write them with the placeholders below, never with a path of your machine.
- **One skill, one job.** A workflow skill (how to do X) and a contract skill (what the fields are) are separate.
- **Rules at the end that cost something when broken** (never weaken an assertion to get green, no secrets, ask before editing).
- Say what you verified. Do not describe a flag you did not run.

## Placeholders (filled at install)

Writing `{{NAME}}` (an exclamation mark after the braces) prints the placeholder itself instead of filling it, as in the table below.

| Placeholder | Filled with |
|---|---|
| `{{CLI}}` | `node "<absolute path>/bin/agent-eval.js"` of this machine |
| `{{PROJECT}}` | the project (project install: its absolute path; user-level install: `.`, the current directory) |
| `{{EVALS}}` | the evals directory (project install: absolute; user-level: `./evals`) |
| `{{PROJECT_PATH}}` / `{{EVALS_PATH}}` | the same, as plain text for prose and tables (no quotes) |
| `{{DB}}` | the eval database path (`AGENT_EVAL_DB`) |
| `{{DB_ENV}}` | the one-line way to set `AGENT_EVAL_DB` for the user's shell |
| `{{DASHBOARD}}` | `http://127.0.0.1:3003` |

## What `skill check` enforces

Front matter (name, description), name = folder, description length, no unknown placeholder, every `agent-eval <command> --flag` that appears in a
code block exists in the real CLI, every assertion type named in `agent-eval-spec` exists in the schema, `include` files exist, agents and commands
have a description. Run it before every commit that touches `pack/`; the repository's tests run it too.

## Versions and updates

Raise `version` in `pack.json` when behaviour or wording changes in a way users should get. Installed files carry a stamp (`agent-eval-pack
<version> <hash>`): `agent-eval skill list` shows for each target whether an installed item is up to date, outdated, or edited by hand, and
`agent-eval skill install --force` replaces it.
