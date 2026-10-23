# Issues filed by @dmariak — assessment (2026-10-23)

Damian Mariak opened 11 issues against the dashboard on 2026-10-19 → 2026-10-23, with no labels
and no comments. This is the verdict on each one, after reading the code rather than the title.
Numbers are pass rates from the trainer; the implementation plan is
`.hermes/plans/2026-10-23_141500-merge-and-triage-dmariak-issues.md`.

## Verdicts

| # | Issue | Verdict | Why |
|---|---|---|---|
| 45 | Trigger specific evals N times | **Rejected** | `repeats` is a spec field at both levels (`spec-loader.ts:185,235`), resolved by `repeatCountFor()` (`run-plan.ts:40-49`), documented at `README.md:71`. The dashboard never passes `--repeats` (`app/api/run/route.ts:41-53`), so the YAML value already wins. Closed as not planned. |
| 52 | Search does not work for branch | **Build** | Real bug. The `q` `LIKE` clause covers suite, `eval_spec` and `description` but not `git_branch` (`runs-query.ts:148`). One column. Paired with the dropdown (#53), not instead of it. |
| 53 | No branch filter in Runs tab | **Build** | The backend is already done — `/api/branches` and `branchFilter()` both exist. `readFilters()` (`RunsView.tsx:128-141`) never reads `branch`, so the UI cannot send it. Front-end only. |
| 51 | Sort columns in Runs tab | **Build** | `ORDER BY timestamp DESC` is hardcoded (`runs-query.ts:309`). Sort by date, duration, cost, status, tokens via an allow-listed column map. Highest daily-use payoff of the batch. |
| 49 | Duplicated message during runs | **Build** | Cause found, not a design choice: `JobMonitor` renders in `LiveJobsStrip.tsx` (in the layout, global) **and** `app/run/page.tsx:244`. Both poll the same job, so two bars appear. Fix is a deletion. |
| 46 | Select runs and delete them | **Build** | Per-run `DELETE` exists (`app/api/runs/[id]/route.ts:103`); bulk does not. Shipping as checkboxes with **two** actions — archive is primary because it already exists (`archived_at`, `archiveRun`/`restoreRun`, `/archived`) and is reversible; delete is secondary and confirmed. |
| 50 | Group evals per run | **Build — schema change** | `runs` has no `job_id`, so a batch cannot be identified. Needs a migration. Also forces a Compare rework (below). |
| 55 | Execution history of a given eval | **Build after #51** | Per-spec history across the last N runs. Reuses the sort primitive from #51. |
| 54 | One-click-copy in text boxes | **Build** | Small, self-contained, ~30 lines. `navigator.clipboard`, no new dependency. |
| 56 | Filter the spec dropdown | **Build** | `<select>` at `app/run/page.tsx:270-282` has no filtering. Text input + `<datalist>` is the smallest change. |
| 35 | Trigger evals from a specific branch | **Build — scheduled last** | `prepareWorkspace(dir, 'worktree')` already exists in `src/runner/isolation.ts`. The work is wiring plus reliable worktree cleanup. Most invasive item; carries the #47 realpath trap for anyone touching it. |

## Two decisions that changed the shape of #50

**A run is a batch.** One Run-tab invocation is one run, whatever the spec count — running
everything yields one run, not N. A batch of one stays legal and renders identically.

This was not obvious from the issue title, and it has a consequence the issue does not
mention: Compare must compare **batches**. `app/compare/page.tsx:227` currently joins on
`case_id` **within a single run**, which only works when both runs contain the same case ids.
Under the batch model, Compare has to aggregate every `case_id` across a batch first — so
#50 cannot ship as a Runs-table-only change.

**Selection is archive-first.** Bulk delete alone would be irreversible and would destroy the
`test_cases` rows Compare depends on. Archive already exists end to end; what is missing is
only selecting many at once.

## Sequence

Four PRs, cheapest and most-used first:

1. **Runs-table ergonomics** — #52, #53, #51, #46. No migration; backend mostly present.
2. **Execution controls** — #56, #35.
3. **Batching** — #50 plus the Compare rework, then #55.

#49 and #54 slot into PR 3 as they are small and independent.

## Known gap after shipping

The dashboard has no browser-level test harness. #51, #53 and #54 are front-end only and will
be verified by hand against a running dashboard, which means they can rot silently once
merged. #52, #46 and #50 are covered by `tests/runs-query.test.ts`, the new bulk-route test and
`tests/db-schema.test.ts` respectively.