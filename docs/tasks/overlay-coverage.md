# S5b — Overlay runtime + pokrycie evalami po stronie atlasu (`atlas overlay`, `atlas coverage`)

Monorepo `FizbanTheCoder/opencode-atlas`, pakiet `packages/atlas`, branch `feat/overlay-coverage`.
Cel biznesowy (użytkownik, 2026-09-30): **architekt AI dopracowujący agentów ma widzieć na jednej mapie, co agenci
deklarują, co się naprawdę dzieje w runach i które elementy są (nie)pokryte evalami.** Zasada: widoczne > ciche.

## Kontrakt wejścia: `atlas-runtime.json` (produkuje S5a w `packages/agent-eval`)
```jsonc
{
  "version": 1, "source": "agent-eval", "projectRoot": "C:/…/weles-js", "generatedAt": "…",
  "window": { "from": "…", "to": "…", "runs": 42, "branch": "main" },
  "nodes": {
    "agent:test-wizard": {
      "runtime": { "invocations": 42, "lastSeen": "…", "runIds": ["…"] },
      "evals": { "specs": ["evals/test-wizard.eval.yaml"], "cases": 7,
                 "lastRun": { "runId": "…", "status": "pass|fail|error", "passRate": 0.86, "timestamp": "…" } }
    },
    "skill:gauge-spec-guard": { "runtime": { "invocations": 17, "lastSeen": "…" } }
  },
  "edges": { "agent:test-wizard->agent:test-wizard/test-wizard-composer": { "invocations": 40, "lastSeen": "…" } },
  "unmatched": [ { "name": "some-short-name", "kind": "agent", "invocations": 3 } ]
}
```
Nazwy w `nodes`/`edges` są **id atlasu**; S5a mapuje krótkie nazwy przez ten sam alias co D2 (`meta.shortName`) —
nierozwiązane lądują w `unmatched`, a atlas robi z nich issue.

## Własność plików
- `src/core/overlay.ts` (`applyOverlay(graph, runtime): AtlasGraph`, czysta), `src/core/coverage.ts`
  (`coverageReport(graph): CoverageReport`, `formatCoverage(report, format)`), `src/cli/commands/overlay.ts`,
  `src/cli/commands/coverage.ts`
- `src/core/model.ts` — **tylko addytywnie**: typy `RuntimeOverlay`, `NodeRuntimeMeta`, `NodeEvalMeta`, `CoverageReport`
- `src/render/d2.ts`, `src/render/mermaid.ts`, `src/render/obsidian.ts` — **tylko** dodanie klas/kolorów wg
  `meta.evals`/`meta.runtime` (patrz niżej); nie zmieniaj istniejących snapshotów bez `meta.evals` (nowe klasy pojawiają
  się tylko, gdy graf ma overlay)
- `tests/overlay.test.ts`, `tests/coverage.test.ts`, `tests/fixtures/runtime.small.json` (pasujący do `graph.small.json`)
- README: sekcja „Overlay i pokrycie evalami"

## Zakres
1. **`applyOverlay`**: na węzłach `meta.runtime = {invocations, lastSeen, runIds?}` i `meta.evals = {specs, cases, lastRun}`;
   na krawędziach `meta.runtime`. Nowe issues (każde z czytelnym komunikatem *co to znaczy dla architekta*):
   - `no-eval-coverage` (**warning**) — agent/komenda/skill bez żadnego speca (`kinds` konfigurowalne, domyślnie agent+command+skill);
   - `eval-failing` (**error**) — `lastRun.status !== "pass"` lub `passRate < 1`;
   - `declared-never-invoked` (**warning**) — krawędź `delegates-to`/`uses-skill`/`runs-script` statyczna bez `runtime`
     w oknie z ≥ 1 runem, w którym węzeł źródłowy był wywołany (inaczej to tylko brak danych → `info`);
   - `runtime-undeclared-call` (**warning**) — para w `edges` overlay bez statycznej krawędzi → dodaj krawędź
     `source: "runtime"`, `confidence: 1`, `evidence: "agent-eval: N runs, last <date>"` (rozszerz `EdgeSource` o `"runtime"`
     — addytywne) i issue „ukryte sprzężenie: agent wywołuje X, choć nie deklaruje tego w prompcie ani permission.task";
   - `runtime-unmatched-name` (**warning**) — element z `unmatched`.
   `graph.meta.runtime = { source, window, coverage: {covered, total, byKind} }`.
2. **`atlas overlay <graph.json> <atlas-runtime.json> [--out graph.json]`** — zapisuje wzbogacony graf i wypisuje
   podsumowanie (pokrycie %, failing, undeclared, never-invoked).
3. **`atlas coverage <graph.json|dir> [--runtime atlas-runtime.json] [--format table|md|json] [--by group|kind]`** —
   raport pokrycia: per grupa i per kind: `total / covered / % / failing / never-invoked`, lista niepokrytych węzłów z
   ścieżką pliku. `--format md` gotowe do wklejenia w PR. Kod wyjścia 1 gdy jest `eval-failing`.
4. **Rendery**: gdy węzeł ma `meta.evals`: klasa `covered` (zielona obwódka) / `uncovered` (szara przerywana) /
   `failing` (czerwone wypełnienie); gdy ma `meta.runtime.invocations > 0`: pogrubienie/etykieta `×N`; krawędzie
   `source: "runtime"` kolor pomarańczowy, kropkowane; `declared-never-invoked` — krawędź wyszarzona. Legenda w D2
   (kontener `legend`) i w Mermaid (komentarz + `classDef`). Obsidian: pola frontmatteru `eval_covered`, `eval_status`,
   `runtime_invocations` (Dataview) i sekcja „Evals".
5. Testy: overlay na `graph.small.json` + `runtime.small.json` (każdy typ issue co najmniej raz), coverage w 3 formatach,
   render snapshoty **nowe** (`render-*-overlay.snap`), CLI end-to-end.

## Ręczny test
`packages/agent-eval` po S5a: `agent-eval export-atlas --project C:/Users/lzie2/src/1und1/weles-js --out out/runtime.json`
(weles-js **tylko do odczytu** — nigdy nie modyfikuj `C:/Users/lzie2/src/1und1`), potem
`atlas scan weles-js --out out/g.json && atlas overlay out/g.json out/runtime.json --out out/g.rt.json && atlas coverage out/g.rt.json --format md`
i `atlas render out/g.rt.json --format mermaid`. Jeśli S5a nie jest gotowe, użyj `tests/fixtures/runtime.small.json`.

## Status
_(uzupełnia wykonawca)_
