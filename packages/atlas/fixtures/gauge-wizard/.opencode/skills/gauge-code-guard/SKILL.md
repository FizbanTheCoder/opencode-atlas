---
name: gauge-code-guard
description: >
  Enforces Gauge step implementation and hook code format standards for the acme-tests project.
  Use this skill whenever writing, editing, or reviewing step implementation files (.steps.ts),
  hook code, DataStore usage, or any TypeScript file under tests/gauge-ts/gauge/. Trigger on
  any work involving Gauge step functions, step() calls, afterScenario hooks, scenarioStore,
  DataStore helpers, assert helpers, step file structure, step parameter naming, dynamic parameters or 
  inline tables. Also use when adding step implementations for new endpoints, creating new step files, or 
  refactoring existing Gauge TypeScript code — even if the user doesn't explicitly say "step format" or
  "code convention".
---

# Gauge Code Guard — acme-tests

Rule card for step implementation files and hooks. For rationale, extended examples, and narratives see [`reference/rationale.md`](reference/rationale.md), for inline tables see [`reference/inline-tables.md`](reference/inline-tables.md)

## Rule card

### Where you may write
- `tests/gauge-ts/gauge/<service>/` — service helpers and TypeScript step source.
- `tests/gauge-ts/gauge/common/` — common helpers and common step definitions shared across services.
- `tests/shared/` — shared endpoints, Zod schemas, domain objects, test data, utilities.

### Where you must NEVER write
- `gauge/specs/` — specs belong to the composer.
- `build/` or `reports/` — generated artifacts; edit source/configuration instead.
- `tests/playwright/` — do not implement Playwright parity here; note it in the summary.
- `env/`, configuration files, or unrelated hooks.

### Step registration (function-based API only)
- `step('...', async (...) => { ... })` — the only valid form.
- **Never use decorators** — `@Step()`, `@AfterScenario()`, `@BeforeScenario()` silently break step discovery.
- Step text uses `<camelCase>` placeholders, **never `"quoted literal"` values**.

### Parameter rules
- Parameter names MUST be meaningful camelCase and match the placeholder.
- Type every parameter as `: string`.
- Never use `arg0`, `arg1`, etc.
- Never add `const alias = paramName` renames.

### File structure
Order in every `<service>.steps.ts`:
1. Imports
2. DataStore key constants (`serviceName.key`)
3. DataStore `put()` / `get()` helpers
4. Assert helper
5. Optional internal helpers
6. Setup step
7. Business steps (use `// ---...---` section dividers)
8. Assertion steps
9. Cleanup step
10. `afterScenario()` hook at the very bottom, defensive cleanup only

### DataStore
- Use typed `put()` / `get()` helpers.
- Keys use dot-notation with a service prefix, e.g. `orderApi.apiContext`.

### Hooks
- Only `afterScenario()` is used.
- Place it last in the file.
- Make it defensive: check if the resource exists before disposing.

### Implementation rules
1. Reuse existing assets first; record reused assets.
2. Canonical step text is a contract — match it exactly (normalize quoted literals to `<placeholders>` when registering).
3. Shared assets go to `tests/shared/`.
4. Never change the behavior of existing canonical steps.
5. Run `npm run build:gauge` after implementing; do not leave the build broken.

### Common helpers and steps
- `tests/gauge-ts/gauge/common/common.helpers.ts` — common helper functions for creating API contexts, managing DataStore keys, and other reusable logic.
- `tests/gauge-ts/gauge/common/common.steps.ts` — common step definitions not specific to any single service.
- `tests/gauge-ts/gauge/common/assertion.helpers.ts` — shared assertion helpers (`assertExists`, `assertEquals`, `assertTrue`, `assertFalse`, `assertContains`, `assertSchema`, `assertResponseStatus`, `assertMatches`). All assertions in step implementations and assertion helpers MUST import from this file. Never use `node:assert`, `assert.ok`, `expect`, or inline `throw new Error` for assertion failures.
