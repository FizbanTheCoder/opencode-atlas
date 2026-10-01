# S13 — Generator przypadków na `llm-providers` (rola `generate`)

Monorepo, branch `feat/generator-providers`. Backlog `docs/PLAN-next.md` §3. Ostatnia ścieżka LLM poza biblioteką:
`packages/agent-eval/src/generator/case-generator.ts` szedł przez `@opencode-ai/sdk` → `opencode serve` (port 4096),
ignorując ustawienia S11 (rola `generate` była zdefiniowana i widoczna w `providers list`, ale nic jej nie używało).

## Zakres
1. `case-generator.ts`: `generateTestCases(definition, client: LlmClient)` — jedno `complete()` z promptem i schematem JSON
   (`GENERATED_CASES_SCHEMA`; dostawcy ze structured output go egzekwują, reszta: `extractJson` z tekstu, także z płotków
   i opakowań `{test_cases|cases|tests: [...]}`); `normalizeGeneratedCases` uzupełnia `id` (`gen_tcNNN`), deduplikuje,
   domyślne `assert: []`, odrzuca elementy bez `prompt` i **raportuje** odrzucone; błędy z `provider/model` w treści
   (refusal, error, brak JSON, ucięcie na `maxTokens`); `LlmError` przechodzi nietknięty. Zwraca też `usage`, `durationMs`.
   `serializeEvalSpec(spec, generatedBy?)` dopisuje `# Model: provider/model` do nagłówka.
2. `cli/generate.ts`: `--provider` / `--model` (dla roli `generate`), `resolveGenerateLlm` (te same warstwy co `run`),
   `createGenerateClient` (usage log `agent-eval generate`, `project` = `--dir`), wydruk bindingu z pochodzeniem, zużycia
   i czasu per agent, `exitCode 1` gdy któryś agent padł, zatrzymanie po `LlmError.fatal` (brak klucza / auth / model).
   `runner.model` **nie** jest już fallbackiem dla generatora (to model agenta pod testem, nie model piszący testy).
3. Usunięcie `@opencode-ai/sdk` z `packages/agent-eval/package.json` (jedyne użycie); lockfile −54 linie.
4. Testy `tests/generator/case-generator.test.ts` (11): prompt, normalizacja, ścieżki JSON/tekst, błędy, wiring warstw
   (`cli` > `.agent-eval/agent-eval.llm.yaml` > `llm:` w config), brak poświadczeń bez sieci.
5. README agent-eval: wiersz `generate`, akapit w „Credentials & models".

## Własność plików
`packages/agent-eval/src/generator/case-generator.ts`, `src/cli/generate.ts`, `package.json` (usunięcie zależności),
`tests/generator/case-generator.test.ts`, `README.md` (dwa miejsca), `pnpm-lock.yaml`, ten brief.

## Weryfikacja
```bash
pnpm build && pnpm typecheck && pnpm --filter agent-eval test
cd <pusty katalog tymczasowy>
node <repo>/packages/agent-eval/bin/agent-eval.js providers list                       # generate → opencode (built-in)
node <repo>/packages/agent-eval/bin/agent-eval.js generate --dir <repo>/packages/agent-eval/examples/greeter-project --agent greeter
node <repo>/packages/agent-eval/bin/agent-eval.js generate --dir … --agent greeter --provider anthropic   # bez klucza: czytelny błąd, bez sieci
node <repo>/packages/agent-eval/bin/agent-eval.js providers usage                      # wpis caller=agent-eval generate
```

## Status

**Wykonane 2026-10-01, branch `feat/generator-providers`.** `pnpm build`, `pnpm typecheck` czyste; agent-eval **654 testów**
(+11 nowych; 4 skipped na Windows). Kod produkcyjny: `case-generator.ts` i `cli/generate.ts` przepisane na `LlmClient`;
`@opencode-ai/sdk` usunięte z zależności (lockfile −54 linie); nic innego go nie używało.

### Żywa weryfikacja (z pustego katalogu tymczasowego, zapis tylko tam)
- `providers list` → `generate  opencode  (harness default)  default`.
- `generate --dir examples/greeter-project --agent greeter` przez harness OpenCode: **7 przypadków w 34,9 s**
  (12 902 in / 1 515 out, 0,0487 USD), model zwrócił 8 elementów, jeden bez `prompt` → „skipped item 3: missing prompt"
  (widoczne, nie ciche). Plik `greeter.eval.yaml` z nagłówkiem `# Model: opencode (harness default)`, asercje `regex`,
  `contains`, `guideline-check`, tagi. `providers usage` → wiersz `agent-eval generate  opencode  1 calls … $0.0487`.
- `generate --provider anthropic` bez klucza → `anthropic: $ANTHROPIC_API_KEY (not set)` + „See: agent-eval providers
  list / doctor", exit 1, bez sieci, bez pliku.

### Uwagi / otwarte
- Harness OpenCode nie wymusza schematu JSON (`json` w `CompleteRequest` jest tylko wskazówką dla harnessu) — stąd
  element bez `prompt`; Anthropic/OpenAI-compatible egzekwują schemat. Normalizacja i raport odrzuconych pokrywają oba przypadki.
- Wygenerowane asercje `guideline-check` wskazują `file: greeter.md` (nazwa pliku, nie ścieżka) — tak jak w starym
  generatorze; to kwestia promptu/konwencji asercji, poza zakresem S13.
- `--append` zachowane bez zmian (dedup po `id`).

