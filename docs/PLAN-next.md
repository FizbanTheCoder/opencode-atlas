# Plan kontynuacji — opencode-atlas (stan na 2026-10-01, 15:00)

Ten plik jest **punktem wejścia do wznowienia pracy** (dla Ciebie, Claude Code, Codex, OpenCode, z tej lub innej maszyny).
Kolejność czytania: ten plik → `docs/PLAN-parallel.md` §0 (decyzje) i §1 (strumienie) → `docs/REPORT-2026-09-30.md` (fakty,
dziennik) → brief strumienia w `docs/tasks/`. Zasady pracy: `docs/tasks/README.md`.

---

## 1. Punkt startu

| | |
|---|---|
| Repo | `https://github.com/FizbanTheCoder/opencode-atlas` (prywatne), lokalnie `C:/Users/lzie2/src/fizban_open_code_visualization` |
| Ostatni stabilny stan | tag **`v0.9.0`** (main, 2026-10-02) — S1–S13, S17, S22 zmergowane; CI zielone na `main`; evale weles-js w `C:/Users/lzie2/src/weles-evals` (osobne repo git, lokalne) |
| Pakiety | `packages/atlas` (CLI `atlas`), `packages/agent-eval` (CLI `agent-eval` + dashboard Next.js), `packages/llm-providers` (biblioteka) |
| Testy na `v0.9.0` | llm-providers 55 · atlas 213 · agent-eval 658 (+4 skipped na Windows, +3 na Linuksie) · dashboard `tsc` czysty · `next build` OK — to samo liczy CI na Ubuntu i Windows |
| Tożsamość commitów | **tylko** `Leszek Zieliński <leszek.zielinski@aol.com>` (FizbanTheCoder); repo-lokalny `git config` już ustawiony; w nowym klonie ustaw ręcznie |
| Zakazane | `C:/Users/lzie2/src/1und1` (weles-js) — tylko odczyt; dashboard uruchamiać z `AGENT_EVAL_READONLY_PATHS=C:/Users/lzie2/src/1und1` |
| Poświadczenia LLM | domyślnie: atlas `enrich` → Anthropic (klucz **nieustawiony**), agent-eval `runner/judge/generate` → OpenCode (harness, `auth.json`); `providers list` pokazuje stan; od S13 `generate` też idzie przez bibliotekę (bez `opencode serve`) |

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
AGENT_EVAL_READONLY_PATHS=C:/Users/lzie2/src/1und1 node bin/agent-eval.js dashboard --port 3003    # http://127.0.0.1:3003/map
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
| **S14** | Walidacja renderów: Mermaid parserem (`@mermaid-js/mermaid-cli` lub `mermaid` + jsdom w teście), instalacja `d2` (`scoop install d2`) i test SVG, otwarcie vaultu Obsidian + Dataview | rendery sprawdzone tylko strukturalnie | S | do napisania |
| **S15** | Pamięć dashboardu/watchera: profil `next dev` przy długim SSE na weles-js (6,5 GB 2026-09-30; **5,4 GB RSS po 16 h 2026-10-02** — maszyna z 1,4 GB wolnej, `tsc` 3 h), limit historii watchera, `close()` po rozłączeniu klienta, test obciążeniowy | ryzyko dla codziennego użycia — potwierdzone dwa razy | M | do napisania |
| **S16** | Live-testy dostawców z kluczami: Anthropic, OpenRouter, OpenCode Zen (po ustawieniu kluczy przez Ciebie); keyring systemowy (Windows Credential Manager) jako źródło `credential.kind: "keyring"` | dziś tylko mocki; keyring odłożony w S11 | M | do napisania |
| ~~S17~~ | ✅ **zmergowane 2026-10-01 (v0.8.0)** — `C:/Users/lzie2/src/weles-evals` (15 stubów + kopia 10 speców), 23 runy w kopiach, overlay: 23/23 (stuby!), 5 delegacji zaobserwowanych, 0 undeclared, 2 failing; dashboard `evalsDir` per projekt | wnioski w `docs/tasks/weles-evals.md` → S22, S23 | M | `docs/tasks/weles-evals.md` |
| **S18** | Grupy weles-js: `atlas.config.*` poza repo klienta (`--config`) z `groups: { openspec: ["opsx-*"] }`, decyzja o `gauge-*` (sygnały `group-mismatch` z S9) | zamyka 4 sygnały lintu realnym działaniem architekta | S | do napisania |
| **S19** | Budżety i alerty kosztów (kafelek usage → progi per narzędzie/rola, `providers usage --since`, ostrzeżenie w CLI przy przekroczeniu) | naturalne rozwinięcie rejestru użycia z S11 | M | do napisania |
| **S20** | Publikacja: `CHANGELOG.md` z tagów, wersje pakietów (`0.6.0`), `npm pack`/`npx` dla `atlas`, decyzja o upublicznieniu repo | wygoda użycia poza tą maszyną | S | do napisania |
| S21 | Faza 5 z planu produktu: overlay runtime z sesji OpenCode (nie tylko z runów agent-eval) — research `~/.local/share/opencode` / `opencode serve` API | poszerza prawdę runtime o codzienną pracę, nie tylko evale | L | research najpierw |
| ~~S22~~ | ✅ **zmergowane 2026-10-02 (v0.9.0)** — stan `stub` (tag `stub` na wszystkich przypadkach speca): kolumna `(+N stub)`, fiolet kropkowany, `eval-coverage-stub` info, never-invoked ze stubu = info; weles-js 100 % → 34,8 % (+15 stub) | `docs/tasks/stub-coverage.md` | S | — |
| **S23** | `declared-never-invoked` tylko dla źródeł agent/skill/command (krawędzie skrypt→skrypt i instruction-file→skrypt pomijane albo zebrane w jeden info) + opcja kilku `--db` / import starych runów w `export-atlas` | S17: 36 z 44 info to `tests/gauge-ts/**`, których żaden eval nie wywoła; stare runy weles-js zostały w drugiej bazie | S | do napisania |

Drobne (bez strumienia, 15–30 min każde): `RenderOptions` + `svg`/`fence` (uwaga S1); wspólny helper `readInstructionPatterns`
(scanner vs watcher, uwaga S2/S4); próg confidence dla `group-mismatch` (uwaga S9); `atlas lint <graph.json>` powinien
lintować plik, nie skanować (dziś przyjmuje tylko katalog); w `docs/conventions.md` dopisać D18 i reguły S5b/S10.

## 4. Decyzje do podjęcia przez Ciebie (nie blokują S12–S15)

| # | Pytanie | Rekomendacja (zasada: najwięcej wglądu dla architekta) |
|---|---|---|
| D-13 | Domyślny dostawca `enrich` w atlasie: Anthropic (klucz) czy OpenCode (harness, bez klucza)? | OpenCode jako domyślny harness (działa od razu u każdego, kto ma OpenCode), Anthropic jako opcja; `providers doctor` i tak pokazuje, co jest skonfigurowane |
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
