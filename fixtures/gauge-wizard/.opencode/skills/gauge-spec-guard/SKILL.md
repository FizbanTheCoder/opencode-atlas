---
name: gauge-spec-guard
description: >
  Enforces Gauge specification file (.spec) format standards for the acme-tests project.
  Use this skill whenever writing, editing, or reviewing Gauge spec files under gauge/specs/.
  Trigger on any work involving Gauge specs, scenario definitions, spec headings, context steps,
  teardown steps, step parameters, tags, data tables, inline tables or any file with a .spec extension.
  Also use when creating new test scenarios, adding new spec files, restructuring existing specs,
  or modifying Gauge test flows — even if the user doesn't explicitly mention "spec format".
---

# Gauge Spec Guard — acme-tests

Rule card for Gauge specification files. For rationale and extended examples see [`reference/rationale.md`](reference/rationale.md).

## Rule card

### File location and naming
- Spec files live in `gauge/specs/`.
- File names use `snake_case.spec` (e.g. `cart_bundle.spec`).

### Anatomy (in order)
```
# Spec Heading                          ← exactly one H1, ATX-style
Tags: tag1, tag2                        ← optional after heading
                                        ← blank line
|<columnName> | <columnName > |         ← header row for spec dynamic parameters
|-------------|---------------|         ← separator row for spec dynamic parameters
|<value>      | <value>       |         ← value row for spec dynamic parameters
                                        ← blank line
Optional plain-text description         ← comments
                                        ← blank line
* Context step one                      ← optional context steps
* Context step two
                                        ← blank line
## Scenario Name                        ← H2, at least one required
Tags: scenarioTag                       ← REQUIRED per scenario
                                        ← blank line
|<columnName> | <columnName > |         ← header row for scenario dynamic parameters
|-------------|---------------|         ← separator row for scenario dynamic parameters
|<value>      | <value>       |         ← value row for scenario dynamic parameters
                                        ← blank line
* Step with simple param "value"
|<columnName> | <columnName > |         ← header row for step inline table
|-------------|---------------|         ← separator row for step inline table
|<value>      | <value>       |         ← value row for step inline table
* Step with dynamic param <columnName>
                                        ← blank line
___                                     ← 3+ underscores start teardown
* Teardown step one
```

### Rules
- **Headings**: exactly one `#` H1, `##` H2 scenarios; ATX style only.
- **Steps**: every step line starts with `* ` (asterisk + space).
- **Simple parameters**: wrapped in `"double quotes"`.
- **Dynamic parameters**: wrapped in `<angleBrackets>`.
- **Tags**: a `Tags:` line is REQUIRED for every scenario — spec-level after the `#` heading, or per-scenario after the `##` heading. Default: `Tags: example`.
- **Context steps**: between the heading block and the first `## Scenario`.
- **Inline tables**: header, separator, and value rows must be properly formatted.
- **Teardown**: after `___` on its own line.
- **Blank lines**: separate the heading block from the first scenario and between scenarios.

### Quick checklist
| Area | Check |
|------|-------|
| Spec heading | Exactly one `#` H1, ATX-style |
| Scenario heading | `##` H2, at least one per spec |
| Step prefix | `* ` |
| Simple params | `"double quotes"` |
| Dynamic params | `<angleBrackets>` |
| Tags | `Tags:` line required for every scenario |
| Context steps | Before first `## Scenario` |
| Inline tables | Properly formatted header, separator, and value rows |
| Teardown | After `___` on its own line |
| Blank lines | Between sections and scenarios |
| File naming | `snake_case.spec` in `gauge/specs/` |