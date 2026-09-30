---
name: api-testing-patterns
description: Design API test strategies for this repository's dual-runner setup (Gauge + Playwright), with contract-first validation, shared test assets, and parity-focused scenario coverage.
allowed-tools: Bash, Read
---

# API Testing Patterns (OpenCode)

Use this skill to design API tests for this repository. It focuses on planning test coverage and contracts, not generating runner-specific implementation code.

## When to Use

- You need an API test strategy for a new endpoint or service.
- You are adding or changing shared contracts under `tests/shared/`.
- You want equivalent scenario coverage in Gauge and Playwright.
- You need to assess risk around auth, validation, errors, idempotency, or concurrency.

## Repository Context

- This project runs the same scenarios through two runners: Gauge and Playwright.
- Shared definitions in `tests/shared/` are the source of truth for endpoint models, domain objects, schema contracts, and test data.
- Contract checks are schema-first and should align with Zod-based validation used in shared test assets.
- Gauge execution depends on compiled JavaScript steps in `build/gauge-js/gauge-ts/gauge/**/`.

## Planning Workflow

1. Map endpoint behavior from consumer perspective (success and failure responses).
2. Classify test levels: contract, component, integration, and end-to-end.
3. Define critical scenarios first: auth, validation, error handling, idempotency, concurrency, pagination/filtering.
4. Build a parity map so each critical scenario has equivalent coverage in Gauge and Playwright.
5. Use shared assets from `tests/shared/` instead of duplicating runner-specific constants or payloads.

## Coverage Checklist

For each endpoint or operation, include at minimum:

- Happy path with expected status and schema
- AuthN/AuthZ failures (401/403)
- Input validation failures (4xx with deterministic error shape)
- Service or dependency failures (5xx handling)
- Idempotency behavior for retry-safe operations
- Concurrency behavior for state-changing operations
- Pagination, sorting, and filtering boundaries where applicable

## Output Contract

When using this skill, provide output as a compact test-design artifact containing:

- Scope: APIs/endpoints covered
- Assumptions and environment constraints
- Scenario matrix (scenario, expected status, contract assertion)
- Runner parity notes (Gauge mapping and Playwright mapping)
- Shared asset references under `tests/shared/`
- Gaps, risks, and follow-up recommendations

## Verification Commands

Use repository commands when validating the plan:

```bash
npm run build:gauge
npm run test:gauge
npm run test:playwright
```

Notes:

- If network access to the target environment is unavailable, report this limitation explicitly.
- Do not treat environment connectivity issues as product defects by default.

## Related Skills

- `openapi-to-code`: Generate and update shared endpoint/request-helper artifacts from OpenAPI.
- `typescript-lsp`: Navigate and validate TypeScript symbols when tracing shared contract usage.

## Companion Assets

This skill uses companion assets in the same folder to keep outputs consistent and reusable:

- `config.json` and `config-schema.json`: defaults and config shape
- `schemas/output.json`: JSON schema for structured skill output
- `scripts/validate-config.json`: validation quality rules
- `evals/api-testing-patterns.yaml`: prompt-based evaluation suite
- `templates/api-test-scaffold.md`: reusable planning scaffold

The GitHub Copilot mirror under `.github/skills/api-testing-patterns/` keeps the same companion assets and behavior.
