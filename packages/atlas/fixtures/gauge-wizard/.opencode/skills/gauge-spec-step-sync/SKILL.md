---
name: gauge-spec-step-sync
description: >
  Enforces consistency between Gauge spec files (.spec) and their step implementations
  (.steps.ts) in the acme-tests project. Use this skill whenever adding a new step to a spec,
  creating a new step implementation, modifying step text in either specs or code, changing
  step parameters, adding or modifying inline tables, or reviewing whether specs and step 
  implementations match. Trigger when the user mentions spec-step consistency, step text matching, 
  parameter count mismatches, missing step implementations, or duplicate step definitions — even if 
  they describe the problem without using these exact terms.
---

# Gauge Spec ↔ Step Sync — acme-tests

Rule card for keeping spec step text and step implementations consistent. For rationale and extended examples see [`reference/rationale.md`](reference/rationale.md).

## Rule card

### The matching rule
- Spec step text MUST equal the `step()` first argument, with concrete parameter values replaced by `<placeholder>` names.
- Matching is **case-sensitive**, **whitespace-sensitive**, and **word-for-word**.
- Extra spaces, different casing, or reworded phrases break the match.

### Parameter count parity
- The number of `"quoted"` + `<dynamic>` parameters in the spec step MUST equal the number of typed `string` function arguments.

### Dynamic parameters
- `<name>` in the spec ↔ `<name>` in the step string ↔ same function parameter name.

### One implementation per step text
- Only one `step()` call may exist for a unique step text across all `.steps.ts` files.
- **Before adding any `step()`**, grep all `tests/gauge-ts/gauge/*.steps.ts` for the text.
- The same step text used in multiple specs shares one implementation.

### Adding a new step
1. Write the spec step with exact text and parameters.
2. Search existing `.steps.ts` files for the text (with `<placeholder>` substitutions).
3. If no implementation exists, add one in the appropriate `<service>.steps.ts`, matching the text exactly.
4. Verify parameter count parity.

### Modifying step text
1. Update both the spec text and the `step('...')` string.
2. Grep for other specs using the same step text and update them.
3. Verify `<placeholder>` names and function params still align.

### Quick checklist
| Check | Rule |
|-------|------|
| Step text match | Spec step text == `step()` first argument (with `<>` placeholders) |
| Parameter count | `# "quoted"` + `# <dynamic>` in spec == function args |
| Case sensitivity | Matching is case-sensitive |
| Whitespace | Must be identical — no extra spaces |
| No duplicates | One `step()` per unique step text across all step files |
| Dynamic params | `<name>` in spec ↔ `<name>` in step string ↔ same param name |
| Cross-spec reuse | Same step text in multiple specs → one shared implementation |
