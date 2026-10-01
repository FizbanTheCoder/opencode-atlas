# S5a — agent-eval × atlas wewnątrz monorepo: jeden skaner + eksport runtime i pokrycia evalami

Monorepo `FizbanTheCoder/opencode-atlas` (prywatne), pakiet `packages/agent-eval` (kopia agent-eval wciągnięta przez
`git subtree` z historią — **stare repo `C:/Users/lzie2/src/agent-eval/agent-eval` zostaje nietknięte**), branch
`feat/atlas-integration`. Zależność na atlas: `"opencode-atlas": "workspace:*"` (pakiet `packages/atlas`).
Kontrakt wyjścia (`atlas-runtime.json`): `docs/tasks/overlay-coverage.md` (S5b konsumuje). Decyzje: D-7 (c), D-8, D-9, D-10.

Cel biznesowy: **architekt AI ma widzieć na mapie atlasu, co jest realnie wywoływane i co jest (nie)pokryte evalami.**

## Kontekst (rozpoznanie 2026-09-30)
- agent-eval ma własny naiwny skaner `.opencode/` (`src/discovery/scanner.ts` → `ProjectMap`) i drugą kopię w dashboardzie
  (`src/dashboard/app/api/map/route.ts`, `scanProjectInline`). Oba wykrywają tylko `@name`/`skill://`, bez `opencode.json`,
  skryptów, agentów w podkatalogach (`folder/name`), bez lintu.
- Runtime w SQLite: `runs.used_agents/used_skills/used_commands/used_models` (JSON), `runs.project_path`, `git_branch`,
  `status`, `timestamp`; `test_cases.trace` (`TraceEntry[]` z `subagent`/`file_read`/`tool_call`); wyliczane w
  `src/instrument/invocation-tracker.ts` (regexy ze slashami — Windows backslash nie trafia) i `used-inventory.ts`.
- Specy: `evals/*.eval.yaml` (Zod `src/eval/spec-loader.ts`): `agent|skill|command|parent`, `test_cases[]`,
  asercje `invocation` z `expect_subagents/expect_skills/expect_commands`.
- Stack: TS strict ESM (Node16), vitest, ~75 testów, npm → w monorepo **pnpm**; `better-sqlite3` natywny (pnpm `allowBuilds`).

## Własność plików (`packages/agent-eval/`)
- `package.json` (zależność workspace, skrypty), `src/discovery/atlas-adapter.ts` (nowy), `src/discovery/scanner.ts`
  (delegacja do adaptera, typ `ProjectMap` zachowany + nowe pola `scripts`, `issues`, `graph`)
- `src/cli/map.ts` (`--graph` = mermaid atlasu, `--lint`, `--atlas-json`), `src/cli/export-atlas.ts` (nowa komenda),
  `src/instrument/atlas-runtime.ts` (agregacja), `src/instrument/invocation-tracker.ts` (tylko fix `[\\/]`)
- `src/dashboard/app/api/map/route.ts` (usuń `scanProjectInline`, użyj adaptera), `src/dashboard/lib/spec-validate.ts`
- `src/eval/spec-filter.ts` (walidacja celów speca względem atlasu z podpowiedzią „did you mean test-wizard/x?")
- testy lustrzane w `tests/`; README pakietu: sekcja „Static map & atlas export"

## Zakres w kolejności
1. **Adapter** `atlasToProjectMap(graph: AtlasGraph): ProjectMap` — agenci z nazwą jak w OpenCode, `subagents` z
   `delegates-to`, `skills` z `uses-skill`, `dependencies` z krawędzi, `permissions` z `meta.permission`; `scanProject(cwd)`
   = `buildGraph(cwd, await loadConfig(cwd))` → adapter. Testy: `examples/*-project/.opencode` dają dotychczasowe pola
   **plus** nowe. Jeśli stary skaner wykrywał coś, czego atlas nie wykrywa (np. `skill://name`) → dodaj regułę D18 w
   `packages/atlas` osobnym commitem i zgłoś w Statusie (jeden skaner, nie dwa).
2. **`agent-eval export-atlas --project <path|name> [--since <iso>] [--branch <b>] [--evals-dir <dir>] --out atlas-runtime.json`**
   — buduje `atlas-runtime.json` wg kontraktu S5b: `nodes[*].runtime` z `runs.used_*` + `trace` (para wywołań
   `agent→subagent` z `TraceEntry.type === "subagent"` i `agent` nadrzędnego → `edges`), `nodes[*].evals` z parsowania
   `evals/*.eval.yaml` (cel speca + `expect_*` z asercji `invocation` → pokrycie pośrednie oznaczone `indirect: true`)
   i ostatniego runu per spec (`status`, `passRate` = pass/total test_cases). Mapowanie nazw na id atlasu przez
   `buildGraph` tego samego projektu (alias `meta.shortName`); brak trafienia → `unmatched`. Okno domyślne: wszystkie
   runy projektu na bieżącej gałęzi.
3. `map --graph` przez renderer mermaid atlasu, `map --lint` (issues), usunięcie `scanProjectInline` z dashboardu;
   `/api/map` zwraca `{ graph: AtlasGraph, runtime: AtlasRuntime }` (S6 tego używa).
4. Walidacja speców: `spec-filter.ts` i `spec-validate.ts` — spec celujący w nieistniejący byt = błąd z podpowiedzią;
   `expect_subagents` nieosiągalne statycznie = ostrzeżenie.
5. Fix regexów `[\\/]` w `invocation-tracker.ts` + test na ścieżce Windows.

## Poza zakresem
UI grafu (S6), `atlas overlay/coverage` (S5b), nowe typy asercji i runner Claude (S7).

## Ręczny test
```bash
pnpm --filter agent-eval build && pnpm --filter agent-eval test
node packages/agent-eval/bin/agent-eval.js map --dir C:/Users/lzie2/src/1und1/weles-js --graph > out/map.mmd     # weles-js TYLKO DO ODCZYTU
node packages/agent-eval/bin/agent-eval.js export-atlas --project C:/Users/lzie2/src/1und1/weles-js --out out/runtime.json
```
Jeśli w SQLite nie ma runów weles-js, użyj `packages/agent-eval/examples/orchestrator-project` (uruchom tam 1 eval przez
`agent-eval run --project-dir … --runner opencode`, jeśli `opencode` jest w PATH i skonfigurowany; w przeciwnym razie
zbuduj `atlas-runtime.json` z `examples` bez runów — sekcja `evals` będzie pełna, `runtime` puste — i opisz to w Statusie).

## Status

**Wykonane 2026-09-30/10-01 na `feat/atlas-integration` (worktree `atlas-wt/atlas-integration`). Ostatni commit: patrz `git log` — ostatni to `docs(atlas-integration): README + Status`.** Commity (po kolei): D18 w atlasie, fix regexu D18, adapter + skaner + `map`, `export-atlas` + `atlas-runtime.ts` + fix regexów Windows, walidacja speców + dashboard `/api/map`, docs.

### Co zrobione (zakres 1–5 briefu w całości)
1. **Adapter** `packages/agent-eval/src/discovery/atlas-adapter.ts`: `atlasToProjectMap(graph, agentsMd)`, `buildProjectGraph(cwd)` (= `buildGraph(cwd, await loadConfig(cwd))`), indeks nazw (`buildAtlasNameIndex`, `resolveAtlasNodeId`, `suggestAtlasNames`/`didYouMean`) — krótkie nazwy zagnieżdżonych agentów i nazwy katalogów skilli rozwiązują się jak D2 w atlasie, niejednoznaczne krótkie nazwy są zgłaszane. `scanProject(cwd)` jest **async** i deleguje do atlasu; stary parser markdown usunięty. `ProjectMap` zachowany + nowe pola `scripts`, `issues`, `graph` (oraz `id`, `shortName`, `mode`, `model`, `group` na agentach; `Dependency.evidence/rule/source`, typy `command`/`script`). Test ręczny na weles-js: 13 agentów (nazwy `test-wizard/test-wizard-qualify` + `shortName`), 15 skilli, 5 komend, 22 skrypty, 23 issues.
2. **`agent-eval export-atlas --project <path|name> [--since] [--branch <b>|all] [--evals-dir] [--out|-] [--db]`** (`src/cli/export-atlas.ts`, agregacja czysta w `src/instrument/atlas-runtime.ts` + loadery z SQLite). Kontrakt S5b zachowany, rozszerzony addytywnie: `nodes[id].runtime {invocations,lastSeen,runIds}`, `edges["a->b"] {invocations,lastSeen,runIds}` (źródło = agent nadrzędny: `parent` dla speców subagent, agent z frontmatteru komendy dla `mode: command`; cele = subagenci z `subagent`/`task`, skille i komendy z `file_read`), `nodes[id].evals {specs, cases, indirect?: true, indirectSpecs?, lastRun {runId,status,passRate,timestamp,cases,passed,spec}}` (`passRate` z uwzględnieniem `manual_status`), `unmatched[] {name, kind, invocations, source: runs|evals|runs+evals, specs?}`, `window {runs, from, to, branch?, since?}`. Domyślne okno = bieżąca gałąź projektu; puste okno wypisuje listę gałęzi z runami. `--project` po nazwie z kolumny `runs.project` lub basename `project_path` (porównanie ścieżek tolerancyjne na separatory/wielkość liter — w bazie są ścieżki z backslashami).
3. **`map --graph`** renderuje przez `getRenderer('mermaid')` atlasu — wynik **identyczny** z `atlas render weles-js --format mermaid --fence` (diff pusty poza linią `generatedAt`); `map --lint` (exit 1 przy błędach — weles-js: 2 errors, 21 warnings), `map --atlas-json`, `map --json`; domyślny widok pokazuje też skrypty, brakujące skrypty i podsumowanie lintu. Dashboard: `scanProjectInline` usunięty, `GET /api/map?project=…[&branch=…|all]` zwraca `{ graph, runtime, summary, warnings }` (`cwd` jako alias). Sprawdzone na żywo (`next dev` webpack, port 4337): weles-js → 200, 76 węzłów, runtime 8 runów, 5 węzłów z evalami, 1 failing; zły projekt → 400.
4. **Walidacja speców**: `src/eval/spec-filter.ts` (`filterSpecsForProject` **async**, `checkSpecTargets`) — nieistniejący agent/skill/komenda/parent = skip z podpowiedzią „did you mean …?”; `parent` bez `delegates-to` do agenta oraz `expect_subagents/expect_skills/expect_commands` nieosiągalne statycznie = ostrzeżenia wypisywane przez `run`. **Uwaga: stary filtr sprawdzał plik `.opencode/agents/<name>.md`, więc dla weles-js pomijał wszystkie specy zagnieżdżonych subagentów (`test-wizard-qualify` leży w `agents/test-wizard/`) — teraz rozwiązuje je alias.** Dashboard: `lib/spec-validate.ts` przyjmuje `KnownTargets` (`knownTargetsFromGraph(graph)`), `/api/specs` buduje graf projektu i zwraca `errors` + `warnings` (sprawdzone na żywo: `agent: test-wizrd` → `did you mean "test-wizard"?`).
5. **Fix regexów** `[\\/]` w `invocation-tracker.ts` + testy ze ścieżkami Windows (absolutnymi i względnymi, backslash i slash).

### Reguła D18 w atlasie (osobny commit, poza `packages/agent-eval`)
Stary skaner wykrywał `skill://name`, atlas nie → dodana reguła **D18** w `packages/atlas/src/core/parsers/references.ts` (regex `skill://<nazwa>`, nazwa lub katalog skilla, `uses-skill` z promptu agenta/komendy, `mentions` gdzie indziej, nieznana nazwa → `external`), test `packages/atlas/tests/references-d18.test.ts` (osobny plik, żeby nie kolidować z S4), jeden wiersz w tabeli `docs/conventions.md` §6. **S4 (lint-refinements) — do wiadomości**: zmiana to ~8 linii w `references.ts`, konflikt mało prawdopodobny.

### Pliki spoza listy własności (minimalne, konieczne — do wiadomości integratora)
- `packages/agent-eval/src/types.ts` — addytywne pola typów discovery (brief wymaga nowych pól `ProjectMap`, a typ jest tu zdefiniowany).
- `packages/agent-eval/src/cli/init.ts` + `tests/cli/init.test.ts` — `scanProject` jest async, więc `generateOpencodeEvalStubs` też; stuby dla zagnieżdżonych agentów używają krótkiej nazwy (`test-wizard-qualify.eval.yaml`, `agent: test-wizard-qualify`).
- `packages/agent-eval/src/cli/run.ts` — jedno `await` + 3 linie wypisujące ostrzeżenia walidacji.
- `packages/agent-eval/src/cli/index.ts` — rejestracja `export-atlas`.
- `packages/agent-eval/src/dashboard/app/api/specs/route.ts` — przekazanie `KnownTargets` do walidacji (bez tego walidacja celów byłaby martwa).
- `packages/atlas/src/core/parsers/references.ts`, `packages/atlas/tests/references-d18.test.ts`, `docs/conventions.md` (D18, j.w.).

### Świadome decyzje / różnice wobec starego skanera
- `@wzmianka` jednowyrazowa bez myślnika (`@reviewer`) nie jest raportowana — to reguła D2 atlasu (odrzuca adnotacje/e-maile); `@code-reviewer` działa. Stare testy skanera dostosowane.
- `permissions` z frontmatteru → teraz z OpenCode'owego klucza `permission` (`meta.permission`), obiekty zagnieżdżone JSON-owane; `triggers` skilli zawsze `[]` (pole nie jest polem OpenCode, atlas go nie parsuje).
- Brakujący skrypt to issue `referenced-script-missing`, nie węzeł z `exists: false`.
- Dashboard importuje `opencode-atlas` przez rozwiązywanie z `packages/agent-eval/node_modules` (symlink pnpm; `src/dashboard/package.json` nie ruszony — należy do S6) i kod agregacji przez `../../../../../dist/instrument/atlas-runtime.js` (dashboard działa na zbudowanym `dist/`, `agent-eval dashboard` dba o świeżość). **Rekomendacja dla S6/integratora**: dodać `"opencode-atlas": "workspace:*"` (i ewentualnie `"agent-eval": "workspace:*"`) do `src/dashboard/package.json`, a `opencode-atlas` do `serverExternalPackages` w `next.config.ts` — webpack ostrzega „Critical dependency: the request of a dependency is an expression” na dynamicznym `import()` w `atlas/dist/config.js` (tylko warning, route działa).

### Testy / weryfikacja
- `pnpm typecheck` ✅, `pnpm build` ✅ (oba pakiety), `tsc --noEmit` dla `src/dashboard` ✅.
- `pnpm test`: atlas 14 plików / 126 testów ✅; agent-eval 70 plików ✅, **2 pliki czerwone już przed tą gałęzią na Windows**: `tests/cli/run-paths.test.ts` (7 asercji oczekują ścieżek POSIX `/a/b/c`) i `tests/runner/copilot-runner.test.ts` (2, `spawn EFTYPE` — stub bez rozszerzenia .cmd). Pliki nietknięte przez S5a (`git diff ff3dd32 --stat` pusty). Nowe testy: `tests/discovery/atlas-adapter.test.ts`, `scanner.test.ts` (przepisany), `tests/instrument/atlas-runtime.test.ts`, `tests/cli/export-atlas.test.ts`, `tests/eval/spec-filter.test.ts` (przepisany), `tests/dashboard/spec-validate.test.ts` (+5), `tests/instrument/invocation-tracker.test.ts` (+2).
- Ręcznie na weles-js (TYLKO ODCZYT; baza z runami skopiowana ze starego repo agent-eval do katalogu tymczasowego, `--db`): `export-atlas --project C:/Users/lzie2/src/1und1/weles-js` → bieżąca gałąź `CDATA-5106-test-summoner-tags` ma 0 runów, komenda wypisała 3 gałęzie z runami; `--branch all` → 8 runów, `agent:test-wizard` ×2 (lastRun pass 4/4), `agent:test-wizard/test-wizard-runner` ×6 (**lastRun fail 0/3** → `eval-failing` po stronie S5b), 5 węzłów z evalami z `weles-js/evals`, 28 agentów/skilli/komend bez żadnego evala, `unmatched: []`. **`edges` puste** — trace'y runów weles-js w starej bazie mają po 1 wpisie (brak `subagent`/`task`), więc realne krawędzie wywołań nie są dostępne dla tego projektu; na syntetycznych runach (testy) krawędzie powstają poprawnie. Nie uruchamiałem nowego evala na weles-js (`opencode` niekonfigurowany w tej sesji).

### Otwarte pytania
- Nazwa agenta zagnieżdżonego w `agent:` speców: atlas i adapter używają nazwy kanonicznej `folder/name`, istniejące specy i `init --from-opencode` — krótkiej. Obie formy rozwiązują się przez alias; do ustalenia jedna konwencja w README (proponuję krótką, bo tak startuje OpenCode `--agent`).
- `agent-eval dashboard` (turbopack) w tym monorepo kończy się `TurbopackInternalError: Next.js package not found` — niezależnie od S5a (błąd przed kompilacją jakiejkolwiek trasy; `next dev` bez `--turbopack` działa). Prawdopodobnie `outputFileTracingRoot` vs pnpm; do sprawdzenia przez S6/integratora.
