---
name: multiline-parameters
description: >
  Rules for handling Gauge multiline parameters (`"""..."""`) and JSON parameter formatting
  in the acme-tests project. Use this skill when a spec, scenario, or step under review contains
  a multiline parameter or a JSON body/parameter. Do not load or apply these rules when neither
  is present.
---

# Multiline Parameters — acme-tests

## What is a multiline parameter?

A Gauge multiline parameter is a block of text delimited by triple quotes (`"""..."""`) placed directly under a step line:

```
* Put all cart properties
"""
{
  "debug": "true"
}
"""
```

The block belongs to the step line that precedes it. Multiline parameters are a standard Gauge feature and **do not require** a placeholder in the step text.

## Placeholder rules

### Bare multiline (no placeholder)

If the registered step text has **no** placeholder, the multiline block is passed as the step's parameter:

```
* Put all cart properties
"""
{ ... }
"""
```

- The step implementation may declare one parameter and will receive the multiline body as a string.
- Example in this repository: `step('Put all cart properties', async (bodyJson) => { ... parseJsonBody(bodyJson) ... })` works correctly with the spec above.
- **Repository convention**: in this project a step that uses a multiline parameter should not have any other parameters in the same step line. If the step also needs other inputs, move the JSON body to a `<file:...>` parameter instead of using a multiline block.
- **Do not** add a `<bodyJson>` placeholder to the step text unless every spec usage is also migrated to the placeholder form; otherwise Gauge will fail to resolve the parameter.

### Placeholder multiline

If the registered step text has a placeholder (e.g. `<bodyJson>`), the placeholder must receive its value inline on the step line. A multiline block (`"""..."""`) placed under such a step is **not** the value of the placeholder — it is treated as a separate parameter.

```
* Put all cart properties <bodyJson>
```

with `<bodyJson>` bound to a quoted string, a file parameter, or another standard parameter form.

- Omitting the value for the placeholder from the step line causes Gauge parse error: `Dynamic parameter <bodyJson> could not be resolved`.
- Do **not** place a multiline block under a step that has a placeholder and expect it to fill that placeholder.
- The implementation must declare exactly one parameter for the placeholder.

## Consistency rule

Never mix the two forms for the same canonical step. If the existing step text has no placeholder, keep it bare. If it has a placeholder, keep the placeholder on every spec line. Changing the form requires migrating all spec usages together.

## Diagnosing failures

If a step with a multiline parameter fails at runtime with `Invalid JSON body parameter`:

1. First verify that the multiline block itself is valid JSON.
2. Check whether the step text and implementation are consistent (both bare or both placeholder).
3. A mismatch between the step text and the implementation is a **step-implementation/spec mismatch**, not a missing capability.
   - Classification: **B** (`step_misuse` or `runtime_error`).
   - Fix: align the implementation with the spec — either keep the bare form and ensure the implementation accepts one parameter, or migrate both the step text and every spec usage to the placeholder form.

## JSON parameter formatting

When a step accepts a JSON body/parameter, choose the format based on the step signature:

1. **JSON is the ONLY parameter of the step** (e.g. `Put all cart properties`, `Derive cart with body <bodyJson>`, `Set cart config to <bodyJson>`):
   - **ALWAYS** use a multiline parameter (`"""..."""`).
   - Never use an inline quoted JSON, even for short values such as `"{}"`.

2. **JSON is passed together with other parameters** (e.g. `Add article <articleId> with parameters <bodyJson> to cart`, `Add bundle <bundleId> with parameters <bodyJson> to cart`, `Create cart by product variant <product> and variant <variant> with body <bodyJson>`):
   - For non-empty JSON, use the special file parameter `<file:artifacts/request_body/article_params/<articleId>.json>` (or `bundle_params/<bundleId>.json`, or a descriptive name for create-cart bodies).
   - For empty JSON `{}`, you may keep the inline `"{}"` for brevity.
   - Never generate long escaped inline JSON strings.

3. When creating a new artifact file for `<file:...>`:
   - Place it under `artifacts/request_body/`.
   - Use `article_params/<id>.json` for article parameters.
   - Use `bundle_params/<id>.json` for bundle parameters.
   - Use `empty.json` for any empty `{}` if you choose to extract it.
   - Write valid, pretty-printed JSON (2-space indentation).

Examples:

Bad:
```
* Put all cart properties to "{\"debug\":\"true\",\"mediumCode\":\"094DF11\"}"
* Add article "goodies-allowed" with parameters "{\"sas-goodie-allowed\":true,\"mvv-goodie-allowed\":true}" to cart
```

Good:
```
* Put all cart properties
"""
{
  "debug": "true",
  "mediumCode": "094DF11"
}
"""
* Add article "goodies-allowed" with parameters <file:artifacts/request_body/article_params/goodies-allowed.json> to cart
```

## Agent rules

- **Validator**: report `multiline_steps` (list of step texts that use multiline parameters) and validate that the step line and multiline block are consistent. When JSON parameters are present, also validate that the chosen format matches the step signature.
- **Deep analyzer**: when a failing step uses a multiline parameter, verify JSON validity and placeholder/implementation parity before classifying as C.
- **Builder**: do not add a `<bodyJson>` placeholder to a bare multiline step unless the spec is also migrated to the placeholder form. When creating or modifying JSON parameters, prefer multiline for single-parameter steps and `<file:...>` for JSON combined with other parameters.
- **Composer**: preserve the step's existing placeholder convention when rewriting inline JSON to multiline. Apply the JSON parameter formatting rules above when choosing between multiline, inline `"{}"`, and `<file:...>` parameters.
