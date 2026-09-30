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
_(uzupełnia wykonawca)_
