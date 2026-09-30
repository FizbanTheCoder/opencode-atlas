# Outcome

On the run detail page, each trace entry's token count renders as a real number (e.g. `1,234 tok`) instead of `[object Object] tok`.

# Scope

- `src/dashboard/app/runs/[id]/page.tsx`: the `TraceEntry` interface and the trace-row token rendering.

Trace entries are persisted with `tokens` as a `TokenUsage` object `{ input, output }` (see `TraceCollector` / `OpenCodeRunner`), but the dashboard typed `tokens?: number` and called `t.tokens.toLocaleString()`, which stringifies the object to `[object Object]`.

# Non-goals

- No change to how traces are produced or stored (runner/collector untouched).
- No change to other pages or to trace `type`/`name`/`duration` rendering.
- No schema/DB changes.

# Acceptance examples

- A1: In the run detail trace list, an entry whose `tokens` is `{ input: 1000, output: 234 }` shows `1,234 tok` (summed input+output), not `[object Object] tok`.
- A2: An entry whose `tokens` is a plain number (e.g. `50`) still shows `50 tok`.
- A3: An entry with no `tokens` renders no token span (unchanged behavior).
- A4: `npm run build`, `npm run lint`, `npm test`, and `src/dashboard` `tsc --noEmit` all pass.

# Constraints and invariants

- Keep the existing dark-theme styling and the `… tok` suffix.
- Backward compatible: handle both object `{input, output}` and legacy numeric `tokens`.

# Decisions

- Display the summed token total (`input + output`) for object-shaped tokens, mirroring how the run/test-case token columns are shown.
- Widen the `TraceEntry.tokens` type to `number | { input: number; output: number }` and format via a small helper.

# Open questions

None — scope, fix, and acceptance were specified directly in the user's request.

# Verification expectations

- A read-only Verifier confirms A1–A4 by inspecting the updated rendering logic and running build/lint/test + dashboard typecheck.
