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
_(wykonawca: Claude Code, 2026-09-30; branch `feat/watch-diff`, 5 commitów `f55e830..0087381` + ten commit ze Statusem)_

### Zrobione
- **`src/core/diff.ts`** — `diffGraphs`, `formatDiff` wg §2.4 oraz pomocnicze `summarizeDiff`, `isEmptyDiff`, `changedFields`,
  `edgeKey`, `issueKey`. Tożsamości jak w kontrakcie; `changedNodes.fields` wymienia `kind|name|path|summary|group` oraz
  `meta.<klucz>` (płytko po kluczach `meta`, wartości przez stabilny JSON, `undefined` = brak klucza). Wszystkie listy sortowane
  po tożsamości. `generatedAt`/`projectRoot` nie są porównywane. Różnice `evidence`/`rules`/`confidence` tej samej krawędzi
  nie są raportowane (zgodnie z tożsamością `from|to|kind`).
- **`atlas diff <a.json> <b.json> [--json]`** — zawsze exit 0; sanity check pliku (`version === 1`, tablice nodes/edges/issues).
- **`src/watch/watcher.ts`** — `watchProject(root, { debounceMs, config, usePolling })` → `AtlasWatcher` (`on/off("graph"|"error")`,
  `close()`, dodatkowo `root` i `graph` = ostatni poprawny graf — addytywne, S6 może z nich korzystać).
  - chokidar v5 **nie obsługuje globów**, więc watcher obserwuje korzeń projektu z funkcją `ignored`, która przycina
    traversal do `.opencode/**`, `config.globs.config` (`opencode.json(c)`), `package.json`, `config.globs.instructions`
    (`AGENTS.md`) i katalogów bazowych globów z `opencode.json → instructions`; `config.globs.ignore` (node_modules, .git)
    wyklucza. Reszta repo (`src/`, `tests/`…) nie dostaje watcherów systemowych — na weles-js start < 1 s.
  - `ignoreInitial: true`, `awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }`, debounce 300 ms (zdarzenia
    zlewane w jeden skan; skan w trakcie → jeden dodatkowy skan po nim), `changedPaths` = posortowane ścieżki posix względem roota.
  - Pierwszy `graph` (stan początkowy, `changedPaths = []`) emitowany w `setImmediate` po rozwiązaniu promisy — listener
    trzeba podpiąć synchronicznie po `await watchProject()` (albo czytać `watcher.graph`). Błąd `buildGraph` przy starcie
    odrzuca promisę; późniejszy → `error`, watcher żyje dalej, ścieżki wracają do puli `pending`.
  - Po każdym skanie lista `instructions` z `opencode.json` jest czytana ponownie; nowy katalog bazowy → `fsWatcher.add`.
  - `close()` czyści timer, zamyka chokidar, czeka na trwający skan; idempotentne.
- **`atlas watch <dir> -f <format> -o <path> [--groups] [--kinds] [--only-issues] [--no-llm] [--debounce ms] [--polling] [-c]`**
  — `renderToDisk` na każde `graph` (rendery szeregowane, żeby nie pisać równolegle), log
  `HH:MM:SS  rerendered <format> → <out>  (+N/-M nodes, +K/-L edges vs previous)` (pierwszy: `rendered … (N nodes, M edges)`),
  linia `changed: …` przed rerenderem, błędy skanu/renderu na stderr bez przerywania. `SIGINT`/`SIGTERM` → `close()`,
  doczekanie renderu, `exit(0)`.
- **Testy**: `tests/diff.test.ts` (8) — dodany/usunięty/zmieniony węzeł z listą pól, krawędź, issue, determinizm kolejności,
  pusty diff, format sekcji i podsumowania. `tests/watch.test.ts` (4) — kopia `fixtures/synthetic` w tmp: initial graph →
  edycja `worker-a.md` (`@worker-b`) → nowa krawędź `delegates-to` z `changedPaths`; ignorowanie `index.ts` i `node_modules/**`
  + zlanie dwóch edycji w jeden skan; zepsuty `opencode.json` → `config-parse-error` w grafie (nie `error`); `close()` bez
  późniejszych zdarzeń. `usePolling` włączane tylko pod `process.env.CI`. Uruchomione 3× natywnie i 1× z `CI=1` — stabilne.
- **README**: sekcje „Diff" i „Watch" + dwie linie w „Struktura".
- Weryfikacja w worktree: `pnpm test` 51/51 (5 plików), `pnpm typecheck`, `pnpm build` zielone; `node bin/atlas.js --help`
  pokazuje `diff` i `watch`. Windows: tylko `node:path`, bez spawn.

### Test ręczny (weles-js)
Klasyfikator uprawnień sesji **odmówił modyfikacji plików w `C:/Users/lzie2/src/1und1/weles-js`** (wspólny zasób), więc
edycje robiłem na kopii `.opencode/ + opencode.json + AGENTS.md + package.json` w katalogu tymczasowym; samo weles-js było tylko
skanowane (bez zmian, `git status` czysty).
- `atlas scan weles-js` (76 węzłów, 119 krawędzi) vs skan kopii: `atlas diff` poprawnie pokazał `-21 nodes / -31 edges / ~6 nodes
  (meta.unresolvedPaths) / +1 issue` — kopia nie ma `tests/`, `.ai-guardrails/`, `docs/`.
- Edycja `test-wizard.md` (`@test-summoner` + skill w backtickach) → `atlas diff a b`: `+ edges (2)` (`delegates-to`, `uses-skill`)
  i `+ issues (1)` `delegation-not-permitted`; exit 0; `diff x x` → `no changes`.
- `atlas watch <kopia> --format json --out out/live.json`: edycja promptu → `changed: .opencode/agents/test-wizard.md` i rerender
  po ~1 s; usunięcie `test-summoner.md` → `+1/-1 nodes, +7/-16 edges vs previous`; zmiana `opencode.json` → rerender.
  `Ctrl+C` sprawdzone tylko przez lekturę kodu — z Git Bash nie da się wysłać SIGINT do procesu Node na Windows
  (`process.kill` zabija bez handlera); do sprawdzenia interaktywnie przy merge (§4 pkt 3).

### Pominięte / uwagi dla integratora
- `src/index.ts` (poza własnością) nie eksportuje `watchProject`, `AtlasWatcher`, `diffGraphs`, `formatDiff` — S6 i konsumenci
  biblioteki będą ich potrzebować; integrator dopisuje dwie linie `export … from "./watch/watcher.js"` / `"./core/diff.js"`.
- Globy skanera są w `AtlasConfig.globs` (już eksportowane z `src/config.ts`), więc watcher ich używa bez duplikacji. Zduplikowana
  jest tylko logika czytania `instructions` z `opencode.json(c)` (`readInstructionPatterns` w watcherze vs `scanProject`) — S4
  może wyciągnąć wspólny helper do `scanner.ts`.
- Zmiana `atlas.config.*` w trakcie `watch` nie jest obserwowana (config ładowany raz przez CLI) — restart.
- Ścieżka `error` watchera (wyjątek z `buildGraph` w trakcie pracy) nie ma testu: `buildGraph` jest tolerancyjny na zepsute
  pliki, a usunięcie roota pod działającym watcherem na Windows jest zawodne. Kod ścieżki jest prosty (try/catch + emit).
- `pnpm atlas …` wypisuje na stdout „Already up to date / Done in …" (hook pnpm w tym środowisku) — psuje `scan --stdout | jq`;
  `pnpm -s atlas` lub `node bin/atlas.js` są czyste. Nie dotyczy kodu strumienia.
- Nie dodano zależności; `package.json`, `src/core/model.ts`, `src/cli/index.ts`, `src/render/**` nietknięte.

### Ostatni commit
`0087381 docs(watch-diff): README sections Diff and Watch` (+ commit ze Statusem bezpośrednio po nim).
