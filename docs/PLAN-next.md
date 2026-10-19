# Plan kontynuacji — opencode-atlas (stan na 2026-10-01, 15:00)

> **Uwaga (2026-10-19): ten dokument opisuje stan z 1 października (tag `v0.9.6`) i NIE jest już aktualny.** Od tego czasu doszły m.in.:
> analiza sesji (reguły, porady o oszczędnościach, eksport ZIP, brakujące subagenty), dodatek **Voice** (`docs/voice-addon.md`),
> `agent-eval verify` + skill dla OpenCode, **dźwięk w evalach** (`audio`, `audio_agent`, odtwarzanie w Runs), obsługa **OpenCode 2**,
> poprawki świeżej instalacji Windows/Linux. Aktualny stan: tagi (`git tag`, ostatni `v0.23.1`), `README.md`, `docs/SETUP.pl.md`
> (§12 — co i jak sprawdzono). Otwarte sprawy: plan GitHub / ochrona gałęzi `main`, płatności GitHub Actions (CI nie działa od 7.10),
> nazwy klienta w dokumentach, ujednolicenie numerów wersji, eksperyment `exp/voice-eval`. Poniższe backlogi S12+ zostawiono jako historię.

Ten plik jest **punktem wejścia do wznowienia pracy** (dla Ciebie, Claude Code, Codex, OpenCode, z tej lub innej maszyny).
Kolejność czytania: ten plik → `docs/PLAN-parallel.md` §0 (decyzje) i §1 (strumienie) → `docs/REPORT-2026-09-30.md` (fakty,
dziennik) → brief strumienia w `docs/tasks/`. Zasady pracy: `docs/tasks/README.md`.

---

## 1. Punkt startu

| | |
|---|---|
| Repo | `https://github.com/FizbanTheCoder/opencode-atlas` (prywatne), lokalnie `C:/Users/lzie2/src/fizban_open_code_visualization` |
| Ostatni stabilny stan | tag **`v0.9.6`** (main, 2026-10-02) — S1–S15, S17, S18, S22, S23 zmergowane; CI zielone na `main`; evale weles-js w `C:/Users/lzie2/src/weles-evals` (osobne repo git, lokalne) |
| Pakiety | `packages/atlas` (CLI `atlas`), `packages/agent-eval` (CLI `agent-eval` + dashboard Next.js), `packages/llm-providers` (biblioteka) |
| Testy na `v0.9.3` | llm-providers 55 · atlas 218 · agent-eval 670 (+4 skipped na Windows, +3 na Linuksie) · dashboard `tsc` czysty · `next build` OK — to samo liczy CI na Ubuntu i Windows |
| Tożsamość commitów | **tylko** `Leszek Zieliński <leszek.zielinski@aol.com>` (FizbanTheCoder); repo-lokalny `git config` już ustawiony; w nowym klonie ustaw ręcznie |
| Zakazane | `C:/Users/lzie2/src/1und1` (weles-js) — tylko odczyt; dashboard uruchamiać z `AGENT_EVAL_READONLY_PATHS=C:/Users/lzie2/src/1und1` |
| Poświadczenia LLM | domyślnie: atlas `enrich`/`group-suggest` → OpenCode (harness, D-13), agent-eval `runner/judge/generate` → OpenCode (harness, `auth.json`); `providers list` pokazuje stan; od S13 `generate` też idzie przez bibliotekę (bez `opencode serve`) |

Projekty testowe: `packages/agent-eval/examples/*-project` (greeter, orchestrator, calculator, writer, gauge-skill),
`packages/atlas/fixtures/{gauge-wizard,synthetic}`, realny: weles-js (odczyt). Baza runów: `packages/agent-eval/agent-eval.db`
(gitignored; zawiera runy z 2026-09-30/10-01).

## 2. Checklista wznowienia (10 minut)

```bash
git clone https://github.com/FizbanTheCoder/opencode-atlas.git && cd opencode-atlas      # lub: git pull
git config user.name "Leszek Zieliński" && git config user.email "leszek.zielinski@aol.com"
pnpm install && pnpm build && pnpm test                                                   # 3 pakiety
cd packages/atlas && node bin/atlas.js lint fixtures/gauge-wizard && node bin/atlas.js providers list
cd ../agent-eval && node bin/agent-eval.js run --project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --runner opencode
AGENT_EVAL_READONLY_PATHS=C:/Users/lzie2/src/1und1 node bin/agent-eval.js dashboard --prod --port 3003    # http://127.0.0.1:3003/map  (--prod: płaska pamięć, S15)
```
Jeśli coś z tego nie przechodzi, to pierwszy punkt pracy (patrz §6 pułapki).
**Wymagany Node ≥ 22.13** (pnpm 11 z `packageManager`); Node 20 nie uruchomi `pnpm install`.

Praca z workerami (Herdr): `herdr worktree create --workspace <ws-main> --branch feat/<x> --base main --path C:/Users/lzie2/src/atlas-wt/<x> --label atlas:<x> --no-focus`
→ `herdr agent start atlas-<x> --kind claude --pane <pane>` → `herdr agent prompt atlas-<x> "<prompt z docs/PLAN-parallel.md §5>"`
→ jeśli `agent_prompt_stalled`: `herdr agent send-keys atlas-<x> enter`. Po zakończeniu worker zostawia Status w briefie;
integrator merguje (`git merge --no-ff`), buduje, testuje, taguje, pushuje, usuwa worktree (`herdr worktree remove --workspace <id> --force`).
Nie uruchamiaj więcej niż 3 workerów naraz (pamięć; wczoraj 3 Claude + dashboard zjadły 28 GB) i nie używaj `herdr agent wait` w tle.

## 3. Backlog — kolejne strumienie (priorytet malejąco)

| ID | Zadanie | Dlaczego teraz | Rozmiar | Brief |
|---|---|---|---|---|
| ~~S12~~ | ✅ **zmergowane 2026-10-01 (v0.6.1, dogrywka v0.6.2: better-sqlite3 13 — Node 24.19+ abortował workera vitest)** — CI: Ubuntu+Windows × Node **22/24** (nie 20: pnpm 11 wymaga ≥ 22.13), `next build`, smoke CLI; `map-perf` budżety tylko lokalnie, `db-schema` z `mkdtemp`+`close` | PR #1; 3 biegi do zielonego | S | `docs/tasks/ci.md` |
| ~~S13~~ | ✅ **zmergowane 2026-10-01 (v0.7.0)** — generator na `llm-providers` (`--provider/--model`, schemat JSON, raport odrzuconych elementów), `@opencode-ai/sdk` usunięte | żywy test: greeter, 7 przypadków, 0,05 USD | S | `docs/tasks/generator-providers.md` |
| ~~S14~~ | ✅ **zmergowane 2026-10-02 (v0.9.3)** — Mermaid (parser), d2 (kompilacja → SVG, błąd `$` naprawiony), Obsidian (struktura sejfu); Obsidian jako GUI/Dataview nie otwierany | `docs/tasks/render-validation.md` | S | — |
| ~~S15~~ | ✅ **zmergowane 2026-10-02 (v0.9.2)** — SSE bez backpressure naprawione, limity logów, cache runtime, `dashboard --prod` budujące na żądanie; **dev rośnie, prod jest płaski (250→320 MB)** → długo działający dashboard = `--prod` | `docs/tasks/dashboard-memory.md` | M | — |
| **S16** | Live-testy dostawców z kluczami: Anthropic, OpenRouter, OpenCode Zen (po ustawieniu kluczy przez Ciebie); keyring systemowy (Windows Credential Manager) jako źródło `credential.kind: "keyring"` | dziś tylko mocki; keyring odłożony w S11 | M | do napisania |
| ~~S17~~ | ✅ **zmergowane 2026-10-01 (v0.8.0)** — `C:/Users/lzie2/src/weles-evals` (15 stubów + kopia 10 speców), 23 runy w kopiach, overlay: 23/23 (stuby!), 5 delegacji zaobserwowanych, 0 undeclared, 2 failing; dashboard `evalsDir` per projekt | wnioski w `docs/tasks/weles-evals.md` → S22, S23 | M | `docs/tasks/weles-evals.md` |
| ~~S18~~ | ✅ **zmergowane 2026-10-02 (v0.9.6)** — `weles-evals/atlas.config.mjs` (grupy gauge/shared/coordination/coding), `atlasConfig` w rejestrze dashboardu, `group-mismatch` z konfiguracji = decyzja; weles-js 2 warningi → 0 | `docs/tasks/weles-groups.md` | S | — |
| **S19** | Budżety i alerty kosztów (kafelek usage → progi per narzędzie/rola, `providers usage --since`, ostrzeżenie w CLI przy przekroczeniu) | naturalne rozwinięcie rejestru użycia z S11 | M | do napisania |
| **S20** | Publikacja: `CHANGELOG.md` z tagów, wersje pakietów (`0.6.0`), `npm pack`/`npx` dla `atlas`, decyzja o upublicznieniu repo | wygoda użycia poza tą maszyną | S | do napisania |
| S21 | Faza 5 z planu produktu: overlay runtime z sesji OpenCode (nie tylko z runów agent-eval) — research `~/.local/share/opencode` / `opencode serve` API | poszerza prawdę runtime o codzienną pracę, nie tylko evale | L | research najpierw |
| ~~S22~~ | ✅ **zmergowane 2026-10-02 (v0.9.0)** — stan `stub` (tag `stub` na wszystkich przypadkach speca): kolumna `(+N stub)`, fiolet kropkowany, `eval-coverage-stub` info, never-invoked ze stubu = info; weles-js 100 % → 34,8 % (+15 stub) | `docs/tasks/stub-coverage.md` | S | — |
| ~~S23~~ | ✅ **zmergowane 2026-10-02 (v0.9.1)** — never-invoked tylko dla agent/skill/command, `export-atlas --db` powtarzalne (weles-js: 57 → 20 info, 28 runów z dwóch baz) | `docs/tasks/never-invoked-scope.md` | S | — |
| **S24** | Analiza sesji OpenCode: zakładka **Sessions** + `agent-eval sessions …` — problemy (JSON zamiast odpowiedzi, pętle, błędy, spalone tokeny), etap/agent/struktura, nawroty między sesjami, drafty evali z ustaleń | 🚧 gałąź `feat/session-analysis` (PR) | `docs/tasks/session-analysis.md` |

Drobne (bez strumienia, 15–30 min każde): `RenderOptions` + `svg`/`fence` (uwaga S1); wspólny helper `readInstructionPatterns`
(scanner vs watcher, uwaga S2/S4); próg confidence dla `group-mismatch` (uwaga S9); `atlas lint <graph.json>` powinien
lintować plik, nie skanować (dziś przyjmuje tylko katalog); w `docs/conventions.md` dopisać D18 i reguły S5b/S10.

## 4. Decyzje do podjęcia przez Ciebie (nie blokują S12–S15)

| # | Pytanie | Rekomendacja (zasada: najwięcej wglądu dla architekta) |
|---|---|---|
| ~~D-13~~ | ✅ **Zdecydowane 2026-10-02: OpenCode jako domyślny dostawca `enrich`** (Anthropic przez `--provider anthropic`/plik; `ATLAS_MODEL` wciąż wiąże Anthropic, gdy dostawca nie wybrany). Koszt harnessu ~0,035 USD/plik na modelu domyślnym OpenCode — dla dużych projektów ustaw tańszy model | v0.9.5 |
| D-14 | Czy pokrycie *pośrednie* ma liczyć się do procentu w kafelku? | Nie — osobna liczba `indirect` (jak dziś); procent z własnych speców |
| D-15 | Nazwa agenta zagnieżdżonego w specach: `folder/name` (kanoniczna) czy krótka? | kanoniczna w nowych stubach, alias krótkiej zostaje; jedna linijka w README |
| D-16 | Upublicznić repo? | dopiero po S20 i przeglądzie `fixtures/` (klient zanonimizowany, ale sprawdź) |
| D-17 | Czy `declared-never-invoked` przy 0 runów ma być `info` czy wcale? | `info` (jak dziś) — widoczne, filtrowalne |

## 5. Checklista weryfikacji po każdym merge (integrator)

1. `pnpm install && pnpm build && pnpm typecheck && pnpm test` (root) + `npx tsc --noEmit` w `packages/agent-eval/src/dashboard`.
2. `atlas lint fixtures/gauge-wizard` i `atlas lint <weles-js>` (odczyt) — porównać liczbę i rodzaje sygnałów z poprzednim tagiem; każda zmiana musi mieć uzasadnienie.
3. Łańcuch e2e: `agent-eval export-atlas` (orchestrator example, `--branch all`) → `atlas overlay` → `atlas coverage --format md` → `calc-helper` = `indirect`.
4. Dashboard: start pod Turbopack, `GET /api/map?project=…&branch=all` → `{graph, runtime, summary}`, `/map` 200, `/settings/providers` 200, `POST /api/map/stub` na ścieżkę read-only → 403.
5. `git log --all --format='%ae%n%ce' | grep -c uics` → 0.
6. Tag `vX.Y.Z`, push `--tags`, wpis w dzienniku `docs/REPORT-*.md` (nowy plik per dzień: `REPORT-YYYY-MM-DD.md`), status w `docs/PLAN-parallel.md` §1.

## 6. Znane pułapki

- **Windows**: Bash w Claude Code może stracić PATH po wznowieniu sesji — używaj PowerShell; cudzysłów prosty w polskich cytatach („…") zamyka łańcuch w PowerShell; `spawn` binarek `.cmd` wymaga shima lub `cmd /c` (naprawione w `llm-providers`/`process.ts`).
- **Limity**: workerzy Claude i ta sesja dzielą limit użycia konta — przy 3 workerach limit wczoraj skończył się po ~1,5 h; workerzy wznawiają się sami po resecie, ale trzeba ich dopchnąć (`send-keys enter`) i sprawdzić `git status` w worktree.
- **Pamięć**: po pracy workerów zamykać ich worktree/workspace (`herdr worktree remove`), inaczej sesje Claude zostają w panelach.
- **Dashboard pisze pliki** (`/api/map/stub`) — zawsze z `AGENT_EVAL_READONLY_PATHS` albo `readOnly: true` w `agent-eval.projects.json`; incydent 2026-10-01 10:05 opisany w raporcie.
- **`dist/` nieaktualne** po merge: `pnpm build` w `packages/atlas` zanim użyjesz `node bin/atlas.js`; dashboard ładuje `opencode-atlas` z `dist/` — po przebudowie restart.
- **Baza runów** `agent-eval.db` jest lokalna i gitignored; `export-atlas --db <ścieżka>` pozwala wskazać inną (np. starą bazę z `C:/Users/lzie2/src/agent-eval/agent-eval`, tylko odczyt).
- **weles-js** zmienia gałęzie (dziś `fix/agents-subagents-connection`) — liczby w raportach odnoszą się do stanu z chwili skanu.
