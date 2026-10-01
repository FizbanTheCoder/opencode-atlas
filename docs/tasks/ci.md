# S12 — CI dla monorepo (GitHub Actions)

Monorepo, branch `feat/ci`. Pierwszy strumień po v0.6.0 (`docs/PLAN-next.md` §3). Cel: każdy push na `main`, każdy tag
`v*` i każdy PR buduje, sprawdza typy i testuje trzy pakiety na Linuksie i Windows, buduje dashboard Next.js i pokazuje
status badge w README. Od 2026-09-30 repo nie miało CI (workflow z git-subtree agent-eval leżał w `packages/agent-eval/
.github/` — GitHub ignoruje zagnieżdżone `.github`, więc był martwy).

## Zakres
1. `.github/workflows/ci.yml`:
   - job `packages`: macierz `ubuntu-latest` × `windows-latest` × Node `20` / `22` (`fail-fast: false`), pnpm z pola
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
