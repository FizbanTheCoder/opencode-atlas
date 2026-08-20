# agent-eval — Next Steps

## Priority 1: Runner — Agent Definition Loading

Problem: OpenCode API `agent` field w session create nie ładuje automatycznie definicji agenta. Runner musi sam załadować `.opencode/agents/<agent>.md` i dołączyć do promptu.

**Status**: Zaimplementowane ale nie przetestowane — agent timeout z pełną definicją (13KB kontekstu).

- [ ] Przetestować z mniejszym agentem (np. test-wizard-gauge-validator zamiast test-wizard)
- [ ] Dodać opcję `--model` do CLI run żeby wybrać szybszy/tańszy model
- [ ] Rozważyć truncation kontekstu agenta — ładować tylko kluczowe sekcje zamiast pełnego pliku
- [ ] Sprawdzić czy OpenCode API ma endpoint do bezpośredniego uruchomienia agenta z jego definicją (nie tylko nazwą)

## Priority 2: CLI — projekt-agnostyczny setup

Problem: `agent-eval run` musi być uruchamiany z katalogu projektu testowanego (weles-js), bo OpenCode tworzy sesje w kontekście cwd.

- [ ] Dodać opcję `--project-dir` / `--cwd` do `agent-eval run` — nadpisuje cwd
- [ ] Dodać opcję `--evals-dir` do `agent-eval run` — ścieżka do eval spec'ów (domyślnie `./evals`)
- [ ] Umożliwić `agent-eval.config.yaml` w projekcie testowanym (nie tylko w agent-eval repo)
- [ ] Dodać do `agent-eval init` opcję `--dir <path>` — inicjalizuj w innym katalogu

## Priority 3: Dashboard — wiring danych

- [ ] Overview page — podłączyć do `/api/agents` (zrobione, działa)
- [ ] Runs page — naprawić field names (zrobione)
- [ ] Run detail page — przetestować z prawdziwymi danymi, sprawdzić trace viewer
- [ ] Compare page — przetestować z dwoma runami
- [ ] Trends page — przetestować z danymi wielodniowymi (potrzeba runów z różnych dni)
- [ ] Map page — dodać `--project-dir` query param z configa zamiast cwd
- [ ] Dodać invocation heatmap do overview

## Priority 4: Assertions — tuning

- [ ] `guideline-check` — podłączyć do OpenCode LLM (teraz auto-pass stub)
- [ ] `agents-md-check` — podłączyć do OpenCode LLM (teraz auto-pass stub)
- [ ] `llm-judge` — podłączyć do OpenCode LLM (teraz auto-pass stub)
- [ ] `invocation` — przetestować z prawdziwym trace (tool calls z OpenCode events)
- [ ] Regex `(?i)` fix — zrobione, sprawdzić inne flagi (`(?m)`, `(?s)`)

## Priority 5: Generator — AI test cases

- [ ] Przetestować `agent-eval generate --agent test-wizard --dir <weles-js-path>`
- [ ] Dodać smart truncation definicji agenta (tylko sekcje z phaases/contracts/stop conditions)
- [ ] Dodać `--categories` flag (happy-path, edge-case, constraint-enforcement)
- [ ] Generować eval spec'e z `guideline-check` assertions automatycznie

## Priority 6: Publish & CI

- [ ] Push do GitHub: `https://github.com/FizbanTheCoder/agent-eval`
- [ ] Dodać GitHub Actions workflow: `npm test` na push
- [ ] Dodać `npx agent-eval` jako global CLI (npm publish)
- [ ] Dodać Jenkinsfile example do README
- [ ] Dodać `.npmrc` / scope config jeśli potrzebne

## Priority 7: Advanced features

- [ ] Invocation tracking z OpenCode events — parsować tool calls z response parts
- [ ] Cost tracking per subagent — zbierać koszt per delegacja
- [ ] Session management — reużywać sesje między test case'ami (opcjonalnie, oszczędza czas)
- [ ] Parallel test execution — `--parallel N` odpalanie wielu test case'ów równolegle
- [ ] Export — `agent-eval export --format csv/json` do analizy zewnętrznej
- [ ] Webhooks — notify on regression (Slack, email)

## Znane problemy

1. **cwd switching** — `process.chdir()` w runner może nie działać z fetch() (async context). Alternatywa: spawnować osobny process do tworzenia sesji.
2. **Agent definition size** — test-wizard.md ma 13KB, powoduje timeout z tańszymi modelami. Potrzebna strategie truncation.
3. **Stare runy w DB** — 3 runy z broken runner (status: error, 0 tokenów). Dodać `agent-eval prune` do czyszczenia.
4. **Dashboard DB path** — API routes czytają z `AGENT_EVAL_DB` env var lub domyślnie `agent-eval.db` w cwd dashboardu (nie projektu). Potrzebna lepsza konfiguracja.
5. **gauge-code-guard skill test** — `skill_approves_good_code` zawsze fail bo LLM mimo braku problemów nadal wspomina słowo "violation" w kontekście "no violations found".
