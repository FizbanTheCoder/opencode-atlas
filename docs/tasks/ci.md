# S12 — CI dla monorepo (GitHub Actions)

Monorepo, branch `feat/ci`. Pierwszy strumień po v0.6.0 (`docs/PLAN-next.md` §3). Cel: każdy push na `main`, każdy tag
`v*` i każdy PR buduje, sprawdza typy i testuje trzy pakiety na Linuksie i Windows, buduje dashboard Next.js i pokazuje
status badge w README. Od 2026-09-30 repo nie miało CI (workflow z git-subtree agent-eval leżał w `packages/agent-eval/
.github/` — GitHub ignoruje zagnieżdżone `.github`, więc był martwy).

## Zakres
1. `.github/workflows/ci.yml`:
   - job `packages`: macierz `ubuntu-latest` × `windows-latest` × Node `22` / `24` (`fail-fast: false`), pnpm z pola
     `packageManager` (`pnpm/action-setup@v4`), cache pnpm, `pnpm install --frozen-lockfile`, `pnpm build`,
     `pnpm typecheck`, `tsc --noEmit` dashboardu, `pnpm test`, smoke na zbudowanym CLI (`atlas scan` + `atlas lint --json`
     na `fixtures/gauge-wizard`, `atlas --help`, `agent-eval --help`, `atlas providers list` — bez kluczy LLM i bez
     binarki OpenCode);
   - job `dashboard-build`: `next build` (tylko Ubuntu, Node 22) po zbudowaniu bibliotek workspace;
   - `concurrency` per ref (anulowanie starych biegów), `CI=true`, `NEXT_TELEMETRY_DISABLED=1`.
2. Flaky testy (tylko te dwa, wskazane w planie):
   - `packages/agent-eval/tests/dashboard/db-schema.test.ts` — `mkdtempSync` zamiast `Date.now()`, uchwyt SQLite
     zamykany w `afterEach` (także po nieudanej asercji), `rmSync` z `maxRetries` (Windows: EBUSY po `close()`).
   - `packages/agent-eval/tests/dashboard/map-perf.test.ts` — budżety czasowe (`elementsMs`, `layoutMs`) są **egzekwowane
     tylko lokalnie** (z jednym `retry`); pod `CI` są mierzone i logowane (ostrzeżenie przy przekroczeniu), bo współdzielone
     runnery są 3–10× wolniejsze. Asercje strukturalne (300 węzłów, determinizm, pokrycie) zostają bez zmian wszędzie.
3. Badge `CI` w `README.md` (root). Uwaga: dla repo prywatnego GitHub nie serwuje badge'a anonimowo — zacznie się renderować
   po upublicznieniu (D-16) albo po zalogowaniu.
4. Usunięcie martwego `packages/agent-eval/.github/workflows/ci.yml` (npm, `master`, ścieżki sprzed monorepo).

## Decyzje
- **Node 22/24 zamiast 20/22** (plan zakładał 20/22): `pnpm@11.1.1` z `packageManager` wymaga Node ≥ 22.13 — pierwszy bieg
  CI padł na `setup-node` z „This version of pnpm requires at least Node.js v22.13". Root `engines.node` podniesiony do
  `>=22.13` (dotyczy tylko developmentu monorepo); pakiety publikowane zostają na `>=20` (nie jest to sprawdzane przez CI).
- Test `llm-providers/tests/edit-doctor.test.ts` („gitignored key file is fine…") pisał plik klucza bez trybu — na Linuksie
  dostaje 644 i `doctor` słusznie ostrzega „chmod 600", przez co asercja `ok` padała (pierwszy bieg CI, Ubuntu). Test pisze
  teraz plik z `mode: 0o600`; zachowanie produktu bez zmian. Pierwszy raz ten test biegł na Linuksie.
- `next build` tylko na Ubuntu: `output: 'standalone'` kopiuje drzewo z symlinkami pnpm, co na Windows jest wolne i
  zawodne; typecheck dashboardu (`tsc --noEmit`) leci na obu systemach.
- Testy live (`*-live.smoke.test.ts`, `copilot-runner` na Windows, `weles-js` w `map-perf`) pozostają `skipIf` — na CI nie
  ma binarek OpenCode/Copilot/Claude ani projektu klienta.
- Brak `retry` globalnego w `vitest.config` — tylko perf-test ma `retry: 1` lokalnie; na CI `retry: 0`, bo budżet i tak nie
  jest egzekwowany.

## Własność plików
`.github/workflows/ci.yml`, `README.md` (badge), `docs/tasks/ci.md`, `packages/agent-eval/tests/dashboard/{db-schema,map-perf}.test.ts`,
usunięcie `packages/agent-eval/.github/`.

## Weryfikacja
```bash
pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test
pnpm --filter agent-eval-dashboard exec tsc --noEmit
CI=true pnpm --filter agent-eval exec vitest run tests/dashboard/db-schema.test.ts tests/dashboard/map-perf.test.ts
NEXT_TELEMETRY_DISABLED=1 pnpm --filter agent-eval-dashboard build
```
Po pushu: zakładka Actions → bieg `CI` zielony na 4 kombinacjach + `next build`.

## Status

**Wykonane 2026-10-01, branch `feat/ci`, PR #1, 4 commity. CI zielone na biegu 36897717759 (commit `4892672`):**
`ubuntu/Node 22` 127 s · `ubuntu/Node 24` 175 s · `windows/Node 22` 196 s · `windows/Node 24` 273 s · `next build` 71 s.
Testy na wszystkich czterech kombinacjach: llm-providers 55, atlas 212, agent-eval 643 (+3 skipped na Linuksie, +4 na Windows).

### Co pokazały pierwsze biegi (wartość CI od razu)
1. Bieg 1: Node 20 nie da się uruchomić z `pnpm@11.1.1` (`setup-node`: „requires at least Node.js v22.13") → macierz 22/24,
   root `engines.node >= 22.13`.
2. Bieg 1: `llm-providers` `doctor` na Linuksie słusznie ostrzega o pliku klucza 644; test pisał plik bez trybu → `mode: 0o600`.
3. Bieg 2: `agent-eval` `atlasToProjectMap` porównywał ścieżkę z literałem `C:/proj/...`, który na POSIX nie jest absolutny
   (adapter dokleja cwd) → oczekiwanie przez `path.resolve`. Pozostałe testy z literałami `C:/` przechodzą na Linuksie.
4. Bieg 3: zielone. **Kod produkcyjny nie był zmieniany** — wszystkie poprawki dotyczą testów i konfiguracji.

### Uwagi / otwarte
- Badge w README nie renderuje się dla repo prywatnego (GitHub nie serwuje `badge.svg` anonimowo) — zacznie po D-16.
- `llm-providers/tests/clients.test.ts` ostrzega „Promise returned by expect(...).rejects was not awaited" (Vitest 3 zrobi
  z tego błąd) — drobne, poza zakresem S12.
- `map-perf` na CI tylko loguje czasy: Ubuntu ~0,5–1,0 s layoutu, Windows ~1–2 s — budżet 6 s i tak by przeszedł, ale
  nie ma sensu, by współdzielony runner decydował o zielonym.
- Cache pnpm na Windows nie skraca `install` istotnie (better-sqlite3/esbuild/sharp i tak są pobierane jako prebuilt);
  job Windows jest ~1,5× wolniejszy od Ubuntu.

### Dogrywka po v0.6.1 (branch `fix/ci-sqlite-teardown`)
Bieg CI na tagu `v0.6.1` (ten sam commit, który przeszedł na `main`) padł na **windows/Node 24**: natywny abort workera vitest
w `agent-eval` — „Assertion failed: (env) != nullptr" w `node::RemoveEnvironmentCleanupHook` ze stosu
`Statement::scalar deleting destructor` (better-sqlite3 11.10), potem `ERR_IPC_CHANNEL_CLOSED`. Przyczyna: trzy pliki testowe
otwierały `initDatabase(':memory:')` w `beforeEach` i nigdy nie zamykały uchwytu (`tests/runner/opencode-cli-runner.integration`,
`tests/storage/session-log-recorder`, `tests/storage/session-logs`) — przy wyjściu procesu destruktory `Statement` biegną po
rozbiórce środowiska Node. Poprawka: `afterEach(() => db.close())` w tych plikach; pozostałe 12 plików z bazą zamykały ją już
wcześniej. Abort **wrócił** w biegu PR #2 mimo zamkniętych baz (to samo miejsce stosu), więc przyczyna leży w bibliotece: Node
24.19 zmienił `node::ObjectWrap` tak, że destruktor zdejmuje hook sprzątający środowiska, a przy GC po rozbiórce
środowiska to abortuje proces — dotyczy better-sqlite3 11/12 (`node::ObjectWrap`), nie 13 (N-API; wiele projektów
zrobiło ten sam ruch w 2026). Lokalny Node 24.18 nie ma tej zmiany, dlatego lokalnie nigdy nie wystąpiło.
**better-sqlite3 podniesione do `^13.0.3`** w `agent-eval` i dashboardzie (jedyne miejsca), bez zmian w kodzie; lockfile
−240 linii (13 ma binarkę w pakiecie, bez `prebuild-install`). Lokalnie: build, typecheck, dashboard `tsc`, 643 testy OK.

### Dogrywka v0.9.4 (branch `fix/ci-test-timeout`)
Bieg CI na tagu `v0.9.3` padł na windows/Node 22: `db-schema` (jedna synchroniczna operacja SQLite) trwał 7 s przy domyślnym
limicie 5 s, a **ten sam commit przeszedł na `main`**. To flaky z planu S12 — wcześniej zamknięty tylko przez poprawny
cleanup uchwytu. Limit czasu testów agent-eval na CI to teraz 30 s (lokalnie 5 s): decyduje wyłącznie o tym, kiedy zawieszony
test zostanie zgłoszony.
