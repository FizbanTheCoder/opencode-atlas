# S5 — Integracja agent-eval × opencode-atlas

**Decyzje D-7/D-8/D-9 podjęte 2026-09-30:** praca toczy się w **nowym prywatnym monorepo**
`FizbanTheCoder/opencode-atlas` (`packages/atlas`, `packages/agent-eval` wciągnięty przez `git subtree` z historią,
`packages/dashboard`). **Stare repo `C:/Users/lzie2/src/agent-eval/agent-eval` zostaje nietknięte.** Ten brief startuje
po S8 (migracja, robi integrator) i po merge S1. Branch `feat/atlas-integration` w monorepo; ścieżki niżej czytaj jako
`packages/agent-eval/…` i `packages/atlas/…`; zależność to `"opencode-atlas": "workspace:*"`, nie `github:`.
Kontrakt overlay: `docs/PLAN-parallel.md` §2.6.

## Kontekst (rozpoznanie 2026-09-30)
- agent-eval ma własny naiwny skaner `.opencode/` (`src/discovery/scanner.ts` → `ProjectMap {agents, skills, commands,
  agentsMd, dependencies}`) i **drugą kopię** w dashboardzie (`src/dashboard/app/api/map/route.ts`, `scanProjectInline`).
  Oba wykrywają tylko `@name` i `skill://name`, nie znają `opencode.json`, skryptów, agentów w podkatalogach, nie lintują.
- Runtime: `runs.used_agents/used_skills/used_commands/used_models` (JSON listy) + `test_cases.trace` (`TraceEntry[]`)
  z `opencode run --format json`; wyliczane w `src/instrument/invocation-tracker.ts` (regexy na ścieżki ze slashami —
  na Windows backslash nie trafia) i `src/instrument/used-inventory.ts`.
- Dashboard Next.js 15 (`src/dashboard/`), strona `map` = tekstowa lista krawędzi; projekty w `agent-eval.projects.json`
  `{id, name, path}`; `runs.project_path` = korzeń projektu = atlas `projectRoot`.
- Stack: TS strict ESM (Node16 resolution), npm (nie pnpm), vitest, ~75 plików testów, CI Node 20/22.

## Cel
Jedno źródło prawdy statycznej (atlas) + jedno runtime (agent-eval), spięte plikiem `runtime-overlay.json`.

## Własność plików (repo agent-eval)
- `package.json` (zależność `opencode-atlas` — wg D-9: `github:FizbanTheCoder/opencode-atlas#v0.2.0` lub `file:` na czas
  prac), `package-lock.json`
- `src/discovery/scanner.ts` (adapter: `buildGraph` → `ProjectMap`; zachowaj typ `ProjectMap`, żeby `init`, `generate`,
  `spec-filter` nie wymagały zmian), `src/discovery/atlas-adapter.ts` (nowy)
- `src/cli/map.ts` (`--graph` = `atlas` mermaid; nowa opcja `--atlas-json` = surowy graf; `--lint` = issues)
- `src/cli/export-runtime.ts` (nowa komenda `agent-eval export-runtime --project <path|name> [--since <iso>] [--branch] --out runtime-overlay.json`)
- `src/instrument/runtime-overlay.ts` (agregacja `runs.used_*` + `trace` → overlay §2.6; nazwy krótkie zostawiamy, atlas
  mapuje aliasem; nieznane → `unmatched`)
- `src/dashboard/app/api/map/route.ts` (usuń `scanProjectInline`, użyj adaptera), `src/dashboard/lib/spec-validate.ts`
  (walidacja `agent`/`skill`/`command`/`expect_subagents`/`expect_skills` względem węzłów atlasu → błąd „unknown agent X,
  did you mean test-wizard/X?")
- testy lustrzane w `tests/` dla każdego zmienionego modułu; `README.md` sekcja „Static map (opencode-atlas)"

## Własność plików (repo atlas — mały wycinek, osobny commit na `main` przez integratora)
- `src/core/overlay.ts` + `src/cli/commands/overlay.ts` (`atlas overlay <graph.json> <runtime-overlay.json> --out …`)
  wg §2.6; issues `runtime-undeclared-call` (warning) i `declared-never-invoked` (info); `meta.runtime` na węzłach i
  krawędziach. Testy z ręcznym overlay. Ten wycinek może zrobić ten sam agent, ale w worktree atlasu `feat/overlay`.

## Zakres w kolejności
1. Zależność + adapter `AtlasGraph → ProjectMap` (agenci z `name` jak w OpenCode, `subagents` z krawędzi `delegates-to`,
   `skills` z `uses-skill`, `dependencies` z krawędzi, `permissions` z `meta.permission`). Testy: `examples/*-project/.opencode`
   dają ten sam `ProjectMap` co dotąd **plus** nowe pola (`scripts`, `issues`). Jeśli stary skaner wykrywał coś, czego
   atlas nie wykrywa (np. `skill://name`) — dodaj regułę w atlasie (osobny commit w atlasie, zgłoś w Statusie), nie
   utrzymuj dwóch skanerów.
2. `map --graph` przez renderer mermaid atlasu; `map --lint` wypisuje issues; usuń `scanProjectInline` z dashboardu.
3. `export-runtime` + `runtime-overlay.ts`; napraw regexy w `invocation-tracker.ts` na `[\\/]` (Windows).
4. `atlas overlay` (repo atlasu).
5. Walidacja speców względem atlasu (`spec-filter.ts` i `spec-validate.ts`): spec celujący w nieistniejący byt = błąd z
   podpowiedzią; `expect_subagents` nieosiągalne statycznie = ostrzeżenie (nie błąd — runtime może wiedzieć lepiej).
6. **Nie** buduj UI grafu w dashboardzie — to S6 (po D-8). Zostaw stronę `map` na danych z adaptera (lista jak dotąd,
   plus issues), żeby S6 miało API gotowe.

## Ręczny test
```bash
cd C:/Users/lzie2/src/agent-eval/agent-eval-wt/atlas-integration && npm install && npm run build && npm test
node bin/agent-eval.js map --dir C:/Users/lzie2/src/1und1/weles-js --graph > map.mmd
node bin/agent-eval.js export-runtime --project C:/Users/lzie2/src/1und1/weles-js --out runtime-overlay.json
cd C:/Users/lzie2/src/fizban_open_code_visualization && pnpm atlas scan C:/Users/lzie2/src/1und1/weles-js --out g.json && pnpm atlas overlay g.json ../agent-eval/agent-eval-wt/atlas-integration/runtime-overlay.json --out g.runtime.json
```
`map.mmd` identyczny z `atlas render --format mermaid`; `g.runtime.json` ma `meta.runtime.invocations` na
`agent:test-wizard` i listę `declared-never-invoked` dla agentów bez runów.

## Status
_(uzupełnia wykonawca)_
