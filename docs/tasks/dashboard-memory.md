# S15 — Pamięć dashboardu: SSE, logi zadań, tryb `--prod`

Monorepo, branch `feat/dashboard-memory`. Backlog `docs/PLAN-next.md` §3. Dwa incydenty: 6,5 GB (2026-09-30, dev-server na
weles-js) i **5,4 GB RSS po 16 h** (2026-10-02, panel `wP:p4`, port 3003) — maszyna z 1,4 GB wolnej pamięci, `tsc` trwał 3 h.

## Diagnoza (kod)
- **Watcher atlasu nie trzyma historii** (jeden `graph`, ograniczony zbiór `pending`, `close()` czeka na skan) — pozycja
  „limit historii watchera” z planu była bezprzedmiotowa. Rejestr watcherów w dashboardzie zamyka się 30 s po ostatnim kliencie.
- Trasa SSE `/api/map/events`: **bez backpressure** (każda przebudowa trafiała do kolejki każdego klienta; klient, który przestał
  czytać — karta w tle, uśpiony laptop — dostawał MB grafu na każdą zmianę pliku w nieskończoność) i **N× overlay + N×
  `JSON.stringify`** na przebudowę (po jednym na klienta).
- `loadRuntime` czytał i parsował `atlas-runtime.json` przy każdym zdarzeniu każdego klienta.
- Log zadania (`job.log`) rósł bez granic (≤ 50 zadań w pamięci, cały log odsyłany przy każdym odpytaniu UI); niedokończona linia
  bez `\n` buforowana w nieskończoność.

## Zmiany
- `lib/graph-events.ts` (nowy, testowalny): strumień SSE z „najnowszy wygrywa” (przy `desiredSize <= 0` trzymany tylko ostatni graf,
  wysyłany w `pull`), cache tekstu zdarzenia per (graf, changedPaths) w `WeakMap` (jedna serializacja dla wszystkich klientów),
  numeracja przebudów (spóźniony overlay nie nadpisuje nowszego grafu), heartbeaty nie kolejkują się za stojącym klientem,
  jednokrotne `unsubscribe` przy abort/cancel. Trasa `events/route.ts` jest cienka.
- `lib/atlas-server.ts`: cache `atlas-runtime.json` po (mtime, size).
- `lib/run-jobs.ts`: `MAX_JOB_LOG_CHARS = 400 000` (ogon + marker „earlier characters dropped” w widoku publicznym),
  `MAX_PENDING_CHARS = 64 000`.
- `cli/dashboard.ts`: **`--prod` buduje na żądanie** (`prodBuildProblem`: brak buildu, `.next` nadpisany przez `next dev`, źródła
  nowsze od buildu) — wcześniej `dashboard --prod` po sesji dev padał na `routesManifest.dataRoutes is not iterable`.
- README: sekcja o długo działającym dashboardzie.

## Własność plików
`packages/agent-eval/src/dashboard/lib/{graph-events,atlas-server,run-jobs}.ts`, `app/api/map/events/route.ts`, `src/cli/dashboard.ts`,
testy `tests/dashboard/graph-events.test.ts`, `tests/cli/dashboard-args.test.ts`, README, ten brief, plan, raport.

## Weryfikacja
Harness obciążeniowy (poza repo: scratchpad `s15-load.mjs`): kopia `.opencode` z weles-js w katalogu tymczasowym, dashboard
uruchamiany z `AGENT_EVAL_PROJECTS`/`AGENT_EVAL_DB` w temp, 3 klienty SSE (1 czyta, 2 połączone i niczytające), jedna zmiana
pliku na sekundę, 240 s, RSS procesu nasłuchującego co 10 s.

## Status

**Wykonane 2026-10-02, branch `feat/dashboard-memory`.** Testy: agent-eval **670** (+11: 9 w `graph-events.test.ts`, 2 w
`dashboard-args.test.ts`), dashboard `tsc` czysty.

### Pomiar (RSS procesu serwera, MB; 240 s; to samo obciążenie)
| Wariant | start → koniec | przebieg |
|---|---|---|
| `next dev`, kod z `main` (v0.9.1) | 649 → 953 | rośnie przez cały czas |
| `next dev`, kod z tej gałęzi | 718 → 893 | rośnie (szum ±100 MB) |
| `next dev`, bez klientów i edycji | 604 → 604 | płasko |
| **`next start` (`--prod`), kod z tej gałęzi** | **253 → 323** | **płasko od ~100. s** |

### Wnioski (uczciwie)
1. **Poprawki SSE są poprawne i przetestowane, ale same nie tłumaczą 5,4 GB**: ładunek jednej przebudowy w teście to ~70 KB,
   więc dwa stojące klienty kolejkowały ~30 MB przez 4 min — w szumie pomiaru. Skutek byłby duży przy dużym grafie i długo
   uśpionym kliencie; teraz jest ograniczony do jednego grafu.
2. **Wzrost pamięci pochodzi z `next dev` pod obciążeniem przebudów** (idle: płasko; z przebudowami: +300 MB / 4 min w obu
   wersjach kodu). **Produkcyjny serwer jest ~3× mniejszy i się stabilizuje** — to właściwa odpowiedź na „dashboard działa
   cały dzień”: `--prod`.
3. `dashboard --prod` było **zepsute po każdej sesji dev** (współdzielony katalog `.next`) — naprawione budowaniem na żądanie;
   sprawdzone end-to-end: poprawny build startuje od razu, „zepsuty” manifest wywołuje `next build` i serwer wstaje.
4. Nie rozstrzygnięte: ile z +300 MB w dev to niezwolnione śmieci V8 (leniwy GC), a ile zatrzymane obiekty — do sprawdzenia
   `--heap-prof`/snapshotem, jeśli ktoś będzie musiał dalej używać dev przez wiele godzin.

### Uwagi / otwarte
- Dev dalej ma `output: 'standalone'` w `next.config.ts`; `next start` działa (ostrzeżenie Next), pełny standalone
  (`node .next/standalone/server.js`) nie był sprawdzany.
- Dashboard na 3003 w głównym checkoucie uruchomiony od teraz w trybie `--prod` (patrz dziennik).
