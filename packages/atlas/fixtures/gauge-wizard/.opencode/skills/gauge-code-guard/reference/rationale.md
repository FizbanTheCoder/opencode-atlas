# Gauge Code Guard — Rationale and Extended Examples

This file contains the rationale, extended examples, and pitfall narratives that previously lived in `SKILL.md`. The `SKILL.md` file now contains only the concise rule card plus minimal examples; read this file when a rule seems ambiguous or you need the reasoning behind it.

## Why the function-based API?

The project uses the **function-based gauge-js API with TypeScript**, declared in `tests/gauge-ts/types/gauge-js.d.ts`:

```ts
declare function step(stepText: string, fn: (...args: string[]) => Promise<void> | void): void;
```

The first argument is a string that must match the spec step text exactly (with `<placeholder>` substitutions for parameters). The second argument is always an `async` arrow function because steps usually interact with APIs over the network. All parameters arrive as `string`.

Using `@Step()` or `@AfterScenario()` decorators would be the decorator-based gauge-ts API, which silently breaks step discovery in this project.

## Parameter naming rationale

Parameter names should describe what the placeholder represents. The name in `<angleBrackets>` in the step string should match the function parameter:

```ts
// Correct
step('Create cart by product variant <product> and variant <variant>',
  async (product: string, variant: string) => { ... });

// Wrong — arg0/arg1 carry no meaning
step('Create cart by product variant <arg0> and variant <arg1>',
  async (arg0: string, arg1: string) => { ... });
```

Similarly, do not create local aliases for parameters:

```ts
// Wrong
step('Add bundle <bundleId> to cart', async (bundleId: string) => {
  const id = bundleId;
  await addBundle(id);
});

// Correct
step('Add bundle <bundleId> to cart', async (bundleId: string) => {
  await addBundle(bundleId);
});
```

## Step file structure rationale

A consistent layout makes long step files navigable:

```ts
// 1. Imports
import { request, type APIRequestContext } from 'playwright';
import { getOrderApiConfig } from '../../shared/env';

// 2. DataStore keys
const CTX_KEY = 'serviceName.apiContext';
const RESPONSE_KEY = 'serviceName.response';
const BODY_KEY = 'serviceName.body';

// 3. DataStore helpers
function put<T>(key: string, value: T): void {
  gauge.dataStore.scenarioStore.put(key, value);
}
function get<T>(key: string): T {
  return gauge.dataStore.scenarioStore.get(key) as T;
}

// 4. Assert helper
function assert(condition: unknown, message: string): void {
  if (!condition) { throw new Error(message); }
}

// 5. Optional internal helpers
async function executeAndStore(...): Promise<void> { ... }

// 6. Setup step
step('Prepare <service> API context', async () => { ... });

// 7. Business steps
// ---------------------------------------------------------------------
// Lifecycle: create
// ---------------------------------------------------------------------
step('Create cart by product <product> ...', async (product: string) => { ... });

// 8. Assertion steps
step('Assert <service> response status is <status>', async (status: string) => { ... });

// 9. Cleanup step
step('Dispose <service> API context', async () => { ... });

// 10. Safety hook
afterScenario(async () => {
  const apiContext = get<APIRequestContext | undefined>(CTX_KEY);
  if (apiContext) {
    await apiContext.dispose();
    put(CTX_KEY, undefined);
  }
});
```

## DataStore key naming rationale

Keys use dot-notation with a service prefix to avoid collisions when multiple step files run in the same scenario:

```ts
const CTX_KEY = 'orderApi.apiContext';
const RESPONSE_KEY = 'orderApi.response';
const BODY_KEY = 'orderApi.body';
```

## What not to use

- `@AfterScenario()` / `@BeforeScenario()` decorators — those are the decorator-based gauge-ts API.
- `@Step()` decorator.
- `beforeScenario()` — not declared in the project's type definitions. Setup is done via explicit "Prepare" steps.
