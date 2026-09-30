# S4 — Doszlifowanie lintu po decyzjach D-2, D-3, D-4

Branch `feat/lint-refinements`, worktree `C:/Users/lzie2/src/atlas-wt/lint-refinements`. Decyzje D-2, D-3, D-4, D-6
**są podjęte** (2026-09-30, `docs/PLAN-parallel.md` §0, kolumna „Wynik"): D-2 = opcja A, D-3 = warning, D-4 = `orphan-skill`
**zostaje warning** (nie info!) + ogólny `lint.severity` w configu, D-6 = nowe sygnały `skill-shared-across-groups` i
`group-mismatch`. Zasada użytkownika: narzędzie ma dawać architektowi jak najwięcej wglądu w potencjalne problemy —
widoczne > ciche.

## Cel
Usunąć błędne krawędzie i dodać brakujące ostrzeżenia wykryte podczas weryfikacji fazy 1 na weles-js (2026-09-30).

## Własność plików
- `src/core/graph.ts`, `src/core/lint.ts`, `src/core/parsers/references.ts`, `src/config.ts` (tylko nowe opcje lintu)
- `src/core/model.ts` — **tylko addytywnie** (nowe reguły w komentarzach, nowe pola `meta`); żadnych zmian typów
  używanych przez renderery/watch/enrich
- `tests/graph.test.ts`, `tests/references.test.ts`, `tests/permission.test.ts`, `tests/__snapshots__/graph.test.ts.snap`
- `fixtures/synthetic/**` (dodaj przypadki), `fixtures/README.md`, `docs/conventions.md` (§6, §9), README (tabela reguł)

## Zakres
1. **D-2 — `@wzmianka` bez `permission.task`.** W `GraphBuilder.applyRefs` (D2 w ciele promptu, nie w `description`):
   jeśli agent źródłowy nie ma w ogóle `permission.task` (ani we frontmatterze, ani z `opencode.json`), krawędź jest
   `mentions` (rules `["D2"]`, `meta.direction: "unknown"`), nie `delegates-to`. Z `permission.task`: bez zmian
   (allow → `delegates-to`; deny/brak wpisu → `delegates-to` + `delegation-not-permitted`, jak decyzja #4 z §9).
   Przypadek testowy: weles-js `test-wizard-tagger` (linia 11 „on behalf of an orchestrator (`@test-wizard` …)") i
   `test-wizard-qualify` (linia 14 „extracted by `@test-wizard-gauge-validator`") → po zmianie oba `mentions`. Dodaj
   analogiczny agent do `fixtures/synthetic` (subagent bez `permission.task` wspominający orkiestratora) i zaktualizuj
   `fixtures/README.md`.
2. **D-3 — `referenced-path-missing`.** Każda pozycja `meta.unresolvedPaths` na węźle staje się issue `warning` z
   `path` i `line` (zachowaj linię w `unresolvedPaths` — dziś to tylko string; rozszerz do `{path, line}` albo dodaj
   równoległe pole `unresolvedPathRefs`). Wyjątek: ścieżki `reference/*.md` w agentach, które celują w `reference/`
   skilla wymienionego w tej samej linii (wzorzec z weles-js: `` `.opencode/skills/x/SKILL.md` → [`reference/rationale.md`](reference/rationale.md) ``)
   — rozwiąż je względem katalogu tego skilla, a nie agenta; jeśli plik istnieje, krawędź `mentions` do `file:` zamiast
   ostrzeżenia. Test: `weles-js-code-convention` → 2 ostrzeżenia (`cart-service.steps.ts`, `cart-service.helpers.ts`),
   `test-wizard-composer` → 0.
3. **D-4 — severity `orphan-skill` zostaje `warning`** (decyzja: projektant ma to widzieć jako problem). Dodaj ogólny
   mechanizm `atlas.config.ts → lint: { severity: Record<rule, IssueSeverity | "off"> }` nadpisujący domyślną severity
   dowolnej reguły; `off` = issue nie jest emitowane. W komunikacie `orphan-skill` dopisz, co to znaczy praktycznie
   („OpenCode może załadować go na żądanie, ale żaden prompt ani komenda go nie wymienia — sprawdź, czy jest używany").
3a. **D-6 — sygnały grupowania.** Nowe reguły lintu (na grafie po `assignGroups`):
   - `skill-shared-across-groups` (info, wyraźnie opisane): skill, do którego prowadzą krawędzie `uses-skill` z węzłów
     z ≥ 2 różnych grup — wypisz grupy; to punkt sprzężenia między rodzinami (kandydat na wspólny moduł/rodzinę „shared").
   - `group-mismatch` (warning): węzeł ma `group` z configu **i** `meta.suggestedGroup` (Louvain, S9) lub
     `meta.llmGroup` (S3) o innej wartości — wypisz oba źródła i confidence. Dziś żadne z tych pól nie istnieje, więc
     reguła ma test jednostkowy na ręcznie zbudowanym grafie i jest gotowa na S3/S9; nie implementuj Louvain tutaj.
   - `meta.groupSource` na każdym węźle z grupą: `config | folder | prefix | parent` (dziś nieznane źródło — dopisz w
     `groups.ts`), żeby renderery i dashboard mogły pokazać, skąd wzięła się grupa.
4. Skoro D-2 zmienia semantykę, przejrzyj `unused-task-permission` i `delegation-without-task-permission` — czy nadal
   mają sens w nowej postaci; jeśli któraś reguła staje się martwa, usuń ją z lintu i z README.
5. Scal globy skanera i watchera, jeśli S2 zgłosiło w Statusie duplikat listy (`docs/tasks/watch-diff.md` → Status).
6. Zaktualizuj snapshoty (`pnpm test:update`), przejrzyj diff snapshotu ręcznie — każda zmiana musi być wyjaśniona
   jedną z decyzji.

## Poza zakresem
Nowe reguły detekcji (D18+), zmiany CLI.

## Ręczny test
```bash
pnpm atlas lint C:/Users/lzie2/src/1und1/weles-js
```
Oczekiwane: 2 błędy (jak dotąd), 2 nowe `referenced-path-missing`, `orphan-skill` nadal `warning` z rozszerzonym
komunikatem, co najmniej 1 `skill-shared-across-groups` (np. `multiline-parameters` lub `gauge-spec-guard` używane przez
`test-wizard` i `test-summoner`), `delegates-to` z taggera i qualify znikają z `graph.json`
(sprawdź `pnpm atlas scan … --stdout | grep -c '"delegates-to"'` → 15 zamiast 17).

## Status
_(wykonawca: Claude Code, 2026-09-30; branch `feat/lint-refinements`, commity `a46fa97`, `8f4d50c`, `33ef76d` + ten ze Statusem)_

### Zrobione
1. **D-2** (`src/core/graph.ts` `applyRefs`): `@wzmianka` D2 w **ciele** agenta bez `permission.task` (frontmatter ani wpis
   inline w `opencode.json`) → `mentions`, `rules: ["D2"]`, `meta.direction: "unknown"` (nowe opcjonalne pole
   `AtlasEdge.meta`, addytywne). Komendy i agenci z `permission.task` bez zmian (allow/ask → `delegates-to`; deny →
   `delegates-to` + `delegation-not-permitted`). Wzmianki z `description` były i są `mentions` bez `meta`.
   Fixture `synthetic`: nowy `scribe.md` (bez `permission.task`, „on behalf of `@orchestrator` or `@worker-a`" → 2 × `mentions`)
   i kontrastowy `auditor.md` (`task: {"*": deny}` + `@worker-b` → `delegates-to` + błąd). `fixtures/README.md` uzupełnione.
2. **D-3**: `meta.unresolvedPaths` zostaje (string[]), obok **`meta.unresolvedPathRefs: {path, line}[]`**; lint
   `referenced-path-missing` (warning, `path` = plik odwołujący, `line`). Wyjątek uogólniony: ścieżka względna
   (nie `.opencode/…`, nie absolutna) w linii, która wymienia skill (D4 ścieżka `SKILL.md`, D5/D6 nazwa **lub** dowolna
   ścieżka z katalogu skilla, np. `scripts/tag-propose.js`), jest najpierw rozwiązywana względem katalogu tego skilla;
   istnieje → `mentions` do `file:.opencode/skills/<x>/…` (+ D15 `uses-skill`). Na weles-js zniknęło 7 pozycji
   `unresolvedPaths` w agentach (5 × `reference/rationale.md`, `reference/tag-catalog.json`), `composer` → 0 ostrzeżeń.
3. **D-4**: `orphan-skill` = warning z dopiskiem „OpenCode can still load it on demand through the skill tool, but no
   prompt or command names it; check whether it is actually used". `atlas.config.* → lint: { severity: Record<rule,
   "error"|"warning"|"info"|"off"> }` (`src/config.ts`, `mergeConfig`), `applySeverityOverrides` w `lint.ts` wywołane w
   `buildGraph` po wszystkich issues (obejmuje też reguły z parserów w `graph.ts`); `off` usuwa issue.
3a. **D-6**: `skill-shared-across-groups` (info; skill z `uses-skill` z ≥ 2 grup, komunikat wypisuje grupy i użytkowników),
   `group-mismatch` (warning; `group` ≠ `meta.suggestedGroup` lub `meta.llmGroup`, komunikat podaje `meta.groupSource`,
   źródło propozycji i `…Confidence`; test jednostkowy na ręcznym grafie, na fixtures nie odpala — pola nie istnieją do
   S3/S9). `meta.groupSource: config | folder | prefix | parent | delegation` w `groups.ts` na każdym węźle z grupą
   (`delegation` = krok 4 heurystyki, większość celów `delegates-to`; brief wymieniał cztery źródła, piąte jest w kodzie od
   fazy 1, więc dopisałem). Kontrakty `suggestedGroup*` / `llmGroup*` opisane w komentarzu `AtlasNode.meta` w `model.ts`.
4. Przegląd reguł po D-2: `unused-task-permission` — bez zmian, nadal sensowna (wymaga `permission.task`, więc D2 daje
   `delegates-to`). `delegation-without-task-permission` w starej postaci była **martwa** (agent bez `permission.task`
   nie ma już `delegates-to` z D2); zamiast usuwać, **przedefiniowałem** ją zgodnie z zasadą „widoczne > ciche": info dla
   agenta bez `permission.task`, którego ciało wymienia `@agentów` — wypisuje cele i mówi, że na mapie to `mentions`.
   `orphan-agent` liczy taką wzmiankę (`meta.direction: "unknown"`) jako osiągalność, żeby komunikat „no @mention in another
   agent" pozostał prawdziwy (OpenCode domyślnie pozwala na `task`).
5. Globy: S2 zgłosiło w Statusie, że watcher używa `AtlasConfig.globs` — **brak duplikatu do scalenia**. Zdublowana jest
   tylko logika czytania `instructions` z `opencode.json` (`readInstructionPatterns` w `src/watch/watcher.ts` vs
   `scanProject` w `src/core/scanner.ts`); oba pliki poza własnością S4 → dla integratora po merge S2 (wspólny helper w
   `scanner.ts`).
6. Snapshoty zaktualizowane i przejrzane; każda zmiana ma decyzję: `groupSource` na węzłach z grupą (D-6), 3 krawędzie
   `delegates-to` → `mentions` + `meta` w gauge-wizard i 1 w synthetic (`worker-b`) (D-2), nowe `mentions` do
   `file:…/reference/*.md` z agentów + `unresolvedPaths` → `unresolvedPathRefs` (D-3), nowe issues
   `referenced-path-missing` (D-3; w fixture więcej niż w weles-js, bo fixture nie ma `tests/`, `docs/`, `artifacts/`),
   `skill-shared-across-groups` × 2 (D-6), `delegation-without-task-permission` × 2 (pkt 4), komunikat `orphan-skill` (D-4),
   nowi agenci `scribe`/`auditor` z ich krawędziami i issues (D-2).
- Dokumentacja: README (tabela D2/D13, tabela reguł po severity, przykład `lint.severity`, `groupSource`/`direction`),
  `docs/conventions.md` §6 (D2, D13, lint), §8a (cztery akapity D-2/D-3/D-6/D-4), §9 (tabela decyzji 2026-09-30).
- Testy: 49 (było 39) — 6 nowych na fixtures (D-2 gauge-wizard i synthetic, D-3, D-4, D-6 `groupSource`, shared skills)
  i 4 na ręcznie budowanych grafach (`group-mismatch`, `skill-shared-across-groups`, `referenced-path-missing`,
  `applySeverityOverrides`). `pnpm install && pnpm test && pnpm typecheck && pnpm build` zielone w worktree.

### Test ręczny (weles-js, tylko odczyt)
`node bin/atlas.js lint C:/Users/lzie2/src/1und1/weles-js` → 30 issues: **2 błędy** (jak dotąd), 24 warning, 4 info.
- `referenced-path-missing` × **3** (brief zakładał 2): `weles-js-code-convention` :23 i :24 (`cart-service.steps.ts`,
  `cart-service.helpers.ts` — pliki nie istnieją) oraz **prawdziwa literówka** `gauge-code-guard/SKILL.md:16`
  `reference/inline-tables.md` (plik nazywa się `inline-table.md`). `test-wizard-composer` → 0.
- `orphan-skill` × 6, warning, rozszerzony komunikat.
- `skill-shared-across-groups` × 2: `building-test-coverage-map` (test-summoner × 3, test-wizard × 4) i `gauge-spec-guard`
  (`multiline-parameters` jest używany tylko przez test-wizard, więc go nie ma — brief podał go jako przykład).
- `delegation-without-task-permission` × 2 (tagger, qualify).
- `delegates-to` w `graph.json`: **14, nie 15** — brief liczył krawędzie taggera jako jedną, a były dwie (`@test-wizard`
  i `@test-summoner` w tej samej linii) + qualify → 3 krawędzie stały się `mentions` (`meta.direction: "unknown"`).
  Krawędzie ogółem 119 → 125 (+6 `mentions` do `reference/*` skilli, które wcześniej były niemymi `unresolvedPaths`).
- Config przez CLI: `--config atlas.config.json` z `lint.severity` (`orphan-skill: info`, `skill-shared-across-groups: off`,
  `agent-mentioned-by-short-name: off`) i `groups.shared` → 6 info, 0 shared, 0 short-name; `building-test-coverage-map`
  ma `group: shared`, `groupSource: config`.

### Pominięte / otwarte pytania
- Globalne `permission.task` na najwyższym poziomie `opencode.json` (dotyczy wszystkich agentów) nadal nie jest brane pod
  uwagę ani dla D1, ani dla D-2 — weles-js go nie ma; jeśli inny projekt go użyje, agent bez własnego `permission.task`
  dostanie `mentions` zamiast `delegates-to`. Do rozważenia jako osobna reguła detekcji (poza zakresem: „nowe reguły D18+").
- D17 `@plik` include komendy wskazujący nieistniejący plik poza `.opencode/` (synthetic `deploy.md` `@deploy/config.yaml`)
  nie trafia do `unresolvedPaths`, więc nie daje `referenced-path-missing` — spójne z briefem (tylko `unresolvedPaths`),
  ale „widoczne > ciche" sugeruje dodanie; jedna linia w `graph.ts` (D17), zmieniłby się snapshot synthetic.
- `group-mismatch` odpala dla każdego `groupSource` (nie tylko `config`) — komunikat podaje źródło; jeśli po S9 Louvain
  okaże się hałaśliwy dla grup z prefiksu, zawęzić do `config` albo wyciszyć przez `lint.severity`.
- Nie dotknięto: `src/render`, `src/watch`, `src/enrich`, `src/cli/**`, `src/core/scanner.ts`, `package.json`.
  `src/core/model.ts` tylko addytywnie (`AtlasEdge.meta?`, `GroupSource`, `UnresolvedPathRef`, komentarze do `meta`).

### Ostatni commit
`33ef76d docs(lint): D-2/D-3/D-4/D-6 in README rule tables, conventions §6/§8a/§9, fixtures oracle` (+ commit ze Statusem
bezpośrednio po nim).
