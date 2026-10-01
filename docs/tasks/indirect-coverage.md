# S10 — Pokrycie pośrednie jako osobny, widoczny stan `indirect`

Monorepo, branch `feat/indirect-coverage`. Dotyka obu pakietów (atlas: overlay/coverage/rendery; agent-eval: dashboard
`atlas-client`, Legend, CoveragePanel). Decyzja użytkownika 2026-10-01: pokrycie pośrednie ma być **osobnym stanem
widocznym na mapie**, nie „pokryte" ani „niepokryte". Zasada: widoczne > ciche.

## Problem (stan po merge S5a/S5b/S6)
- `agent-eval export-atlas` oznacza węzeł, który nie ma własnego speca, ale występuje w `expect_subagents/expect_skills/
  expect_commands` innego speca, jako `evals: { specs: [], indirect: true, indirectSpecs: [...] }` i **liczy go jako pokryty**
  (`summary.nodesCovered` zawiera `nodesIndirectOnly`).
- `atlas overlay` / `atlas coverage` (S5b) patrzą na `evals.specs.length` → taki węzeł jest **niepokryty** (`no-eval-coverage`).
- Przykład: `examples/orchestrator-project` → `agent:calc-helper` (wywołany 1×, oczekiwany przez spec orkiestratora).

## Docelowa semantyka (jedna dla obu pakietów)
`nodeEvalStatus(node)` ∈ `failing | covered | indirect | uncovered | n/a` (n/a = kind poza `coverageKinds`):
- `covered` — ma ≥ 1 własny spec (`evals.specs.length > 0`) i ostatni run nie jest failing;
- `indirect` — brak własnego speca, `evals.indirect === true` (`indirectSpecs` niepuste);
- `uncovered` — ani własnego, ani pośredniego;
- `failing` — jak dotąd (`lastRun.status !== "pass"` lub `passRate < 1`), niezależnie od własny/pośredni.
Lint: `no-eval-coverage` (warning) tylko dla `uncovered`; **nowe** `eval-coverage-indirect` (warning, komunikat: „X jest
oczekiwany przez spec(y) Y jako subagent/skill, ale nie ma własnego speca — jego zachowanie jest testowane tylko
przez orkiestratora; dodaj spec `agent: X`"). Raport `coverage`: osobne kolumny `covered / indirect / uncovered`,
procent liczony z **własnych** speców, a w nawiasie „(+N indirect)"; `summary` eksportu i `graph.meta.runtime.coverage`
dostają `indirect` jako osobne pole; `nodesCovered` **nie** obejmuje indirect.

## Własność plików
- `packages/atlas/src/core/overlay.ts`, `src/core/coverage.ts`, `src/core/model.ts` (addytywnie: `NodeEvalMeta.indirectSpecs?`,
  `CoverageRow.indirect`), `src/render/{d2,mermaid,obsidian}.ts` (klasa/kolor `indirect`: żółta/bursztynowa przerywana
  obwódka + legenda), `src/cli/commands/coverage.ts` (kolumna), testy `tests/overlay*.test.ts`, `tests/coverage*.test.ts`,
  `tests/render-*-overlay*.test.ts` + snapshoty, `tests/fixtures/runtime.small.json` (dodaj węzeł indirect-only)
- `packages/agent-eval/src/instrument/atlas-runtime.ts` (summary: `nodesCovered` bez indirect, `nodesIndirectOnly` zostaje),
  `src/cli/export-atlas.ts` (wydruk „coverage: a own, b indirect, c none"), `src/dashboard/lib/atlas-client.ts`
  (`applyRuntimeLocally` + `nodeEvalStatus` z tą samą semantyką), `components/map/{Legend,CoveragePanel,NodePanel,GraphCanvas}.tsx`
  (stan `indirect`: kolor, filtr „only uncovered" ma opcję „include indirect", panel węzła pokazuje `indirectSpecs`),
  `app/page.tsx` (kafelek: „X% own · N indirect · M uncovered"), testy `tests/dashboard/map-*.test.ts`, `tests/instrument/atlas-runtime.test.ts`
- README obu pakietów (akapit o trzech stanach)

## Weryfikacja
```bash
cd packages/agent-eval && node bin/agent-eval.js export-atlas --project examples/orchestrator-project --db agent-eval.db --evals-dir examples/orchestrator-project/evals --branch all --out ../../out/orch-runtime.json
cd ../atlas && node bin/atlas.js scan ../agent-eval/examples/orchestrator-project --out ../../out/orch.json && node bin/atlas.js overlay ../../out/orch.json ../../out/orch-runtime.json --out ../../out/orch.rt.json && node bin/atlas.js coverage ../../out/orch.rt.json --format md --no-exit-code
```
Oczekiwane: `agent:calc-helper` = **indirect** (nie uncovered), issue `eval-coverage-indirect`, raport „1 own (50%) + 1 indirect
+ 0 uncovered", mermaid/d2 z klasą `indirect`, dashboard `/api/map` → `summary.nodesCovered = 1`, `nodesIndirectOnly = 1`,
strona `/map` pokazuje bursztynową obwódkę i legendę. Dashboard działa na porcie 3003 (panel Herdr `wP:p4`) — po zmianach
w `src/dashboard` Next przeładuje się sam; jeśli nie, zrestartuj `node bin/agent-eval.js dashboard --port 3003`.
weles-js (`C:/Users/lzie2/src/1und1`) tylko do odczytu.

## Status

**Wykonane 2026-10-01, branch `feat/indirect-coverage`, 4 commity z kodem + ten (Status). Ostatni commit z kodem: `cdad413`.**
DoD: `pnpm typecheck`, `pnpm build` zielone z korzenia; testy: atlas **187/187** (20 plików), agent-eval **567** testów
(76 plików; patrz uwaga o `map-perf` niżej); ręczny test na `examples/orchestrator-project` i na weles-js (tylko odczyt —
`git status` w `C:/Users/lzie2/src/1und1/weles-js` pusty po teście).

### Co zrobione

**Semantyka (jedna dla obu pakietów)** — `nodeEvalStatus` ∈ `covered | failing | indirect | uncovered | none` (dashboard:
`coverageState`, `'n/a'` zamiast `none`, plus alias `nodeEvalStatus`): `covered` = własny spec; `indirect` = `evals.specs`
puste i `evals.indirect === true` (albo samo `indirectSpecs` niepuste — tolerancja na producenta bez flagi); `uncovered` =
nic; `failing` = ostatni run nie-zielony, własny czy pośredni. Pokrycie pośrednie **nie** wchodzi do procentu i **nie** jest
„uncovered".

**packages/atlas**
- `model.ts` (addytywnie): `NodeEvalMeta.indirectSpecs?`, `CoverageCounts.indirect`, `CoverageRow.indirect` + `uncovered`,
  `CoverageReport.indirect: CoverageIndirectNode[]`, `CoverageFailingNode.indirectSpecs?`.
- `overlay.ts`: nowa reguła **`eval-coverage-indirect`** (warning; komunikat: „X is expected by <specy> (as a subagent or
  parent / as an expected skill / command) but has no spec of its own [although it ran N× in …] — tested only through the
  orchestrator's expectations; add evals/<name>.eval.yaml with `kind: X`"); `no-eval-coverage` tylko dla `uncovered`;
  `eval-failing` także dla węzła indirect (osobny komunikat: „is part of a failing eval (…) and has no spec of its own —
  orchestrator's expectations not met or the orchestrator itself is broken; add a spec to tell them apart");
  `graph.meta.runtime.coverage = {total, covered, indirect, kinds, byKind{…,indirect}}`; helpery `nodeHasOwnSpec`,
  `nodeIsIndirect`, `nodeIndirectSpecs`. `normalizeNodeEntry` kopiuje `indirectSpecs`.
- `coverage.ts`: kolumny `total / covered / indirect / uncovered / % / failing / never-invoked`, nagłówek
  `a / b (x%) (+N indirect)` (nawias tylko gdy N > 0), sekcja **INDIRECT ONLY** (table) / **⚠️ Indirect only** (md) z kolumną
  „expected by"; failing z pustymi `specs` pokazuje `(indirect: …)`. CLI `coverage --out` i podsumowanie `atlas overlay`
  drukują indirect (`agent=1/2+1i`, wiersz `indirect only: N ← …`).
- Rendery: d2 klasa `indirect` (`#D97706`, przerywana, width 3) + wpis w legendzie, tytuł legendy `+N indirect`; mermaid
  `classDef indirect` + `%% overlay: … +N indirect` + legenda „amber dashed"; obsidian frontmatter **`eval_coverage`**
  (`covered|indirect|uncovered|failing`), `eval_covered` = tylko własny spec, `eval_status` dla indirect = status runu
  speca orkiestratora, sekcja Evals „indirect only ◐ / expected by / last run of that spec", `_atlas.md` i `<grupa>/_index.md`
  z „+N indirect" i listą **◐ Indirect only**, frontmatter `eval_indirect_nodes`.
- Fixture `tests/fixtures/runtime.small.json`: `command:summon` = indirect-only (oczekiwany przez
  `evals/test-wizard.eval.yaml`, 5 wywołań, lastRun pass) → fixture wyzwala każdą regułę overlayu (6) co najmniej raz.
  Testy: `overlay.test.ts` (+2 testy: indirect, failing-indirect), `coverage.test.ts` (+1), `overlay-cli.test.ts`,
  `render-*-overlay.test.ts` + 3 snapshoty zaktualizowane (diff przejrzany: tylko klasa/legenda/sekcje indirect).

**packages/agent-eval**
- `instrument/atlas-runtime.ts`: `summarizeAtlasRuntime` → `nodesCovered` = tylko własne specy (wcześniej zawierało
  indirect), `nodesIndirectOnly` osobno; `export-atlas` drukuje `coverage: a own, b indirect, c none` + jednozdaniowe
  wyjaśnienie stanów.
- Dashboard `lib/atlas-client.ts`: `CoverageState` z `indirect`, `nodeHasOwnSpec`/`nodeIsIndirect`, `applyRuntimeLocally`
  emituje `eval-coverage-indirect`, `coverageReport` ma `indirect` + `indirectNodes` w wierszach i `byKind`,
  `MapFilters.includeIndirect` (URL `indirect=1`) rozszerza „only uncovered", `STATUS_COLOR.indirect = #fbbf24`, graf
  syntetyczny ma węzły indirect (bez dodatkowych `rnd()` — sekwencja perf-testu stabilna).
- `GraphCanvas` (`cov-indirect` = bursztynowa przerywana obwódka 3 px), `Legend` (wiersz), `CoveragePanel` („X% own ·
  N indirect · M uncovered", kolumny, sekcja **Indirect only** z „via <spec>" i Generate eval stub), `NodePanel` (badge
  „◐ indirect only", Evals: „expected by" + „last run of that spec", akcja stub zamiast run), kafelek Overview
  („X% own · N indirect · M uncovered").
- Testy `tests/dashboard/map-{coverage,overlay,elements,filters}.test.ts` + fixture `tests/dashboard/fixtures/runtime.small.json`
  (`command:summon` indirect, bez runtime — żeby nie ruszać asercji `declared-never-invoked`).
- README obu pakietów: tabela trzech stanów, reguła `eval-coverage-indirect`, kolumny raportu, legenda mapy, filtr.

### Pliki spoza listy własności (świadomie, minimalnie — żaden równoległy strumień ich nie dotyka)
- `packages/agent-eval/src/dashboard/components/map/Filters.tsx` — chip **„include indirect"** (widoczny, gdy „only uncovered"
  aktywny) + prop `indirectCount`. Brief wymaga tej opcji filtra, a UI filtra żyje tylko tu.
- `packages/agent-eval/src/dashboard/app/map/page.tsx` — przekazanie `indirectCount` do `Filters`, stat „coverage" pokazuje
  `X% own · N indirect · M uncovered · F failing`.
- `packages/atlas/src/cli/commands/overlay.ts` — podsumowanie po `atlas overlay`: `(+N indirect)`, `kind=a/b+Ni`, wiersz
  `indirect only:`. Bez tego stan byłby niewidoczny w wydruku (zasada „widoczne > ciche").
- `packages/agent-eval/tests/cli/export-atlas.test.ts` — jedna asercja na zmieniony wydruk `coverage:`.

### Weryfikacja (wyniki)
- `examples/orchestrator-project` (DB skopiowana z `fizban_open_code_visualization/packages/agent-eval/agent-eval.db` do
  katalogu tymczasowego; `--project` = ścieżka z głównego checkoutu, bo tam są zapisane runy): `export-atlas` →
  `coverage: 1 own, 1 indirect, 0 none`; `atlas overlay` → `coverage: 1 / 2 (50%) … (+1 indirect)  agent=1/2+1i`,
  `indirect only: 1 ← agent:calc-helper`; `atlas coverage --format md` → „## Eval coverage — 1 / 2 (50%) (+1 indirect)",
  „### Uncovered (0)", „### ⚠️ Indirect only (1) | agent:calc-helper | evals/orchestrator.eval.yaml | 1 |"; issue
  `eval-coverage-indirect` dla `agent:calc-helper` („…although it ran 1× in 1 run…"); mermaid `classDef indirect` +
  `class agent_calc_helper indirect`; d2 `class: [agent; indirect; invoked]` + legenda. **Dokładnie jak w „Oczekiwane".**
- Dashboard: uruchomiony **z tego worktree** na porcie 3013 (ten na 3003 działa z głównego checkoutu i nie widzi tego
  brancha, więc nie mógł się przeładować): `/api/map?project=<orchestrator>` → `summary.nodesCovered = 1`,
  `nodesIndirectOnly = 1`, `calc-helper.evals = {specs: [], indirect: true, indirectSpecs: [evals/orchestrator.eval.yaml]}`;
  `/map` i `/` kompilują się i zwracają 200. Bursztynowa obwódka/legenda/filtr sprawdzone testami jednostkowymi
  (`cov-indirect` w klasach cytoscape, `includeIndirect` w `applyFilters`) i typecheckiem Next (`tsc -p src/dashboard`);
  nie oglądałem przeglądarką. Po merge do main dashboard na 3003 pokaże stan po restarcie/przeładowaniu.
- weles-js (read-only): `export-atlas` → `5 own, 0 indirect, 28 none` (7 speców, 1 run, żaden spec nie ma `expect_*`
  mapującego się na graf), `atlas coverage --by kind` → kolumna `indirect` = 0 wszędzie, 28 uncovered. Katalog nietknięty.

### Uwagi / otwarte
1. `tests/dashboard/map-perf.test.ts` raz nie zmieścił się w budżecie czasu (`layoutMs < 2500`, dostał 7,6 s) przy pełnym
   `pnpm test` z korzenia równolegle z buildem Next; sam przechodzi (3/3) i przechodzi w suicie agent-eval. To budżet
   wydajnościowy, nie regresja — graf syntetyczny ma tyle samo węzłów/krawędzi (zmieniły się tylko `meta.evals` i issues).
2. Dashboard liczy `covered` **bez** failing (konwencja S6: każdy węzeł w dokładnie jednym kubełku covered/indirect/
   failing/uncovered), atlas liczy `covered` **z** failing (S5b). Nie ruszałem tego — poza zakresem — ale to rozjazd procentu
   między `atlas coverage` a mapą dla projektów z failing evals. Do decyzji integratora.
3. S9 (`render/graphify.ts`): jeśli renderer switchuje wyczerpująco po `NodeEvalStatus`, po merge trzeba dodać gałąź
   `indirect` (typ unii się poszerzył; `tsc` to pokaże).
4. `eval-failing` dla węzła indirect to error, choć może być „winny" orkiestrator — komunikat to mówi i radzi dodać własny
   spec. Zgodne z decyzją z briefu („failing niezależnie od własny/pośredni").
5. Oznaczanie indirect po stronie producenta (`parent`, `expect_*`, agent komendy) bez zmian — S5a; atlas tylko konsumuje.
