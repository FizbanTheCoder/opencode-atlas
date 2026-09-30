# fixtures/

Próbki konfiguracji OpenCode używane w testach `opencode-atlas` (`tests/graph.test.ts`: snapshoty + asercje z listy
niżej). Każdy podkatalog to samodzielny „projekt" (korzeń = katalog fixture).

| Fixture | Źródło | Po co |
|---|---|---|
| `gauge-wizard/` | rodzina **test-wizard** + **test-summoner** (2 orkiestratory, 11 subagentów w podkatalogach, Gauge/TypeScript); projekt kliencki zanonimizowany jako `acme-tests`; stan z 2026-09-30 | główny, realistyczny przypadek: agenci w podkatalogach `agents/<rodzina>/*.md`, `permission.task` z kluczami `rodzina/nazwa`, `@krótkie-nazwy` w prozie, skille z `reference/` i `scripts/` (importy między skryptami), skill bez frontmatteru (`ai-safety`), skill poza `skills/` (`api-testing-patterns`), `instructions` w `opencode.json`, plik stanu deklarowany w prozie (`.opencode/test-wizard-state.json`, nie istnieje) |
| `synthetic/` | napisane ręcznie | przypadki brzegowe do lintu i parserów (lista niżej): pluginy, `tools/`, agent i komenda inline w JSON, `prompt: {file:…}`, MCP, skill w złym katalogu, wzmianki bez / z zabraniającym `permission.task` (D-2) |

Korpus TWU (`mobile-nk-cart`, `test2`) jest **poza zakresem** decyzją użytkownika (2026-09-29).

## Anonimizacja (`gauge-wizard/`)

Zamiany wykonane `sed`-em na wszystkich `.md/.js/.json/.yaml`; struktura, długość i wzorce referencji są nietknięte.

| oryginał | fixture |
|---|---|
| nazwa projektu / klienta | `acme-tests` / `acme` |
| `cart-service` / `cartservice` / `cartService` / `Cart Service` | `order-api` / `orderapi` / `orderApi` / `Order API` |
| `Order Service` | `Fulfilment Service` |
| `MOBILE_NK`, `MOBILE_BK`, `tariff*`, `mno-e3`, `bundle-anf-*` | `SKU_ALPHA`, `SKU_BETA`, `plan*`, `carrier-1`, `bundle-default` / `bundle-small` / `bundle-x` |
| `config-service`, `CART_AC_WL_*` | `settings-api`, `API_*` |
| URL produkcyjny w `ai-safety` | `https://fulfilment.example.com/...` |

`package.json` zawiera wyłącznie sekcję `scripts` (potrzebna do rozwiązywania `npm run <x>` → skrypt). Pominięte skille:
`openapi-to-code`, `typescript-lsp`, `weles-js-code-convention`, `openspec-*` poza `openspec-apply-change` oraz plik `.patch`.
Prompty są w pełnej długości (decyzja użytkownika).

## Co skaner wykrywa (oracle dla testów)

### gauge-wizard
- 13 agentów: `test-wizard`, `test-summoner` (`mode: all`, `hidden: false`) + 11 subagentów `mode: subagent`, `hidden: true`,
  nazwanych jak w OpenCode: `test-wizard/test-wizard-composer` itd. (`meta.shortName` = `test-wizard-composer`).
- `test-wizard` → `delegates-to` × 7, `test-summoner` → × 7 (w tym `test-wizard` i dwóch subagentów wizarda); każda krawędź
  ma `rules: ["D1","D2"]` — `permission.task` i `@wzmianka` się pokrywają, więc brak `delegation-not-permitted` i
  brak `unused-task-permission`. Razem 14 `delegates-to`.
- D-2: `test-wizard/test-wizard-tagger` („on behalf of an orchestrator (`@test-wizard` or `@test-summoner`)") i
  `test-wizard/test-wizard-qualify` („extracted by `@test-wizard-gauge-validator`") nie mają `permission.task` → ich
  `@wzmianki` to `mentions` z `meta.direction: "unknown"` (`rules: ["D2"]`), nie `delegates-to`;
  `delegation-without-task-permission` (info) × 2. Wzmianki z `description` („for @test-wizard") są `mentions` bez `meta`.
- D-3: `` `.opencode/skills/gauge-spec-guard/SKILL.md` → [`reference/rationale.md`](reference/rationale.md) `` w composerze,
  builderze, deep-analyzerze, gauge-validatorze i summoner-composerze → `mentions` do
  `file:.opencode/skills/<skill>/reference/rationale.md` (ścieżka rozwiązana względem skilla z tej samej linii); tagger
  `reference/tag-catalog.json` obok `scripts/tag-propose.js` → plik skilla `building-test-coverage-map`. Nierozwiązane
  ścieżki → `referenced-path-missing` z linią: `gauge-code-guard` `reference/inline-tables.md` (literówka w oryginale, plik
  nazywa się `inline-table.md`) oraz ścieżki `tests/gauge-ts/…`, `artifacts/…`, `docs/…`, `.ai-guardrails/…`, których nie
  ma w fixture (w oryginale część istnieje).
- D-6: `skill-shared-across-groups` (info) dla `building-test-coverage-map` i `gauge-spec-guard` — `uses-skill` z grup
  `test-wizard` i `test-summoner`. Każdy węzeł z `group` ma `meta.groupSource` (`folder` dla subagentów, `prefix` dla
  orkiestratorów, `gauge-*`, `opsx-*`, `openspec-*`).
- `agent-mentioned-by-short-name`: ostrzeżenie raz na parę (agent, cel) — orkiestratory piszą `@test-wizard-composer`,
  a agent nazywa się `test-wizard/test-wizard-composer`.
- `test-wizard/test-wizard-composer` → `uses-skill` gauge-spec-guard, gauge-spec-step-sync (`rules: ["D4","D5"]`: ścieżka
  `SKILL.md` + nagłówek „rule card"), multiline-parameters (D4).
- `test-wizard/test-wizard-qualify` → `runs-script` map-lookup.js (`D7` bezpośrednio + `D8` przez `npm run …`) i przez to
  `uses-skill` building-test-coverage-map (D15: ścieżka wewnątrz katalogu skilla).
- `map-lookup.js` → `runs-script` map-builder.js, map-search.js, deep-analyze.js (D14); żadnych `orphan-script`.
- `checkpoint-protocol.md` (plik `instructions`) → `mentions` `state-file:.opencode/test-wizard-state.json`
  (`meta.exists: false, declared: true` → `declared-file-missing`).
- `ai-safety/SKILL.md` bez frontmatteru → `skill-missing-frontmatter`; jego `node .ai-guardrails/self-check.js` →
  `referenced-script-missing` (plik jest poza fixture).
- `.opencode/api-testing-patterns/SKILL.md` → węzeł skill + `skill-outside-skills-dir`; jego zasoby (`schemas/output.json`…)
  jako `file` z krawędziami `mentions`.
- Grupy: `test-wizard`, `test-summoner` (z folderu), `gauge` (prefiks), `opsx` (prefiks); skille bez rodziny → bez grupy.
- `meta.externalTools`: `npm run build:gauge → rimraf … tsc …` itd. — bez węzłów `external`.
- Adnotacje TS/Gauge w treści (`@Step`, `@AfterScenario`) **nie są** wzmiankami agentów.

### synthetic
- `orchestrator.md`: brak `description` (błąd), `prompt: "{file:../prompts/orchestrator.txt}"` → treść zeskanowana jak
  ciało (stąd `mentions` `.opencode/state/plan.json` i `uses-skill` helper-tools); `permission.task` z globem `worker-*`
  rozwinięty do worker-a, worker-b + `inline-reviewer: ask` → `taskAllowList` = 3.
- `worker-a.md`: `tools:` (stary styl), delegacja prozą bez `@` („pass the diff to the reviewer") → tylko LLM; backticked
  `dir-vs-name` → skill `coding-conventions` (alias po katalogu).
- `worker-b.md`: nikt do niego nie deleguje… ale `permission.task` orkiestratora `worker-*` obejmuje go → nie jest sierotą;
  wspomina `@orchestrator` bez własnego `permission.task` → D-2: `mentions` z `meta.direction: "unknown"`,
  `delegation-without-task-permission` (info), żadnego błędu.
- `scribe.md` (D-2): subagent bez `permission.task`, „on behalf of an orchestrator (`@orchestrator`) or of `@worker-a`" →
  obie wzmianki `mentions` (`direction: unknown`), zero `delegates-to`; nikt go nie woła → `orphan-agent`.
- `auditor.md` (kontrast do D-2): `permission.task: {"*": deny}` + „hand … to `@worker-b`" → `delegates-to` (D2) **i**
  `delegation-not-permitted` (błąd, decyzja #4); grupa `worker` z `meta.groupSource: "delegation"` (większość celów
  delegacji); `orphan-agent`.
- `no-description.md`: brak description + `orphan-agent`.
- `opencode.json`: agent inline `inline-reviewer` (tylko w JSON, `meta.inline: true`), nadpisanie `worker-a`
  (`temperature: 0.3` zmergowane z plikiem), komenda inline `inline-cmd` (`agent: worker-a` → D10, `@inline-reviewer` → D2),
  `default_agent`, `permission.skill`, `mcp` (2 węzły `mcp-server`), `plugin` lokalny `plugins/audit.ts` (węzeł) + pakiet npm
  (`meta.externalPlugins`), `instructions` z globem `.opencode/rules/*.md`.
- `commands/deploy.md`: `agent:` (D10), `model:`, `subtask:`, `$1`, `$ARGUMENTS`, `@deploy/config.yaml` (include — **nie**
  wzmianka agenta; plik nie istnieje i leży poza `.opencode/`, więc bez węzła), `` !`git log …` `` → `meta.shell`,
  `/rollback` → `invokes-command`.
- `commands/rollback.md`: `node .opencode/scripts/rollback.js $1` → `runs-script`.
- `skills/dir-vs-name` vs `name: coding-conventions` → `skill-name-mismatch`; link do `reference/rationale.md`, którego nie ma
  → `meta.unresolvedPaths` + `meta.unresolvedPathRefs` (`line: 7`) → `referenced-path-missing` (warning, D-3).
- `skills/Bad_Name` → `skill-invalid-name` + sierota.
- `.opencode/misplaced-skill/SKILL.md` → `skill-outside-skills-dir` + sierota.
- `skills/orphan-skill`: wspomniana wyłącznie w `command.inline-cmd.template` w JSON → ma krawędź, więc **nie** jest sierotą.
- `scripts/orphan.js` → `orphan-script`; `scripts/format.sh` (worker-a `bash …`, helper-tools backtick) i
  `skills/helper-tools/scripts/check.js` (prompt include, SKILL.md) mają krawędzie.
- `plugins/audit.ts`: `meta.declaredInConfig: true, autoLoaded: true`; literał `".opencode/state/"` → `file:.opencode/state`
  (`declared-file-missing`).
- `tools/lint-report.ts`: węzeł `script` z `meta.role: "tool"`, zwolniony z `orphan-script`.
- `rules/no-force-push.md` i `AGENTS.md`: węzły `instruction-file`, `@orchestrator` / `@worker-b` → `mentions`.
- `unused-task-permission`: `inline-reviewer` (wspomniany tylko prozą „the inline reviewer") i `worker-b`.
