# S17 — Pokrycie weles-js evalami poza repo klienta; sygnały na realnych runach

Monorepo, branch `feat/weles-evals`. Backlog `docs/PLAN-next.md` §3. To pierwszy strumień, który używa narzędzia
do tego, do czego powstało: realny projekt klienta (`C:/Users/lzie2/src/1und1/weles-js`, **tylko odczyt**), evale
trzymane **poza** jego repo, runy przez OpenCode, overlay i ocena sygnałów `declared-never-invoked` /
`runtime-undeclared-call` / `eval-failing` na prawdziwych danych.

## Stan wyjściowy (2026-10-01, gałąź weles-js `fix/agents-subagents-connection`, stara baza agent-eval + baza monorepo)
`atlas coverage` po `export-atlas --branch all`: **8 / 23 (34,8 %)** pokrycia agent+command+skill, **15 bez speca**
(6 agentów: `questmaster`, 4 × `test-summoner/*`, `test-wizard/test-wizard-qualify`; 9 skilli), **2 failing**
(`test-wizard/test-wizard-runner`, `skill:api-testing-patterns`), **8 × declared-never-invoked** (wszystkie delegacje
`test-wizard` → podagenci + 2 skille), 0 undeclared, **0 krawędzi wywołań** w 11 runach (stare runy zapisują tylko
agenta ze speca w `used_agents`, a istniejące specy weles-js to „EVAL SIMULATION — do not delegate").

## Zakres
1. **`C:/Users/lzie2/src/weles-evals/`** (osobne repo git, lokalne): `agent-eval.config.yaml` (`runner.cwd` = weles-js,
   `isolation: copy`), `evals/` = kopia 10 speców + `fixtures/` z `weles-js/evals` (snapshot 2026-10-01; źródłem prawdy
   pozostaje repo klienta do decyzji architekta) + **15 stubów** dla węzłów bez speca (agent: prompt „opisz swoją rolę
   w jednym zdaniu, nie czytaj plików, nie deleguj"; skill: „powiedz, do czego służy ten skill"; asercja `regex \S`,
   `tags: [smoke, stub]`, `metrics.token_budget: 20000`). Stuby podagentów mają **`parent:`** (test-summoner /
   test-wizard), więc runner uruchamia orkiestratora i wymaga delegacji przez task tool — to daje dowody na krawędzie
   `delegates-to`, nie tylko „podagent odpowiedział".
2. Runy: `run --tag smoke --project-dir <weles> --project-name 1und1 --evals-dir <weles-evals>/evals --isolation copy
   --parallel 3` z `AGENT_EVAL_DB` = baza głównego checkoutu (dashboard na 3003 czyta tę bazę). Potem świeże runy
   istniejących speców orkiestratorów (`test-summoner-handoff`, `shared-gauge-spec-validator`) — nowy runner zapisuje
   wywołania podagentów.
3. **Dashboard: `evalsDir` per projekt** w `agent-eval.projects.json` (`{ id, name, path, readOnly?, evalsDir? }`,
   absolutna lub względem `path`): mapa (`/api/map`), edytor speców (`/api/specs`), **Generate eval stub**
   (`/api/map/stub`) i runy z dashboardu (`/api/run`) używają tego katalogu. Projekt `readOnly` z zewnętrznym
   `evalsDir` **może** dostawać stuby do tego katalogu (to właśnie jest przeznaczenie); `readOnly` z evalami w repo →
   403 jak dotąd; `AGENT_EVAL_READONLY_PATHS` nadal wygrywa. Wpis `1und1` w rejestrze głównego checkoutu dostał
   `readOnly: true` + `evalsDir: C:/Users/lzie2/src/weles-evals/evals`.
4. Ocena sygnałów po overlayu (poniżej, Status) i wnioski dla architekta w `docs/REPORT-*.md`.

## Własność plików
`packages/agent-eval/src/dashboard/lib/allowed-project.ts` (`projectEvalsDir`, `isInsideProject`, `writableEvalsDir`),
`app/api/{map,map/stub,run,specs,projects}/route.ts`, `tests/dashboard/allowed-project.test.ts`, `README.md`
(sekcja dashboard), ten brief, `docs/REPORT-*.md`, `docs/PLAN-*.md`. Poza repo: `C:/Users/lzie2/src/weles-evals/`.
**weles-js nietknięty** (`git status` przed/po identyczny).

## Weryfikacja
```bash
cd C:/Users/lzie2/src/weles-evals
AGENT_EVAL_DB=C:/Users/lzie2/src/fizban_open_code_visualization/packages/agent-eval/agent-eval.db \
  node <repo>/packages/agent-eval/bin/agent-eval.js run --tag smoke --project-dir C:/Users/lzie2/src/1und1/weles-js \
  --project-name 1und1 --evals-dir ./evals --isolation copy --parallel 3
node <repo>/packages/agent-eval/bin/agent-eval.js export-atlas --project C:/Users/lzie2/src/1und1/weles-js --evals-dir ./evals --db <ta baza> --branch all --out out/weles-runtime.json
node <repo>/packages/atlas/bin/atlas.js scan C:/Users/lzie2/src/1und1/weles-js --out out/weles.json
node <repo>/packages/atlas/bin/atlas.js overlay out/weles.json out/weles-runtime.json --out out/weles.rt.json
node <repo>/packages/atlas/bin/atlas.js coverage out/weles.rt.json --format md --no-exit-code
# dashboard: GET /api/map?project=C:/Users/lzie2/src/1und1/weles-js&branch=all → specs z weles-evals, POST /api/map/stub → 201 do weles-evals
```

## Status

**Wykonane 2026-10-01, branch `feat/weles-evals`.** Testy agent-eval **656** (+2), dashboard `tsc` czysty. weles-js
nietknięty (`git status`: te same 16 zmian klienta przed i po; wszystkie runy w kopiach `--isolation copy`).

### Runy (OpenCode harness, baza głównego checkoutu, projekt `1und1`)
| Bieg | Wynik | Czas / koszt |
|---|---|---|
| 15 stubów `--tag smoke` (`--parallel 3`) | **15/15 pass**; 5 stubów z `parent:` → `used_agents` = `[orkiestrator, podagent]`, w śladzie `task` z `subagent_type` | ~45–67 s / ~0,047 USD każdy, razem ~0,70 USD |
| `test-summoner-handoff` (2 przypadki) | 2/2 pass | 116 s / 0,02 USD |
| `shared-gauge-spec-validator` (6 przypadków) | **4/6**: `manual_draft_location` i `executable_location` padają (oczekiwane `"valid": true` i `"proposition": null`, agent zwraca `valid: false`) | 318 s / 0,04 USD |

### Overlay po runach (`out/coverage-2026-10-01.md` w weles-evals)
- Pokrycie **8/23 (34,8 %) → 23/23 (100 %)** — ale 15 z 23 to stuby. **Wniosek 1:** procent pokrycia liczy specy, nie
  sens testów; stub tagowany `stub` powinien być osobnym stanem (jak `indirect`), inaczej mapa kłamie na zielono → backlog S22.
- **Krawędzie wywołań: 0 → 5 zaobserwowanych** (test-summoner → analyzer/composer/matcher/pathfinder, test-wizard →
  qualify) — mechanizm `parent:` daje dowody delegacji, których stare runy i specy „EVAL SIMULATION — do not delegate" nigdy nie dały.
- `declared-never-invoked`: **26 warning** („ran N× but the call never happened") + **44 info** („no data"). Z 26 warningów
  większość to artefakt promptu stubów („nie deleguj, nic nie uruchamiaj") — np. `questmaster → test-summoner/test-wizard`,
  `test-wizard → builder/composer/deep-analyzer/runner/shared/gauge-spec-validator`, skille → skrypty. **Wniosek 2:** bez
  oznaczenia stubów sygnał „dead declaration" jest fałszywie alarmujący; z realnymi scenariuszami będzie wartościowy.
  Z 44 info aż **36 to krawędzie skrypt→skrypt** (`tests/gauge-ts/**`, `.ai-guardrails/**`), których żaden eval nie
  wywoła → **Wniosek 3:** regułę ograniczyć do źródeł agent/skill/command (albo wyciszyć kind `script`) → backlog S23.
- `runtime-undeclared-call`: **0** — żaden agent nie wywołał niczego poza deklaracjami (dobra wiadomość dla architekta).
- `eval-failing` (error): `shared/gauge-spec-validator` (nowy run) i `test-wizard/test-wizard-composer` (run z 12:47).
  Stare failingi (`test-wizard-runner`, `api-testing-patterns`) zniknęły, bo stara baza `C:/Users/lzie2/src/agent-eval/
  agent-eval/agent-eval.db` nie jest już w oknie — **Wniosek 4:** `export-atlas --db` przyjmuje jedną bazę; runy historyczne
  trzeba zaimportować albo pozwolić na kilka `--db`.
- Ślad `test-summoner-handoff/managed_completion`: agent czyta `/artifacts/manual-specs/offer_review.findings.json` jako
  ścieżkę **absolutną** (`C:\artifacts\...`, „File not found") i mimo to kończy `completed` — **dla architekta weles-js:**
  prompt summonera traktuje ścieżki artefaktów jak bezwzględne; eval przechodzi, bo asercje patrzą tylko na tekst wyniku.

### Dashboard
Uruchomiony z tego worktree na 3013 (`AGENT_EVAL_PROJECTS` = rejestr głównego checkoutu): `/api/projects` pokazuje
`1und1` z `readOnly: true` i `evalsDir`; `/api/map?project=<weles>&branch=all` → `nodesCovered 23`, `edgesObserved 5`,
`runs 18`; `POST /api/map/stub` (command `s17-probe`) → **201** z plikiem w `weles-evals/evals`, drugi raz **409**, plik
usunięty; weles-js bez zmian. Dashboard na 3003 (główny checkout) zobaczy to po merge i restarcie.

### Uwagi / otwarte
- Stuby celowo są trywialne (jedno zdanie, bez delegacji) — ich wartość to dowód wywołania i ścieżki runnera, nie jakość.
  Następny krok dla weles-js: prawdziwe scenariusze dla orkiestratorów z delegacją (koszt: test-wizard e2e to minuty i
  prawdopodobnie > 1 USD na przypadek; stąd nie uruchamiany dzisiaj).
- `existingWritableProject` w `allowed-project.ts` zostaje (nieużywany po zmianie trasy stuba) — do usunięcia przy okazji.
- `agent-eval.projects.json` głównego checkoutu zmodyfikowany ręcznie (gitignored): `1und1` → `readOnly`, `evalsDir`.
