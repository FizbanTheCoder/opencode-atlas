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

**Wykonane 2026-10-01 (worker S7, Claude Code).** Branch `feat/assertions-claude-runner`, 5 commitów, bez merge/rebase `main`.
Ostatni commit kodu: `bf7c6d8` (docs); commit ze Statusem jest po nim.

### Co zrobione
1. **`trajectory-judge`** (`src/assertions/trajectory-judge.ts`, `trajectory-messages.ts`, `prompts/*`). Adapter `traceToMessages`
   (format openevals: tury `assistant` z `tool_calls` + `tool`) i `renderTrajectory` — transkrypt numerowany `[agent] delegate → x /
   read / write / tool`, pełne `input`/`output` dopóki mieszczą się w budżecie (`max_chars`, domyślnie 48 000 ≈ 12k tokenów); przy
   przekroczeniu `subagent` i `file_write` dostają do 2 000 znaków każdy, zwykłe kroki są wycinane ze środka z jawnym markerem
   „N ordinary steps omitted". Cztery rodziny promptów wg wzorca openevals (MIT, bez LangChain): `accuracy` (= TRAJECTORY_ACCURACY
   ± reference), `correctness`, `plan-adherence`, `laziness`; wybór przez `criteria`. Wynik `{score, pass, reason, violations[]}`
   przez istniejącego `Judge`/`extractJson`; `threshold` nadpisuje `pass` sędziego.
2. **`delegation`** (`src/assertions/delegation.ts`): `expect_delegations`/`forbid_delegations: [{from?, to, min?, max?}]` na wpisach
   `subagent`; `from` = `TraceEntry.parentAgent` (nowe pole, ustawia runner Claude z łańcucha `parent_tool_use_id`), inaczej agent
   główny runu; gdy w trace nie ma wpisów `subagent`, fallback na tool `task` (OpenCode). Komunikat zawsze wypisuje faktyczne pary
   (`orchestrator → calc-helper ×2`).
3. **`no-forbidden-writes`** (`src/assertions/no-forbidden-writes.ts`): własny glob→RegExp (`**`, `*`, `?`, `{a,b}`, wzorzec bez `/`
   dopasowuje basename jak gitignore), ścieżki relatywizowane do cwd runu; bez `forbid_paths` bierze `meta.deniedWrites` agenta
   z grafu atlasu (D16).
4. **`atlas-consistency`** (`src/assertions/atlas-consistency.ts`): każde wywołanie subagenta / skilla (odczyt `SKILL.md` w
   `.opencode|.claude/skills` albo tool `skill`) / skryptu (komenda shell wymieniająca ścieżkę skryptu z grafu) musi mieć statyczną
   krawędź `delegates-to`/`uses-skill`/`runs-script` od wołającego; `prose-only` (D-2 `mentions`) = fail, chyba że
   `allow_mentions: true`; `unknown-target` osobno; krawędzie `source: runtime` nie liczą się jako deklaracja. Graf budowany
   leniwie w `engine.ts` z `ctx.cwd` (raz na test case), albo wstrzyknięty (`ctx.graph`, testy).
5. **Runner Claude Code** (`src/runner/claude-cli-runner.ts`, `backends.ts`, gałąź w `cli/run.ts`). Flagi zweryfikowane na
   `claude --help` 2.1.286: `-p --output-format stream-json --verbose --no-session-persistence --permission-mode <m>
   [--allowedTools …] [--model …] [--agents <json>] [--agent <name>] <prompt>`. Brak flagi cwd → własny spawn w `config.cwd`
   (stdin zamknięte; `.cmd` przez `cmd /d /s /c` jak w `process.ts`). `.opencode/agents/**.md` → `--agents` (description + body,
   `model` tylko gdy to model Claude), primary przez `--agent` (sprawdzone na żywo: `--agent` wybiera agenta z `--agents`);
   `.claude/agents/<x>.md` w projekcie → tylko `--agent`. Parsowanie stream-json: `tool_use` `Task`/**`Agent`** (w 2.1.286
   narzędzie nazywa się `Agent`) → `subagent` (name = `subagent_type`, input = prompt, output = `task_notification.summary`,
   duration), `Read` → `file_read`, `Write/Edit/MultiEdit/NotebookEdit` → `file_write` (input = ścieżka), reszta `tool_call`
   (Bash → komenda); jeden `model_call` na `message.id`; tokeny i koszt z **ostatniego** `result` (tło subagenta daje drugą turę i
   drugi `result` z kumulatywnym użyciem) — `modelUsage` (obejmuje tury subagentów), nie `usage` (tylko główna rozmowa);
   koszt rozkładany na `model_call` proporcjonalnie do tokenów. `--runner claude`; `all` dodaje claude tylko gdy binarka jest
   w PATH (`isClaudeAvailable`, ostrzeżenie w konsoli gdy nie). Sędzia dla asercji LLM: `OpenCodeJudge(runner.server)` z domyślnym
   `localhost:4096` jak dla backendu opencode. Spec: `runners: [claude]`, `runner.allowed_tools`, `runner.permission_mode`
   (domyślnie `bypassPermissions`, env `AGENT_EVAL_CLAUDE_PERMISSION_MODE`, binarka `AGENT_EVAL_CLAUDE_BIN`).
6. Testy: 68 nowych (`tests/assertions/{trajectory-messages,trajectory-judge,delegation,no-forbidden-writes,atlas-consistency,
   engine-new-types}.test.ts`, `tests/runner/claude-cli-runner.test.ts` na 3 fixture'ach nagranych z Claude Code 2.1.286 i
   zanonimizowanych, `tests/eval/spec-loader-s7.test.ts`, rozszerzony `backends.test.ts`); opcjonalny live smoke
   `AGENT_EVAL_LIVE=1 … tests/runner/claude-live.smoke.test.ts`. Dokumentacja: README (sekcja „Claude Code runner", tabela asercji),
   README2 §5 (16 typów), nowy spec `examples/orchestrator-project/evals/orchestrator-delegation.eval.yaml`.

### Weryfikacja (DoD §3)
- `pnpm test` (root): atlas 184/184, agent-eval **631 passed, 4 skipped** (live smoke'i); `pnpm typecheck`, `pnpm build` zielone.
- Ręcznie, `--runner claude` na `examples/greeter-project`: `greeter` ✓ (17.5 s, 10 290 tok, $0.21, model domyślny `claude-fable-5-1`);
  `greet-command`: obie asercje ✓, **fail tylko na budżecie** 25 939 > 20 000 tokenów — Claude Code wnosi ~9–20k
  `cache_creation_input_tokens` promptu systemowego (patrz pytania).
- Ręcznie, `orchestrator-delegation` / `tc_delegation_structure` (delegation + no-forbidden-writes `**` + atlas-consistency
  `allow_mentions` + contains): **claude ✓** (16.8 s, breakdown per agent: `calc-helper` 1 call / `orchestrator` 3 calls — atrybucja
  `parentAgent` działa), **opencode ✓** (26.5 s, delegacja przez tool `task`, fallback). `tc_trajectory_judged`
  (`criteria: plan-adherence`, `reference`, `threshold 0.7`) z sędzią na `opencode serve --port 4096`: **claude ✓ score 1.0**,
  **opencode ✓ score 1.0** („Step 1 delegates the arithmetic once to calc-helper…").
- weles-js (tylko odczyt, przez `buildProjectGraph`): 13 agentów, 125 krawędzi (`delegates-to` 14, `uses-skill` 20, `runs-script` 26,
  `mentions` 56), `deniedWrites` u `test-wizard-builder` (`gauge/specs/`, `build/`, …) i `test-summoner-composer` — ten drugi
  zawiera `"*"` oraz tokeny nie-ścieżkowe (`guidance.contextPattern`, `stepPlan[i].stepText`): D16 nadmiarowo łapie
  identyfikatory; z `"*"` `no-forbidden-writes` bez `forbid_paths` zabroni **każdego** zapisu temu agentowi. Do oceny w atlasie (S4/
   integrator), nie poprawiane tutaj (plik poza własnością).

### Odstępstwa od listy własności / rzeczy do wiedzy integratora
- `src/runner/process.ts` nie dotknięty (`runTimedProcess` nie przyjmuje cwd) → runner Claude ma własny `runClaudeProcess`
  (ok. 40 linii, importuje `killProcessTree`, `TimedProcessError`, `quoteWindowsCmdForTest` z `process.ts`). Jeśli integrator
  woli, parametr `cwd` w `runTimedProcess` usuwa duplikat.
- `src/cli/run.ts` poza gałęzią runnera: dwie addytywne linie w `runTestCase` — `agent: spec.parent ?? runConfig.agent` do kontekstu
  asercji (potrzebne `delegation`/`atlas-consistency`/`no-forbidden-writes`) oraz `allowedTools`/`permissionMode` do `RunConfig`.
- `TraceEntry.parentAgent` (addytywne). W trace OpenCode nadal brak informacji o zagnieżdżonym wołającym, więc `delegation`
  przypisuje tam `from` = agent główny; zaobserwowana istniejąca osobliwość `parseRunEvents`: `model_call` sesji rodzica dostaje
  `agent` = dziecko (w runie ręcznym `model_call` orkiestratora miały `agent: calc-helper`). Nie ruszane (nie mój plik), warte
  osobnego fixu.
- Przykładowy `orchestrator.md` nie ma `permission.task`, a nazwę `calc-helper` podaje w backtickach → atlas daje tylko `mentions`
  (D6), więc `atlas-consistency` domyślnie by **padła** (i słusznie — mapa nie zna tej delegacji). Spec przykładowy używa
  `allow_mentions: true` z komentarzem; alternatywa to dopisanie `permission.task` do przykładu (nie zmieniałem, bo działa na nim
  istniejący eval OpenCode).

### Otwarte pytania
1. **Tokeny Claude a budżety.** `tokens.input` = `inputTokens + cacheCreationInputTokens` (cache *read* pominięte, jak `tokens.input`
   OpenCode). Prompt systemowy Claude Code (~9–20k tokenów cache_creation) rozsadza budżety strojone pod OpenCode
   (`greet-command` 20 000). Opcje: (a) budżety per backend w specu, (b) liczyć tylko `input_tokens` (zaniża koszt kontekstu), (c) zostawić
   i podnieść budżety w przykładach. Rekomendacja: (a) — ujawnia realny koszt, nie ukrywa go.
2. **Model dla runnera Claude.** `runner.model` jest wspólny dla backendów (`provider/model` dla OpenCode). Dla claude mapuję
   `anthropic/x` → `x`, aliasy przepuszczam, cudze providery odrzucam (domyślny model Claude). Bez `--model` run kosztuje ~$0.5/case
   (fable). Warto rozważyć `runner.models: {opencode: …, claude: haiku}`.
3. **D16 `deniedWrites`** łapie w weles-js `"*"` i identyfikatory pól — do przejrzenia w atlasie zanim `no-forbidden-writes` bez
   `forbid_paths` trafi do realnych speców.
4. `.claude/agents/<x>.md` → `--agent` sprawdzone tylko testem jednostkowym (żaden projekt przykładowy nie ma `.claude/agents`).
