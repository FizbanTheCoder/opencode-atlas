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

**Wykonane 2026-09-30 → 2026-10-01 (Claude Code, worktree `atlas-wt/overlay-coverage`, branch `feat/overlay-coverage`).
Zakres 1–5 zrealizowany w całości; DoD spełniony w `packages/atlas`.** Ostatni commit kodu: `850328d` (docs README);
ten Status = kolejny commit na branchu. Sesja była przerwana limitem 2026-09-30 18:49 i wznowiona 2026-10-01 bez utraty pracy.

### Co zrobiono (commity w kolejności)
1. `8fbe0c9` — `src/core/model.ts` **addytywnie**: `EdgeSource` += `"runtime"`, `AtlasEdge.meta?`, `ProjectMeta.runtime?`,
   typy `RuntimeOverlay`, `NodeRuntimeMeta`, `EdgeRuntimeMeta`, `NodeEvalMeta`, `EvalLastRun`, `RuntimeWindow`,
   `RuntimeUnmatched`, `RuntimeProjectMeta`, `CoverageReport` (+ `CoverageRow`, `CoverageUncoveredNode`, …).
   `src/core/overlay.ts`: `applyOverlay(graph, runtime, {coverageKinds?})` — czysta, idempotentna (zdejmuje poprzedni
   overlay), rozwiązuje `meta.shortName` jak D2, akceptuje też starszy kształt z PLAN §2.6. Pięć reguł z briefu, każda z
   komunikatem „co to znaczy dla architekta" (ukryte sprzężenie / martwa deklaracja / nic nie weryfikuje / …).
   `src/core/coverage.ts`: `coverageReport`, `formatCoverage(table|md|json, by group|kind)`; graf bez overlayu →
   `hasOverlay:false`, 0 % i głośna nota „NO RUNTIME OVERLAY" (brak danych ≠ wszystko dobrze).
   Fixture `tests/fixtures/runtime.small.json` wyzwala **każdą regułę ≥ 1 raz** (w tym `declared-never-invoked` w obu
   poziomach: warning dla skilla, który działał, info dla test-summonera bez danych). `tests/overlay.test.ts` (17).
2. `ec50777` — `tests/coverage.test.ts` (10): liczniki per grupa/kind, 3 formaty, raport bez overlayu, 100 % pokrycia.
3. `4eac07c` — `src/cli/commands/overlay.ts` (`--out` domyślnie nadpisuje wejście, `--kinds`, `--json`; podsumowanie:
   pokrycie %, failing, uncovered, undeclared, never-invoked, unmatched) i `src/cli/commands/coverage.ts` (`--runtime`,
   `--format`, `--by`, `--kinds`, `--out`, `--config`, `--no-exit-code`; katalog = skan; **exit 1 przy `eval-failing`**).
   `tests/overlay-cli.test.ts` (10, spawn bez shella — Windows OK).
4. `1d0ba87` — renderery, **tylko gdy `graph.meta.runtime` istnieje** (stare snapshoty bez zmian, sprawdzone):
   D2 klasy `covered`/`uncovered`/`failing`/`invoked` + etykieta `×N`, krawędzie `runtime` (pomarańczowa kropkowana) i
   `never_invoked` (wyszarzona), kontener `legend`; Mermaid `classDef` + `linkStyle` per indeks krawędzi + legenda w `%%`;
   Obsidian frontmatter `eval_covered`/`eval_status`/`runtime_invocations`, sekcja **Evals**, adnotacje krawędzi, sekcja
   **Eval coverage** w `_atlas.md` i `<grupa>/_index.md`. Nowe snapshoty `render-{d2,mermaid,obsidian}-overlay.test.ts.snap`.
5. `850328d` — README `packages/atlas`: sekcja „Overlay i pokrycie evalami" (komendy, pola, tabela reguł, klasy renderów).

### Weryfikacja
- `packages/atlas`: **`pnpm test` 19 plików / 169 testów zielone, `pnpm typecheck` i `pnpm build` zielone.**
- Z korzenia: `pnpm typecheck` i `pnpm build` zielone dla obu pakietów. `pnpm test` w **`packages/agent-eval`**: 9 testów
  pada (`copilot-runner.test.ts`, `run-paths.test.ts`, `spawn EFTYPE` — spawn binarki `.cmd` bez shella na Node 24 /
  Windows). **Nie mój pakiet i nie mój branch**: `git log main..HEAD -- packages/agent-eval` jest pusty, a `main` ma już
  zmiany w tych dwóch plikach testowych (po punkcie odgałęzienia) — po merge do `main` problem nie powinien istnieć.
- Test ręczny na `C:/Users/lzie2/src/1und1/weles-js` (**tylko odczyt**; wszystkie pliki wyjściowe w katalogu
  tymczasowym): `atlas scan` → 76 węzłów / 119 krawędzi / 23 issues (bez zmian vs. faza 1). `agent-eval export-atlas`
  (S5a) **nie istnieje w tym worktree** (inny branch), więc zgodnie z briefem użyłem zapasowej ścieżki: syntetyczny
  `atlas-runtime.json` zbudowany na **realnych id** z grafu weles-js (okno 25 runów; 2 krawędzie delegacji test-wizarda
  zaobserwowane, 1 z użyciem krótkiej nazwy `agent:test-wizard-composer`; 1 niezadeklarowane `test-wizard → gauge-spec-guard`;
  1 failing eval; 1 unmatched). Wynik `atlas overlay`: pokrycie 3/33 (9,1 %), 1 failing, 30 uncovered, 1 undeclared,
  **12 `declared-never-invoked` warning** (pozostałe delegacje wizarda, które w „runach" nie wystąpiły) + 48 info bez danych,
  alias krótkiej nazwy rozwiązany, exit 0; `atlas coverage --format md` → tabela per grupa (test-wizard 2/8, test-summoner
  1/5, opsx/openspec/gauge 0 %), exit 1 z powodu failing; `atlas render` mermaid (13 `linkStyle`, 3 `classDef` pokrycia),
  d2 (13 krawędzi `never_invoked`, legenda) i obsidian (83 pliki, sekcja Eval coverage) — poprawne. `atlas lint weles-js`
  po zmianach: identyczny wynik (23 issues) — brak regresji.

### Pominięte / odstępstwa (świadome)
- **`src/index.ts` nie eksportuje** `applyOverlay`/`coverageReport` — plik poza listą własności. Dla S6 (dashboard) i S5a
  jedna linia do dodania przez integratora:
  `export { applyOverlay, hasOverlay, nodeEvalStatus, nodeInvocations, type OverlayOptions } from "./core/overlay.js"; export { coverageReport, formatCoverage } from "./core/coverage.js";`
- `kinds` dla `no-eval-coverage` jest konfigurowalne przez opcję funkcji / `--kinds`, **nie przez `atlas.config.ts`**
  (`src/config.ts` poza własnością). Jeśli ma być w configu: jedno pole `overlay.coverageKinds` + przekazanie w CLI.
- `atlas overlay` **nie** ustawia exit 1 przy failing (żeby `overlay && coverage` działało w pipeline); bramką jest `coverage`.
- Brak binarki `d2` na maszynie — składnia D2 (`class: [a; b]`, `style.bold`, `style.opacity`, `near: bottom-left`)
  sprawdzona tylko względem dokumentacji, nie przez render SVG.
- Kontrakt: akceptuję dodatkowo `evals.indirect` (S5a go emituje) — pokazywane w Obsidianie jako „indirect", liczone jako
  pokryte. Jeśli architekt chce traktować pokrycie pośrednie słabiej (np. osobna klasa), to decyzja do podjęcia.

### Otwarte pytania do integratora / S5a
1. Czy S5a emituje w `edges` tylko pary agent→agent (z `trace.subagent`), czy też agent→skill / agent→command? Overlay
   obsługuje wszystkie (rodzaj krawędzi runtime wnioskowany z celu), ale `declared-never-invoked` dla `uses-skill` /
   `runs-script` będzie ostrzegał fałszywie, jeśli agent-eval tych par **nie rejestruje**. Jeśli tak — sugeruję, by S5a
   dodało do `window` pole `observedEdgeKinds: ["delegates-to"]`, a overlay ograniczał regułę do tych rodzajów (łatwe, addytywne).
2. `window.runs === 0` → wszystkie `declared-never-invoked` są info (dużo szumu na dużym grafie, ale filtrowalne
   `--min-severity`). Alternatywa: w ogóle nie emitować przy 0 runów — zostawiam zgodnie z briefem („widoczne > ciche").

