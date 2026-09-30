# S2 — `diff.ts` + `atlas diff`, watcher + `atlas watch`

Branch `feat/watch-diff`, worktree `C:/Users/lzie2/src/atlas-wt/watch-diff`. Plan produktu: `PLAN-opencode-atlas.md`
§3 faza 2 (watcher, diff). Kontrakty: `docs/PLAN-parallel.md` §2.3, §2.4.

## Cel
Porównywanie dwóch snapshotów grafu oraz automatyczny rescan + rerender przy zmianach plików projektu.

## Własność plików
- `src/core/diff.ts`
- `src/watch/watcher.ts`
- `src/cli/commands/diff.ts`, `src/cli/commands/watch.ts`
- `tests/diff.test.ts`, `tests/watch.test.ts`
- README: sekcje „Diff" i „Watch"

Zależność `chokidar` (v5) jest już w `package.json`. Nie dodawaj innych.

## Zakres
1. **`diffGraphs(a, b): GraphDiff`** i **`formatDiff(d): string`** dokładnie wg kontraktu §2.4. `changedNodes` wykrywa
   zmiany `summary`, `group`, `path`, `meta` (płytkie porównanie JSON po kluczach; wypisz listę zmienionych pól).
   Kolejność deterministyczna (sort po id). `formatDiff` czytelny: nagłówki `+ nodes`, `- nodes`, `~ nodes`, `+ edges`,
   `- edges`, `+ issues`, `✓ resolved issues`, na końcu jedna linia podsumowania; pusty diff = `no changes`.
2. **`atlas diff <a.json> <b.json> [--json]`** — exit code 0 zawsze (to raport, nie bramka), `--json` wypisuje `GraphDiff`.
3. **`watchProject(root, options): Promise<AtlasWatcher>`** wg §2.3:
   - obserwuj `opencode.json(c)`, `.opencode/**`, `AGENTS.md`, `package.json` oraz ścieżki z `config.instructions`
     (użyj tych samych globów, których używa `scanner.ts` — wyeksportuj je z `src/config.ts` **tylko jeśli już tam są**;
     jeśli nie, zduplikuj listę w watcherze i zapisz w Statusie, że S4 powinno je scalić);
   - `chokidar.watch(paths, { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 150 } })`, debounce
     `debounceMs` (domyślnie 300), po debounce `buildGraph` → emit `graph(graph, changedPaths)`; błąd skanu → emit
     `error`, watcher żyje dalej;
   - pierwsze `graph` emitowane od razu po starcie (stan początkowy), żeby CLI od razu miało plik;
   - `close()` zamyka chokidar i czeka na trwający scan.
4. **`atlas watch <dir> --format <f> --out <path> [--groups …] [--kinds …] [--only-issues] [--no-llm] [--debounce ms]`**
   — na każde `graph`: `renderToDisk(graph, format, options)` z `src/render/index.ts` i log jednej linii
   `HH:MM:SS  rerendered <format> → <out>  (+N/-M nodes, +K/-L edges vs previous)` (użyj `diffGraphs`). `Ctrl+C` →
   `close()` i wyjście 0. Do testów wystarczy format `json` (istnieje na main); `d2`/`mermaid`/`obsidian` dojdą z S1 —
   nie zależ od nich w testach.
5. Testy: `diff.test.ts` na dwóch ręcznie zbudowanych grafach (dodany/usunięty/zmieniony węzeł, krawędź, issue);
   `watch.test.ts` kopiuje `fixtures/synthetic` do katalogu tymczasowego, startuje watcher, modyfikuje prompt agenta
   (dodaje `@worker-b`), czeka na `graph` z nową krawędzią (timeout 5 s), zamyka. Na Windows chokidar może potrzebować
   `usePolling` w CI — jeśli test jest flaky, włącz `usePolling: true` tylko pod `process.env.CI`.

## Poza zakresem
Renderery (S1), SSE/HTTP (S6 użyje `AtlasWatcher` bez zmian — nie dodawaj serwera).

## Ręczny test
```bash
pnpm atlas scan C:/Users/lzie2/src/1und1/weles-js --out a.json
# zmień coś w .opencode/agents/test-wizard.md, potem:
pnpm atlas scan C:/Users/lzie2/src/1und1/weles-js --out b.json && pnpm atlas diff a.json b.json
pnpm atlas watch C:/Users/lzie2/src/1und1/weles-js --format json --out out/live.json
```
Edycja promptu w edytorze → nowy `out/live.json` w < 2 s. Cofnij zmiany w weles-js po teście (`git checkout -- .opencode`).

## Status
_(uzupełnia wykonawca)_
