# S22 — Stan `stub` w pokryciu evalami

Monorepo, branch `feat/stub-coverage`. Backlog `docs/PLAN-next.md` §3, wniosek 1 z S17: po 15 stubach mapa weles-js
pokazywała **23/23 (100 %)** pokrycia i 26 ostrzeżeń „dead declaration”, które były artefaktem promptu stubów („nie
deleguj, nic nie uruchamiaj”). Procent liczył pliki speców, nie sens testów.

## Semantyka (jedna dla atlasu i dashboardu)
- Spec jest **stubem**, gdy ma ≥ 1 przypadek i **każdy** przypadek ma tag `stub` (`isStubSpec` w agent-eval; tak generują
  `agent-eval init --from-opencode`, przycisk „Generate eval stub” i stuby S17). Producent (`export-atlas`) ustawia
  `evals.stub: true`, gdy **wszystkie** własne specy węzła są stubami; prawdziwy spec obok stubu kasuje flagę; węzły
  tylko pośrednie nigdy jej nie mają.
- `nodeEvalStatus` ∈ `covered | failing | stub | indirect | uncovered | none`; pierwszeństwo `failing > stub > covered`.
  `stub` **nie** liczy się do procentu (jak `indirect`), ma własną kolumnę `(+N stub)`, sekcje „STUB ONLY” / „◌ Stub only”,
  klasę `stub` w d2 (fiolet `#7C3AED`, kropkowana) / mermaid / obsidian (`eval_coverage: stub`, `eval_stub_nodes`).
- Nowa reguła **`eval-coverage-stub`** (info): „X has only a smoke stub (…) — proves the X can be invoked, not that it
  behaves; replace the stub prompt with a real scenario (it does not count as covered)”.
- **`declared-never-invoked`** ze źródła, które uruchomił tylko stub → **info** („only its smoke stub ran in …”),
  `meta.declaredNeverInvoked = false`; raport `neverInvoked` liczy tylko warningi. To samo w dashboardzie.
- Dashboard: `CoverageState 'stub'`, kolor `#c084fc`, kropkowana obwódka (`cov-stub`), kolumna i sekcja „Stub only” w
  CoveragePanel, badge „◌ stub only” i opis w NodePanel, kafelek Overview `N stub`, stat mapy, chip „include indirect/stub”
  (filtr „only uncovered” + chip pokazuje też stuby), legenda.

## Własność plików
atlas: `src/core/{model,overlay,coverage}.ts`, `src/render/{d2,mermaid,obsidian}.ts`, `src/cli/commands/{overlay,coverage}.ts`,
testy `overlay`, `coverage`, `overlay-cli`, `render-*-overlay` + 3 snapshoty, fixture `tests/fixtures/runtime.small.json`
(`agent:test-summoner` = stub bez runtime), README. agent-eval: `src/instrument/atlas-runtime.ts` (`isStubSpec`, `stub`,
`nodesStubOnly`), `src/cli/export-atlas.ts`, dashboard `lib/atlas-client.ts`, `components/map/{GraphCanvas,Legend,Filters,
CoveragePanel,NodePanel}.tsx`, `app/page.tsx`, `app/map/page.tsx`, testy `instrument/atlas-runtime`, `cli/export-atlas`,
`dashboard/map-{coverage,elements,filters,overlay}`, fixture `tests/dashboard/fixtures/runtime.small.json`, README.

## Weryfikacja
```bash
pnpm build && pnpm typecheck && pnpm test && pnpm --filter agent-eval-dashboard exec tsc --noEmit
# weles-js (S17 data): 8 own + 15 stub, 0 uncovered; never-invoked warnings 26 → 13
agent-eval export-atlas --project <weles> --evals-dir C:/Users/lzie2/src/weles-evals/evals --db <db> --branch all --out out/rt.json
atlas overlay out/weles.json out/rt.json --out out/weles.rt.json && atlas coverage out/weles.rt.json --format md --no-exit-code
```

## Status

**Wykonane 2026-10-02, branch `feat/stub-coverage`.** Testy: atlas **213** (+1), agent-eval **658** (+2), dashboard `tsc`
czysty, 3 snapshoty renderów zaktualizowane (diff przejrzany: tylko klasa/legenda/sekcje `stub` i zmiana stanu
`test-summoner` w fixture z `uncovered` na `stub`).

### weles-js po zmianie (te same runy co w S17)
| | przed (S17) | po (S22) |
|---|---|---|
| pokrycie | 23 / 23 (100 %) | **8 / 23 (34,8 %) (+15 stub)** — `agent=7/13+6s`, `skill=1/10+9s` |
| uncovered | 0 | 0 |
| `declared-never-invoked` warning | 26 | **13** (pozostałe to prawdziwe deklaracje orkiestratorów bez delegacji w ich realnych specach) |
| `declared-never-invoked` info | 44 | 57 (+13 „only its smoke stub ran”) |
| `eval-coverage-stub` | — | 15 (info) |

### Uwagi / otwarte
- Tag `stub` jest konwencją: stub bez tagu (ręcznie napisany, trywialny) nadal liczy się jako pokryty. Alternatywa
  (heurystyka po treści promptu) byłaby zgadywaniem — tag jest jawny i tani; `init --from-opencode` i przycisk w
  dashboardzie już go stawiają (S17 stuby też).
- 57 info `declared-never-invoked`: 36 to nadal krawędzie skrypt→skrypt (`tests/gauge-ts/**`) → **S23**.
- Przy okazji: dashboard na 3003 (główny checkout, `next dev`) miał 5,4 GB RSS po ~6 h (16 h działania, SSE) i
  spowalniał całą maszynę (1,4 GB wolne, `tsc` 3 h); zabity i uruchomiony od nowa jako proces odłączony
  (`Start-Process`, log w `%TEMP%\claude-dash-3003.*.log`) — twardy dowód na priorytet **S15**.
