# S23 — Zakres `declared-never-invoked` i wiele baz w `export-atlas`

Monorepo, branch `feat/never-invoked-scope`. Backlog `docs/PLAN-next.md` §3, wnioski 3 i 4 z S17.

## Problem (weles-js, dane z S17)
1. Z 44 informacji `declared-never-invoked` („no data yet”) **36 dotyczyło krawędzi skrypt→skrypt** (`tests/gauge-ts/**`,
   `.ai-guardrails/**`) i plik instrukcji→skrypt (`AGENTS.md`). Żaden eval ich nie wywoła — to struktura kodu, nie obietnica
   promptu — a zaśmiecały raport i tile'e.
2. `export-atlas` czytał jedną bazę. Runy historyczne weles-js (9 runów z 2026-09, w starej bazie
   `C:/Users/lzie2/src/agent-eval/agent-eval/agent-eval.db`) wypadły z okna, więc wróciły „zielone" evale, które w
   rzeczywistości padały (`test-wizard-runner`, `api-testing-patterns`).

## Zmiany
- **atlas `overlay.ts`**: `declared-never-invoked` tylko dla źródeł `agent` / `skill` / `command` (`CALL_SOURCE_KINDS`);
  pozostałe krawędzie nie dostają ani issue, ani `meta.declaredNeverInvoked`. Dashboard (`atlas-client.ts`) tak samo.
- **`export-atlas --db <ścieżka>` jest powtarzalne** (`--db a --db b`; API: `db?: string | string[]`): runy ze wszystkich baz
  są scalane, deduplikowane po `runId` i sortowane od najnowszego; baza bez runów projektu tylko ostrzega
  („no runs recorded for … in <db>”); nieznany projekt = błąd wymieniający wszystkie bazy; wydruk `db:` pokazuje podział
  `runs: 19 + 9` i „duplicates merged". Jedna baza działa jak dotąd.

## Własność plików
`packages/atlas/src/core/overlay.ts`, `packages/atlas/tests/overlay.test.ts`, `packages/atlas/README.md`,
`packages/agent-eval/src/cli/export-atlas.ts`, `src/dashboard/lib/atlas-client.ts`, `tests/cli/export-atlas.test.ts`, README, ten brief.

## Weryfikacja
```bash
pnpm build && pnpm typecheck && pnpm test
agent-eval export-atlas --project <weles> --evals-dir C:/Users/lzie2/src/weles-evals/evals \
  --db <baza-glowna> --db C:/Users/lzie2/src/agent-eval/agent-eval/agent-eval.db --branch all --out out/rt.json
```

## Status

**Wykonane 2026-10-02, branch `feat/never-invoked-scope`.** Testy: atlas 214, agent-eval 659 (+1 każdy); build, typecheck,
dashboard `tsc` czyste. Żadne istniejące oczekiwanie nie wymagało zmiany.

### weles-js, dwie bazy (główna + stara)
| | S22 (jedna baza) | S23 (dwie bazy + zakres reguły) |
|---|---|---|
| runy w oknie | 19 | **28** (19 + 9, 0 duplikatów) |
| `eval-failing` | 2 | **4** (wracają `test-wizard-runner` i `api-testing-patterns`) |
| `declared-never-invoked` info | 57 | **20** (źródła: 16 agentów, 4 skille; 0 skryptów/plików instrukcji) |
| `declared-never-invoked` warning | 13 | 13 |

### Uwagi
- Cztery failing to teraz uczciwy obraz: dwa nowsze z S17 (`shared/gauge-spec-validator` 4/6, `test-wizard-composer`) i dwa
  starsze, które poprzedni eksport gubił.
- weles-js: w trakcie sesji pojawił się nowy commit autora repo (`bfa799a`, „Extend solution by questmaster") — skan
  `weles.json` użyty do porównań jest sprzed niego; liczby węzłów mogą się różnić po ponownym skanie.
