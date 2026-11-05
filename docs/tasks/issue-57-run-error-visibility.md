# Issue #57 — Run: zepsuty plik evala wyłącza wszystkie evale i nie mówi dlaczego

GitHub: `FizbanTheCoder/opencode-atlas#57` · branch `fix/issue-57-run-error-visibility` · plan powstał 2026-11-05 na `main` @ `00d8dee`.

## Problem (zweryfikowany, nie zgłoszony)

Zgłoszenie: „brak jakiejkolwiek informacji na zakładce Run, gdy plik evala jest zepsuty; poprawne evale powinny się uruchomić".

Odtworzone na `main` (2026-11-05, tempowy projekt z jednym dobrym i jednym zepsutym `*.eval.yaml`):

| Scenariusz | Wynik |
|---|---|
| `run --evals-dir <dir>` (zepsuty plik obecny) | `failed in broken.eval.yaml: Missing closing "quote at line 6, column 1: …` → **exit 1, zero runów** |
| `run --evals-dir <dir> --spec good` (jawnie wskazany zdrowy spec) | **identycznie exit 1, zero runów** |
| `run --evals-dir <dir>` po usunięciu zepsutego pliku | 1/1 passed, exit 0 |

Trzy niezależne przyczyny:

1. **Blokada (P1).** `src/eval/spec-loader.ts:302` `loadEvalSpecs()` rzuca wyjątek na pierwszym nparsowalnym pliku. `src/cli/run.ts:757` ładuje **wszystkie** pliki katalogu **przed** jakimkolwiek filtrowaniem (`--spec`/`--agent`/`--tag` działają dopiero w 763–767) → jeden zepsuty plik wyłącza wszystkie evale projektu, nawet gdy użytkownik wskaże zdrowy spec.
2. **Cisza w UI (P2).** `src/dashboard/app/components/LiveJobsStrip.tsx:38` renderuje tylko `jobs.filter(isLive)`. Zadanie z `status: 'error'` wypada z filtra → pasek znika razem z logiem. `src/dashboard/app/run/page.tsx` nic nie renderuje z zakończonego zadania: brak statusu, exit code, logu i błędu; przycisk „View N new runs" pojawia się tylko gdy `job.runIds.length > 0`, a przy przerwanym runie jest 0. Efekt zgłoszenia: „pasek postępu na sekundę, potem nic".
3. **Cisza na mapie (P3).** `src/dashboard/app/api/map/route.ts:65` liczy `invalid spec skipped: <plik>: <powód>` do pola `warnings`, ale `src/dashboard/app/map/page.tsx` tych warningów nie renderuje (typ `MapPayload` w `src/dashboard/lib/atlas-client.ts:79` nie ma `warnings`).

**Konwencja repo, którą łamie tylko `run`:** `export-atlas` (`src/cli/export-atlas.ts:138`) i `GET /api/map` już pomijają nparsowalne specy z ostrzeżeniem i kontynuują. `run` jest jedynym miejscem, które rzuca.

## Zmiany

### T1 — `run` nie abortuje paczki przez jeden zepsuty plik

**Pliki:** `packages/agent-eval/src/cli/run.ts`, test: `packages/agent-eval/tests/cli/run-invalid-spec.test.ts` (nowy).
**Interfejsy:** korzystamy z istniejącego `loadEvalSpecEntries(dir, projectRoot)` z `src/instrument/atlas-runtime.ts` (zwraca `{ specs: EvalSpecEntry[]; invalid: Array<{file, error}> }`; precedens importu: `src/cli/export-atlas.ts:12`). **Nie twórz drugiej implementacji** — jeśli wolisz przenieść loader do `src/eval/spec-loader.ts`, przenieś go (dashboard importuje `dist/instrument/atlas-runtime.js` — ścieżka importu musi zostać działająca).

- [ ] **Krok 1 — test (najpierw).** `tests/cli/run-invalid-spec.test.ts`: tempowy projekt (`.opencode/agents/probe.md`, `evals/good.eval.yaml` poprawny, `evals/broken.eval.yaml` z niezamkniętym cudzysłowem). Stub `opencode` w katalogu tymczasowym na `PATH` (plik `opencode` dla POSIX **i** `opencode.cmd` z `@echo hi` dla Windows — CI chodzi na obu). Uruchom CLI przez `execFile`:
  `node bin/agent-eval.js run --project-dir <proj> --evals-dir <proj>/evals --runner cli`
  Oczekiwanie (test ma **paść**): kod wyjścia ≠ 0, a `stderr` zawiera `failed in broken.eval.yaml`.
- [ ] **Krok 2 — potwierdź, że test pada.** `pnpm --filter agent-eval test -- tests/cli/run-invalid-spec.test.ts` → FAIL (exit 1 zamiast 0).
- [ ] **Krok 3 — implementacja.** W `src/cli/run.ts` w miejscu 754–762:
  ```ts
  // A file that does not parse must not disable the whole project: invalid specs are
  // reported and the valid ones still run (same convention as `export-atlas` and GET /api/map).
  const loaded = loadEvalSpecEntries(evalsDir, resolveProjectDir(projectDirOverride) ?? process.cwd());
  const invalidSpecs = loaded.invalid;
  for (const bad of invalidSpecs) console.warn(`invalid spec skipped: ${bad.file}: ${bad.error}`);
  let specs = loaded.specs.map((entry) => entry.spec);
  ```
  Dalej filtry bez zmian. Po filtrach: jeśli `specs.length === 0 && invalidSpecs.length > 0` → wypisz każdy błąd i `no valid eval specs to run — fix the file(s) listed above`, `process.exitCode = 1`, `db.close()`, `return` (analogicznie do istniejącego `No eval specs matched the selected runner backend(s).` w 958–963).
- [ ] **Krok 4 — test przechodzi.** Ten sam test: oczekiwany kod wyjścia **0**, `stderr` zawiera `invalid spec skipped` i `broken.eval.yaml`, `stdout` zawiera `1/1 passed`, a w bazie jest jeden run dla dobrego specu.
- [ ] **Krok 5 — drugi przypadek w teście.** Katalog zawierający **tylko** zepsuty plik → kod wyjścia **1**, `stderr` zawiera nazwę pliku i `no valid eval specs to run`.
- [ ] **Krok 6 — podsumowanie w CLI.** Po pętli backendów (przed JUnit, ok. 964) i tylko dla wyjścia nie-JSON:
  ```ts
  if (!opts.json && invalidSpecs.length > 0) {
    console.log(`\n⚠ ${invalidSpecs.length} spec file(s) skipped as invalid: ${invalidSpecs.map((b) => b.file).join(', ')}`);
  }
  ```
  Ostrzeżenia idą też na `stderr`, więc dashboard je zobaczy w logu zadania.
- [ ] **Krok 7 — commit.** `git add packages/agent-eval/src/cli/run.ts packages/agent-eval/tests/cli/run-invalid-spec.test.ts && git commit -m "fix(eval): a broken spec file no longer disables the whole project"`

**Decyzja (zatwierdzona 2026-11-05 przez właściciela):** kod wyjścia CLI to **0**, gdy poprawne spece się wykonały, a zepsute zostały pominięte (pominięcie jest raportowane w podsumowaniu i na stderr). Alternatywa: kod 1 przy każdym pominięciu — odradzam, bo dashboard pokazałby wtedy nieudany run mimo poprawnych wyników.

### T2 — dashboard pokazuje, co się stało z zadaniem

**Pliki:** nowy `packages/agent-eval/src/dashboard/lib/job-outcome.ts`, `packages/agent-eval/src/dashboard/app/run/page.tsx`, test: `packages/agent-eval/tests/dashboard/job-outcome.test.ts` (nowy).
**Interfejs:**
```ts
export type JobOutcomeLevel = 'error' | 'warning' | 'ok';
export interface JobOutcome { level: JobOutcomeLevel; title: string; detail: string; }
export function summarizeJobOutcome(job: Pick<EvalJob, 'status' | 'exitCode' | 'log' | 'error' | 'runIds'>): JobOutcome;
```

- [ ] **Krok 1 — test (najpierw).** `tests/dashboard/job-outcome.test.ts`:
  - `status: 'error'`, `exitCode: 1`, log zawierający `failed in broken.eval.yaml: Missing closing "quote …` → `level === 'error'`, `title` zawiera `exit 1`, `detail` zawiera `broken.eval.yaml`.
  - `status: 'error'`, `error: 'spawn opencode ENOENT'` → `detail` zawiera `ENOENT`.
  - `status: 'done'`, log zawierający `invalid spec skipped: broken.eval.yaml` → `level === 'warning'`, `title` zawiera `skipped`.
  - `status: 'done'`, log bez takich linii → `level === 'ok'`.
  - `status: 'cancelled'` → `level === 'warning'`.
- [ ] **Krok 2 — test pada.** `pnpm --filter agent-eval test -- tests/dashboard/job-outcome.test.ts` → FAIL (plik nie istnieje).
- [ ] **Krok 3 — implementacja.** `lib/job-outcome.ts`: wybierz z logu pierwszą linię pasującą do `/failed in .*\.eval\.ya?ml|invalid spec skipped|no valid eval specs|Error:|error:/i`; jeśli żadnej — ostatnią niepustą linię logu; `job.error` ma pierwszeństwo nad logiem. `title`: `Run failed (exit N)` / `Run failed` / `Run finished, but N spec file(s) were skipped` / `Run cancelled`.
- [ ] **Krok 4 — test przechodzi.** Ten sam test → PASS.
- [ ] **Krok 5 — UI.** W `app/run/page.tsx` dodaj banner (czerwony dla `error`, bursztynowy dla `warning`) pod nagłówkiem: tytuł, `detail`, przycisk „Show the log" rozwijający `<pre>` z ostatnimi 2000 znakami `job.log` oraz — gdy `runIds.length > 0` — istniejący przycisk „View N new runs" (bez zmian). **Nie renderuj ponownie `JobMonitor` na tej stronie** — powtórzenie paska postępu przy włączonym zadaniu to regresja #49; banner to osobny, zwarty blok (wzór: istniejący blok `voiceJob`).
- [ ] **Krok 6 — testy dashboardu.** `pnpm --filter agent-eval test -- tests/dashboard/` → PASS (istniejące testy nietknięte).
- [ ] **Krok 7 — commit.** `git add packages/agent-eval/src/dashboard/lib/job-outcome.ts packages/agent-eval/src/dashboard/app/run/page.tsx packages/agent-eval/tests/dashboard/job-outcome.test.ts && git commit -m "fix(dashboard): show why a run failed instead of going silent"`

### T3 — mapa pokazuje pominięte specy

**Pliki:** `packages/agent-eval/src/dashboard/lib/atlas-client.ts` (typ `MapPayload`), `packages/agent-eval/src/dashboard/app/map/page.tsx`.
**Interfejs:** `MapPayload` dostaje `warnings?: string[]` (serwer już je wysyła — `app/api/map/route.ts:65`).

- [ ] **Krok 1 — typ.** W `lib/atlas-client.ts` dodaj `warnings?: string[]` do `MapPayload` z komentarzem, że to ostrzeżenia serwera (pomijane specy, niedostępna baza), nie ostrzeżenia lintu.
- [ ] **Krok 2 — render.** Na mapie pokaż listę `payload.warnings` (kolor `#fbbf24`, styl jak `sessions/page.tsx:744`), nad mapą, nie w środku. Uwaga: strona ma dwa źródła payloadu (fetch `/api/map` i zdarzenie SSE `graph`); SSE nie niesie warningów → przy `setPayload` z SSE nie kasuj istniejących warningów (scalaj tylko `graph`/`runtime`).
- [ ] **Krok 3 — weryfikacja ręczna.** `pnpm --filter agent-eval-dashboard build` → OK; dashboard z projektem zawierającym zepsuty spec → na mapie widać `invalid spec skipped: …`.
- [ ] **Krok 4 — commit.** `git add packages/agent-eval/src/dashboard/lib/atlas-client.ts packages/agent-eval/src/dashboard/app/map/page.tsx && git commit -m "fix(dashboard): show the invalid specs the map skipped"`

## Własność plików
`packages/agent-eval/src/cli/run.ts`, `packages/agent-eval/tests/cli/run-invalid-spec.test.ts` (nowy), `packages/agent-eval/src/dashboard/lib/job-outcome.ts` (nowy), `packages/agent-eval/tests/dashboard/job-outcome.test.ts` (nowy), `packages/agent-eval/src/dashboard/app/run/page.tsx`, `packages/agent-eval/src/dashboard/lib/atlas-client.ts`, `packages/agent-eval/src/dashboard/app/map/page.tsx`, ten brief.

## Weryfikacja
```bash
pnpm install && pnpm build && pnpm typecheck && pnpm test
pnpm --filter agent-eval-dashboard exec tsc --noEmit
```
Dodatkowo, ręcznie w dashboardzie (repo nie ma testów komponentów React — logika jest w `lib/` i testowana jednostkowo):
1. Projekt z jednym zepsutym i jednym dobrym specem → **Run evals** → banner „Run finished, but 1 spec file(s) were skipped", poprawny spec przechodzi, w Runs jest jeden run.
2. Katalog z samym zepsutym speccem → **Run evals** → czerwony banner „Run failed (exit 1)" z nazwą pliku i przyciskiem „Show the log".
3. Ten sam projekt na mapie → widoczny warning „invalid spec skipped: …".

Kryterium akceptacji z issue: „użytkownik dostaje informację o problemie, a poprawne evale się uruchamiają" — spełnione, gdy T1 i T2 są zielone.

## Status

**Gałąź:** `fix/issue-57-run-error-visibility` · **Commity:** `95a9a46` (T1 CLI), `6f820c1` (T2 dashboard – wynik zadania), `2e71033` (T3 dashboard – mapa).

**Zrobione:**
- T1 — `run` używa `loadEvalSpecEntries` zamiast `loadEvalSpecs`; zepsute pliki są pomijane z ostrzeżeniem na stderr i w podsumowaniu, poprawne spece się wykonują; gdy nie da się sparsować żadnego pliku → exit 1 z listą plików. Kod wyjścia 0 przy pominiętym zepsutym speccu (decyzja właściciela).
- T2 — nowy `src/dashboard/lib/job-outcome.ts` + banner na stronie Run (czerwony dla błędu z exit code i przyczyną, bursztynowy dla pominiętych speców, log w `<pre>` po kliknięciu). `JobMonitor` nie jest renderowany ponownie — regresja #49 nie wraca.
- T3 — `MapPayload.warnings` + `mergeMapPayload` (SSE nie gubi warningów z pierwszego pobrania) + lista warningów nad mapą.

**Weryfikacja (2026-11-05, macOS, Node 25.5.0, pnpm 11.1.1):**
- `pnpm build` → 3 pakiety OK; `pnpm typecheck` → 3 pakiety OK; `pnpm --filter agent-eval-dashboard exec tsc --noEmit` → OK; `pnpm --filter agent-eval-dashboard build` → OK.
- `pnpm test` → llm-providers 58 ✓, atlas 229 ✓ (+1 skip), **agent-eval 1237 ✓ (+3 skip)** — było 1226, dodano 11 (3 × `run-invalid-spec`, 5 × `job-outcome`, 3 × `map-payload`).
- Smoke realnym binarnym CLI (tempowy projekt, stub `opencode` na PATH): zdrowy spec `1/1 passed`, `⚠ 1 spec file(s) skipped as invalid: evals/broken.eval.yaml`, **exit 0** — przed zmianą ten sam scenariusz kończył się exit 1 bez żadnego runu.

**Pominięte (do ręcznej weryfikacji w przeglądarce):** banner na stronie Run i lista warningów na mapie — repo nie ma infrastruktury testów komponentów React (brak `@testing-library` w `agent-eval-dashboard`), logika jest wyciągnięta do `lib/` i pokryta testami jednostkowymi, ale sam render sprawdzony tylko `tsc` + build. Do zrobienia przy najbliższym uruchomieniu dashboardu: projekt z jednym zepsutym i jednym dobrym specem → Run evals → banner „Run finished, but 1 spec file(s) were skipped" i jeden run w Runs; katalog z samym zepsutym speccem → czerwony banner „Run failed (exit 1)".

**CI (2026-11-05, PR #59):** ubuntu Node 22 ✓, ubuntu Node 24 ✓, `next build (dashboard)` ✓; **windows Node 22 i 24 ✗ — 3 testy, wszystkie obce i pre-existing**: `tests/dashboard/db-schema.test.ts` („initDatabase is idempotent"), `tests/runner/isolation.test.ts` („R8: worktree list comparison … macOS /var → /private/var") i `tests/verify/verify.test.ts` („--changed picks eval files …"). Te same 3 testy padały na `main` (run 40334543274, 2026-10-26 — wszystkie 5 jobów czerwonych; CI jest czerwone na `main` od 26.10). Test z tego briefu (`tests/cli/run-invalid-spec.test.ts`) na Windows przechodzi: 4 testy, 1 pominięty (część wymagająca działającego runnera — patrz niżej).

**Odkryte przy okazji, poza zakresem tego zadania:** `src/runner/cli-runner.ts:20,29` odpala `opencode.cmd` przez `execFile`, a Windows odrzuca `.cmd` bez shella (`EINVAL`) — repo ma to już udokumentowane w `src/runner/opencode-bin.ts` i obsługuje w `spawnArgv` (`src/runner/process.ts:30`), ale CLI runner tego nie używa. Skutek: `agent-eval run --runner cli` nie działa na Windows (każdy przypadek kończy się błędem spawna). Do naprawy osobnym zadaniem — ścieżka `spawnArgv`/`runTimedProcess` zamiast `execFile`.

