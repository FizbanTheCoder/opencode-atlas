# Windows: CLI runner nie działa, a CI jest czerwone od 2026-10-26

Gałąź `fix/windows-ci-and-cli-runner` · plan powstał 2026-11-05 na `main` @ `87e466a`.

## Problem

Job `build · typecheck · test (windows-latest)` jest czerwony **od 2026-10-26** — ostatni run na `main` (40334543274) ma wszystkie 5 jobów czerwonych. Trzy testy padają na Windows, a ubuntu i `next build (dashboard)` są zielone. Do tego `agent-eval run --runner cli` **nie działa w ogóle na Windows** — to nie było widoczne w CI, bo żaden test nie odpalał runnera CLI.

### Ustalenia (z logów CI na Windows, 2026-11-05)

| Test | Błąd | Przyczyna |
|---|---|---|
| `tests/dashboard/db-schema.test.ts` → „initDatabase is idempotent too" | `EBUSY` / `EPERM` przy `rmSync(tmpDir)` w `afterEach` | Test otwierał **drugie** połączenie do tej samej bazy i go nie zamykał — na Windows plik zostaje zablokowany, sprzątanie temp diru pada. Sam test przechodził; padał cleanup. |
| `tests/runner/isolation.test.ts` → „R8: worktree list comparison …" | `expected [ Array(1) ] to include 'C:\Users\RUNNER~1\AppData\Local\Temp\…'` | Porównanie ścieżek: `fs.realpathSync` (wersja JS) **zachowuje nazwę, z którą podano**, więc ścieżka podana jako 8.3 (`RUNNER~1`) zostaje krótka, a git raportuje tę samą katalog długą nazwą (`runneradmin`) → nigdy się nie zgadzają. |
| `tests/verify/verify.test.ts` → „--changed picks eval files …" | `expected false to deeply equal [ 'brand-new', 'search' ]` | **Produkcyjny bug**: `pathKey()` w `src/verify/select.ts` porównuje ścieżki przez `realpathSync` (JS) z tą samą wadą → `verify --changed` na Windows nie znajduje żadnego zmienionego pliku i zwraca „Nothing to verify". |
| — (brak testu) | `spawn EINVAL` | `src/runner/cli-runner.ts:20,29` odpala `opencode.cmd` przez `execFile`; Windows odrzuca `.cmd` bez shella. Repo ma to rozwiązane w `spawnArgv` (`src/runner/process.ts:30`) i używa go w pozostałych runnerach — CLI runner tego nie robił. |

## Zmiany

### T1 — CLI runner przez `spawnArgv` (produkcja)

**Pliki:** `packages/agent-eval/src/runner/cli-runner.ts`, test: `packages/agent-eval/tests/runner/cli-runner.test.ts` (nowy).

- [ ] `execFile` → `runTimedProcess` (czyli `spawnArgv`): `.js/.mjs/.cjs` idą przez node, `.cmd/.bat` na Windows przez `cmd /d /s /c`.
- [ ] Nowy override `AGENT_EVAL_CLI_BIN` (tak jak `AGENT_EVAL_OPENCODE_BIN`, `AGENT_EVAL_COPILOT_BIN`, `AGENT_EVAL_CLAUDE_BIN`) — bez niego runnera nie da się przetestować.
- [ ] Kod wyjścia ≠ 0 → błąd z kodem i stderr; handle zapisuje `exitCode` (wcześniej zawsze `undefined`).
- [ ] Testy: stub `.js` (bez bitu wykonywalności — musi iść przez node), stub na `PATH`, brakujący binarny.

### T2 — porównywanie ścieżek przez `realpathSync.native`

**Pliki:** `packages/agent-eval/src/verify/select.ts` (produkcja), `packages/agent-eval/tests/runner/isolation.test.ts` (test), `packages/agent-eval/tests/verify/verify.test.ts` (diagnostyka w asercji).

- [ ] `pathKey()` → `realpathSync.native(abs)` — kanonizacja przez system operacyjny, więc 8.3 i długa nazwa to ten sam katalog.
- [ ] Test R8: to samo w pomocniczych porównaniach (`worktreeList`, `headSha`).
- [ ] Asercja testu `--changed` pokazuje treść `problems`, gdy selekcja jest pusta (mówi *dlaczego*, a nie tylko `false`).

### T3 — zamknięcie drugiego uchwytu bazy w teście

**Plik:** `packages/agent-eval/tests/dashboard/db-schema.test.ts`.

- [ ] `const second = initDatabase(path); second.close();` — asercja `not.toThrow()` zostaje, ale uchwyt jest zamykany.

## Własność plików
`packages/agent-eval/src/runner/cli-runner.ts`, `packages/agent-eval/tests/runner/cli-runner.test.ts` (nowy), `packages/agent-eval/src/verify/select.ts`, `packages/agent-eval/tests/runner/isolation.test.ts`, `packages/agent-eval/tests/verify/verify.test.ts`, `packages/agent-eval/tests/dashboard/db-schema.test.ts`, ten brief.

## Weryfikacja

```bash
pnpm install && pnpm build && pnpm typecheck && pnpm test
pnpm --filter agent-eval-dashboard exec tsc --noEmit
```

**Lokalnie (macOS) te trzy testy przechodzą także przed poprawką** — wada jest windowsowa, więc rozstrzyga ją CI na `windows-latest`. Kryterium akceptacji: **job `build · typecheck · test (windows-latest, Node 22/24)` zielony**.

## Status

_(do uzupełnienia przez wykonawcę: gałąź, commity, wynik CI na Windows)_
