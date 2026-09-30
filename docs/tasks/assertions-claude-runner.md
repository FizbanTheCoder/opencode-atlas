# S7 — agent-eval: rozwinięcie typów asercji + runner Claude Code

Monorepo, pakiet `packages/agent-eval`, branch `feat/assertions-claude-runner`. Decyzja D-10 (2026-09-30): **własne**
typy asercji (openevals tylko jako wzorzec promptów, bez zależności LangChain — `docs/research/openevals.md`), narzędzie ma
być w pełni funkcjonalne dla agentów **OpenCode, GitHub Copilot i Claude Code**. Start po merge S5a (żeby nie kolidować
w `src/cli/run.ts`).

## Kontekst
- Asercje: `src/assertions/{engine,contains,regex,schema,llm-judge,judge,trajectory,guideline-check,invocation,file-*,custom}.ts`,
  typy w `src/types.ts` (`AssertionDef`, `AssertionResult`, `TraceEntry`), katalog w `README2.md` §5 (12 typów).
- Sędzia: `OpenCodeJudge` (`src/assertions/judge.ts`) gada z `opencode serve`; `extractJson` toleruje płoty ```json.
- Runnery: `src/runner/{opencode-cli-runner,opencode-runner,copilot-cli-runner,backends,trace-parse}.ts`; wybór w
  `src/cli/run.ts` (`--runner opencode|copilot|all|cli`). Uwaga z 2026-09-30: `--attach` do `opencode serve` wisi na
  Windows (OpenCode 1.18.33) — domyślny config ma `server` zakomentowany; standalone `opencode run --format json` działa
  (greeter 1/1, orchestrator 1/1 z `used_agents: [calc-helper, orchestrator]`).

## Własność plików
- `src/assertions/trajectory-judge.ts`, `src/assertions/trajectory-messages.ts` (adapter `TraceEntry[] → messages`),
  `src/assertions/prompts/*.ts` (prompty wg wzorca openevals: trajectory accuracy, correctness, plan adherence, laziness),
  `src/assertions/engine.ts` (rejestracja nowych typów), `src/eval/spec-loader.ts` (Zod dla nowych typów),
  `src/runner/claude-cli-runner.ts` (nowy), `src/runner/backends.ts` (`claude`), `src/cli/run.ts` (tylko gałąź wyboru
  runnera), `src/types.ts` (addytywnie), testy lustrzane, `README2.md` (nowe typy), `README.md` (runner Claude)

## Zakres
1. **`trajectory-judge`** — LLM ocenia całą trajektorię (kroki, wywołania narzędzi, delegacje do subagentów, odczyty/
   zapisy plików) względem `rubric` i opcjonalnej `reference` (lista oczekiwanych kroków); wynik `{score 0–1, pass,
   reason, violations[]}` przez istniejącego sędziego; adapter buduje kompaktową transkrypcję (nie ucinaj `input` do 200
   znaków jak w `guideline-check`; limituj całość do N tokenów z priorytetem dla `subagent` i `file_write`).
2. **`delegation`** — asercja strukturalna na trace: `expect_delegations: [{from, to, min?, max?}]`, `forbid_delegations`;
   źródło: `TraceEntry.type === "subagent"` + `agent` nadrzędny. Komunikat błędu wypisuje faktyczne pary.
3. **`no-forbidden-writes`** — `forbid_paths: [glob]` na `file_write` z trace (spójne z `deniedWrites` atlasu: domyślnie
   pobierz `meta.deniedWrites` agenta z grafu atlasu przez `opencode-atlas`, jeśli spec nie podaje listy).
4. **`atlas-consistency`** — asercja, która porównuje trace z grafem atlasu: każde wywołanie subagenta/skilla/skryptu
   musi mieć statyczną krawędź (`delegates-to`/`uses-skill`/`runs-script`) od agenta; brak = fail z listą (to
   „runtime-undeclared-call" na poziomie pojedynczego testu).
5. **Runner Claude Code**: `claude -p "<prompt>" --output-format stream-json --verbose [--allowedTools …]
   [--permission-mode …]` w `cwd` projektu; parsowanie zdarzeń stream-json (`assistant`/`tool_use`/`tool_result`,
   `Task` = subagent, `Read`/`Write`/`Edit` = file_read/file_write) do `TraceEntry[]`; tokeny i koszt z końcowego
   zdarzenia `result`; agent z `.opencode/agents/<x>.md` inlinowany do promptu jak w trybie subagent (Claude Code nie zna
   `.opencode/`) — albo, jeśli projekt ma `.claude/agents/<x>.md`, użyć `--agent`. `--runner claude`, `all` obejmuje
   claude tylko gdy `claude` jest w PATH. Sprawdź `claude --help` na tej maszynie przed implementacją; nie zgaduj flag.
6. Testy: każdy nowy typ asercji na spreparowanym `TraceEntry[]`; runner Claude z nagranym stream-json (fixture), bez
   sieci; jeden test integracyjny opcjonalny pod `AGENT_EVAL_LIVE=1`.

## Ręczny test
`examples/orchestrator-project` + nowy spec z `delegation` i `trajectory-judge`; `--runner claude` na `examples/greeter-project`.

## Status
_(uzupełnia wykonawca)_
