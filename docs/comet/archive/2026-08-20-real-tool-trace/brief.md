# Outcome

`agent-eval` captures a real execution trace of the tools and subagents an OpenCode agent used, so the `trajectory` and `invocation` assertions evaluate actual behavior instead of an almost-empty trace.

Today `OpenCodeRunner` records only a single `model_call` entry, so `trajectory` (expected tool subsequence) and `invocation` (expected skills/subagents) have no data to match against.

# Scope

- New `src/runner/trace-parse.ts`: pure `parseOpenCodeTrace(parts)` mapping OpenCode message parts to `TraceEntry[]`.
- `src/runner/opencode-runner.ts`: build the trace from the message parts (tools + subagents) plus the existing `model_call`.

OpenCode message part shapes (from the server OpenAPI):
- `ToolPart` = `{ type: 'tool', tool: <name>, callID, state: ToolState }`; `ToolStateCompleted/Error` carry `input`, `output`/`error`, `time: { start, end }` (ms epoch).
- `SubtaskPart` = `{ type: 'subtask', agent, prompt, description }` (a delegated subagent).

# Non-goals

- No new assertion types; only feed real data into existing `trajectory`/`invocation`/`invocation-tracker`.
- No change to how OpenCode itself decides to call tools; no multi-message aggregation (parse the returned assistant message's parts).
- No DB/schema/dashboard changes (the trace is already stored and shown).

# Acceptance examples

- A1: `parseOpenCodeTrace` maps a completed `ToolPart` `{type:'tool', tool:'bash', state:{status:'completed', input:{command:'ls'}, output:'a\nb', time:{start:1000,end:1200}}}` to a `TraceEntry` `{ type:'tool_call', name:'bash', duration:200, ... }` (input/output captured).
- A2: A `read`-tool `ToolPart` whose `state.input.filePath` is `.opencode/skills/typescript/SKILL.md` produces a `file_read` entry whose `input` contains that path, so `buildInvocationReport` detects skill `typescript`.
- A3: A `SubtaskPart` `{type:'subtask', agent:'reviewer', prompt:'...'}` produces a `{type:'subagent', name:'reviewer'}` entry.
- A4: `OpenCodeRunner.invoke` returns `trace` that includes the parsed tool/subagent entries (in part order) in addition to the `model_call` entry.
- A5: For a realistic parts array containing a `bash` tool call and a `reviewer` subtask, `assertTrajectory(trace, ['bash'])` passes and `assertInvocation(trace, { expect_subagents:['reviewer'] })` passes; a `forbid`/missing case fails.
- A6: `npm run build`, `npm run lint`, `npm test`, and `src/dashboard` `tsc --noEmit` all pass.

# Constraints and invariants

- `parseOpenCodeTrace` is pure and defensive: ignores unknown part types, tolerates missing `state`/`time`, and never throws on malformed parts.
- `entry.name` is always the tool/agent name so `trajectory` (name subsequence) works; `read`→`file_read`, `write`/`edit`→`file_write`, everything else→`tool_call`; `subtask`→`subagent`.
- Backwards compatible: runs with no tool usage still produce the `model_call` entry as before.

# Decisions

- Map by tool name: `read`→`file_read` (input = `filePath`), `write`/`edit`→`file_write`, otherwise `tool_call`; `subtask`→`subagent` (name = `agent`). Duration = `time.end - time.start` when present.
- Keep parsing to the returned assistant message's `parts` (documented shape); multi-message aggregation is a future enhancement noted as a limitation.

# Open questions

None — scope and acceptance were derived from the OpenCode part schema and the existing assertion/tracker code.

# Verification expectations

- Unit tests for `parseOpenCodeTrace` (A1–A4) and an integration test feeding its output into `assertTrajectory`/`assertInvocation` (A5).
- A read-only Verifier confirms A1–A6 by inspecting the parser + runner wiring and running build/lint/test + dashboard typecheck.

# Known limitations

- Whether tool entries appear depends on the agent/model actually invoking tools; in the current headless Zen setup the sample agents reply without tools. The parser is validated against the documented part shapes via fixtures; live multi-step tool traces may later require reading the full session message list.
