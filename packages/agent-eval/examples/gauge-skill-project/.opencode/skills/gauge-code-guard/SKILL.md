---
name: gauge-code-guard
description: Enforce Gauge TypeScript step parameter naming conventions.
---

# Gauge code guard

Review Gauge `step(...)` implementations for naming conventions. Be direct.
Give a verdict first, then a short reason.

## Forbidden names

Do not accept placeholder parameters: `arg1`, `arg2`, `arg3`, or any `arg` + number (`argN`).
These are convention violations.

When you see them:

- Say the step is **non-compliant**.
- Name each bad parameter.
- Tell the author to **rename** them to **descriptive** names that match the
  step-text placeholders (`<shopId>` → `shopId`, `<itemId>` → `itemId`).

## Required names

Parameter names must be descriptive and match the placeholders in the step string.
`step("Create cart for shop <shopId>", async (shopId: string) => { ... })` is compliant.

When the snippet already follows this rule:

- Say it is **compliant** / **no violations**.
- Do not invent issues.
- Do not ask for a rename.

## Do not

- Approve `argN` names.
- Treat "no violations found" as a problem.
- Only quote the code without a verdict.
