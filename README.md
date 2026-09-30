# opencode-atlas

Skanuje konfigurację [OpenCode](https://opencode.ai) we wskazanym projekcie (`opencode.json` + `.opencode/`), buduje
graf zależności między agentami, skillami, komendami, skryptami, pluginami i plikami stanu, a następnie go lintuje.
Graf JSON jest jedynym źródłem prawdy dla renderów (D2/Mermaid/Obsidian/dashboard — kolejne fazy).

Stan: **faza 1** — skaner, parsery, graf statyczny, lint, CLI `scan` i `lint`. Bez LLM. Wszystkie krawędzie mają
`source: "static"`, `confidence: 1` i `evidence` = `plik:linia: treść`.

## Wymagania

Node ≥ 20, pnpm (lub npm). Działa na Windows, Linux i macOS — bez zależności od narzędzi systemowych.

## Pierwsze uruchomienie na cudzym projekcie

```bash
pnpm install
pnpm atlas scan  C:/sciezka/do/projektu --out graph.json   # graf + podsumowanie
pnpm atlas lint  C:/sciezka/do/projektu                     # lista problemów, kod wyjścia 1 gdy są błędy
```

`pnpm atlas` = `tsx src/cli/index.ts`. Po `pnpm build` to samo robi `node bin/atlas.js …`.

Opcje: `--config atlas.config.{ts,js,mjs,json}` (globy, stopwords, grupy), `--stdout` (scan), `--json`,
`--min-severity error|warning|info` (lint).

## Render

`atlas render` rysuje graf w jednym z formatów. Renderery czytają **wyłącznie** `AtlasGraph` (nigdy pliki projektu),
więc argumentem może być katalog projektu (skan) **albo** gotowy `graph.json` (np. wzbogacony przez `atlas enrich`).

```bash
pnpm atlas render C:/sciezka/do/projektu --format d2       --out out/atlas.d2      # + out/atlas.svg gdy `d2` jest w PATH
pnpm atlas render C:/sciezka/do/projektu --format mermaid  --out out/atlas.mmd     # bez --out: na stdout (do README/PR)
pnpm atlas render C:/sciezka/do/projektu --format obsidian --out out/atlas-vault   # katalog = vault Obsidian
pnpm atlas render graph.json             --format json     --out filtered.json     # ten sam schemat co `atlas scan`, po filtrach
```

Wspólne filtry (wszystkie formaty): `--groups a,b`, `--kinds agent,skill`, `--only-issues` (węzły z problemami + sąsiedzi),
`--no-llm` (bez krawędzi `source: "llm"`). Pozostałe opcje: `--force` (obsidian: zapis do niepustego katalogu — domyślnie
odmowa), `--fence` (mermaid: ogrodzenie ```` ```mermaid ````), `--no-svg` (d2: nie uruchamiaj binarki), `--config` (tylko dla
katalogu).

| Format | Wynik | Co pokazuje |
|---|---|---|
| `d2` | plik `.d2` (+ `.svg` przez binarkę [d2](https://d2lang.com), gdy jest w PATH; jej brak to tylko nota) | kontener per grupa, kształt i kolor per `kind` (`classes`), etykieta = nazwa, tooltip = `summary` (≤ 60 znaków), krawędź z etykietą `kind`, LLM przerywaną (`class: llm`), węzły z issue `error` z czerwoną obwódką |
| `mermaid` | plik `.mmd` lub stdout | `flowchart LR`, `subgraph` per grupa, `classDef` per `kind`, `-->|kind|` statyczne, `-.->|kind|` LLM, `style … stroke:#DC2626` dla błędów |
| `obsidian` | katalog: `<grupa\|_ungrouped>/<kind>/<nazwa>.md`, `<grupa>/_index.md`, `_atlas.md` | notatka per węzeł z płaskim frontmatterem (`id`, `kind`, `name`, `group`, `path`, `tags: [atlas, kind, group]`, `meta_*` — Dataview-friendly), sekcje **Outgoing** / **Incoming** z wikilinkami `[[grupa/kind/nazwa\|nazwa]]` i `evidence` w cytacie; Graph view Obsidiana pokazuje rodziny bez ręcznej edycji |
| `json` | plik `.json` | graf po filtrach, schemat jak `atlas scan` |

Identyfikatory D2/Mermaid są bezpieczne (`agent:test-wizard/test-wizard-composer` → `agent_test_wizard_test_wizard_composer`,
prefiks `kind` + suffix numeryczny przy kolizji); nazwy plików vaultu nie zawierają `/` ani znaków zabronionych na Windows
(`/` → `__`, wiodące kropki usunięte, nazwy urządzeń `CON`/`NUL` z prefiksem `_`).

Nowy renderer = jeden plik w `src/render/` eksportujący `Renderer` (`src/render/types.ts`) + wpis w tablicy `renderers`
w `src/render/index.ts`; wspólne filtry daje `filterGraph` z `src/render/json.ts`.
## Diff

`atlas diff` porównuje dwa snapshoty grafu (`atlas scan --out …`). To raport, nie bramka: kod wyjścia jest zawsze 0.

```bash
pnpm atlas scan C:/sciezka/do/projektu --out a.json
# … edycja promptów / opencode.json …
pnpm atlas scan C:/sciezka/do/projektu --out b.json
pnpm atlas diff a.json b.json          # raport tekstowy
pnpm atlas diff a.json b.json --json   # GraphDiff jako JSON
```

Tożsamość: węzeł = `id`, krawędź = `from|to|kind`, issue = `rule|nodeId|path`. Zmiany `evidence`/`rules` krawędzi nie są
raportowane. Węzeł jest „zmieniony", gdy różni się `kind`, `name`, `path`, `summary`, `group` albo dowolny klucz `meta`
(porównanie płytkie po kluczach, wartości przez stabilny JSON) — raport wypisuje listę pól, np. `meta.unresolvedPaths`.
Sekcje `+ nodes`, `- nodes`, `~ nodes`, `+ edges`, `- edges`, `+ issues`, `✓ resolved issues` (puste są pomijane), na końcu
jedna linia podsumowania; brak różnic = `no changes`. Listy posortowane po tożsamości, więc wynik jest deterministyczny.

API: `diffGraphs(a, b): GraphDiff`, `formatDiff(d)`, `summarizeDiff(d)`, `isEmptyDiff(d)` w `src/core/diff.ts`.

## Watch

`atlas watch` obserwuje pliki OpenCode w projekcie i po każdej zmianie skanuje go ponownie i renderuje wynik na dysk.

```bash
pnpm atlas watch C:/sciezka/do/projektu --format json --out out/live.json
pnpm atlas watch C:/sciezka/do/projektu --format d2 --out out/live.d2 --groups test-wizard --no-llm --debounce 500
```

Opcje: `--format <f>` i `--out <path>` (wymagane; formaty jak w `atlas render`), filtry `--groups a,b`, `--kinds a,b`,
`--only-issues`, `--no-llm`, `--debounce <ms>` (domyślnie 300), `--polling` (odpytywanie zamiast zdarzeń systemowych —
dyski sieciowe, niektóre CI), `--config`. Pierwszy render następuje od razu po starcie; potem każda zmiana daje jedną linię
`HH:MM:SS  rerendered <format> → <out>  (+N/-M nodes, +K/-L edges vs previous)`. Błąd skanu jest logowany, watcher
działa dalej. `Ctrl+C` zamyka watcher (czeka na trwający skan) i kończy z kodem 0.

Obserwowane są tylko: `.opencode/**`, `opencode.json(c)`, `package.json`, `AGENTS.md` i ścieżki/globy z
`opencode.json → instructions` (lista jest odczytywana ponownie po każdym skanie, więc dopisanie nowego globu do
`opencode.json` zaczyna obserwować także jego katalog). `node_modules`, `.git` i reszta repozytorium nie dostają
watcherów systemowych. Zmiany są zlewane w oknie `--debounce`; zapis pliku jest czekany do ustabilizowania (150 ms).

API (`src/watch/watcher.ts`, kontrakt `docs/PLAN-parallel.md` §2.3):

```ts
const w = await watchProject(root, { debounceMs: 300, config, usePolling: false });
w.on("graph", (graph, changedPaths) => { /* pierwsze zdarzenie: stan początkowy, changedPaths = [] */ });
w.on("error", (err) => { /* błąd skanu; watcher żyje dalej */ });
w.graph;          // ostatni poprawny graf
await w.close();  // zamyka chokidar i czeka na trwający skan
```

## Co jest wykrywane deterministycznie

Pełna lista z liczbami wystąpień w realnym projekcie: [`docs/conventions.md`](docs/conventions.md) §6.

| Reguła | Skąd | Krawędź |
|---|---|---|
| D1 | `permission.task` we frontmatterze agenta (klucze literalne i globy) | agent → agent `delegates-to` |
| D2 | `@nazwa-agenta` w treści (także `@folder/nazwa`); adnotacje Javy/TS, e-maile i scope'y npm są odfiltrowane | `delegates-to` (agent, komenda) / `mentions` (skill, instrukcje, opis) |
| D3 | `description: "… for @parent"` | podpowiedź grupy |
| D4 | ścieżka `.opencode/skills/<x>/SKILL.md` | → skill `uses-skill` |
| D5 | nagłówek `### <skill> rule card` | → skill `uses-skill` |
| D6 | `` `nazwa-skilla` `` w backtickach (stopwords wymagają słowa „skill" w linii) | → skill |
| D7 | `node|bash|sh|python|npx tsx <ścieżka>` | → script `runs-script` |
| D8 | `npm run <x>` rozwiązane przez `package.json` | → script albo `meta.externalTools` |
| D9 | `/komenda` istniejąca w `commands/` | → command `invokes-command` |
| D10 | `agent:` we frontmatterze komendy | command → agent |
| D11 | `opencode.json`: `agent{}`, `command{}`, `plugin[]`, `mcp{}`, `instructions[]` | węzły inline, pluginy, serwery MCP, pliki instrukcji |
| D12 | `prompt: "{file:…}"` | treść dociągana i skanowana jak ciało agenta |
| D13 | link markdown do lokalnego pliku | → file `mentions` |
| D14 | `require('./x')` / `import … from './x'` w skryptach (tylko na początku instrukcji) | script → script |
| D15 | ścieżka w backtickach lub w literale stringa pluginu | → state-file / file `mentions`; ścieżka wewnątrz katalogu skilla dodatkowo → skill |
| D16 | sekcje „Where you may write / must NEVER write" | → `writes` / `meta.deniedWrites` |
| D17 | placeholdery komend: `@plik` (include), `` !`cmd` ``, `$ARGUMENTS` | → file `reads`, meta |

Nazwy agentów są liczone tak jak w OpenCode (`packages/opencode/src/config/agent.ts`): plik
`agents/test-wizard/test-wizard-builder.md` to agent **`test-wizard/test-wizard-builder`**. Krótka forma `@test-wizard-builder`
w prozie jest rozwiązywana przez alias i zgłaszana jako ostrzeżenie `agent-mentioned-by-short-name`.

## Reguły lintu

`agent-missing-description`, `agent-missing-frontmatter`, `skill-missing-frontmatter`, `skill-missing-name`,
`skill-missing-description`, `skill-invalid-name`, `skill-name-mismatch`, `skill-outside-skills-dir`, `command-missing-description`,
`duplicate-name`, `frontmatter-parse-error`, `config-parse-error`, `prompt-file-missing`, `plugin-missing`,
`unresolved-reference` (węzeł `external`), `delegation-not-permitted`, `delegation-permission-unspecified`,
`unused-task-permission`, `delegation-without-task-permission`, `agent-mentioned-by-short-name`, `referenced-script-missing`,
`npm-script-unknown`, `script-import-missing`, `declared-file-missing`, `orphan-agent`, `orphan-skill`, `orphan-script`,
`hidden-primary-agent`, `plugin-not-declared`.

## Jak dodać nowy wzorzec referencji

1. Dodaj regex i gałąź w `src/core/parsers/references.ts` (`extractReferences`), zwracając `RawRef` z `rule`, `target`, `edge`, `line`, `text`.
2. Jeśli cel wymaga rozwiązania ścieżki lub tworzy nowy rodzaj węzła, obsłuż go w `GraphBuilder.applyRefs` (`src/core/graph.ts`).
3. Dopisz test jednostkowy w `tests/references.test.ts` i, jeśli zmienia się graf fixtures, zaktualizuj snapshot (`pnpm test:update`).
4. Opisz regułę w `docs/conventions.md` §6.

## Struktura

```
src/
  config.ts              domyślne globy, stopwords, grupy; loader atlas.config.*
  core/model.ts          typy grafu
  core/scanner.ts        odnajdywanie plików, opencode.json(c), package.json
  core/parsers/          frontmatter (gray-matter), permission.task, wzorce referencji
  core/graph.ts          budowa grafu: węzły, krawędzie, rozwiązywanie ścieżek, issues parserów
  core/groups.ts         heurystyka rodzin (config → folder/prefiks → parent → dzieci)
  core/lint.ts           lint strukturalny (sieroty, duplikaty, nieużyte uprawnienia)
  core/diff.ts           diff dwóch snapshotów grafu (atlas diff, log watchera)
  watch/watcher.ts       chokidar + debounce + rescan → zdarzenia graph/error (atlas watch, przyszłe SSE)
  cli/index.ts           commander: scan, lint
fixtures/                próbki .opencode/ do testów (patrz fixtures/README.md)
docs/conventions.md      wynik fazy 0: konwencje, statystyki, wzorce, decyzje
```

## Testy

```bash
pnpm test          # vitest: parsery + snapshoty grafu obu fixtures + asercje z fixtures/README.md
pnpm typecheck     # tsc --noEmit (strict)
```
