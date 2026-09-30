# openevals (langchain-ai) — czy i co użyć w agent-eval

Rozpoznanie 2026-09-30. Dotyczy repo **agent-eval**, nie atlasu; leży tutaj, bo `docs/PLAN-parallel.md` jest wspólnym
planem ekosystemu. Stan faktyczny: agent-eval **nie używa** openevals (brak w deps, kodzie, docs); asercje są własne.

## Co daje openevals
- npm `openevals` 0.2.2 (2026-08-18), MIT, ~1.2k gwiazdek, ESM+CJS. Zależności twarde: `langchain >= 1.2`,
  `@langchain/openai`, `langsmith`, `uuid`; peer `@langchain/core`, `zod >= 3.24.2`. Instalacja = 27 pakietów.
- `createLLMAsJudge({ prompt, model|judge, outputSchema, continuous|choices, fewShotExamples })` + gotowe prompty
  (`CORRECTNESS`, `HALLUCINATION`, `PLAN_ADHERENCE`, `LAZINESS`, `CONCISENESS`, `TOXICITY`, `PII_LEAKAGE`,
  `PROMPT_INJECTION`, `CODE_INJECTION`, RAG).
- Trajektorie: `createTrajectoryMatchEvaluator({ trajectoryMatchMode: strict|unordered|subset|superset, toolArgsMatchMode })`
  i `createTrajectoryLLMAsJudge` (`TRAJECTORY_ACCURACY_PROMPT[_WITH_REFERENCE]`). Trajektoria = lista wiadomości w formacie
  OpenAI chat z `tool_calls`.
- Kod: `createCodeLLMAsJudge`, type-check TS, sandbox e2b. JSON: `createJsonMatchEvaluator`. Multiturn: symulowany user.
- Wynik: `EvaluatorResult { key, score: number|boolean, comment?, metadata? }`.
- Model: string `"anthropic:claude-…"` (wymaga `@langchain/anthropic`), instancja LangChain, **albo duck-typed
  `ModelClient` zgodny z OpenAI** (`chat.completions.create` → `{choices:[{message:{content}}]}`) — to jedyna droga do
  sędziego na `opencode serve` bez kluczy dostawcy.

## Mapowanie na asercje agent-eval (`src/assertions/*`)

| Typ | Decyzja |
|---|---|
| `contains`, `not_contains`, `regex`, `schema`, `invocation`, `file_exists`, `file_contains`, `custom` | zostają własne (openevals nie ma odpowiedników albo semantyka inna) |
| `llm-judge`, `guideline-check`, `agents-md-check` | hybryda: prompt/rubryka własne, wywołanie przez `createLLMAsJudge` z `outputSchema` — wymaga adaptera `OpenCodeModelClient` (OpenCode nie egzekwuje `json_schema`, więc `extractJson` wraca w adapterze) |
| `trajectory` | hybryda: obecna podsekwencja nazw nie ma ścisłego odpowiednika (`superset` ignoruje kolejność, `strict` za sztywny); wartość dodana to **`trajectory-judge`** (`createTrajectoryLLMAsJudge`) na `TraceEntry[]` przekonwertowanym adapterem `traceToMessages` |

Mapowanie wyniku: `EvaluatorResult → AssertionResult { type, expected, actual: comment ?? score, passed: score>=próg, message }`;
`key`/`metadata` giną bez migracji SQLite.

## Ryzyka
LangChain + langsmith + @langchain/openai w drzewie mimo nieużywania; lock-in (Claude tylko przez LangChain lub adapter);
0.x API; niedopasowanie „rozmowa czatowa" vs płaski trace CLI (`file_read/file_write/subagent/model_call`, koszt, czas —
gubione w konwersji); `traceable` z langsmith wyśle prompty do LangSmith, jeśli ktoś ma ustawiony `LANGSMITH_API_KEY`.

## Rekomendacja
**Adoptować częściowo, jako opcjonalny plugin**, nie zastępować silnika. Minimalny PR w agent-eval:
1. `openevals` + `@langchain/core` jako `optionalDependencies`, dynamiczny `import()` w `src/assertions/openevals-bridge.ts`.
2. `traceToMessages(TraceEntry[])` (~40 linii) i `OpenCodeModelClient` (adapter nad istniejącym `OpenCodeJudge`).
3. Nowy typ asercji `trajectory-judge` — jedyna rzecz, której agent-eval nie ma i którą najdrożej odtworzyć samemu.
4. Dopiero potem ewentualnie `llm-judge` na `createLLMAsJudge` z gotowymi promptami.

Alternatywa zerokosztowa: skopiować same prompty (MIT) `TRAJECTORY_ACCURACY_PROMPT`, `CORRECTNESS_PROMPT` do agent-eval
i zbudować `trajectory-judge` na istniejącym `Judge` — ~80% wartości bez LangChain w zależnościach.

Źródła: https://github.com/langchain-ai/openevals (README, `js/README.md`, `js/src/llm.ts`, `js/src/types.ts`,
`js/src/trajectory/match.ts`), https://registry.npmjs.org/openevals; agent-eval `src/assertions/*`, `src/types.ts`,
`src/instrument/invocation-tracker.ts`, `src/runner/trace-parse.ts`, `README2.md`.
