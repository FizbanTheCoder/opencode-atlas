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
_(uzupełnia wykonawca)_
