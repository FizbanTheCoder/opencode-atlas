# opencode-atlas

Skanuje konfigurację [OpenCode](https://opencode.ai) we wskazanym projekcie (`opencode.json` + `.opencode/`), buduje
graf zależności między agentami, skillami, komendami, skryptami, pluginami i plikami stanu, a następnie go lintuje.
Graf JSON jest jedynym źródłem prawdy dla renderów (D2/Mermaid/Obsidian/dashboard — kolejne fazy).

Stan: **faza 1** — skaner, parsery, graf statyczny, lint, CLI `scan` i `lint`. Bez LLM. Wszystkie krawędzie mają
`source: "static"`, `confidence: 1` i `evidence` = `plik:linia: treść`.

## Wymagania

Node ≥ 20, pnpm (lub npm). Działa na Windows, Linux i macOS — bez zależności od narzędzi systemowych.

## Pierwsze uruchomienie na cudzym projekcie

```bash
pnpm install
pnpm atlas scan  C:/sciezka/do/projektu --out graph.json   # graf + podsumowanie
pnpm atlas lint  C:/sciezka/do/projektu                     # lista problemów, kod wyjścia 1 gdy są błędy
```

`pnpm atlas` = `tsx src/cli/index.ts`. Po `pnpm build` to samo robi `node bin/atlas.js …`.

Opcje: `--config atlas.config.{ts,js,mjs,json}` (globy, stopwords, grupy, severity reguł), `--stdout` (scan), `--json`,
`--min-severity error|warning|info` (lint).

## Co jest wykrywane deterministycznie

Pełna lista z liczbami wystąpień w realnym projekcie: [`docs/conventions.md`](docs/conventions.md) §6.

| Reguła | Skąd | Krawędź |
|---|---|---|
| D1 | `permission.task` we frontmatterze agenta (klucze literalne i globy) | agent → agent `delegates-to` |
| D2 | `@nazwa-agenta` w treści (także `@folder/nazwa`); adnotacje Javy/TS, e-maile i scope'y npm są odfiltrowane | `delegates-to` (komenda; agent **z** `permission.task`) / `mentions` z `meta.direction: "unknown"` (agent **bez** `permission.task` — D-2) / `mentions` (skill, instrukcje, opis) |
| D3 | `description: "… for @parent"` | podpowiedź grupy |
| D4 | ścieżka `.opencode/skills/<x>/SKILL.md` | → skill `uses-skill` |
| D5 | nagłówek `### <skill> rule card` | → skill `uses-skill` |
| D6 | `` `nazwa-skilla` `` w backtickach (stopwords wymagają słowa „skill" w linii) | → skill |
| D7 | `node|bash|sh|python|npx tsx <ścieżka>` | → script `runs-script` |
| D8 | `npm run <x>` rozwiązane przez `package.json` | → script albo `meta.externalTools` |
| D9 | `/komenda` istniejąca w `commands/` | → command `invokes-command` |
| D10 | `agent:` we frontmatterze komendy | command → agent |
| D11 | `opencode.json`: `agent{}`, `command{}`, `plugin[]`, `mcp{}`, `instructions[]` | węzły inline, pluginy, serwery MCP, pliki instrukcji |
| D12 | `prompt: "{file:…}"` | treść dociągana i skanowana jak ciało agenta |
| D13 | link markdown do lokalnego pliku; ścieżka względna w linii wymieniającej skill jest rozwiązywana w katalogu tego skilla | → file `mentions`; nierozwiązana → `referenced-path-missing` |
| D14 | `require('./x')` / `import … from './x'` w skryptach (tylko na początku instrukcji) | script → script |
| D15 | ścieżka w backtickach lub w literale stringa pluginu | → state-file / file `mentions`; ścieżka wewnątrz katalogu skilla dodatkowo → skill |
| D16 | sekcje „Where you may write / must NEVER write" | → `writes` / `meta.deniedWrites` |
| D17 | placeholdery komend: `@plik` (include), `` !`cmd` ``, `$ARGUMENTS` | → file `reads`, meta |

Nazwy agentów są liczone tak jak w OpenCode (`packages/opencode/src/config/agent.ts`): plik
`agents/test-wizard/test-wizard-builder.md` to agent **`test-wizard/test-wizard-builder`**. Krótka forma `@test-wizard-builder`
w prozie jest rozwiązywana przez alias i zgłaszana jako ostrzeżenie `agent-mentioned-by-short-name`.

## Reguły lintu

| Severity | Reguły |
|---|---|
| error | `agent-missing-description`, `agent-missing-frontmatter`, `skill-missing-frontmatter`, `skill-missing-name`, `skill-missing-description`, `skill-invalid-name`, `skill-outside-skills-dir`, `duplicate-name`, `frontmatter-parse-error`, `config-parse-error`, `prompt-file-missing`, `plugin-missing`, `unresolved-reference` (węzeł `external`), `delegation-not-permitted` (`@x` w agencie, którego `permission.task` zabrania `x`) |
| warning | `skill-name-mismatch`, `command-missing-description`, `delegation-permission-unspecified`, `agent-mentioned-by-short-name`, `referenced-script-missing`, `npm-script-unknown`, `script-import-missing`, `declared-file-missing` (ścieżka pod `.opencode/`), `referenced-path-missing` (ścieżka poza `.opencode/` lub `reference/*` skilla, z linią — D-3), `orphan-agent`, `orphan-skill` (OpenCode może załadować skill na żądanie, ale żaden prompt go nie wymienia — D-4), `orphan-script`, `hidden-primary-agent`, `group-mismatch` (grupa z configu/heurystyki vs `meta.suggestedGroup` z Louvain lub `meta.llmGroup` z LLM — D-6) |
| info | `unused-task-permission` (`permission.task` dopuszcza agenta, którego prompt nie wymienia), `delegation-without-task-permission` (agent bez `permission.task` wymienia `@agentów` — na mapie to `mentions`, nie delegacja — D-2), `skill-shared-across-groups` (skill używany przez ≥ 2 rodziny; punkt sprzężenia — D-6), `plugin-not-declared` |

Severity każdej reguły można nadpisać w `atlas.config.ts` (`off` wyłącza regułę):

```ts
export default {
  lint: { severity: { "orphan-skill": "info", "skill-shared-across-groups": "off", "declared-file-missing": "error" } },
};
```

Każdy węzeł z `group` ma `meta.groupSource` (`config | folder | prefix | parent | delegation`), a krawędź `mentions`
powstała z `@wzmianki` w agencie bez `permission.task` ma `meta.direction: "unknown"`.

## Jak dodać nowy wzorzec referencji

1. Dodaj regex i gałąź w `src/core/parsers/references.ts` (`extractReferences`), zwracając `RawRef` z `rule`, `target`, `edge`, `line`, `text`.
2. Jeśli cel wymaga rozwiązania ścieżki lub tworzy nowy rodzaj węzła, obsłuż go w `GraphBuilder.applyRefs` (`src/core/graph.ts`).
3. Dopisz test jednostkowy w `tests/references.test.ts` i, jeśli zmienia się graf fixtures, zaktualizuj snapshot (`pnpm test:update`).
4. Opisz regułę w `docs/conventions.md` §6.

## Struktura

```
src/
  config.ts              domyślne globy, stopwords, grupy; loader atlas.config.*
  core/model.ts          typy grafu
  core/scanner.ts        odnajdywanie plików, opencode.json(c), package.json
  core/parsers/          frontmatter (gray-matter), permission.task, wzorce referencji
  core/graph.ts          budowa grafu: węzły, krawędzie, rozwiązywanie ścieżek, issues parserów
  core/groups.ts         heurystyka rodzin (config → folder/prefiks → parent → cele delegacji), meta.groupSource
  core/lint.ts           lint strukturalny (sieroty, duplikaty, nieużyte uprawnienia, sygnały grup), nadpisania severity
  cli/index.ts           commander: scan, lint
fixtures/                próbki .opencode/ do testów (patrz fixtures/README.md)
docs/conventions.md      wynik fazy 0: konwencje, statystyki, wzorce, decyzje
```

## Testy

```bash
pnpm test          # vitest: parsery + snapshoty grafu obu fixtures + asercje z fixtures/README.md
pnpm typecheck     # tsc --noEmit (strict)
```
