## GAUGE SPEC TAG POLICY (mandatory)

Applies to every *.spec file you create or modify.

1. SPEC LEVEL: the line directly after the spec heading (`# ...`)
   MUST be a `Tags:` line.
   - Creating a new spec file → add `Tags: Example` unless the task
     defines real tags.
   - Modifying an existing spec that has NO spec-level tags →
     insert `Tags: Example` after the `#` heading. Do this even if
     your task didn't touch that part of the file.

2. SCENARIO LEVEL: every scenario heading (`## ...`) MUST be
   followed by a `Tags:` line before its first step.
   - When you ADD a new scenario to an existing spec, you MUST add
     its `Tags:` line yourself. Never assume the file's existing
     tags cover the new scenario.
   - Reuse the tags of the source scenarios you combined. If they
     conflict or are absent → `Tags: Example`.

3. NEVER remove or rewrite existing tags. Only add missing ones.

4. A scenario without a tags line WILL NOT EXECUTE in this project.
   Missing tags = blocking defect, not cosmetic.

5. Tag literals come ONLY from
   `.opencode/skills/building-test-coverage-map/reference/tag-catalog.json`
   (exact, case-sensitive). Never write a casing/separator/word-order
   variant of a catalog tag (e.g. `Mobile-Test`, `Test-Mobile` for
   `mobile-test`). New tags enter the catalog first
   (`tag-propose.js catalog-add`, user-approved), then the spec.
   Proposals are always confirmed by the author at a checkpoint;
   removal happens only on the author's explicit instruction.