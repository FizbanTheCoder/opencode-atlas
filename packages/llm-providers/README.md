# llm-providers

Shared library for **where each LLM call gets its credentials and which model it uses** — for `opencode-atlas`
(`enrich`, `group-suggest`) and `agent-eval` (`runner`, `judge`, `generate`). The two tools share the code, **not the
settings**: each has its own files, roles, env prefix and CLI flags, so atlas can run on Anthropic while agent-eval in
the same project judges through OpenRouter.

```
packages/llm-providers/src
  settings.ts        types, per-tool definitions (files, roles, env prefix, built-in defaults), YAML validation
  resolve.ts         layers: built-in → user file → project file → env → CLI flags; every value remembers its origin
  credentials.ts     env / file / inline / harness (OpenCode auth.json, claude, copilot) → status + masked key
  clients/           LlmClient: AnthropicClient (SDK, structured outputs), OpenAICompatibleClient (OpenRouter, OpenCode Zen, vLLM…),
                     HarnessClient (`opencode run --format json`, `claude -p --output-format json`)
  client-factory.ts  createClient(role), createClientFor(provider, model), testProvider(), withUsageLog()
  models.ts          listModels(): Anthropic /v1/models, OpenAI-compatible /models, `opencode models`, static claude-code list
  usage.ts           recordUsage/readUsage/summarizeUsage → ~/.config/opencode-atlas/usage.jsonl (JSONL, one line per call)
  doctor.ts          inline keys, key files inside the repo, loose file modes, raw keys in output files
  edit.ts            `providers set`: writes the user or project YAML (comments preserved)
  cli.ts             attachProvidersCli(program, { tool }) — the same `providers …` commands for atlas and agent-eval
  mask.ts            maskSecret / redact — keys never leave the process unmasked
```

## Files and layers

| tool | roles | user file | project file | env | flags |
|---|---|---|---|---|---|
| atlas | `enrich`, `group-suggest` (default: OpenCode harness, D-13) | `~/.config/opencode-atlas/atlas.llm.yaml` | `<project>/.opencode-atlas/atlas.llm.yaml` | `ATLAS_LLM_PROVIDER`, `ATLAS_LLM_MODEL`, `ATLAS_LLM_<ROLE>_PROVIDER|MODEL`, `ATLAS_LLM_<PROVIDER>_API_KEY` (+ legacy `ATLAS_MODEL`) | `atlas enrich --provider --model` |
| agent-eval | `runner`, `judge`, `generate` | `~/.config/agent-eval/agent-eval.llm.yaml` | `<project>/.agent-eval/agent-eval.llm.yaml` or `llm:` in `agent-eval.config.yaml` | `AGENT_EVAL_LLM_*` (same shape) | `agent-eval run --runner-model --judge-provider --judge-model` |

`~/.config` is used on every platform (`$XDG_CONFIG_HOME` overrides it). Layers, weakest first: **built-in defaults →
user file → project file → env → CLI**. A provider with the same `id` in a higher layer overrides fields of the lower
one (same `type`), so a user file can swap just the credential and keep the default model. `providers list` prints the
layer every provider and role came from.

### Where credentials belong

**The user file is the default home for credentials** (`~/.config/opencode-atlas/atlas.llm.yaml`,
`~/.config/agent-eval/agent-eval.llm.yaml`). Credentials are machine-local, and the project directory belongs to
the client: a project settings file is *not* gitignored by the client's repo (only this repo ignores its own
`.opencode-atlas/`), so it shows up in the client's `git status`. The project scope stays available as a deliberate
override — for a project that really needs a different provider or model — and then the client should add
`.opencode-atlas/` to its `.gitignore`.

**No file is needed at all** as long as the built-in default (the OpenCode harness, D-13) is what you want:
`providers list` then says so explicitly instead of showing two "(missing)" files that look like something to repair.

Moving an existing project file to the machine:

```bash
# 1. what the project file holds right now
atlas providers list
# 2. write the same binding to the user file
atlas providers set --role enrich --provider <id> --model <model> --scope user
# 3. remove it from the client project and check the client's git status
rm -rf <project>/.opencode-atlas
```

```yaml
# ~/.config/opencode-atlas/atlas.llm.yaml
version: 1
extends: ~/.config/opencode-atlas/providers.yaml   # optional, explicit: imports `providers` only
providers:
  - id: anthropic
    type: anthropic
    credential: { kind: file, path: ~/.keys/anthropic.key }   # or { kind: env, name: ANTHROPIC_API_KEY }
    pricing: { claude-sonnet-5-5: { input: 3, output: 15 } }  # USD per 1M tokens → cost in the usage log
  - id: openrouter
    type: openrouter
    credential: { kind: env, name: OPENROUTER_API_KEY }
    defaultModel: anthropic/claude-sonnet-4.5
roles:
  enrich: { provider: opencode, model: opencode/claude-sonnet-5-5 }   # harness: no key, OpenCode's own tokens
  group-suggest: { provider: anthropic, model: claude-haiku-4-5, maxTokens: 2000 }
usage: { logFile: ~/.config/opencode-atlas/usage.jsonl }
```

Credential sources: `env` (`$NAME`), `file` (a file holding only the key; relative paths resolve against the project
root for the project file, against the file's directory otherwise), `harness` (`opencode` = OpenCode's
`~/.local/share/opencode/auth.json`, `claude-code` = the `claude` login, `copilot` = runner only), `inline` (allowed,
`providers doctor` warns). `<PREFIX>_<PROVIDER>_API_KEY` in the environment overrides a provider's credential.

Built-in providers: `anthropic` (key), `opencode` (harness), `claude-code` (harness), `openrouter` (key,
`https://openrouter.ai/api/v1`, `HTTP-Referer`/`X-Title` headers), `opencode-zen` (key — by default the `opencode`
entry of auth.json, i.e. what `opencode auth login` stored; `OPENCODE_API_KEY` via `ATLAS_LLM_OPENCODE_ZEN_API_KEY`
etc.), plus any `openai-compatible` with a `baseUrl`.

## CLI (`atlas providers …` / `agent-eval providers …`)

| command | what it does |
|---|---|
| `providers list [--json]` | providers (type, credential source + status, masked key), role bindings, origin of every value |
| `providers doctor [--scan files…]` | inline keys, key files inside the repo, unavailable credentials for bound roles, raw keys in output files; exit 1 on errors |
| `providers models [provider] [--filter text]` | model ids (Anthropic API, OpenAI-compatible API, `opencode models`) |
| `providers set --role R --provider P [--model M] [--scope user\|project]` | bind a role; `--type … --credential env:NAME\|file:PATH\|harness:opencode\|inline:KEY` defines a provider |
| `providers test [provider] [--model M]` | one "pong" completion per provider; logged to the usage file |
| `providers usage [--days 7] [--all-tools] [--json]` | tokens and cost by tool/role/provider/model from the usage log |

## Library

```ts
import { resolveSettings, createClient } from "llm-providers";
const settings = resolveSettings({ tool: "atlas", projectRoot, cli: { roles: { enrich: { provider: "opencode" } } } });
const client = createClient("enrich", settings, { usage: { caller: "atlas enrich", project: projectRoot } });
const res = await client.complete({ system: [{ text: SYSTEM, cache: true }], messages: [{ role: "user", content }], json: SCHEMA });
res.json; res.usage; // { input, output, cacheRead, cacheWrite, cost? }
```

`CompleteResult.stopReason` is `end_turn | max_tokens | refusal | error`; `LlmError.kind` tells whether a failure is
fatal for a whole run (`no-credentials`, `auth`, `forbidden`, `model-not-found`) or per item (`rate-limit`, `network`).

Harness clients run the host tool as a plain completion endpoint (prompt on stdin, scratch working directory so the
project's agents/skills do not load). The model may still decide to use a tool from the user's global OpenCode config;
the parsed answer is the **last** assistant message and usage is the sum of all steps — what the harness billed.

## Usage log

`~/.config/opencode-atlas/usage.jsonl` (both tools; `usage.logFile` or `$LLM_USAGE_LOG` override), one JSON object per
call: `ts, tool, role, provider, model, caller, usage{input,output,cacheRead,cacheWrite,cost}, durationMs, project,
costSource`. Cost is what the provider reported (OpenRouter, OpenCode, Claude Code) or computed from `pricing`; the
dashboard tile and `providers usage` show calls without a known cost separately.

## Security

Keys are masked (`sk-…abcd`) in `providers list`, `--json`, the dashboard API and the usage log; `redact()` masks any
`*key/*token/authorization` field. Nothing writes keys to `graph.json`, `atlas-runtime.json` or logs — `providers doctor
--scan graph.json` checks. Next step (out of scope here): system keyring (Windows Credential Manager) as a credential kind.

## Tests

`pnpm --filter llm-providers test` — layers/origins, masking, credentials, every client on a mocked SDK/`fetch`/process
(recorded `opencode run --format json` and `claude -p --output-format json` output in `tests/fixtures/`), usage log,
YAML editing, doctor, the shared CLI. No network.
