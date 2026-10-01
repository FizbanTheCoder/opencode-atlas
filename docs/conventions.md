# Konwencje `.opencode/` — wynik fazy 0

Data analizy: **2026-09-29**. Dokument opisuje *rzeczywiste* konwencje znalezione w projektach użytkownika oraz to, co
mówi aktualna dokumentacja OpenCode. Wszystkie liczby pochodzą z policzonych plików (grep/awk), nie z pamięci.

## 0. Zakres analizy i wybór projektu

Prompt startowy zawierał placeholder `<ścieżka>`, więc przeszukałem `C:\Users\lzie2\src` (12 katalogów `.opencode/`)
i globalny config `~/.config/opencode/`. Plan wymienia przykładowe węzły `agent:composer`, `skill:gauge-spec-guard`
oraz grupy „TW2", „TWU" — pasują do dwóch projektów:

| Projekt | Ścieżka | Rodzina | Pliki w `.opencode/` (bez node_modules) | Uwagi |
|---|---|---|---|---|
| **weles-js** (główny kandydat) | `C:/Users/lzie2/src/1und1/weles-js` | **test-wizard** (7 agentów, Gauge + Playwright, TS) | 50 | jedyny projekt ze skillem `gauge-spec-guard` i agentem `*-composer`; ostatnio modyfikowany 2026-09-29; 2 worktree'y z identyczną kopią |
| mobile-nk-cart (**poza zakresem**, decyzja użytkownika) | `C:/Users/lzie2/src/mobile-nk-cart` | TWU / test-wizard-unit (7 agentów, JUnit/Maven) | 103 | użyty tylko jako materiał porównawczy do statystyk w tym dokumencie; fixtures z niego usunięte |
| pozostałe | `agent-eval`, `myPomodoro`, `stateMachineConcept`, `specTestProj`, `test` | małe (8–23 plików) | | użyte tylko do policzenia częstości pól |
| globalny | `~/.config/opencode/` | agents/commands/skills/plugins/profiles | | pola `agent:` w komendach, `name:` w agentach, profile z inline `agent` w JSON |

Nie znalazłem nigdzie ciągów „TW2", „Summoner" ani „QA Wizard" (grep po całym `src/` i configu globalnym) —
**pytanie 1** w sekcji 9. Przyjąłem roboczo: TW2 = rodzina `test-wizard` w weles-js, TWU = `test-wizard-unit`.

## 1. Dokumentacja OpenCode (stan na 2026-09-29)

Sprawdzone strony (WebFetch, 2026-09-29):

- https://opencode.ai/docs/agents/ — pola frontmatteru agenta: `description` (wymagane), `mode: primary|subagent|all`,
  `model`, `temperature`, `top_p`, `prompt` (`{file:./path}`), `permission`, `hidden`, `disable`, `steps`, `color`;
  pola nieznane przechodzą do providera. `permission.task` = mapa glob → `allow|ask|deny`, „last matching rule wins".
  Nazwa agenta = nazwa pliku. Wywołanie: Tab (primary), `@mention` (subagent), Task tool (programowo).
  Agenci mogą też być zdefiniowani inline w `opencode.json` pod kluczem `agent`.
- https://opencode.ai/docs/skills/ — lokalizacje: `.opencode/skills/<name>/SKILL.md`, `.claude/skills/`, `.agents/skills/`
  (i globalne odpowiedniki); walker idzie w górę do korzenia git. Frontmatter: `name` (1–64, `^[a-z0-9]+(-[a-z0-9]+)*$`),
  `description` (1–1024), opcjonalnie `license`, `compatibility`, `metadata` (string→string). Ładowanie przez natywny
  tool `skill`; uprawnienia w `permission.skill`.
- https://opencode.ai/docs/commands/ — `.opencode/commands/<name>.md`; frontmatter `description`, `agent`, `model`,
  `subtask`, (`template` gdy w JSON). Placeholdery: `$ARGUMENTS`, `$1..$n`, `@plik` (include), `` !`cmd` `` (shell).
  Komendy też inline w JSON pod `command`.
- https://opencode.ai/docs/config/ — `opencode.json` / `opencode.jsonc` w korzeniu projektu i `~/.config/opencode/`;
  podkatalogi **w liczbie mnogiej** (`agents/`, `commands/`, `plugins/`, `skills/`, `tools/`, `modes/`, `themes/`),
  liczba pojedyncza wspierana dla kompatybilności. Klucze: `agent`, `command`, `plugin`, `instructions`, `mcp`,
  `permission`, `tools`, `lsp`, `compaction`, `default_agent`, `subagent_depth` (domyślnie 1), `model`, `small_model`…
- https://opencode.ai/docs/plugins/ — `.opencode/plugins/*.{js,ts}` ładowane automatycznie; dodatkowo tablica `plugin`
  (pakiety npm lub ścieżki). Eksport: `async ({ project, client, $, directory, worktree }) => ({ hooki })`; hooki m.in.
  `tool.execute.before/after`, `session.*`, `file.edited`, `permission.asked`…

Rozbieżność względem planu: plan zakładał katalogi `agent/`, `skill/`, `command/`, `plugin/` — **dokumentacja i 11 z 12
projektów używają liczby mnogiej**; tylko `test2`/`test4` mają `agent/`. Skaner musi akceptować obie formy.

## 2. Zaobserwowany układ katalogów

```
<projekt>/
  opencode.json                     # 7/12 projektów; klucze widziane: instructions, lsp, subagent_depth, plugin, compaction
  AGENTS.md                         # weles-js, mobile-nk-cart — instrukcje projektu (nie-OpenCode, ale czytane przez agentów)
  .opencode/
    opencode.json                   # mobile-nk-cart: DRUGI config wewnątrz .opencode/ (plugin[], hooks{}) — niestandardowe
    README.md                       # opis pakietu; w mobile-nk-cart zawiera tabelę agentów NIEZGODNĄ z plikami
    .gitignore, package.json, package-lock.json, node_modules/   # zależność @opencode-ai/plugin dla pluginów
    agents/*.md                     # 11 projektów; agent/ w test2/test4
    commands/*.md
    skills/<name>/SKILL.md          # + reference/*.md, scripts/*.js, agents/openai.yaml, README.md, tests/, *.json
    plugins/*.js                    # mobile-nk-cart (graphify.js, twu-guard.js); w globalnym profilu także *.ts
    scripts/*.js                    # mobile-nk-cart (twu-coverage.js) — skrypty poza skillami
    <instrukcje>.md                 # weles-js: checkpoint-protocol.md, spec-formatting-rules.md (wskazane w opencode.json.instructions)
    api-testing-patterns/SKILL.md   # weles-js (stan z 29.09 rano): skill POZA skills/ — użytkownik uznał to za błąd i przeniósł do skills/; skaner ma to zgłaszać jako issue
    java-write.state                # mobile-nk-cart: plik stanu (treść: "on"), pisany przez skill java-write
    .twu-version                    # test2/test4: znacznik wersji pakietu
```

Katalogi obok `.opencode/` w weles-js, które NIE są OpenCode, ale wyglądają podobnie i mogą mylić globy:
`.agents/` (pusty), `.superpowers/`, `.comet/`, `.aida/`, `.ai-guardrails/` (skrypt `self-check.js` wołany z promptów),
`.github/skills/` (lustro skilla dla Copilota).

## 3. Frontmatter — pola i częstość

### Agenci (`agents/*.md`, 7 weles-js + 7 mobile-nk-cart + 9 globalnych/innych)

| Pole | weles-js (7) | mobile-nk-cart (7) | globalne+inne (9) | Uwagi |
|---|---|---|---|---|
| `description` | 7 | 7 | 6 | 3 pliki `opencode-skill-creator/agents/*.md` bez frontmatteru w ogóle |
| `mode` | 7 | 7 | 6 | wartości: `subagent` ×22, `all` ×3 (orkiestratory), `primary` ×1 (+4 w stateMachineConcept) |
| `hidden` | 7 | 7 | 0 | `true` dla wszystkich subagentów, `false` dla orkiestratora |
| `temperature` | 7 | 7 | 2 | 0.0–0.2 |
| `permission` | 7 | 7 | 0 | zagnieżdżone: `edit`, `read`, `glob`, `grep`, `list`, `bash`, `task`, (`webfetch`, `websearch` w innym proj.) |
| `model` | 5 | 0 | 0 | `github-copilot/gpt-5-mini` ×4, `github-copilot/gpt-5.4` ×1 |
| `name` | 0 | 0 | 2 | globalne `eval-*` — nadmiarowe względem nazwy pliku |
| `tools` | 0 | 0 | 0 | styl starszy; w `profiles/ws/opencode.jsonc` zamiast tego `permission` per tool |

`permission.task` występuje **tylko u orkiestratorów** i jest jawną allow-listą subagentów:

```yaml
permission:
  task:
    "*": deny
    "test-wizard-composer": allow
```

To najtwardsza deterministyczna krawędź `delegates-to`.

`permission.bash` bywa mapą wzorców (`"curl *": allow`, `"*": deny`) — parser musi przyjąć string **lub** mapę.

### Skille (`SKILL.md`, 14 weles-js + 39 mobile-nk-cart + 8 globalnych)

| Pole | weles-js | mobile-nk-cart | globalne | Uwagi |
|---|---|---|---|---|
| `name` | 13 | 39 | 8 | `ai-safety/SKILL.md` **bez frontmatteru** |
| `description` | 13 | 39 | 8 | często blok `>` wieloliniowy |
| `license`, `compatibility`, `metadata{author,version,generatedBy}` | 5 | 0 | 0 | wygenerowane przez openspec 1.4.1 |
| `allowed-tools` | 3 | 0 | 0 | `Bash, Read` — pole z formatu Claude Code, nie z dokumentacji OpenCode |
| `trigger` / `triggers[]` | 0 | 5 / 6 | 0 / 1 | pola własne autora (TWU) |
| `tools`, `model` | 0 | 1 / 1 | 0 | `caveman-explore` (`tools: Read, Glob, Grep`, `model: haiku`) — format Claude Code |

Nazwa katalogu == `name` we wszystkich 61 przypadkach z frontmatterem. Pliki towarzyszące w katalogu skilla:
`reference/*.md`, `scripts/*.js`, `README.md`, `agents/openai.yaml` (metadane dla Codex), `tests/*.mjs`, `package.json`,
`*.schema.json`, `KNOWN_LIMITATIONS.md`, `PILOT_SESSION.md`.

### Komendy (`commands/*.md`, 5 + 6 + 14)

| Pole | liczba | Uwagi |
|---|---|---|
| `description` | 25/25 | jedyne pole w projektach |
| `agent` | 3 (globalne `eval-*`, `agent-eval`) | wskazuje agenta wykonującego → krawędź `command → agent` |
| `model`, `subtask`, `template` | 0 | z dokumentacji, nie spotkane |

Treść komend: `$ARGUMENTS` (caveman.md, fishing.md, write-eval.md), `` !`npx tsx …` `` (fishing.md), brak `@plik`.

## 4. Jak agenci odwołują się do innych bytów (policzone na 14 agentach obu rodzin)

### 4.1 Agent → agent

| Wzorzec | Wystąpień | Przykład | Wykrywalność |
|---|---|---|---|
| `permission.task."<nazwa>": allow` | 12 wpisów (2 orkiestratory) | j.w. | **deterministyczna**, confidence 1.0 |
| `` `@nazwa` `` w treści (w backtickach lub bez) | 66 tokenów, 13 unikalnych nazw agentów | „Execution belongs exclusively to `@twu-runner`", „Delegate to `@test-wizard-composer` with `mode: "preview"`" | **deterministyczna**, ale tylko po odfiltrowaniu adnotacji Javy/TS: `@Test`, `@Mock`, `@InjectMocks`, `@SpringBootTest`, `@ExtendWith`, `@Step`, `@AfterScenario`, `@Bean`… (31 tokenów fałszywych!). Reguła: token musi odpowiadać istniejącemu agentowi **lub** być w kebab-case z myślnikiem; CamelCase → odrzuć |
| `description: "Internal … subagent for @test-wizard. Do not invoke directly."` | 12/12 subagentów | | deterministyczna krawędź **odwrotna** (subagent → parent) — proponuję kind `mentions` lub nowy `child-of` |
| wzmianka w README (tabela agentów) | 9 nazw w mobile-nk-cart, 5 nie istnieje | `twu-scoper`, `twu-mock-auditor` | deterministyczna po nazwie, ale README nie jest promptem → tylko `mentions` + lint „stale README" |
| proza bez `@`: „handled by the composer, never the builder", „belongs to the composer", „the orchestrator renders…", „pass it to the reviewer" | dziesiątki | test-wizard.md l.51, 226 | **LLM** (rola → agent po opisie) |
| w skillach: „delegate to `cavecrew-investigator`", „defer to `unit-tests-standard`", „redirect to a human reviewer or `brainstorming`" | cavecrew, twu-caveman, test-scope-guard | | nazwa w backtickach = deterministyczna (jeśli istnieje byt o tej nazwie); typ relacji (delegacja vs. „nie ładuj sam") = LLM |

### 4.2 Agent → skill

| Wzorzec | Wystąpień | Przykład | Wykrywalność |
|---|---|---|---|
| ścieżka `` `.opencode/skills/<name>/SKILL.md` `` | 13 (weles-js 7, TWU 6) | „Read the full skill file ONLY when … `.opencode/skills/gauge-spec-guard/SKILL.md`" | **deterministyczna** |
| nagłówek „### `<name>` rule card" / „#### gauge-spec-guard rule card" | 8 | inline'owana kopia skilla | deterministyczna (nazwa skilla w nagłówku) → `uses-skill`, evidence = nagłówek |
| nazwa skilla w backtickach | ~40 | „load `unit-tests-standard`", „Do not load implementation skills (java-write, unit-tests-standard) yourself" | nazwa: deterministyczna; **kierunek/negacja** („do NOT load") — LLM |
| link markdown `[…](reference/rationale.md)` | 7 | | deterministyczna (ścieżka względna do katalogu skilla) → `reads` pliku referencyjnego |
| `skill({ name })` / `permission.skill` | 0 w projektach | | z dokumentacji, dodać do wzorców |

Uwaga: **żaden** agent nie deklaruje skilli we frontmatterze — OpenCode nie ma takiego pola; wszystko jest w prozie
lub przez ścieżkę. Fałszywe trafienia nazw skilli: `migration` (10× w test-wizard jako słowo pospolite „migration state",
a jest też skill `migration` w TWU!) — nazwy będące zwykłymi słowami wymagają backticków lub kontekstu (LLM).

### 4.3 Agent/skill → skrypt

| Wzorzec | Wystąpień | Wykrywalność |
|---|---|---|
| `node .opencode/skills/<s>/scripts/<x>.js …` / `node .opencode/scripts/<x>.js …` | 23 (+3 do `.ai-guardrails/self-check.js` poza `.opencode/`) | **deterministyczna**: regex `\bnode\s+(\S+\.(c|m)?js)` + rozwiązanie ścieżki względem korzenia projektu |
| `npm run <script>` | 24 (`build:gauge` 8, `rebuild:coverage-map` 6, `coverage-map:*` 6…) | deterministyczna **dwustopniowo**: `package.json.scripts[<name>]` → jeśli zawiera `node <ścieżka>` → krawędź do skryptu; w przeciwnym razie węzeł `external` (np. `tsc`, `gauge run`) |
| `mvn …`, `npx gauge run`, `git diff`, `rg` | wiele | narzędzia systemowe → `external`, tylko jeśli chcemy je w grafie (pytanie 6) |
| `require('./map-builder')` wewnątrz skryptu | 3 w map-lookup.js | deterministyczna (import graph) → `script → script`; bez tego 4 skrypty są sierotami |
| `hooks.preWrite.script` w `.opencode/opencode.json` | 1 | deterministyczna; wskazuje na nieistniejący plik |

### 4.4 Pliki stanu / artefakty

| Ścieżka | Kto | Skąd wiadomo | Istnieje na dysku |
|---|---|---|---|
| `.opencode/test-wizard-state.json` | test-wizard (przez checkpoint-protocol.md: „stored in…", „append the correction type to…") | proza w pliku `instructions` | nie |
| `.opencode/java-write.state` | skill java-write („write `off` or `on` … to…") | proza | tak (`on`) |
| `.opencode/twu/state/<run-id>/**` (checkpoint.json, scope.json…) | README + skill test-wizard-unit | proza, tabela | nie (README nieaktualny) |
| `.opencode/twu/permissions.json` | plugin twu-guard.js (`path.join(directory, ".opencode", "twu", "permissions.json")`) | kod JS | nie |
| `artifacts/map/test-coverage-map.json` | skill building-test-coverage-map, skrypt map-lookup.js | proza + kod (`DEFAULT_MAP_PATH`) | poza `.opencode/` |
| `.opencode/skills/building-test-coverage-map/reference/api-payload-map.md` | test-wizard (czyta analyzer, człowiek dopisuje po runie) | proza | tak |
| `reports/**`, `target/surefire-reports/`, `gauge/specs/**/*.spec`, `src/test/java/**` | runner, composer, builder | proza („Where you may write") | poza `.opencode/` |

Wniosek: **ścieżkę** pliku stanu da się wyciąć deterministycznie (regex na `.opencode/…`, `artifacts/…`, `*.json`,
`*.state`, `*.log` w backtickach), ale **kierunek** (`reads` vs `writes`) jest w czasowniku prozy → LLM, albo
heurystyka słów kluczowych (write/append/persist/store → writes; read/check/consult → reads) z confidence < 1.
Sekcje „Where you may write" / „Where you must NEVER write" to gotowe, powtarzalne nagłówki (6 agentów) — warto
je parsować deterministycznie jako `writes` z evidence.

### 4.5 Komenda → skill / agent / skrypt

- `commands/*.md` w projektach nie mają `agent:`; ciała wołają narzędzia CLI (`openspec …`), nie skille po nazwie.
  Jedyny link: `opsx-archive.md` wspomina `openspec-sync-specs` (2×). Para komenda↔skill `opsx-apply` ↔ `openspec-apply-change`
  jest oczywista dla człowieka, ale wynika tylko z konwencji nazw → **LLM lub reguła konfigurowalna** (mapowanie prefiksów).
- Globalne `write-eval.md`: `agent: eval-writer` (frontmatter) + `@eval-critic` w treści → obie krawędzie deterministyczne.
- Skill może wspominać komendę: `/caveman-compress`, `/java-write on` (12 wystąpień `/java-write`) → deterministyczne
  `invokes-command`, o ile `/nazwa` odpowiada istniejącej komendzie (odfiltrować ścieżki `/src`, `/v1`, `/users`).

### 4.6 Pluginy i MCP

- Pluginy: pliki w `plugins/` **oraz** wpisy w `plugin[]` (lokalne ścieżki `plugins/x.js` lub pakiety npm
  `@slkiser/opencode-quota@latest`, `superpowers@git+https://…`). Pakiety → `external`. Plugin czyta pliki stanu
  (twu-guard.js → permissions.json) — wykrywalne prostym regexem na `path.join(…)`/literały `.opencode/…` w kodzie.
- MCP: klucz `mcp` w `opencode.json` (w projektach użytkownika pusty; w profilu `ws` 3 serwery remote). Węzeł `mcp-server`
  deterministyczny z JSON; użycie przez agenta widoczne w `permission` (`context7_*: allow`) → krawędź `uses-mcp` (nowy kind?).

## 5. Grupy (rodziny) — heurystyka

| Rodzina | Sygnał deterministyczny | Pliki |
|---|---|---|
| test-wizard (weles-js) | prefiks `test-wizard` w nazwie agenta; opis „Internal … subagent for @test-wizard" | 7 agentów + 4 skille `gauge-*`, `building-test-coverage-map` |
| TWU | prefiks `twu-` + orkiestrator `test-wizard-unit`; skille `twu-caveman`, `test-wizard-unit`, `unit-tests-standard`, `mock-standards`, `test-scope-guard` | 7 + ~6 |
| caveman | prefiks `caveman-`/`cavecrew` (skille + komendy) | 14 skilli, 6 komend |
| openspec / opsx | skille `openspec-*` ↔ komendy `opsx-*` | 5 + 5 |
| superpowers | skille bez prefiksu (`brainstorming`, `writing-plans`, `systematic-debugging`…) — wykryte tylko przez `plugin: superpowers@git+…` w globalnym configu | ~12 |
| pojedyncze | `graphify`, `java-write`, `typescript-lsp`, `openapi-to-code`, `api-testing-patterns`, `ai-safety` | |

Reguła: (1) prefiks nazwy przed pierwszym `-` jeśli ≥2 byty go dzielą; (2) parent z `description: "… for @X"`;
(3) mapowanie w `atlas.config.ts`; (4) LLM dla reszty. Orkiestrator (`test-wizard-unit`) nie ma prefiksu `twu-` —
grupę dostaje z `permission.task` (większość dzieci w jednej grupie).

## 6. Wzorce referencji — propozycja podziału

### Deterministyczne (kod, confidence 1.0, evidence = linia)

| # | Wzorzec | Krawędź | Źródło |
|---|---|---|---|
| D1 | `permission.task.<name>: allow\|ask` (glob rozwijany po liście agentów) | agent → agent `delegates-to` | frontmatter |
| D2 | `@<kebab-name>` gdzie name ∈ agenci; odrzuć CamelCase i nazwy nieznane (→ `external` tylko gdy kebab-case z myślnikiem) | agent/command → agent `delegates-to` **tylko gdy agent źródłowy ma `permission.task`** (D-2); bez `permission.task` → `mentions` z `meta.direction: "unknown"`; w skillu, README, instrukcjach, `description` → `mentions` | treść |
| D3 | `description` subagenta zawiera `for @<parent>` | subagent → parent `mentions` (`child-of`) | frontmatter |
| D4 | ścieżka `.opencode/skills/<name>/SKILL.md` lub `.opencode/<dir>/SKILL.md` | → skill `uses-skill` | treść |
| D5 | nagłówek `#{2,4} .*<skill-name> rule card` | → skill `uses-skill` (inlined) | treść |
| D6 | `` `<skill-name>` `` w backtickach, name ∈ skille, **nie** będące zwykłym słowem (lista wyjątków: `migration`, `caveman`, `brainstorming` → wymagany kontekst „skill") | → skill `uses-skill` (agent) / `mentions` (skill→skill) | treść |
| D7 | `node <path>.{js,cjs,mjs,ts}`, `bash|sh <path>.sh`, `npx tsx <path>` — path rozwiązana względem korzenia; istnieje → `script`, nie → `external` + issue | → script `runs-script` | treść |
| D8 | `npm run <name>` → `package.json.scripts[name]` → jeśli zawiera D7 → ta sama krawędź; inaczej `external` | → script/external `runs-script` | treść + package.json |
| D9 | `/<command-name>` gdzie name ∈ komendy | → command `invokes-command` | treść |
| D10 | `commands/*.md` frontmatter `agent:` | command → agent `delegates-to` | frontmatter |
| D11 | `opencode.json`: `agent{}`, `command{}`, `plugin[]`, `mcp{}`, `instructions[]`, `hooks.*.script`, `default_agent` | węzły inline + krawędzie `config → x` | JSON |
| D12 | `prompt: "{file:…}"` | ciało agenta dociągane z pliku (nie krawędź, ale wejście dla D2–D9) | frontmatter |
| D13 | link markdown `[..](reference/x.md)` / ścieżki `reference/*.md`, `scripts/*.js` wewnątrz katalogu skilla; ścieżka względna w linii, która wymienia skill (ścieżka `SKILL.md`, nazwa albo plik z jego katalogu), jest rozwiązywana najpierw względem katalogu **tego skilla** (D-3) | skill/agent → plik pomocniczy (`mentions`); nierozwiązana → `meta.unresolvedPathRefs` + `referenced-path-missing` | treść |
| D14 | `require('./x')` / `import … from './x'` w skryptach i pluginach | script → script `runs-script`/`imports` | kod |
| D15 | literały `.opencode/…`, `artifacts/…`, `*.state`, `*-state.json`, `checkpoint.json` w backtickach lub w kodzie (`path.join`) | → `state-file` `mentions` (kierunek nieznany) | treść + kod |
| D16 | nagłówki `Where you may write` / `must NEVER write` → ścieżki pod nimi | → `state-file`/ścieżka `writes` (allow) / meta `deniedWrites` | treść |
| D17 | placeholdery komend: `@<ścieżka-z-kropką-lub-slashem>` = include pliku (NIE agent), `` !`…` `` = shell | command → file `reads`; command → external | treść |
| D18 | `skill://<nazwa>` (URI, konwencja agent-eval) — nazwa lub katalog skilla | agent/command → skill `uses-skill` (poza promptem agenta/komendy: `mentions`); nieznana nazwa → `external` | treść |

Lint deterministyczny: brak `description`; SKILL.md bez frontmatteru; `name` ≠ katalog; `name` łamie regex;
`permission.task` wskazuje nieistniejącego agenta; `@x` do nieistniejącego agenta; skrypt/plik z D7/D13/D15 nie istnieje
(`referenced-script-missing`, `declared-file-missing` pod `.opencode/`, `referenced-path-missing` poza nim — D-3);
skill używany (`uses-skill`) przez węzły z ≥ 2 grup (`skill-shared-across-groups`, info) i grupa z configu/heurystyki
sprzeczna z `meta.suggestedGroup`/`meta.llmGroup` (`group-mismatch`, warning) — D-6;
skill/agent/skrypt bez żadnej krawędzi wchodzącej (sierota); 2 pliki o tej samej nazwie (`agent/` vs `agents/`, md vs JSON);
README wymienia agentów, których nie ma; `hidden: true` przy `mode: primary`; `mode: all` bez `permission.task`.

### Wymagające LLM (confidence < 1, evidence = cytat ≤ 1 linia)

| # | Zjawisko | Przykład | Wyjście LLM |
|---|---|---|---|
| L1 | delegacja opisana rolą, nie nazwą | „handled by the composer, never the builder", „pass the diff to the reviewer" | `delegatesTo[{agent, evidence, confidence}]` — rola → agent po `description` |
| L2 | kierunek dostępu do pliku stanu | „append the correction type to `"autoApprove"` in that file", „check this list BEFORE emitting" | `readsFiles[]`, `writesFiles[]` |
| L3 | negacja / zakaz | „Do not load implementation skills (java-write, unit-tests-standard) yourself", „never instruct the builder to touch gauge/specs/" | `usesSkills` z flagą `negated` lub pominięcie; `risks[]` |
| L4 | skill→skill: delegacja vs „powiedz użytkownikowi, żeby załadował" | twu-caveman: „tell the user to load `unit-tests-standard` — do not load it yourself" | relacja `defers-to` vs `uses-skill` |
| L5 | para komenda ↔ skill po konwencji nazw | `opsx-apply` ↔ `openspec-apply-change` | `invokes`/`implements` z confidence ~0.7 |
| L6 | `summary` (1 zdanie) i `group` gdy brak prefiksu | superpowers-skille, `graphify`, `ai-safety` | `summary`, `group` |
| L7 | checkpointy i kontrakty | „HUMAN CHECKPOINT (C)", `CHECKPOINT_REQUEST:`, kontrakty JSON `mode: preview\|create\|update` | `checkpoints[]`, `modes[]` (meta, przydatne w karcie węzła) |
| L8 | niespójność między plikami | README mówi `orchestrator.md`, plik to `test-wizard-unit.md`; skill test-wizard-unit opisuje `twu-scoper`, którego nie ma | `risks[]` typu „stale documentation" (deterministycznie wykrywamy brak, LLM ocenia czy to ten sam byt pod inną nazwą) |
| L9 | użycie narzędzi zewnętrznych jako zależności | `npx gauge run`, `mvn`, `openspec status --json`, `git diff` | `externalTools[]` (opcjonalnie → węzły `external`) |

Zasada merge: jeśli LLM zwróci krawędź pokrywającą się z D1–D17 → statyczna wygrywa; LLM-owa `delegates-to` do agenta,
którego nie ma → issue, nie węzeł.

## 7. Proponowane domyślne globy skanera (do `atlas.config.ts`)

```ts
agents:    [".opencode/agents/*.md", ".opencode/agent/*.md"]
skills:    [".opencode/skills/*/SKILL.md", ".opencode/skill/*/SKILL.md"]   // + lint: każdy inny .opencode/**/SKILL.md → issue skill-outside-skills-dir
commands:  [".opencode/commands/*.md", ".opencode/command/*.md"]
plugins:   [".opencode/plugins/*.{js,ts,mjs,cjs}", ".opencode/plugin/*.{js,ts}"]  // + opencode.json.plugin[]
scripts:   [".opencode/**/*.{js,cjs,mjs,ts,sh,ps1,py}"]  // minus plugins/tools; skrypt = plik wskazany przez D7/D8/D14 lub leżący w scripts/
tools:     [".opencode/tools/*.{js,ts}"]
config:    ["opencode.json", "opencode.jsonc"]   // .opencode/opencode.json (TWU) celowo ignorowany — decyzja 2
instructions: opencode.json.instructions[] + ["AGENTS.md", ".opencode/*.md" (bez README.md)]
stateFiles: wynik D15/D16 + [".opencode/*.state", ".opencode/*-state.json", ".opencode/.*-version"]
ignore:    ["**/node_modules/**", "**/package-lock.json", "**/bun.lock"]
```

Skille z `~/.config/opencode/` (globalne) i z pluginów npm (`superpowers`) są widoczne dla agenta, ale nie w repo —
proponuję opcję `--include-global` (domyślnie off) i węzły `external` dla nazw nierozwiązanych lokalnie.

## 8. Rozszerzenia modelu grafu do rozważenia

- `NodeKind` dodatkowe: `instruction-file` (AGENTS.md, checkpoint-protocol.md), `config` (opencode.json), `tool`
  (`.opencode/tools/`), `reference` (pliki `reference/*.md` skilli) — albo wrzucić do `state-file`/`external` z `meta.role`.
- `EdgeKind` dodatkowe: `child-of` (z D3), `imports` (D14), `configures` (config → plugin/agent inline), `uses-mcp`.
- `AtlasNode.meta` dla agenta: `mode`, `hidden`, `model`, `temperature`, `permission` (surowe), `taskAllowList[]`,
  `deniedWrites[]`, `allowedWrites[]`, `modes[]` (preview/create/update…), `checkpoints[]`.
- `AtlasNode.meta` dla skilla: `hasFrontmatter`, `nameMatchesDir`, `companionFiles[]`, `nonStandardFields[]`
  (`allowed-tools`, `trigger`, `tools`, `model`).

## 8a. Uzupełnienie z fazy 1 (2026-09-30)

**Agenci w podkatalogach.** Rano 2026-09-30 weles-js został przebudowany: `agents/test-wizard.md` + `agents/test-wizard/*.md`
(7 subagentów) oraz nowa rodzina `agents/test-summoner.md` + `agents/test-summoner/*.md` (4 subagentów). Klucze
`permission.task` mają formę `test-wizard/test-wizard-builder`, a wzmianki w prozie wciąż `@test-wizard-builder`.
Źródło OpenCode (`packages/opencode/src/config/agent.ts`, glob `{agent,agents}/**/*.md`, nazwa przez
`configEntryNameFromPath` z zachowaniem podkatalogów) potwierdza, że **nazwa agenta = ścieżka wewnątrz `agents/` bez
`.md`**, czyli `test-wizard/test-wizard-builder`. Skaner:

- nazywa węzły tak jak OpenCode (`agent:test-wizard/test-wizard-builder`), krótką nazwę trzyma w `meta.shortName`;
- rozwiązuje `@krótka-nazwa` przez alias, o ile jest jednoznaczny, i zgłasza `agent-mentioned-by-short-name`
  (ostrzeżenie, raz na parę agent→cel z liczbą wystąpień) — wywołanie `task` z krótką nazwą nie zadziała;
- grupę bierze z folderu (`test-wizard/…` → `test-wizard`), a orkiestrator o nazwie równej folderowi dołącza do tej grupy.

**Krawędź z dwóch źródeł.** Ta sama krawędź `delegates-to` z `permission.task` (D1) i z `@wzmianki` (D2) jest jedna, ale
`rules: ["D1","D2"]` zachowuje oba dowody; `unused-task-permission` odpala się tylko, gdy brakuje D2.

**Wzmianka bez `permission.task` (D-2, 2026-09-30).** W weles-js `test-wizard-tagger` pisze „on behalf of an orchestrator
(`@test-wizard` or `@test-summoner`)", a `test-wizard-qualify` „metadata extracted by `@test-wizard-gauge-validator`" —
to opisy *wołających*, nie delegacje. Agent bez `permission.task` nie deklaruje żadnej intencji delegowania, więc jego
`@wzmianki` w ciele dają `mentions` z `meta.direction: "unknown"` (`rules: ["D2"]`); lint `delegation-without-task-permission`
(info) wypisuje te cele. Agent **z** `permission.task` nadal dostaje `delegates-to` (allow/ask) albo `delegates-to` +
`delegation-not-permitted` (deny) — decyzja #4 z §9 bez zmian. `orphan-agent` liczy taką wzmiankę jako osiągalność
(OpenCode domyślnie pozwala na `task`, więc wzmianka *może* być wywołaniem).

**Ścieżka względna obok skilla (D-3).** `` `.opencode/skills/x/SKILL.md` → [`reference/rationale.md`](reference/rationale.md) ``
w agencie: `reference/rationale.md` nie istnieje względem agenta, ale istnieje w katalogu skilla wymienionego w tej samej
linii — graf robi `mentions` do `file:.opencode/skills/x/reference/rationale.md` (i D15 `uses-skill` do skilla). To samo,
gdy linia zawiera plik z katalogu skilla (`scripts/tag-propose.js` + `reference/tag-catalog.json`). Reszta nierozwiązanych
ścieżek to `referenced-path-missing` z linią — na weles-js wykryło literówkę `reference/inline-tables.md` (plik nazywa się
`inline-table.md`) i dwie ścieżki `cart-service.*.ts` w `weles-js-code-convention`, które nie istnieją w repo.

**Grupy (D-6).** Każdy węzeł z `group` ma `meta.groupSource: config | folder | prefix | parent | delegation`. S3 (LLM) i S9
(Louvain) nie nadpisują `group`; zapisują `meta.llmGroup` / `meta.suggestedGroup` (+ `…Confidence`), a lint `group-mismatch`
pokazuje rozbieżność ze źródłem i confidence. `skill-shared-across-groups` (info) wskazuje skill, do którego prowadzą
`uses-skill` z ≥ 2 grup — na weles-js: `building-test-coverage-map` i `gauge-spec-guard` (test-wizard + test-summoner).

**Severity z configu (D-4).** `atlas.config.ts → lint: { severity: { "orphan-skill": "info", "skill-shared-across-groups": "off" } }`
nadpisuje domyślną severity dowolnej reguły (także tych z parserów); `off` usuwa issue. Domyślnie `orphan-skill` zostaje
`warning` z komunikatem, że OpenCode może załadować skill na żądanie, ale żaden prompt go nie wymienia.

**Ścieżka wewnątrz katalogu skilla = użycie skilla.** `node .opencode/skills/building-test-coverage-map/scripts/map-lookup.js`
albo `reference/api-payload-map.md` tworzy dodatkowo krawędź do skilla `building-test-coverage-map` (reguła D15, kind
`uses-skill` z agenta/komendy, `mentions` z innych źródeł). Bez tego skill z samymi skryptami wyglądał na sierotę.

**D14 importy między skryptami** działa tylko dla instrukcji `import`/`require` na początku linii — w `openapi-to-code.js`
importy wewnątrz szablonów generowanego kodu dawały 13 fałszywych `script-import-missing`.

**Stan projektu 2026-09-30:** `api-testing-patterns` znów leży w `.opencode/api-testing-patterns/` (poza `skills/`) i
brakuje mu `evals/` względem wersji z 29.09 — lint zgłasza `skill-outside-skills-dir`.

## 9. Decyzje użytkownika (2026-09-29)

| # | Temat | Decyzja | Skutek dla fazy 1 |
|---|---|---|---|
| 1 | Projekt wskazany | `1und1/weles-js`; rozwiązanie ma być **uniwersalne** — nazwy grup z planu (TW2, Summoner, QA Wizard) pominąć | brak hardcodowanych grup; grupy tylko z heurystyki prefiksów, `permission.task` i `atlas.config.ts` |
| 2 | Korpus TWU (`mobile-nk-cart`, `test2`) | **poza zakresem** — narzędzie ma działać dla wskazanego projektu/folderu; TWU wróci, gdy użytkownik go wskaże | fixtures `twu-unit/` i `legacy-singular/` usunięte; skaner czyta wyłącznie `opencode.json(c)` w korzeniu projektu (TWU-owy `.opencode/opencode.json` i `hooks` nieobsługiwane); obsługa `agent/` w l.poj. zostaje, bo wynika z dokumentacji |
| 3 | Skill poza `skills/` | to **błąd** — użytkownik przeniósł `api-testing-patterns` do `skills/` | skaner szuka `SKILL.md` tylko w `skills/*/`; `SKILL.md` gdzie indziej pod `.opencode/` → węzeł skill + issue `skill-outside-skills-dir` (fixture `synthetic/.opencode/misplaced-skill/`) |
| 4 | `@wzmianka` bez `permission.task` | krawędź `delegates-to` **plus błąd** na mapie | lint `delegation-not-permitted`: agent wspomina `@x` w trybie delegacji, a jego `permission.task` nie dopuszcza `x` (brak wpisu lub `deny`); odwrotnie: `permission.task` dopuszcza `x`, ale prompt nigdzie go nie wspomina → ostrzeżenie `unused-task-permission` |
| 5 | Kierunek `reads`/`writes` dla plików stanu | do doprecyzowania — pytanie przeformułowane niżej | — |
| 6 | Narzędzia zewnętrzne (`mvn`, `gauge`, `openspec`, `git`, pakiety npm) | tylko `meta.externalTools[]` na węźle | brak węzłów `external` dla narzędzi; `external` zostaje wyłącznie dla nierozwiązanych **nazw bytów OpenCode** (agent/skill/komenda, której nie ma) |
| 7 | Globalny `~/.config/opencode/` | opcja wyłączona domyślnie | `--include-global` w fazie ≥ 2, nie w MVP |
| 8 | Nazwy skilli będące zwykłymi słowami | lista wyjątków | `atlas.config.ts → skillNameStopwords: ["migration", "caveman", …]` — dla nich D6 wymaga backticków |
| 9 | Grupowanie skilli bez prefiksu | globalne mają być niewidoczne (odpowiedź dotyczy pkt 7; grupowanie — patrz pytanie niżej) | — |
| 10 | Fixtures | jawnie, pełna długość | bez dalszej anonimizacji; `gauge-wizard/` zostaje z już wykonanymi zamianami nazw klienta |

### Decyzje 2026-09-30 (pełna tabela: `docs/PLAN-parallel.md` §0)

| # | Temat | Decyzja |
|---|---|---|
| D-1 | graf weles-js | potwierdzony, faza 1 zamknięta |
| D-2 | `@wzmianka` w treści, gdy agent **nie ma** `permission.task` | `mentions` z `meta.direction: "unknown"` (nie `delegates-to`); uzupełnia decyzję #4, która dotyczy agentów z `permission.task`. Wdrożone w S4 (2026-09-30): `delegation-without-task-permission` (info) wypisuje takie wzmianki; `orphan-agent` liczy je jako osiągalność |
| D-3 | `meta.unresolvedPaths` | ostrzeżenie `referenced-path-missing` z linią (`meta.unresolvedPathRefs`); wyjątek: ścieżka względna rozwiązywana w katalogu skilla wymienionego w tej samej linii → `mentions` do `file:` |
| D-4 | `orphan-skill` | zostaje **warning**, komunikat wyjaśnia ładowanie na żądanie; `lint.severity: Record<rule, error\|warning\|info\|off>` w configu nadpisuje dowolną regułę |
| D-5 | kierunek reads/writes plików stanu (pyt. A) | opcja **(b)**: statycznie `mentions`, LLM doprecyzowuje |
| D-6 | grupa skilli bez prefiksu (pyt. B) | config → LLM → Louvain (spike); rozbieżności jako `group-mismatch` (warning; porównuje `group` z `meta.suggestedGroup`/`meta.llmGroup`, wypisuje `meta.groupSource` i confidence), skill w ≥2 rodzinach jako `skill-shared-across-groups` (info); `meta.groupSource` na każdym węźle z grupą |

Zasada przyjęta przez użytkownika: **rekomendować zawsze opcję dającą architektowi najwięcej wglądu w potencjalne problemy** (widoczne > ciche).

### Pozostałe do doprecyzowania (historyczne — rozstrzygnięte wyżej jako D-5 i D-6)

**A. Kierunek dostępu do plików stanu (dawne pyt. 5).** Przykład: `checkpoint-protocol.md` mówi „auto-approved types are
*stored in* `.opencode/test-wizard-state.json`" i „*append* the correction type to `autoApprove` in that file". Kod bez
problemu wyłapie ścieżkę pliku, ale nie wie na pewno, czy agent ten plik **czyta**, **pisze**, czy oba. Dwie opcje:

- **(a)** kod zgaduje po czasowniku w tej samej linii (append/write/store/persist → `writes`; read/check/consult → `reads`),
  krawędź dostaje `confidence: 0.8` i oznaczenie, że pochodzi z heurystyki, nie z pewnej reguły;
- **(b)** kod tworzy tylko krawędź `mentions` (agent „wspomina" plik), a dopiero warstwa LLM (faza 3) zamienia ją na
  `reads`/`writes` z cytatem jako dowodem. Do fazy 3 na mapie widać, *że* agent dotyka pliku, ale nie *jak*.

Rekomendacja: **(b)** — trzyma się zasady z planu „statyczne = pewne (1.0), niepewne = LLM z confidence < 1".

**B. Grupa dla skilli bez prefiksu (dawne pyt. 9).** Chodzi o skille, które **fizycznie leżą w repo** pod
`.opencode/skills/` (np. `brainstorming`, `writing-plans`, `systematic-debugging` w mobile-nk-cart — skopiowane z pakietu
superpowers), więc będą widoczne na mapie. Nie mają wspólnego prefiksu, więc heurystyka nazw nie przypisze im rodziny.
Opcje: lista w `atlas.config.ts` (`groups: { superpowers: ["brainstorming", …] }`), LLM (faza 3), albo brak grupy
(węzeł luzem). Rekomendacja: brak grupy w fazie 1, lista w configu jako opcja, LLM jako uzupełnienie.
