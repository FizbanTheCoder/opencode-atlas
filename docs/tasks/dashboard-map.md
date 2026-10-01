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

**Wykonawca:** Claude Code (Fable 5.1), worktree `C:/Users/lzie2/src/atlas-wt/dashboard-map`, branch `feat/dashboard-map`.
**Ostatni commit kodu:** `db2e2bd test(dashboard-map): perf test best-of-2 …` (9 commitów od `ff3dd32`; commit z tym Statusem jest 10.).
**Sesje:** 2026-09-30 wieczór (przerwana limitem) + 2026-10-01 rano (wznowiona od niezacommitowanych testów).

### Zrobione (zakres 1–6)
1. **Graf** — `components/map/GraphCanvas.tsx`: cytoscape + cytoscape-dagre (ranker `tight-tree`, układ TB domyślnie, przełącznik LR). Węzły: kolor + **kształt** per `kind` (paleta 6 barw zwalidowana walidatorem skilla dataviz na tle `#0f172a`; pliki/zewnętrzne neutralne), obwódka = pokrycie (zielona ciągła / szara przerywana / czerwona podwójna `eval-failing`), halo (underlay) czerwone/bursztynowe = error/warning lintu na węźle, rozmiar + etykieta `×N` z `meta.runtime.invocations`, kontenery compound per `group`. Krawędzie: statyczne ciągłe, `llm` fioletowe przerywane, `runtime` pomarańczowe kropkowane, `declared-never-invoked` wyszarzone, `mentions` słabsze; etykieta `kind` na hover/zaznaczeniu. Klik węzła przyciemnia graf poza sąsiedztwem. Legenda (`Legend.tsx`) zawsze widoczna (przycisk ukrywa).
2. **Filtry** — `Filters.tsx` + `applyFilters`/`parseFilters`/`filtersToParams` w `lib/atlas-client.ts`: kind, group (z koszykiem `(no group)`), source krawędzi, „only problems" (węzły z issues + sąsiedzi, z poszanowaniem filtrów kind/group), „only uncovered", szukajka (trafienia + sąsiedzi, trafienia podświetlone). Stan w URL: `?project=&node=&kinds=&groups=&sources=&problems=1&uncovered=1&q=` (replaceState bez nawigacji; zapis dopiero po hydratacji — pierwsza wersja kasowała query przy starcie).
3. **Panel węzła** — `NodePanel.tsx`: kind/nazwa/badge pokrycia, ścieżka i evidence jako `vscode://file/<root>/<path>:<line>`, grupa, summary, issues węzła, frontmatter (`mode`, `model`, `temperature`, `hidden`, `permission` jako JSON, pozostałe meta), runtime (invocations, lastSeen, runIds → `/runs/<id>`), evals (specs → VS Code, cases, ostatni run ze statusem/passRate → `/runs/<runId>`), krawędzie wychodzące/wchodzące z source, confidence, `×N runs`, „never invoked", regułą D*. Akcje: **Run evals for this node** (`POST /api/run` z `--spec <pierwszy spec>` albo `--agent <nazwa>`; link do `/run?job=`), **Generate eval stub** dla niepokrytych.
4. **Panel Issues** (`IssuesPanel.tsx`: severity → reguła → lista, klik centruje węzeł) i **Panel Coverage** (`CoveragePanel.tsx`: nagłówek `X% · N uncovered · M failing · K never-invoked`, tabela per group/kind `total / covered / % / failing / never-invoked`, listy failing i uncovered z przyciskiem **Generate eval stub**; baner z komendą `agent-eval export-atlas`, gdy brak danych runtime).
5. **SSE** — `app/api/map/events/route.ts` + `lib/atlas-server.ts`: `watchProject` z `opencode-atlas`, **jeden watcher per projekt** (rejestr na `globalThis`, licznik klientów, zamknięcie 30 s po ostatnim kliencie), zdarzenie `graph` = `{ graph, runtime?, overlayApplied, changedPaths }`, heartbeat 15 s. Klient (`EventSource`) podmienia graf bez przeładowania, pokazuje „live" i czas/pliki ostatniej aktualizacji. Test na **kopii** `.opencode` weles-js w katalogu tymczasowym: dopisanie linii do `agents/test-wizard.md` → zdarzenie `graph` po **1,3 s** (curl z timestampami, wliczony narzut logowania).
6. **Wydajność** — pomiary niżej; `hideEdgesOnViewport` + `textureOnViewport` włączane automatycznie powyżej 200 węzłów/krawędzi („low detail" w chipie render). Chip `render` pokazuje czas i rozkład add / dagre / paint w tooltipie.
7. **API** — `app/api/map/route.ts` (**przepisane tymczasowo**, patrz niżej): `GET /api/map?project=` → `{ graph, runtime?, overlayApplied, runtimeSource }` z `buildGraph`+`loadConfig`; runtime z `<project>/atlas-runtime.json`, `<project>/out/atlas-runtime.json`, `<agent-eval root>/out/atlas-runtime.json` lub `ATLAS_RUNTIME_FILE`; `GET /api/map?synthetic=300` → deterministyczny graf syntetyczny. `POST /api/map/stub` `{projectPath, kind, name}` → `evals/<name>.eval.yaml` (409 gdy istnieje; tylko projekty z allowlisty; agent zachowuje pełną nazwę `folder/name`, bo `spec-filter` szuka `.opencode/agents/<agent>.md`).
8. **Overlay/pokrycie lokalnie** (S5b niezmergowane): `applyRuntimeLocally` w `lib/atlas-client.ts` = algorytm z briefu S5b (`no-eval-coverage` warning, `eval-failing` error, `declared-never-invoked` warning, `runtime-undeclared-call` + krawędź `source:"runtime"`, `runtime-unmatched-name`, `graph.meta.runtime.coverage`); no-op, gdy graf już ma `meta.runtime`. Serwer używa `applyOverlay` z atlasu, **jeśli** eksport istnieje (detekcja w runtime), inaczej zostawia nakładanie klientowi — po merge S5b nic nie trzeba zmieniać poza ewentualnym usunięciem lokalnej kopii algorytmu.
9. **Kafelek** na `app/page.tsx`: „Atlas coverage X% · N uncovered · M failing · K lint errors" (+ „no runtime export yet"), link `/map?project=`; bez projektu — podpowiedź wyboru.
10. **Testy** `tests/dashboard/map-{overlay,coverage,filters,elements,perf}.test.ts` (31 testów) + `tests/dashboard/fixtures/runtime.small.json` pasujący do `packages/atlas/tests/fixtures/graph.small.json` (każdy typ issue ≥ 1 raz). README pakietu: sekcja „Atlas map".

### Decyzja: cytoscape (bez React Flow)
Brief: React Flow tylko gdy pomiar pokaże problem. Pomiary (dagre `tight-tree`, compound nodes, `nodeDimensionsIncludeLabels: false`):

| graf | headless Node (vitest, best-of-2) | headless Chrome (CDP, software rendering, `next dev`) |
|---|---|---|
| weles-js, 76 węzłów / 120 krawędzi | elements 0,5 ms · dagre **149 ms** (scan 154 ms) | render **395–676 ms** (add 9 · dagre 600 · paint 67) |
| syntetyczny 300 węzłów / 290 krawędzi | elements 2 ms · dagre **196 ms** | render **1 273–1 559 ms** (add 19 · dagre 921 · paint 332), low detail |

Headless Chrome bez GPU jest ~3× wolniejszy niż Node w samym dagre, więc w zwykłej przeglądarce 300 węzłów powinno mieścić się w ok. 0,5 s; na weles-js budżet < 1 s spełniony także w headless. `network-simplex` był 4× wolniejszy (558 ms vs 125 ms w Node) — stąd `tight-tree`. **Nie weryfikowałem w prawdziwej (nie-headless) przeglądarce** — proszę sprawdzić chip `render` na weles-js i na `/map?synthetic=300`.

### Pliki poza listą własności (do wiadomości integratora)
- `src/dashboard/app/api/map/route.ts` — **przepisane** (brief: „zbuduj route tymczasowo na buildGraph"); S5a zastąpi je adapterem — kontrakt `{ graph, runtime }` ten sam; przy merge niech wygra wersja S5a (moja strona wymaga tylko pól `graph`, `runtime?`, `overlayApplied?`, `runtimeSource?`).
- `src/dashboard/lib/atlas-server.ts` (nowy; glue serwerowe: buildGraph, runtime, rejestr watcherów — route Next nie może eksportować helperów), `src/dashboard/app/api/map/stub/route.ts` (nowy; potrzebny do „Generate eval stub"), `tests/dashboard/map-fixtures.ts`, `tests/dashboard/fixtures/runtime.small.json`.
- `packages/agent-eval/README.md` (sekcja „Atlas map" + 1 linijka o Map), `pnpm-lock.yaml` (nowe deps dashboardu: `cytoscape`, `cytoscape-dagre`, `@types/*`, `opencode-atlas: workspace:*`).

### Pominięte / ograniczenia
- **„Run evals for this node"** przetestowane tylko do poziomu żądania (`/api/run` wymaga działającego `opencode serve`) — evali nie uruchamiałem.
- **`agent-eval dashboard` (Turbopack) nie startuje w monorepo**: `TurbopackInternalError: Next.js package not found` (pnpm, `outputFileTracingRoot` w `next.config.ts` = `packages/agent-eval`). **Nie moje pliki** (`src/cli/dashboard.ts`, `next.config.ts`). Obejście użyte w teście: `cd src/dashboard && AGENT_EVAL_DB=… AGENT_EVAL_ROOT=… npx next dev --hostname 127.0.0.1 --port 4321` (webpack) — działa; `next build` też przechodzi (ostrzeżenie EPERM symlink `better-sqlite3` przy `output: standalone` — wcześniejsze, Windows). Propozycja: `outputFileTracingRoot` → korzeń monorepo lub `turbopack.root`, albo zdjąć `--turbopack` z `dashboardNextArgs`.
- `pnpm test` w korzeniu: **9 testów czerwonych poza moim zakresem** (`tests/cli/run-paths.test.ts` — oczekiwania ścieżek POSIX na Windows; `tests/runner/copilot-runner.test.ts` — stub executable); pliki nietknięte przeze mnie. Wszystkie moje testy i cały atlas zielone; `pnpm typecheck`, `pnpm build`, `next build` zielone.
- `declared-never-invoked` emituję tylko gdy węzeł źródłowy ma `invocations > 0` (warning); wariantu `info` „brak danych" z briefu S5b nie emituję (szum na każdej krawędzi bez runtime). Po merge S5b obowiązuje jego implementacja.
- Na świeżym watcherze klient dostaje graf dwa razy (mój natychmiastowy + `setImmediate` watchera) — nieszkodliwe, niededuplikowane.
- Dane runtime dla weles-js w teście ręcznym były **ręcznie spreparowane** (5 speców z `evals/` prawdziwe, invocations/lastRun wymyślone) — `packages/agent-eval/out/atlas-runtime.demo.json` (gitignored); podłączenie: `ATLAS_RUNTIME_FILE=<ścieżka>`. Prawdziwe dane da `agent-eval export-atlas` (S5a).
- **Autor commitów:** 6 pierwszych commitów (do `ecdd9fa`) ma tożsamość `leszek-zielinski_uics` (konfiguracja repo zmieniona w międzyczasie), od `aeeba73` — `leszek.zielinski@aol.com`. Do przepisania razem z pozostałymi (notatka integratora).
- weles-js (`C:/Users/lzie2/src/1und1`) **nietknięte** — `git status` czyste; test SSE i stubów na kopii w katalogu tymczasowym.

### Ręczny test (wykonany 2026-10-01)
`curl /api/map?project=C:/Users/lzie2/src/1und1/weles-js` → 200, 84 kB, 0,4 s, 76 węzłów / 119 krawędzi / 23 issues (z demo-runtime: 120 krawędzi, 75 issues, pokrycie 12 % — 4/33, 1 failing, 22 never-invoked). Zrzuty headless Chrome (mapa, panel węzła `agent:test-wizard`, filtr `problems=1` + zakładka Issues, graf syntetyczny) obejrzane; leżą w katalogu tymczasowym sesji, nie w repo. `POST /api/map/stub` na kopii: 201 → 409 przy powtórce, 400 dla `../x` i projektu spoza allowlisty.

### Otwarte pytania
1. Czy po merge S5a `/api/map` ma nadal akceptować `?synthetic=N` (pomiar wydajności / demo)? Jeśli nie — chip `render` zostaje, test perf działa na grafie syntetycznym offline.
2. Czy „Generate eval stub" ma wołać CLI `init --from-opencode` (tworzy wszystkie stuby + config + example w projekcie) zamiast zapisu jednego pliku per węzeł? Wybrałem zapis per węzeł (ten sam YAML co w `init.ts`).
