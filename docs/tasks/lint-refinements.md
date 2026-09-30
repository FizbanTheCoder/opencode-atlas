# S4 — Doszlifowanie lintu po decyzjach D-2, D-3, D-4

Branch `feat/lint-refinements`, worktree `C:/Users/lzie2/src/atlas-wt/lint-refinements`. **Start dopiero po
wpisaniu decyzji D-2..D-4 do `docs/PLAN-parallel.md` §0.** Jeśli decyzja odbiega od rekomendacji, ten brief trzeba
najpierw zaktualizować.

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
3. **D-4 — severity `orphan-skill`.** Domyślnie `info`; `atlas.config.ts → lint: { orphanSkill: "warning" | "info" | "off" }`.
   Uogólnij: `lint.severity: Record<rule, IssueSeverity | "off">` nadpisuje domyślną severity dowolnej reguły (to załatwia
   przyszłe prośby bez kolejnych opcji). `off` = issue nie jest emitowane.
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
Oczekiwane: 2 błędy (jak dotąd), 2 nowe `referenced-path-missing`, `orphan-skill` jako `info`, `delegates-to` z
taggera i qualify znikają z `graph.json` (sprawdź `pnpm atlas scan … --stdout | grep -c delegates-to` → 15 zamiast 17).

## Status
_(uzupełnia wykonawca)_
