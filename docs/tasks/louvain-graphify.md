# S9 — Louvain jako trzecie źródło grup + renderer `graphify`

Monorepo, pakiet `packages/atlas`, branch `feat/louvain-graphify`. Decyzje D-6 i D-12 (2026-09-30). Start po merge S5b
(żeby nie kolidować w `src/render/*`). Rozpoznanie: `docs/research/graphify.md`.

## Własność plików
- `src/core/communities.ts` (Louvain), `src/core/groups.ts` (tylko wpięcie kroku „suggestedGroup"), `src/render/graphify.ts`,
  `src/render/index.ts` (jeden wpis), `package.json` (zależność `graphology` + `graphology-communities-louvain` — jedyna
  nowa zależność; deterministyczny `rng` z seedem), testy `tests/communities.test.ts`, `tests/render-graphify.test.ts`,
  README (sekcje „Grupy" i „Render → graphify")

## Zakres
1. **Louvain** na grafie nieskierowanym z wagami (`delegates-to` 3, `uses-skill` 2, `runs-script` 2, `invokes-command` 2,
   `mentions` 1; krawędzie `llm` × confidence), tylko węzły agent/skill/command/script. Wynik: `meta.suggestedGroup`
   (nazwa = grupa dominująca w społeczności wg `group` z config/folder/prefix, inaczej `community-<n>`),
   `meta.suggestedGroupConfidence` (udział węzłów społeczności z tą samą grupą), `meta.suggestedGroupSource: "louvain"`.
   **Nigdy nie nadpisuje `group`.** Lint `group-mismatch` (już w S4) zaczyna odpalać — sprawdź komunikat na weles-js.
   Determinizm: seedowany rng + sortowanie węzłów po id przed algorytmem; snapshot na `fixtures/gauge-wizard`.
2. **Renderer `graphify`** (`outputKind: "dir"`): zapisuje `graph.json` w schemacie graphify (`nodes[] {id, label,
   file_type: "concept", atlas_kind, source_file, community?, community_name?}`, `links[] {source, target, relation,
   confidence: EXTRACTED|INFERRED, confidence_score, source_location}`, `hyperedges: []`, `directed: true`,
   `built_at_commit` = `git rev-parse HEAD` skanowanego repo, jeśli dostępne, inaczej null) + `GRAPH_REPORT.md`
   (god nodes = top stopień, grupy, issues). `community` = Louvain z pkt 1. **Bez wywoływania Pythona.** README: jak
   otworzyć wynik w graphify (`graphify export html`, `graphify serve` MCP) i uwaga o `force=True`.
3. Testy jak wyżej + test, że wynik `graphify` przechodzi walidację kształtu (`nodes`/`links` obecne, id unikalne).

## Ręczny test
`node bin/atlas.js render C:/Users/lzie2/src/1und1/weles-js --format graphify --out out/graphify-out` (weles-js tylko do
odczytu), potem — jeśli Python/graphify są dostępne — `graphify export html out/graphify-out/graph.json` i ocena
w przeglądarce; `atlas lint weles-js` → ile `group-mismatch` i czy mają sens (opisz w Statusie).

## Status

**Wykonane 2026-10-01 (worker S9, branch `feat/louvain-graphify`, bez merge/rebase main).** `pnpm install && pnpm test && pnpm typecheck
&& pnpm build` z korzenia zielone: atlas 22 plików / 206 testów (było 184), agent-eval 563 (bez zmian).

### Co zrobione
- **Louvain** — `packages/atlas/src/core/communities.ts` (`detectCommunities`, `suggestGroups`, `edgeWeight`, `seededRng`).
  `graphology` + `graphology-communities-louvain` (+ `graphology-types`, peer dep wymagany do typów) — jedyna nowa zależność,
  osobny commit `deps(atlas)`. Graf nieskierowany, tylko agent/skill/command/script, wagi wg briefu (`reads`/`writes` = 1,
  krawędzie nie-statyczne × confidence), równoległe krawędzie sumowane, pętle pomijane. Determinizm: węzły sortowane po id,
  krawędzie sortowane, rng mulberry32 z seedem 42 — sprawdzone na obu fixtures i weles-js (dwa buildy identyczne, odwrócona
  kolejność wejścia identyczna). Wynik: `meta.suggestedGroup`, `meta.suggestedGroupConfidence`, `meta.suggestedGroupSource: "louvain"`
  i dodatkowo **`meta.louvainCommunity`** (numer społeczności, stabilny — numerowane po najmniejszym id członka; potrzebny
  rendererowi graphify). `group` nigdy nie jest dotykane.
- Wpięcie: krok 5 w `assignGroups` (`src/core/groups.ts`), opcja `louvain: false | CommunityOptions`. `graph.ts`, `model.ts`,
  `index.ts` nietknięte (klucze `meta` są już opisane w `model.ts` przez S4; `louvainCommunity` opisany w README).
- Decyzje implementacyjne (do akceptacji integratora):
  - nazwę społeczności wybierają tylko `group` z `config`/`folder`/`prefix` (oraz bez `groupSource` — graf ręczny/zewnętrzny);
    grupy odziedziczone `parent`/`delegation` nie głosują (inaczej społeczność nazywałaby się po grupie, którą sama wywołała);
  - remis głosów → alfabetycznie (weles-js: `opsx` 3 vs `openspec` 3 → `openspec`, confidence 0.50);
  - społeczność jednoelementowa **nie** dostaje propozycji (`minCommunitySize: 2`) — izolowany węzeł to nie rodzina;
  - confidence dla `community-<n>` = udział członków bez grupy.
- **Renderer `graphify`** — `src/render/graphify.ts`, wpis w `src/render/index.ts`. `outputKind: "dir"`, pliki `graph.json`
  i `GRAPH_REPORT.md`. Schemat sprawdzony z lokalnym pakietem graphify 0.9.53 (`export.to_json` → `node_link_data(edges="links")`
  + `community`, `community_name`, `norm_label`, `confidence_score`, `hyperedges`, `built_at_commit`). `built_at_commit` z
  `execFile("git", ["rev-parse","HEAD"], {cwd: projectRoot, shell: false})`, `null` gdy brak; opcja `builtAtCommit` w testach.
  Kilka krawędzi atlasu między tą samą parą → jeden link (networkx trzyma jedną krawędź na parę; statyczna wygrywa, reszta w
  `atlas_relations`). Żadnego Pythona. Społeczności z `meta.louvainCommunity`, a dla grafu bez nich liczone na nowo.
- **Testy**: `tests/communities.test.ts` (10: wagi, rng, dwie rodziny + wspólny skill, determinizm, meta/never-group +
  `group-mismatch`, głosowanie, grafy puste/bez krawędzi, wyłączenie w `assignGroups`, **snapshot gauge-wizard**, mały graf)
  i `tests/render-graphify.test.ts` (12: rejestr, snapshot `graph.json` + raport z `tests/fixtures/graph.small.json`, **walidacja
  kształtu** (nodes/links, id unikalne, linki do istniejących węzłów, bez duplikatów par, EXTRACTED|INFERRED, score 0–1),
  mapowanie pól, scalanie krawędzi, społeczności, stored vs fresh, raport, filtry, `built_at_commit`, brak Pythona/fs).
  Zaktualizowane snapshoty `graph.test.ts.snap` (nowe klucze `meta`; snapshoty rendererów S1 nietknięte, bo `graph.small.json`
  nie ma Louvain w `meta`).
- README (`packages/atlas/README.md`): nowa sekcja **Grupy** (kolejność źródeł, tabela kluczy `meta`, wagi, wyłączenie/strojenie),
  wiersz `graphify` w tabeli Render, podsekcja **Render → graphify** (komendy `graphify export html` / `--graph` / `query` /
  `serve`, tabela mapowania, uwaga o `force=True` i o tym, że `graphify update` nad tym katalogiem zbuduje graf z plików projektu).

### Ręczny test na weles-js (tylko odczyt)
- `node bin/atlas.js render C:/Users/lzie2/src/1und1/weles-js --format graphify --out %TEMP%/s9-graphify-out`: 76 węzłów,
  125 krawędzi atlasu → 122 linki (3 scalone), 53 węzły ze społecznością, `built_at_commit aa3600338260…`, 37 issues.
- graphify 0.9.53 (`uv tool`): `graphify export html <dir-nad-graphify-out>` → `graph.html` (viewer, kolory per `community_name`),
  `graphify export html --graph <dowolna/ścieżka.json>` też działa; `graphify query "who delegates to test-wizard-composer"`
  zwraca 29 węzłów z `community=test-wizard|test-summoner`. Uwaga: bez `--graph` graphify szuka **`graphify-out/graph.json`**
  pod podanym katalogiem — stąd nazwa katalogu w README. `graphify serve` (MCP) nie testowany.
- Społeczności weles-js (modularność 0.588): `test-summoner` (8, conf 0.63), `test-wizard` (10, 0.70), `openspec` (6, 0.50),
  `openspec` (2, 0.50), `community-6` = `.ai-guardrails/*` + `ai-safety` (5), `community-7` = skrypty `building-test-coverage-map`
  (6), `community-8` = `openapi-to-code` + `typescript-lsp` + `api-testing-patterns` (5), `gauge` (11, conf **0.09** — 10 skryptów
  `tests/**` bez grupy + 1 skill `gauge-code-guard`).
- `atlas lint weles-js` → **7 × `group-mismatch`** (wcześniej 0), wszystkie sensowne jako sygnał dla architekta:
  1. `test-wizard/test-wizard-tagger` (folder `test-wizard`) → Louvain: `test-summoner` — tagger pracuje „on behalf of" summonera
     (ta sama para, którą D-2 obniżyło do `mentions`); strukturalnie to narzędzie summonera.
  2–5. `opsx-apply`, `opsx-archive`, `opsx-explore`, `opsx-propose` (prefiks `opsx`) → `openspec` — komendy `opsx-*` i skille
     `openspec-*` to jedna rodzina pod dwiema nazwami; kandydat do `groups` w `atlas.config.*` (`openspec: [opsx-*…]`).
  6–7. `gauge-spec-guard`, `gauge-spec-step-sync` (prefiks `gauge`) → `test-wizard` — grupa `gauge` jest artefaktem nazewnictwa,
     skille są używane tylko przez rodzinę test-wizard (`gauge-code-guard` wylądował w społeczności skryptów testowych).
  Na `fixtures/gauge-wizard`: 4 × `group-mismatch` (tagger + trzy skille `gauge-*`), snapshot w `communities.test.ts.snap`.

### Pominięte / otwarte pytania
- Nie dotknąłem `src/index.ts` (poza listą własności) — `detectCommunities`/`suggestGroups` i typy graphify nie są eksportowane
  z pakietu; jeśli dashboard (S10) ma pokazywać społeczności, integrator dodaje jedną linię eksportu.
- Na małym grafie (`graph.small.json`, 7 węzłów klastrowalnych) Louvain przecina łańcuch summon→summoner→wizard→composer w środku
  i wrzuca orkiestratora `test-wizard` do rodziny summonera — uczciwy wynik dla 6 krawędzi, test to dokumentuje; na prawdziwym
  projekcie rodziny wychodzą zgodnie z oczekiwaniem.
- Czy `group-mismatch` powinien mieć próg confidence (np. nie zgłaszać przy `suggestedGroupConfidence < 0.3`)? Dziś lint (S4)
  zgłasza każdą różnicę; na weles-js wszystkie 7 ma 0.50–0.70, więc próg nic by nie zmienił, ale społeczność `gauge` z 0.09
  pokazuje, że nazwa z jednego głosu bywa myląca (widoczna tylko w raporcie, nie w lincie, bo `gauge-code-guard` ma tę samą grupę).
- Remis 50/50 (`opsx` vs `openspec`) rozstrzygany alfabetycznie — alternatywa: nazwa złożona `openspec+opsx`. Zostawiłem prostą.
- Zaobserwowane, nie moje: w `C:/Users/lzie2/src/1und1/weles-js` jest nieśledzony plik `evals/test-summoner-test-summoner-analyzer.eval.yaml`
  (`git status`); S9 niczego tam nie zapisywał.

### Commity (branch `feat/louvain-graphify`)
`3833185` deps(atlas) graphology · `116154f` feat(louvain) · `ce41057` feat(graphify) · `26355f4` docs(atlas) README · + ten commit (Status).
