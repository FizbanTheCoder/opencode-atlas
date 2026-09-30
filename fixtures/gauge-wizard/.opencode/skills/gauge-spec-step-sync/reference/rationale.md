# Gauge Spec ↔ Step Sync — Rationale and Extended Examples

This file contains the rationale, extended examples, and pitfall narratives that previously lived in `SKILL.md`. The `SKILL.md` file now contains only the concise rule card; read this file when a rule seems ambiguous.

## Why exact matching matters

The string that appears after `* ` in the spec is the same string passed as the first argument to `step()`. If these do not match exactly, Gauge cannot find the implementation and the step fails at runtime. Mismatches are silent at write time.

## Example

```
Spec:   * Create cart by product variant "SKU_ALPHA" and variant "default" and assert status is 200

Step:   step('Create cart by product variant <product> and variant <variant> and assert status is 200',
          async (product: string, variant: string) => { ... });
```

## Dynamic parameters

When a spec uses `<columnName>`, the step implementation uses the same `<columnName>` placeholder:

```
Spec:   * Load cart content using the saved <cartId> with <queryParams>
Step:   step('Load cart content using the saved <cartId> with <queryParams>',
          async (cartId: string, queryParams: string) => { ... });
```

## One implementation per step text

If the same step text is used in multiple specs, they share one implementation. Duplicating `step()` calls causes:

```
Error: Duplicate step implementation: 'Prepare order-api API context'
```

When adding a step, grep all `.steps.ts` files for the text first.

## When adding a new step

1. Write the spec step with exact text and parameters.
2. Check existing implementations across all `.steps.ts` files.
3. If no implementation exists, add one matching the text exactly.
4. Verify parameter count parity.

## When modifying step text

1. Update both spec text and `step('...')` string.
2. Grep for other specs using the same step text; update them too if needed.
3. Verify `<placeholders>` and function params still align.

## Common pitfalls

### Mismatched quoting style

```
Spec:   * Create cart by product variant 'SKU_ALPHA'    ← single quotes
Step:   step('Create cart by product variant <product>', ...)
```
Gauge uses `"double quotes"` for simple parameters, not single quotes.

### Extra whitespace

```
Spec:   * Assert order-api  status is 200    ← double space
Step:   step('Assert order-api status is 200', ...)
```
Whitespace must be identical.

### Partial text mismatch

```
Spec:   * Assert order-api status is 200
Step:   step('Assert order-api status code is 200', ...)
```
Every word must match exactly.
