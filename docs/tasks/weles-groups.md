# S18 — Grupy weles-js jawnie, konfiguracja atlasu poza repo klienta

Monorepo, branch `feat/weles-groups`. Backlog `docs/PLAN-next.md`. Cel: zamknąć sygnały lintu o grupach realną decyzją
architekta, bez dotykania repo klienta (read-only).

## Stan wyjściowy (weles-js, po commicie questmaster)
- 2 × `group-mismatch` (warning): `gauge-spec-guard` (Louvain: test-summoner, 0,88) i `gauge-spec-step-sync` (test-wizard, 0,50) —
  skille `gauge-*` grupowane przez prefiks, używane przez różne rodziny.
- 3 × `skill-shared-across-groups` (info): `building-test-coverage-map`, `gauge-spec-guard`, `multiline-parameters`.
- Heurystyka źle ułożyła: `shared/gauge-spec-validator` i `questmaster` w grupie `test-summoner`, 7 skilli bez grupy.

## Zmiany
- **atlas `lint.ts`**: `group-mismatch` dla grupy z konfiguracji (`groupSource === "config"`) — słaba niezgodność (pewność < 0,8) nie jest
  zgłaszana (propozycja zostaje w `meta.suggestedGroup` / `llmGroup`), mocna schodzi z warningu do info. Grupy heurystyczne bez zmian.
  Pierwsza wersja (info dla każdej jawnej grupy) podniosła szum z 3 do 10 informacji — odrzucona na pomiarze.
- **dashboard**: pole `atlasConfig` w `agent-eval.projects.json` (`projectAtlasConfig`), używane przez `/api/map`, `/api/specs`, `buildProjectGraph`
  i watcher SSE (`watchProject(root, { config })`); `POST /api/projects` je przyjmuje.
- **poza repo** (`C:/Users/lzie2/src/weles-evals/atlas.config.mjs`, z komentarzami): `gauge` (3 skille Gauge), `shared` (`shared/gauge-spec-validator`,
  `building-test-coverage-map`, `multiline-parameters`), `coordination` (`questmaster`), `coding` (4 skille ogólne); `ai-safety` celowo bez grupy.
  Decyzja o `gauge-*` (z planu): **osobna grupa `gauge`**, zapisana jawnie.

## Własność plików
`packages/atlas/src/core/lint.ts`, `tests/group-config.test.ts`, README atlasu; `packages/agent-eval/src/dashboard/lib/{allowed-project,atlas-server}.ts`,
`app/api/{map,specs,projects}/route.ts`, `tests/dashboard/allowed-project.test.ts`, README; ten brief. Poza repo: `weles-evals/atlas.config.mjs`.

## Status

**Wykonane 2026-10-02, branch `feat/weles-groups`.** Atlas **222** testy (+4), agent-eval **671** (+1), typecheck i dashboard `tsc` czyste.

### weles-js: `atlas lint` bez i z `--config`
| | bez konfiguracji | z `atlas.config.mjs` |
|---|---|---|
| `group-mismatch` (warning) | 2 | **0** |
| `skill-shared-across-groups` (info) | 3 | 3 |
| razem | 2 warningi + 3 info | **0 warningów + 3 info** |

Grupy po zmianie: `coordination` (questmaster), `shared` (3), `test-summoner` (5 + orkiestrator), `test-wizard` (5 + orkiestrator),
`coding` (4), `gauge` (3); `ai-safety` bez grupy.

### Uwagi
- 3 info o współdzielonych skillach zostają celowo — to prawdziwe sprzężenie między rodzinami, a nie sygnał do ucięcia konfiguracją.
- Watcher czyta konfigurację przy starcie; zmiana `atlas.config.mjs` wymaga odświeżenia (watcher zamyka się 30 s po ostatnim kliencie).

### Dogrywka v0.9.7 (branch `fix/config-dynamic-import`) — znaleziona przy żywej weryfikacji dashboardu
Po merge S18 `GET /api/map` dla weles-js zwracał `Cannot find module 'file:///C:/Users/lzie2/src/weles-evals/atlas.config.mjs'`.
Przyczyna: serwer Next **wbudowuje w bundle** `opencode-atlas` (workspace linkowany poza `node_modules`), a webpack przerabia dynamiczny
`import()` pliku konfiguracji na wyszukiwanie modułu. Poprawka w `atlas/src/config.ts`: `import(/* webpackIgnore: true */ /* turbopackIgnore: true */
/* @vite-ignore */ …)`. Testy jednostkowe tego nie widziały (vitest nie bundluje) — dopiero żywy serwer. Przy okazji luka z S15: `dashboard --prod`
oceniał nieaktualność buildu tylko po plikach dashboardu, więc przebudowany `atlas/dist` nie wymuszał rebuildu; `prodBuildProblem` sprawdza
teraz także `dist/` pakietów `atlas`, `llm-providers`, `agent-eval` (+1 test). Sprawdzone na żywo: prod z tej gałęzi na porcie 3041 zwraca
grupy z konfiguracji (`coding`, `coordination`, `gauge`, `shared` jako `[config]`), 0 × `group-mismatch`, 3 × `skill-shared-across-groups`.
