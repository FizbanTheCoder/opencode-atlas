# S6 — Dashboard: interaktywna mapa atlasu z pokryciem evalami i danymi runtime

Monorepo `FizbanTheCoder/opencode-atlas`, pakiet `packages/agent-eval/src/dashboard` (Next.js 15, React 19, App Router,
better-sqlite3, style inline, bez biblioteki UI), branch `feat/dashboard-map`. Decyzja D-8: **jeden dashboard**.
Cel biznesowy: architekt AI klika agenta i widzi w jednym miejscu: deklarowane relacje z dowodami, issues lintu,
realne wywołania z runów, pokrycie evalami i wynik ostatniego runu; problemy mają być widoczne od pierwszego rzutu oka.

## Źródła danych (kontrakty)
- `GET /api/map?project=<path>` → `{ graph: AtlasGraph, runtime?: AtlasRuntime }` (S5a). Jeśli S5a nie jest jeszcze
  zmergowane, zbuduj route tymczasowo na `buildGraph` z `opencode-atlas` (`workspace:*`) i pliku
  `packages/atlas/tests/fixtures/runtime.small.json` jako przykładzie runtime; oznacz to w Statusie.
- `applyOverlay(graph, runtime)` i `coverageReport(graph)` z `opencode-atlas` (S5b) — jeśli jeszcze nie ma, licz pokrycie
  lokalnie z `runtime.nodes[*].evals` (ten sam algorytm: węzeł kind agent/command/skill bez `evals.specs` = niepokryty).
- Live update: `GET /api/map/events?project=<path>` (SSE) — po stronie serwera `watchProject(root)` z `opencode-atlas`
  (jeden watcher per projekt, cache w module), zdarzenie `graph` → wysyłka `{ graph }`; klient odświeża bez przeładowania.

## Własność plików (`packages/agent-eval/src/dashboard/`)
- `app/map/page.tsx` (przepisz), `components/map/*` (nowe: `GraphCanvas.tsx`, `NodePanel.tsx`, `IssuesPanel.tsx`,
  `CoveragePanel.tsx`, `Legend.tsx`, `Filters.tsx`), `app/api/map/events/route.ts` (nowy), `lib/atlas-client.ts`
- `package.json` dashboardu: **jedna** biblioteka grafu — `cytoscape` + `cytoscape-dagre` (radzi sobie z >150 węzłami,
  layout warstwowy dobrze pokazuje orkiestrator → subagenci → skille); React Flow tylko jeśli pomiar na weles-js
  (76 węzłów) i na `graph.small.json` pokaże problem — opisz decyzję w Statusie.
- `app/page.tsx` — tylko dodanie kafelka „Atlas coverage: X% (N uncovered, M failing)" z linkiem do `/map`
- testy: `tests/dashboard/map-*.test.ts` (logika: filtrowanie, mapowanie grafu na elementy cytoscape, obliczanie
  pokrycia; komponenty bez DOM-heavy testów)

## Zakres
1. **Graf**: węzły kolor per `kind`, obwódka per stan pokrycia (zielona = pokryty, szara przerywana = bez speca, czerwona
   = `eval-failing`), rozmiar/etykieta `×N` per `meta.runtime.invocations`; krawędzie: statyczne ciągłe, `llm` przerywane,
   `runtime` pomarańczowe kropkowane, `declared-never-invoked` wyszarzone; kontenery (compound nodes) per `group`.
   Legenda zawsze widoczna.
2. **Filtry**: kind, group, source (static/llm/runtime), „tylko problemy" (węzły z issues + sąsiedzi), „tylko niepokryte",
   szukajka po nazwie. Stan filtrów w URL (query), żeby dało się linkować widok.
3. **Panel węzła** (klik): meta z frontmatteru (`mode`, `model`, `permission`), summary, krawędzie wychodzące/wchodzące z
   `evidence` (klik = `vscode://file/<projectRoot>/<path>:<line>`), issues węzła, `runtime` (wywołania, ostatnio), `evals`
   (lista speców, cases, ostatni run ze statusem i linkiem do `/runs/<id>`), przycisk „Run evals for this node"
   (istniejący `/api/run` z filtrem `--agent`/`--spec`).
4. **Panel Issues**: wszystkie issues grafu z severity, klik → wycentruj węzeł. **Panel Coverage**: tabela per grupa
   (`total / covered / % / failing / never-invoked`) + lista niepokrytych z przyciskiem „Generate eval stub"
   (istniejące `agent-eval init --from-opencode` / `generate --agent`).
5. **SSE**: zmiana promptu w projekcie → graf odświeżony < 2 s (kryterium fazy 4 z planu).
6. Wydajność: pomiar na weles-js (76 węzłów) i na syntetycznym grafie 300 węzłów (wygeneruj w teście) — czas pierwszego
   renderu < 1 s; jeśli nie, włącz `hideEdgesOnViewport`/`textureOnViewport` cytoscape.

## Poza zakresem
Eksport runtime (S5a), reguły lintu overlay (S5b), edycja promptów z UI.

## Ręczny test
```bash
pnpm --filter agent-eval dashboard   # lub: cd packages/agent-eval && node bin/agent-eval.js dashboard --port 4321
# przeglądarka: http://127.0.0.1:4321/map?project=C:/Users/lzie2/src/1und1/weles-js   (weles-js TYLKO DO ODCZYTU)
curl -s "http://127.0.0.1:4321/api/map?project=C:/Users/lzie2/src/1und1/weles-js" | head -c 400
```
Do testu SSE użyj **kopii** `.opencode/` weles-js w katalogu tymczasowym (nigdy nie edytuj `C:/Users/lzie2/src/1und1`).

## Status
_(uzupełnia wykonawca)_
