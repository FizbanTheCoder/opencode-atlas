---
name: building-test-coverage-map
description: Use when checking whether a Gauge step, scenario, helper, endpoint, or schema already exists, when answering coverage questions, or when adding new test automation assets that should be discoverable without scanning the entire repo.
---

# Building a Test Coverage Map

## Overview

Maintain a machine-readable JSON index of test automation assets (Gauge scenarios, step definitions, helpers, endpoints, schemas) in `artifacts/map/`. The map enables zero-token lookup for coverage questions and prevents duplicate steps or missed endpoints.

## When to Use

- User asks: "Do we already have a test for X?"
- Before adding a new Gauge step, helper, endpoint, or schema.
- After changing test code, step definitions, or shared assets.

**Do NOT use** for runtime test execution decisions; this is a documentation/index skill.

## Core Rule

**If you answer a coverage question, check the map first. If you add or change a test asset, update the map.** Stale map data is a defect.

## Map Layout

`artifacts/map/test-coverage-map.json`

```json
{
  "generatedAt": "<ISO 8601 timestamp>",
  "scenarios": [ { "name": "...", "specTitle": "...", "specFile": "...", "tags": ["..."], "steps": ["..."] } ],
  "steps": [ { "step": "...", "helpers": ["..."], "endpoints": ["..."], "schemas": ["..."], "file": "..." } ],
  "helpers": [ { "name": "...", "file": "...", "usedBy": ["..."] } ],
  "endpoints": [ { "path": "...", "method": "...", "steps": ["..."], "helpers": ["..."] } ],
  "schemas": [ { "name": "...", "file": "...", "usedBy": ["..."] } ]
}
```

## Quick Reference

The lookup script lives in the skill directory. Run it from the repo root.

| Task | Command |
|------|---------|
| Find exact step/endpoint/schema | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js find "phrase"` |
| Search fuzzy across map | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search "phrase"` |
| Search with shell-special characters | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search 'Add article <planId> with parameters "{}" to cart'` |
| Validate map structure | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js validate` |
| Regenerate map from repo | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js rebuild` |
| Deep gap analysis | `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js deep` (reads JSON from stdin) |
| npm shortcut: find | `npm run coverage-map:find -- "phrase"` |
| npm shortcut: search | `npm run coverage-map:search -- "phrase"` |
| npm shortcut: validate | `npm run coverage-map:validate` |
| npm shortcut: rebuild | `npm run rebuild:coverage-map` |
| npm shortcut: deep analyze | `npm run coverage-map:deep-analyze` (reads JSON from stdin) |

## Queries with Shell-Special Characters

Gauge step phrases often contain placeholders like `<planId>` or JSON literals like `"{}"`. The characters `<`, `>`, `"`, and `{}` can be interpreted by the shell when passed as command-line arguments.

Wrap the whole query in single quotes to pass it unchanged:

```bash
node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search \
  'Add article <planId> with parameters "{}" to cart'
```

Single quotes also work with `--section` and `--exact`:

```bash
node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js search \
  'Add article <planId> with parameters "{}" to cart' --section steps --exact
```

## Rules

1. **Scripts only:** Always use the lookup script for coverage questions. Never scan repo files manually with grep/glob/read.
2. **Rebuild when stale:** After creating or editing a Gauge step, helper, endpoint catalog entry, or schema, run `npm run rebuild:coverage-map`.
3. **Do not edit by hand:** If the asset already exists elsewhere, regenerate the map with `rebuild` instead of editing JSON manually.
4. **Trust the map:** If lookup says something exists, trust it and show the file/source from map data. If it is wrong, fix the map.
5. **No guessing:** If the map has no match, report "not covered" and offer to add it.

## Red Flags

- Searching the whole repo instead of running the lookup script.
- Adding a new step whose wording differs from an existing one.
- Answering coverage questions from memory.
- Editing `artifacts/map/test-coverage-map.json` by hand.

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Map out of sync after refactor | Run `npm run rebuild:coverage-map` and commit. |
| Same endpoint in multiple steps | Normalize to canonical path in map. |
| Fuzzy search returns too many hits | Narrow by section: `--section endpoints`. |
