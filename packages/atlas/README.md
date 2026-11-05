# opencode-atlas

Skanuje konfigurację [OpenCode](https://opencode.ai) we wskazanym projekcie (`opencode.json` + `.opencode/`), buduje
graf zależności między agentami, skillami, komendami, skryptami, pluginami i plikami stanu, a następnie go lintuje.
Graf JSON jest jedynym źródłem prawdy dla renderów (D2/Mermaid/Obsidian/dashboard — kolejne fazy).

Stan: **faza 1** — skaner, parsery, graf statyczny, lint, CLI `scan` i `lint`. Wszystkie krawędzie statyczne mają
`source: "static"`, `confidence: 1` i `evidence` = `plik:linia: treść`. **Faza 3** (`atlas enrich`, sekcja „Enrich (LLM)")
dokłada krawędzie `source: "llm"` z cytatem.

## Wymagania

Node ≥ 22.13 (22 LTS lub 24), pnpm (lub npm). Instrukcja instalacji: [docs/SETUP.pl.md](../../docs/SETUP.pl.md). Działa na Windows, Linux i macOS — bez zależności od narzędzi systemowych.

## Pierwsze uruchomienie na cudzym projekcie

```bash
pnpm install
pnpm atlas scan  C:/sciezka/do/projektu --out graph.json   # graf + podsumowanie
pnpm atlas lint  C:/sciezka/do/projektu                     # lista problemów, kod wyjścia 1 gdy są błędy
```

`pnpm atlas` = `tsx src/cli/index.ts`. Po `pnpm build` to samo robi `node bin/atlas.js …`.

Opcje: `--config atlas.config.{ts,js,mjs,json}` (globy, stopwords, grupy, severity reguł), `--stdout` (scan), `--json`,
`--min-severity error|warning|info` (lint).

## Render

`atlas render` rysuje graf w jednym z formatów. Renderery czytają **wyłącznie** `AtlasGraph` (nigdy pliki projektu),
więc argumentem może być katalog projektu (skan) **albo** gotowy `graph.json` (np. wzbogacony przez `atlas enrich`).

```bash
pnpm atlas render C:/sciezka/do/projektu --format d2       --out out/atlas.d2      # + out/atlas.svg gdy `d2` jest w PATH
pnpm atlas render C:/sciezka/do/projektu --format mermaid  --out out/atlas.mmd     # bez --out: na stdout (do README/PR)
pnpm atlas render C:/sciezka/do/projektu --format obsidian --out out/atlas-vault   # katalog = vault Obsidian
pnpm atlas render graph.json             --format json     --out filtered.json     # ten sam schemat co `atlas scan`, po filtrach
pnpm atlas render C:/sciezka/do/projektu --format graphify --out out/graphify-out  # graph.json w schemacie graphify + GRAPH_REPORT.md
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
| `graphify` | katalog: `graph.json` + `GRAPH_REPORT.md` | graf w schemacie [graphify](https://github.com/Graphify-Labs/graphify) (networkx `node_link_data`) do otwarcia w viewerze/MCP graphify — patrz [Render → graphify](#render--graphify) |

Identyfikatory D2/Mermaid są bezpieczne (`agent:test-wizard/test-wizard-composer` → `agent_test_wizard_test_wizard_composer`,
prefiks `kind` + suffix numeryczny przy kolizji); nazwy plików vaultu nie zawierają `/` ani znaków zabronionych na Windows
(`/` → `__`, wiodące kropki usunięte, nazwy urządzeń `CON`/`NUL` z prefiksem `_`).

Nowy renderer = jeden plik w `src/render/` eksportujący `Renderer` (`src/render/types.ts`) + wpis w tablicy `renderers`
w `src/render/index.ts`; wspólne filtry daje `filterGraph` z `src/render/json.ts`.

### Render → graphify

`--format graphify` (decyzja D-12) zapisuje graf tak, jak zapisuje go [graphify](https://github.com/Graphify-Labs/graphify)
(Python), żeby jego viewer, `query`, eksporty i serwer MCP działały na grafie atlasu **bez uruchamiania Pythona po stronie
atlasu** — graphify jest wyłącznie zewnętrznym konsumentem `graph.json`.

```bash
pnpm atlas render C:/sciezka/do/projektu --format graphify --out C:/sciezka/do/projektu/graphify-out
graphify export html C:/sciezka/do/projektu        # szuka <projekt>/graphify-out/graph.json → graph.html obok (bez serwera)
graphify export html --graph out/graphify-out/graph.json   # dowolna ścieżka
graphify query "who delegates to test-wizard-composer"     # BFS po grafie (z katalogu nad graphify-out/)
graphify serve                                            # serwer MCP nad graph.json (query_graph, get_neighbors, get_community …)
```

Schemat `graph.json`: `{directed: true, multigraph: false, graph: {atlas_project_root, atlas_generated_at}, nodes[], links[],
hyperedges: [], built_at_commit}`. Mapowanie:

| atlas | graphify |
|---|---|
| `node.name` / `kind` / `path` / `group` / `summary` | `label` (+ `norm_label`) / `file_type: "concept"` + `atlas_kind` / `source_file` / `group` / `summary` |
| `meta.louvainCommunity`, `meta.suggestedGroup` | `community`, `community_name` (tylko agent/skill/command/script; patrz [Grupy](#grupy)) |
| `edge.kind` / `source: static\|runtime` / `source: llm` / `confidence` / `evidence` | `relation` + `atlas_source` / `confidence: EXTRACTED` / `INFERRED` / `confidence_score` / `source_location` |
| kilka krawędzi między tą samą parą | jeden link (statyczna wygrywa, potem wyższa pewność) + `atlas_relations: [...]` — networkx trzyma jedną krawędź na parę |
| `git rev-parse HEAD` skanowanego repo | `built_at_commit` (`null` gdy brak gita/repo; jedyny proces, jaki renderer uruchamia) |

`GRAPH_REPORT.md` zawiera: węzły per `kind`, **god nodes** (top 10 po stopniu), grupy, społeczności Louvain z listą
rozbieżności (`group-mismatch`), issues per reguła i instrukcję otwarcia. Uwaga: graphify **odmawia nadpisania** `graph.json`,
który miałby mniej węzłów niż poprzedni (`to_json(..., force=True)` / `--force` w jego komendach); `atlas render --format graphify`
pisze do pustego katalogu (albo z `--force`) i nie ma tego problemu, ale `graphify update`/`/graphify` nad tym katalogiem
zbuduje graf z plików projektu, a nie z atlasu. Wszystkie wspólne filtry (`--groups`, `--kinds`, `--only-issues`, `--no-llm`)
działają; społeczności są brane z `meta` grafu atlasu, a dla grafu bez nich (np. ręcznie napisanego) liczone na nowo.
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

Pełna lista z liczbami wystąpień w realnym projekcie: [`docs/conventions.md`](../../docs/conventions.md) §6.

| Reguła | Skąd | Krawędź |
|---|---|---|
| D1 | `permission.task` we frontmatterze agenta (klucze literalne i globy) | agent → agent `delegates-to` |
| D2 | `@nazwa-agenta` w treści (także `@folder/nazwa`); adnotacje Javy/TS, e-maile i scope'y npm są odfiltrowane | `delegates-to` (komenda; agent **z** `permission.task`) / `mentions` z `meta.direction: "unknown"` (agent **bez** `permission.task` — D-2) / `mentions` (skill, instrukcje, opis) |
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
| D13 | link markdown do lokalnego pliku; ścieżka względna w linii wymieniającej skill jest rozwiązywana w katalogu tego skilla | → file `mentions`; nierozwiązana → `referenced-path-missing` |
| D14 | `require('./x')` / `import … from './x'` w skryptach (tylko na początku instrukcji) | script → script |
| D15 | ścieżka w backtickach lub w literale stringa pluginu | → state-file / file `mentions`; ścieżka wewnątrz katalogu skilla dodatkowo → skill |
| D16 | sekcje „Where you may write / must NEVER write" | → `writes` / `meta.deniedWrites` |
| D17 | placeholdery komend: `@plik` (include), `` !`cmd` ``, `$ARGUMENTS` | → file `reads`, meta |

Nazwy agentów są liczone tak jak w OpenCode (`packages/opencode/src/config/agent.ts`): plik
`agents/test-wizard/test-wizard-builder.md` to agent **`test-wizard/test-wizard-builder`**. Krótka forma `@test-wizard-builder`
w prozie jest rozwiązywana przez alias i zgłaszana jako ostrzeżenie `agent-mentioned-by-short-name`.

## Grupy

Rodzina (`group`) węzła agent/skill/command jest wyznaczana w `src/core/groups.ts` w tej kolejności (docs/conventions.md §5),
a źródło trafia do `meta.groupSource`:

1. `groups` w `atlas.config.*` → `config`
2. podkatalog agenta (`agents/test-wizard/…`) → `folder`; wspólny prefiks z myślnikiem (≥ `minGroupSize` węzłów) → `prefix`
3. `description: "… for @parent"` → `parent`
4. większość celów delegacji agenta → `delegation`

Niezależnie od tego **Louvain** (`src/core/communities.ts`, `graphology-communities-louvain`, D-6/D-12) dzieli nieskierowany
graf agent/skill/command/script na społeczności i zapisuje w `meta` **propozycję**, nigdy nie nadpisując `group`:

| klucz `meta` | znaczenie |
|---|---|
| `suggestedGroup` | nazwa społeczności: dominująca `group` jej członków (liczą się `config`/`folder`/`prefix`, nie odziedziczone `parent`/`delegation`), inaczej `community-<n>` |
| `suggestedGroupConfidence` | udział członków społeczności z tą grupą (0–1); dla `community-<n>` udział członków bez grupy |
| `suggestedGroupSource` | zawsze `"louvain"` |
| `louvainCommunity` | numer społeczności (0-based, stabilny: numerowane po najmniejszym id członka) — używany przez `--format graphify` |

Wagi krawędzi: `delegates-to` 3, `uses-skill` 2, `runs-script` 2, `invokes-command` 2, `mentions`/`reads`/`writes` 1;
krawędzie `llm` × `confidence`. Wynik jest deterministyczny (węzły sortowane po id, rng z seedem 42). Społeczność
jednoelementowa nie daje propozycji. Lint `group-mismatch` (warning) zgłasza węzeł, którego `group` różni się od
`suggestedGroup` — to sygnał „nazwa mówi jedno, struktura drugie", np. skill `gauge-spec-guard` w grupie `gauge` z prefiksu,
używany wyłącznie przez rodzinę `test-wizard`, albo komendy `opsx-*` i skille `openspec-*`, które są jedną rodziną pod dwiema
nazwami. Wyłączenie: `assignGroups(nodes, edges, { …, louvain: false })`; strojenie (`seed`, `resolution`, `minCommunitySize`,
`weights`) przez `louvain: { … }` lub bezpośrednio `detectCommunities(nodes, edges, options)`.

## Reguły lintu

| Severity | Reguły |
|---|---|
| error | `agent-missing-description`, `agent-missing-frontmatter`, `skill-missing-frontmatter`, `skill-missing-name`, `skill-missing-description`, `skill-invalid-name`, `skill-outside-skills-dir`, `duplicate-name`, `frontmatter-parse-error`, `config-parse-error`, `prompt-file-missing`, `plugin-missing`, `unresolved-reference` (węzeł `external`), `delegation-not-permitted` (`@x` w agencie, którego `permission.task` zabrania `x`) |
| warning | `skill-name-mismatch`, `command-missing-description`, `delegation-permission-unspecified`, `agent-mentioned-by-short-name`, `referenced-script-missing`, `npm-script-unknown`, `script-import-missing`, `declared-file-missing` (ścieżka pod `.opencode/`), `referenced-path-missing` (ścieżka poza `.opencode/` lub `reference/*` skilla, z linią — D-3), `orphan-agent`, `orphan-skill` (OpenCode może załadować skill na żądanie, ale żaden prompt go nie wymienia — D-4), `orphan-script`, `hidden-primary-agent`, `group-mismatch` (grupa z configu/heurystyki vs `meta.suggestedGroup` z Louvain lub `meta.llmGroup` z LLM — D-6) |
| info | `unused-task-permission` (`permission.task` dopuszcza agenta, którego prompt nie wymienia), `delegation-without-task-permission` (agent bez `permission.task` wymienia `@agentów` — na mapie to `mentions`, nie delegacja — D-2), `skill-shared-across-groups` (skill używany przez ≥ 2 rodziny; punkt sprzężenia — D-6), `plugin-not-declared` |

Severity każdej reguły można nadpisać w `atlas.config.ts` (`off` wyłącza regułę):

```ts
export default {
  lint: { severity: { "orphan-skill": "info", "skill-shared-across-groups": "off", "declared-file-missing": "error" } },
};
```

Każdy węzeł z `group` ma `meta.groupSource` (`config | folder | prefix | parent | delegation`), a krawędź `mentions`
powstała z `@wzmianki` w agencie bez `permission.task` ma `meta.direction: "unknown"`.

## Enrich (LLM)

`atlas enrich` czyta prozę promptów agentów/skilli/komend przez model LLM (domyślnie przez harness OpenCode — jego własne tokeny,
bez klucza API; Anthropic, OpenRouter i inne to jedna flaga) i dokłada do grafu relacje, których
statyczne reguły D1–D17 nie widzą: delegacje opisane słowami („pass the diff to the reviewer"), skille użyte po nazwie
bez backticków, odczyt/zapis plików stanu z czasownikiem (D-5 opcja b). Każda taka krawędź ma `source: "llm"`,
`confidence ≤ 0.95` i obowiązkowy `evidence` = dosłowny cytat z pliku. Do tego: `summary` (gdy brak w frontmatterze;
inaczej `meta.llmSummary`), `group` (tylko gdy węzeł nie ma grupy — D-6; inaczej `meta.llmGroupSuggestion`),
`meta.checkpoints` (gdzie agent czeka na decyzję człowieka) i `meta.risks`.

```bash
pnpm atlas providers list                                           # skąd idą poświadczenia i jaki model ma rola enrich
pnpm atlas enrich C:/sciezka/do/projektu --dry-run                 # „N files need an API call, M from cache" — bez wywołań
pnpm atlas enrich C:/sciezka/do/projektu --out out/enriched.json   # domyślnie: harness OpenCode (`opencode run`, auth.json), bez klucza
pnpm atlas enrich C:/sciezka/do/projektu --provider anthropic      # Anthropic: ANTHROPIC_API_KEY (albo ANTHROPIC_AUTH_TOKEN / `ant auth login`)
pnpm atlas providers set --role enrich --provider opencode --model opencode/gpt-5-nano   # tańszy model w harnessie, na stałe
pnpm atlas enrich C:/sciezka/do/projektu --dry-run                 # 0 files — wszystko w cache
```

**Domyślny dostawca to OpenCode (D-13, 2026-10-02)**, tak samo jak w agent-eval: działa u każdego, kto ma OpenCode, bez klucza.
Koszt: harness dokłada własny prompt systemowy (~13 tys. tokenów na wywołanie), więc przy modelu domyślnym OpenCode dwa pliki
kosztowały ~0,07 USD (na żywo, `fixtures/synthetic`, komendy) — dla dużego projektu ustaw tańszy model (`providers set`
powyżej) albo użyj `--provider anthropic` z kluczem. Klucze cache są per dostawca: `opencode:<model>` dla harnessu, goły id modelu
dla Anthropic (stare cache Anthropic zostają ważne po `--provider anthropic`). Stare `ATLAS_MODEL` (id modelu Anthropic) nadal
wiąże Anthropic, dopóki dostawca nie został wybrany jawnie.

Opcje: `--out <plik>` (domyślnie `graph.json`), `--force` (ignoruj cache przy odczycie, ale zapisuj), `--dry-run`,
`--cache-dir <katalog>`, `--provider <id>` i `--model <id>` (warstwa CLI ustawień LLM — patrz niżej), `--concurrency <n>` (4),
`--kinds agent,skill,command`, `--quiet`, `--config`.

### Dostawcy, poświadczenia i model (`atlas providers …`)

Atlas ma **własne** ustawienia LLM (niezależne od agent-eval), wspólna jest tylko biblioteka
[`packages/llm-providers`](../llm-providers/README.md). Role: `enrich`, `group-suggest`. Warstwy od najsłabszej:
wbudowane → `~/.config/opencode-atlas/atlas.llm.yaml` → `<projekt>/.opencode-atlas/atlas.llm.yaml` →
`ATLAS_LLM_PROVIDER` / `ATLAS_LLM_MODEL` / `ATLAS_LLM_ENRICH_MODEL` / `ATLAS_LLM_<DOSTAWCA>_API_KEY` (+ stare `ATLAS_MODEL`) →
`--provider --model`. `atlas providers list` pokazuje każdą wartość z jej pochodzeniem (`default | user | project | env | cli`).

**Gdzie trzymać poświadczenia.** Domyślnie **plik użytkownika** (`~/.config/opencode-atlas/atlas.llm.yaml`) —
poświadczenia są maszynowe, a katalog projektu należy do klienta: plik
`<projekt>/.opencode-atlas/atlas.llm.yaml` nie jest ignorowany przez `.gitignore` klienta i ląduje w jego
`git status`. Warstwa projektowa zostaje jako świadomy override (wtedy dodaj `.opencode-atlas/` do `.gitignore`
klienta). **Żaden plik nie jest potrzebny**, dopóki chcesz wbudowanego dostawcy (harness OpenCode, D-13) —
`atlas providers list` mówi wtedy wprost, że nic nie jest skonfigurowane. Szczegóły i migracja:
[`packages/llm-providers/README.md`](../llm-providers/README.md#where-credentials-belong).

| komenda | efekt |
|---|---|
| `atlas providers list [--json]` | dostawcy (typ, źródło poświadczeń, status, zamaskowany klucz `sk-…abcd`), role i pochodzenie |
| `atlas providers doctor [--scan graph.json]` | klucze inline, pliki z kluczem w repo, brak poświadczeń dla przypiętej roli, surowe klucze w plikach wyjściowych |
| `atlas providers models [dostawca]` | lista modeli (Anthropic `/v1/models`, OpenAI-compatible `/models`, `opencode models`) |
| `atlas providers set --role enrich --provider opencode [--model opencode/gpt-5-nano] [--scope user\|project]` | zapis do YAML użytkownika lub projektu |
| `atlas providers set --type openai-compatible --provider lab --credential env:LAB_KEY --base-url http://host/v1` | definicja dostawcy (`env:` / `file:` / `harness:opencode` / `inline:`) |
| `atlas providers test [dostawca]` | jedno tanie wywołanie „pong" — sprawdza klucz i model |
| `atlas providers usage [--days 7]` | tokeny i koszt z `~/.config/opencode-atlas/usage.jsonl` |

Dostawcy wbudowani: `anthropic` (klucz, structured outputs), `opencode` (harness: tokeny z `~/.local/share/opencode/auth.json`,
model `provider/model` jak w OpenCode, pusty = domyślny model OpenCode), `claude-code` (harness `claude -p`),
`openrouter`, `opencode-zen` (klucz z wpisu `opencode` w auth.json), dowolny `openai-compatible`. Każde wywołanie trafia do
`usage.jsonl` (narzędzie, rola, dostawca, model, tokeny, koszt), a `graph.meta.llm` zapisuje dostawcę/model/sumę biegu.
Klucz cache zawiera dostawcę (`opencode:…`), więc wyniki z różnych dostawców się nie mieszają. Klucze nigdy nie trafiają do
grafu ani logów (`providers doctor --scan`).

Zasady:

- **Cache** — klucz `sha256(treść pliku + wersja promptu + model)`, plik `<cache-dir>/<klucz>.json`
  z `{ input: {nodeId, path}, result, model, promptVersion, createdAt }`. Domyślny katalog to `./.opencode-atlas/cache/`
  w bieżącym katalogu narzędzia (skanowane repo jest tylko do odczytu). Drugie uruchomienie bez zmian = 0 wywołań,
  zmiana jednego pliku = jedno wywołanie. Zmiana promptu (`PROMPT_VERSION` w `src/enrich/prompt.ts`) unieważnia cache.
- **Merge** (`mergeEnrichment` w `src/enrich/merge.ts`) — statyczna krawędź wygrywa: istniejąca `from|to|kind` dostaje
  tylko `rules: [..., "LLM"]`. Cel rozwiązywany jak w grafie statycznym (pełna nazwa agenta, alias krótkiej nazwy,
  nazwa lub katalog skilla, `/komenda`, ścieżka pliku). Finding bez cytatu **albo z cytatem, którego nie ma w pliku**
  → odrzucony (`meta.llmRejected`). Cel nieistniejący → ostrzeżenie `llm-unresolved-reference` z cytatem, bez węzła
  `external`. Statyczne `mentions` pliku stanu zostaje, LLM dokłada `reads`/`writes`. Błąd analizy jednego pliku →
  ostrzeżenie `llm-analysis-failed`, reszta biegu trwa; brak poświadczeń przerywa bieg czytelnym komunikatem.
- **Model** — structured outputs (`output_config.format: json_schema`) wymuszają JSON zgodny z `EnrichResult`;
  `effort: low`; lista istniejących agentów/skilli/komend/plików stanu idzie w bloku systemowym z `cache_control`
  (prompt caching między plikami jednego biegu). Podsumowanie po biegu: `llm edges: +K, rejected: R, unresolved: U,
  api calls: C` i zużyte tokeny.
- **Renderery** rysują krawędzie `source: "llm"` linią przerywaną; `--no-llm` je pomija.
- **Testy** nigdy nie wołają sieci: `Enricher` jest mockowany (`tests/enrich-*.test.ts`), klient LLM — fałszywy.

Programowo: `enrichGraph(graph, { enricher, model, cache, kinds, force, concurrency })` z `src/enrich/index.ts`;
`new ClientEnricher(createClient("enrich", resolveSettings({ tool: "atlas", projectRoot })))` (`src/enrich/llm.ts`,
`llm-providers`) daje enricher dla skonfigurowanego dostawcy; `AnthropicEnricher` zostaje jako nakładka Anthropic-only;
własny `Enricher` (offline) to obiekt `{ promptVersion, analyze(input) }`.

## Overlay i pokrycie evalami

`atlas overlay` nakłada na statyczny graf dane runtime z agent-eval (`atlas-runtime.json`: ile razy coś było wywołane,
jakie pary caller→callee naprawdę wystąpiły, które specy evalowe istnieją i jak skończył ich ostatni run). `atlas coverage`
robi z tego raport. Zasada: **widoczne > ciche** — każdy rozjazd między deklaracją, runtime i evalami to osobne issue z
komunikatem mówiącym, co to znaczy dla architekta.

**Cztery stany pokrycia** (S10/S22, ta sama semantyka w atlasie i w dashboardzie agent-eval — `nodeEvalStatus(graph, node)`):

| Stan | Kiedy | Jak wygląda |
|---|---|---|
| `covered` | węzeł ma ≥ 1 **własny, prawdziwy** spec (`meta.evals.specs`), ostatni run zielony lub brak runu | zielona obwódka |
| `stub` | ma własne specy, ale **każdy z nich to stub** — wszystkie przypadki z tagiem `stub` (`agent-eval init --from-opencode`, przycisk „Generate eval stub”); `meta.evals.stub: true` | **fioletowa kropkowana** obwódka, info `eval-coverage-stub`, osobna kolumna `(+N stub)`; **nie** liczy się do procentu |
| `indirect` | **brak własnego speca**, ale inny spec go oczekuje (`expect_subagents` / `expect_skills` / `expect_commands`, `parent`, agent komendy) — `meta.evals.indirect: true` + `indirectSpecs` | **bursztynowa przerywana** obwódka, warning `eval-coverage-indirect`, osobna kolumna w raporcie |
| `uncovered` | ani własnego, ani pośredniego speca | szara przerywana, warning `no-eval-coverage` |
| `failing` | ostatni run nie jest w pełni zielony — niezależnie od tego, czy spec własny czy pośredni | czerwone wypełnienie, error `eval-failing` |

Stub dowodzi, że element da się wywołać, nie że działa — po `agent-eval init --from-opencode` mapa pokazywałaby 100 %
pokrycia (S17 na weles-js: 8/23 → „23/23”), dlatego stub jest osobnym stanem. Krawędź `delegates-to` / `uses-skill` /
`runs-script` ze źródła, które uruchomił tylko stub („odpowiedz jednym zdaniem, nie deleguj”), dostaje
`declared-never-invoked` na poziomie **info** („only its smoke stub ran”), nie warning o martwej deklaracji.

Pokrycie pośrednie **nie** liczy się do procentu (`covered / total` tylko z własnych, prawdziwych speców) i **nie** jest „niepokryte":
raport pokazuje je jako `(+N indirect)` i w osobnej kolumnie/sekcji, a mapa — osobnym kolorem. Dlaczego: zachowanie
subagenta oczekiwanego tylko przez spec orkiestratora jest weryfikowane pośrednio (orkiestrator mógł go wywołać i dostać
złą odpowiedź, a spec i tak przejdzie), więc architekt musi to widzieć jako odrębny stan — ani uspokajająco zielony,
ani alarmująco szary.

```bash
pnpm atlas scan C:/sciezka/do/projektu --out out/g.json
agent-eval export-atlas --project C:/sciezka/do/projektu --out out/runtime.json      # packages/agent-eval (S5a)
pnpm atlas overlay out/g.json out/runtime.json --out out/g.rt.json                   # bez --out: nadpisuje g.json
pnpm atlas coverage out/g.rt.json                                                     # tabela: covered / indirect / uncovered; exit 1 gdy eval-failing
pnpm atlas coverage out/g.rt.json --format md --by kind > coverage.md                # do wklejenia w PR
pnpm atlas coverage C:/sciezka/do/projektu --runtime out/runtime.json --format json  # skan + overlay w locie
pnpm atlas render out/g.rt.json --format mermaid                                      # kolory pokrycia (patrz niżej)
```

Opcje: `overlay`: `--out`, `--kinds agent,command,skill` (które rodzaje muszą mieć evale; domyślnie te trzy), `--json`.
`coverage`: `--runtime <plik>`, `--format table|md|json`, `--by group|kind`, `--kinds`, `--out`, `--config` (dla
katalogu), `--no-exit-code` (tylko raport). Graf bez overlayu daje raport **0 % z wyraźną notą „NO RUNTIME OVERLAY"** i
ostrzeżeniem na stderr — brak danych nigdy nie wygląda jak „wszystko pokryte".

### Co dopisuje `applyOverlay`

| Gdzie | Pole | Znaczenie |
|---|---|---|
| węzeł | `meta.runtime = {invocations, lastSeen, runIds?}` | ile razy element wystąpił w runach z okna |
| węzeł | `meta.evals = {specs, cases, lastRun: {runId, status, passRate, timestamp}, indirect?, indirectSpecs?}` | specy celujące w węzeł i wynik ostatniego runu; `indirect: true` + `indirectSpecs` = brak własnego speca, węzeł oczekiwany przez wymienione specy (stan `indirect`) |
| krawędź | `meta.runtime = {invocations, lastSeen}` | zadeklarowana para caller→callee zaobserwowana w runach |
| krawędź | `meta.declaredNeverInvoked: true/false` | `true` = źródło działało, a wywołanie nie wystąpiło (renderery wyszarzają) |
| krawędź | nowa, `source: "runtime"`, `confidence: 1`, `evidence: "agent-eval: N runs, last <data>"` | wywołanie widziane w runach, którego nie deklaruje ani prompt, ani `permission.task`; rodzaj krawędzi wnioskowany z celu (agent → `delegates-to`, skill → `uses-skill`, …) |
| graf | `meta.runtime = {source, generatedAt, window, coverage: {total, covered, indirect, kinds, byKind}, unmatched}` | okno runów i liczniki pokrycia (`covered` = tylko własne specy, `indirect` osobno; `byKind` ma te same trzy liczniki) |

Klucze w `nodes`/`edges` pliku runtime to **id atlasu** (`agent:test-wizard`, `agent:a->skill:b`); krótkie nazwy agentów
z podkatalogów (`test-wizard-composer`) są rozwiązywane przez `meta.shortName` tak jak w regule D2. Akceptowany jest też
starszy kształt z `PLAN-parallel.md` §2.6 (`{invocations}` bezpośrednio w węźle, `unmatched` jako lista stringów).
Operacja jest czysta i idempotentna: ponowny overlay najpierw zdejmuje poprzedni.

### Reguły overlayu

| Reguła | Poziom | Kiedy | Co to znaczy |
|---|---|---|---|
| `no-eval-coverage` | warning | agent/komenda/skill (`--kinds`) bez żadnego speca — ani własnego, ani pośredniego | nic nie weryfikuje zachowania; komunikat podaje, ile razy element działał w oknie |
| `eval-coverage-indirect` | warning | agent/komenda/skill bez własnego speca, którego oczekuje inny spec (`meta.evals.indirect`) | zachowanie testowane tylko przez oczekiwania orkiestratora; komunikat wymienia specy i podpowiada `agent: X` / `skill: X` / `command: X` do nowego speca |
| `eval-coverage-stub` | info | agent/komenda/skill, którego **wszystkie** własne specy to stuby (`meta.evals.stub`, S22) | stub dowodzi wywołania, nie zachowania; nie liczy się jako pokryty — zamień prompt stubu na realny scenariusz |
| `eval-failing` | **error** | `lastRun.status !== "pass"` lub `passRate < 1` — także dla węzła `indirect` (run speca orkiestratora) | element nie robi tego, czego oczekuje spec (dla `indirect`: nie wiadomo, czy winny jest on czy orkiestrator — stąd rada „dodaj własny spec"); `atlas coverage` kończy się kodem 1 |
| `declared-never-invoked` | warning | statyczna krawędź `delegates-to` / `uses-skill` / `runs-script` **ze źródła typu agent / skill / komenda** (S23: krawędzie skrypt→skrypt i plik instrukcji→skrypt to struktura, nie obietnica wywołania — pomijane) bez `runtime`, choć źródło było wywołane w oknie z ≥ 1 runem | martwa deklaracja albo prompt nigdy tam nie prowadzi; **info**, gdy źródło uruchomił tylko stub („only its smoke stub ran”) albo gdy brak danych |
| `declared-never-invoked` | info | j.w., ale źródło nie ma danych runtime (albo okno ma 0 runów) | brak danych, nie werdykt |
| `runtime-undeclared-call` | warning | para z `edges` overlayu bez statycznej krawędzi | ukryte sprzężenie — mapa do tej pory kłamała; zadeklaruj albo przerwij wywołanie |
| `runtime-unmatched-name` | warning | element z `unmatched` lub klucz w `nodes`/`edges`, którego nie da się rozwiązać | agent przemianowany/usunięty, literówka w specu albo alias poza zasięgiem — jego dane runtime nie trafiły na mapę |

### Rendery z overlayem

Nowe klasy pojawiają się **tylko** gdy graf przeszedł przez `atlas overlay` (`graph.meta.runtime`); snapshoty bez overlayu
nie zmieniają się.

| Format | Węzły | Krawędzie | Legenda |
|---|---|---|---|
| `d2` | `covered` zielona obwódka, `stub` **fioletowa kropkowana** (`#7C3AED`), `indirect` **bursztynowa przerywana** (`#D97706`), `uncovered` szara przerywana, `failing` czerwone wypełnienie, `invoked` pogrubienie + etykieta `nazwa ×N` | `runtime` pomarańczowa kropkowana, `never_invoked` wyszarzona, etykieta `kind ×N` dla zaobserwowanych | kontener `legend` (pokrycie `a/b (x%) +N indirect`, liczba runów, próbki klas) |
| `mermaid` | `classDef covered\|stub\|indirect\|uncovered\|failing`, etykieta `"nazwa ×N"` | `-.->` + `linkStyle` pomarańczowy dla runtime, `linkStyle` szary dla never-invoked, `\|kind ×N\|` | komentarze `%% overlay:` (z `+N indirect`) i `%% legend:` na górze |
| `obsidian` | frontmatter `eval_covered` (własny spec, także stub), `eval_coverage` (`covered\|stub\|indirect\|uncovered\|failing`), `eval_status` (`pass\|fail\|error\|not-run\|none`), `runtime_invocations` (Dataview: `TABLE runtime_invocations WHERE eval_coverage = "uncovered" SORT runtime_invocations DESC`), sekcja **Evals** (dla `indirect`: „expected by” + ostatni run tego speca) | dopiski `_(observed ×N)_`, `⚠️ _(runtime only — undeclared)_`, `⚠️ _(declared, never invoked)_` | sekcja **Eval coverage** w `_atlas.md` (failing, uncovered, **indirect only**, undeclared, never-invoked, unmatched; frontmatter `eval_indirect_nodes`) i skrócona w `<grupa>/_index.md` |

**Grupy zadane jawnie i konfiguracja poza repo klienta (S18).** Gdy repo klienta jest tylko do odczytu, `atlas.config.{mjs,js,ts,json}`
trzymasz obok i podajesz `--config <plik>` (`scan | lint | render | enrich | watch`); w dashboardzie robi to pole `atlasConfig` projektu
w `agent-eval.projects.json`. `groups: { shared: ["shared/gauge-spec-validator", "multiline-parameters"] }` przypisuje węzły do
rodzin i ma pierwszeństwo przed heurystyką (`meta.groupSource: "config"`). Grupa z konfiguracji to **decyzja**, więc
`group-mismatch` (propozycja Louvain / LLM innej grupy) traktuje ją inaczej niż zgadniętą: słaba niezgodność nie jest zgłaszana
(propozycja zostaje na węźle jako `meta.suggestedGroup` i widać ją na mapie i w sejfie), a mocna (pewność ≥ 0,8) schodzi
z warningu do **info** („re-check the decision"). Heurystyczne grupy (`prefix`, `folder`, `parent`, `delegation`) dalej dają warning.
Przykład na prawdziwym projekcie: `C:/Users/lzie2/src/weles-evals/atlas.config.mjs` (weles-js: 2 warningi → 0).

**Walidacja renderów (S14).** Snapshoty pilnują kształtu, nie poprawności — `tests/render-validate.test.ts` sprawdza wynik
prawdziwymi narzędziami, dla grafów `small` (z overlayem i bez), `gauge-wizard`, `synthetic` oraz dowolnych dodatkowych
projektów (`ATLAS_VALIDATE_EXTRA="C:/a;C:/b"`, tylko odczyt) i dla wariantów opcji (pełny, bez krawędzi LLM, tylko węzły z
problemami, filtr rodzajów): **Mermaid** — parser `mermaid` (pod `jsdom`), **d2** — kompilacja do SVG prawdziwym `d2` (pomijana
bez binarki; `scoop install d2` / skrypt z d2lang.com; w CI na Linuksie wymuszona przez `REQUIRE_D2=1`), **Obsidian** —
frontmatter parsuje się jako YAML, każdy `[[wikilink]]` wskazuje istniejącą notatkę, nazwy plików są legalne na Windows i nie
kolidują wielkością liter, `eval_coverage` ma dozwoloną wartość. Pierwszy bieg znalazł błąd: opisy komend z `$1` /
`${ARGUMENTS}` psuły cały diagram d2 (`substitutions must begin on {`) — `$` jest teraz escapowane.

API: `applyOverlay(graph, runtime, {coverageKinds?})`, `hasOverlay`, `nodeEvalStatus` (`covered | failing | stub | indirect |
uncovered | none`), `nodeHasOwnSpec`, `nodeIsStub`, `nodeIsIndirect`, `nodeIndirectSpecs`, `nodeInvocations` w `src/core/overlay.ts`;
`coverageReport(graph, {kinds?})` (wiersze `total / covered / stub / indirect / uncovered / percent / failing / neverInvoked`,
listy `uncovered`, `indirect`, `failing`, …) i `formatCoverage(report, "table"|"md"|"json", "group"|"kind")` w
`src/core/coverage.ts`. Fixture do testów: `tests/fixtures/runtime.small.json` (pasuje do `graph.small.json`, wyzwala
każdą regułę co najmniej raz — `command:summon` jest węzłem `indirect`).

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
  core/groups.ts         heurystyka rodzin (config → folder/prefiks → parent → cele delegacji), meta.groupSource; krok 5 = Louvain
  core/communities.ts    Louvain (graphology) → meta.suggestedGroup / suggestedGroupConfidence / louvainCommunity, nigdy group
  core/lint.ts           lint strukturalny (sieroty, duplikaty, nieużyte uprawnienia, sygnały grup), nadpisania severity
  core/diff.ts           diff dwóch snapshotów grafu (atlas diff, log watchera)
  watch/watcher.ts       chokidar + debounce + rescan → zdarzenia graph/error (atlas watch, przyszłe SSE)
  render/                renderery: types.ts (kontrakt), index.ts (rejestr), json/d2/mermaid/obsidian/graphify
  enrich/                LLM: prompt.ts (PROMPT_VERSION), llm.ts (Enricher, AnthropicEnricher), cache.ts, merge.ts, index.ts (enrichGraph)
  cli/index.ts           commander; komendy ładowane z cli/commands/*.ts (scan, lint, render, diff, watch, enrich)
fixtures/                próbki .opencode/ do testów (patrz fixtures/README.md)
docs/conventions.md      wynik fazy 0: konwencje, statystyki, wzorce, decyzje
```

## Testy

```bash
pnpm test          # vitest: parsery + snapshoty grafu obu fixtures + asercje z fixtures/README.md
pnpm typecheck     # tsc --noEmit (strict)
```
