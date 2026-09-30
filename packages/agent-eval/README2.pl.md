# Pisanie testów eval (cookbook)

[English](README2.md) · **Polski**

To jest przewodnik pisania speców `*.eval.yaml`. Jak odpalać CLI, OpenCode i dashboard jako agent: [AGENT.md](AGENT.md). Flagi CLI i przegląd dashboardu: [README.md](README.md). Nazwy pól i typy asercji zgadzają się ze schematem Zod w `src/eval/spec-loader.ts` oraz `AssertionDef` w `src/types.ts`.

**Gotowe fixture’y do odpalenia**

| Fixture | Co sprawdza | Komenda |
|---------|-------------|--------|
| `examples/greeter-project` | smoke standalone (`regex`) | `--project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --spec greeter` |
| `examples/greeter-project` (`greet-command`) | komenda OpenCode (`mode: command`) | `--project-dir examples/greeter-project --evals-dir examples/greeter-project/evals --spec greet-command` |
| `examples/calculator-project` | liczbowe `contains` | `--project-dir examples/calculator-project --evals-dir examples/calculator-project/evals --spec calculator` |
| `examples/writer-project` | `file_exists` / `file_contains` | `--project-dir examples/writer-project --evals-dir examples/writer-project/evals --spec writer` |
| `examples/orchestrator-project` | parent deleguje do ukrytego subagenta | `--project-dir examples/orchestrator-project --evals-dir examples/orchestrator-project/evals --spec orchestrator` |
| `evals/example-subagent.eval.yaml` | to samo wiring, `mode: subagent` + `parent:` | `--project-dir examples/orchestrator-project --evals-dir ./evals --spec example-subagent` |

Spec, którego `agent` / `skill` / `command` nie ma w `--project-dir/.opencode`, jest **pomijany** (stuby typu `evals/example.eval.yaml` nigdy nie trafiają do prawdziwego modelu).

---

## 1. Szkielet speca (każde pole top-level)

Wszystkie pola poniżej są opcjonalne oprócz `test_cases` (niepusta lista) oraz celu: `agent` (domyślnie), albo `skill` z `mode: skill`, albo `command` z `mode: command`.

```yaml
# Wymagane, chyba że mode to skill lub command:
agent: my-agent

# Wymagane przy mode: skill (agent można pominąć):
skill: my-skill

# Wymagane przy mode: command (agent można pominąć; brany z frontmatter komendy):
command: greet

# Tylko z mode: subagent. Uruchamia --agent <parent> i wymaga task → @<agent>:
parent: orchestrator

description: "Jednolinijkowy opis w raportach i dashboardzie"

# e2e | unit  — cokolwiek innego (np. integration) odpala walidację Zod
level: e2e

# standalone (domyślne) | subagent | skill | command
mode: standalone

# Powtórz każdy case N razy (CLI --repeats nadpisuje)
repeats: 3

# Ułamek powtórzeń, które muszą przejść (0–1). CLI --threshold to 0–100.
pass_threshold: 0.8

# Ogranicz backendy. Brak pola = każdy backend wybrany w CLI.
runners: [opencode]          # albo [copilot] albo [opencode, copilot]

runner:
  model: opencode/gpt-5.5    # przekazywany jako opencode run --model
  cwd: /abs/project          # zwykle ustawiasz przez --project-dir
  timeout: 120               # sekundy
  command: opencode          # nieużywane przez OpenCode CLI runner
  isolation: worktree        # none | worktree | copy
  parallel: 2                # wymaga isolation != none
  continue_on_checkpoint: true
  max_continues: 5

metrics:
  token_budget: 20000        # fail case, gdy input+output tokenów przekroczy limit
  time_budget: 60            # sekundy; fail, gdy duration przekroczy limit

test_cases:
  - id: tc001
    prompt: "Say hello"
    assert:
      - type: contains
        value: "hello"
```

### Pola `runner` (każde osobno)

```yaml
runner:
  model: opencode/gpt-5.5
```

```yaml
runner:
  timeout: 90
```

```yaml
runner:
  isolation: copy
```

```yaml
runner:
  parallel: 3
  isolation: worktree
```

```yaml
runner:
  continue_on_checkpoint: true
  max_continues: 5
```

```yaml
runner:
  cwd: C:/Users/you/project
```

---

## 2. Pola test case (każde)

```yaml
test_cases:
  - id: tc001_hello                    # wymagane, unikalne w specu
    description: "Wita użytkownika"   # opcjonalne; widać w dashboardzie
    prompt: |                         # wymagane; idzie do agenta
      Please introduce yourself.
    assert:                           # wymagane, min. 1 element
      - type: contains
        value: "hello"
    tags: [smoke, e2e]                # opcjonalne; filtr CLI --tag
    repeats: 5                        # opcjonalne; nadpisuje repeats ze speca
    pass_threshold: 0.6               # opcjonalne; nadpisuje próg ze speca
```

`id` to YAML-owe id case’a (`case_id` w SQLite). Harness nadaje też UUID jako `test_cases.id`. Logi sesji i URL-e pobierania w dashboardzie używają tego UUID, nie YAML-owego `id`.

---

## 3. Mode

### Standalone (domyślne)

Agent z pola `agent:` jest przekazywany jako `opencode run --agent`.

```yaml
agent: greeter
mode: standalone
test_cases:
  - id: tc001
    prompt: "Please introduce yourself."
    assert:
      - type: regex
        pattern: "(?i)greeter"
```

### Subagent — parent-delegate (prawdziwe wiring)

OpenCode nie przyjmie `--agent` na ukrytym subagencie. Ustaw `parent:`, żeby harness odpalił orkiestratora i wymagał wywołania `task` na `@<agent>`.

```yaml
agent: calc-helper
parent: orchestrator
mode: subagent
level: e2e
test_cases:
  - id: tc_delegate_add
    prompt: "Compute 17 + 25 by delegating to @calc-helper. Report only the result."
    assert:
      - type: trajectory
        expect_tools: [task]
      - type: invocation
        expect_subagents: [calc-helper]
      - type: contains
        value: "42"
```

### Subagent — inline (bez parent)

Bez `parent` harness wkleja `.opencode/agents/<agent>.md` do promptu i nie podaje `--agent`.

```yaml
agent: calc-helper
mode: subagent
test_cases:
  - id: tc_inline
    prompt: "What is 6 times 7?"
    assert:
      - type: contains
        value: "42"
```

### Skill

```yaml
mode: skill
skill: my-skill
test_cases:
  - id: tc_skill
    prompt: "Follow the skill and summarise the steps."
    assert:
      - type: invocation
        expect_skills: [my-skill]
```

`parent` bez `mode: subagent` to błąd Zod.

### Komenda OpenCode

Ewaluuje slash-command z `.opencode/commands/<name>.md`. Harness podstawia `$ARGUMENTS` promptem przypadku, wkleja ciało komendy i przekazuje `--agent` ze speca albo z frontmatteru pliku komendy.

```yaml
mode: command
command: greet
test_cases:
  - id: tc_cmd
    prompt: "Alice"
    assert:
      - type: regex
        pattern: "(?i)hello|hi"
```

Zobacz `examples/greeter-project/evals/greet-command.eval.yaml`.

---

## 4. Jak testować subagenta

1. Umieść agenta nadrzędnego i ukrytego subagenta w `<project>/.opencode/agents/` (zob. `examples/orchestrator-project`).
2. Preferuj **parent-delegate**, żeby oceniać prawdziwe wiring `task`, a nie wklejony prompt.
3. Asercja na narzędzie (`trajectory`) i na nazwę subagenta (`invocation`).
4. Odpal przeciwko temu katalogowi projektu:

```bash
opencode serve --port 4096

# Spec z fixture (orchestrator jest primary):
node bin/agent-eval.js run \
  --project-dir examples/orchestrator-project \
  --evals-dir examples/orchestrator-project/evals \
  --spec orchestrator \
  --isolation none

# Spec z cookbooka (calc-helper + parent: orchestrator):
node bin/agent-eval.js run \
  --project-dir examples/orchestrator-project \
  --evals-dir ./evals \
  --spec example-subagent \
  --isolation none
```

Dashboard musi czytać **tę samą** bazę (start z tego samego cwd albo `AGENT_EVAL_DB`) — inaczej run nie pojawi się w UI.

---

## 5. Typy asercji (wszystkie 12)

Każdy case potrzebuje co najmniej jednego elementu `assert`. Nieznane `type` odpala Zod jeszcze przed startem runa.

### `contains`

Output zawiera podłańcuch (`value`). Wielkość liter ma znaczenie.

```yaml
- type: contains
  value: "hello"
```

### `not_contains`

Output nie zawiera podłańcucha.

```yaml
- type: not_contains
  value: "traceback"
```

### `regex`

Output pasuje do `pattern`. Jedyna wspierana flaga inline to `(?i)` (bez rozróżniania wielkości liter). `(?s)` / `(?m)` nie są zaimplementowane.

```yaml
- type: regex
  pattern: "(?i)hello|hi"
```

### `schema`

Output to JSON zgodny z prostą mapą `{ pole: "string"|"number"|"boolean" }`.

```yaml
- type: schema
  schema:
    name: string
    count: number
    ok: boolean
```

### `llm-judge`

LLM ocenia output względem `rubric`. Wymaga `opencode serve` (sędzia OpenCode). Opcjonalne `model`.

```yaml
- type: llm-judge
  rubric: "Reply is a greeting that names the Greeter agent."
  model: opencode/gpt-5.5
```

### `trajectory`

Trace musi zawierać każde narzędzie z `expect_tools` jako **uporządkowany podciąg** (inne narzędzia mogą być pomiędzy).

```yaml
- type: trajectory
  expect_tools: [write, task]
```

### `guideline-check`

LLM sprawdza output/trace względem pliku z wytycznymi. `source` to ścieżka (względem cwd projektu). Opcjonalne `sections`, `model`. Potrzebuje sędziego OpenCode.

```yaml
- type: guideline-check
  source: "docs/guidelines.md"
  sections: [Testing, Naming]
```

### `agents-md-check`

Jak guideline-check, ale źródłem jest `AGENTS.md` (albo nadpisanie `file:`). Potrzebuje sędziego OpenCode.

```yaml
- type: agents-md-check
  file: "AGENTS.md"
  sections: [Testing]
```

### `invocation`

Skille i/lub subagenty, które muszą / nie mogą zostać wywołane. Payloady narzędzia `task` (`subagent_type` / `@name`) liczą się jako wywołania subagenta.

```yaml
- type: invocation
  expect_skills: [typescript]
  forbid_skills: [deploy]
  expect_subagents: [calc-helper]
  forbid_subagents: [unrelated-bot]
```

### `file_exists`

Ścieżka istnieje **i jest plikiem**, rozwiązywana względem cwd runa (`--project-dir` / izolowany workspace).

```yaml
- type: file_exists
  file: "output.txt"
```

### `file_contains`

Plik istnieje i zawiera `value` (podłańcuch) albo pasuje do `pattern` (regex, te same flagi co `regex`). Gdy oba są ustawione, wygrywa `pattern`.

```yaml
- type: file_contains
  file: "output.txt"
  value: "ISOLATED"
```

```yaml
- type: file_contains
  file: "login.feature"
  pattern: "Feature:\\s*Login"
```

Runnable smoke: `examples/writer-project/evals/writer.eval.yaml`.

### `custom`

Ładuje moduł ze ścieżki `file`, którego **default export** to `(output: string) => AssertionResult`.

```yaml
- type: custom
  file: "./evals/helpers/assert-json-keys.mjs"
```

---

## 6. Uruchamianie speców

```bash
npm run build

# Jeden spec / jeden case
node bin/agent-eval.js run --project-dir <path> --evals-dir ./evals --spec greeter
node bin/agent-eval.js run --project-dir <path> --evals-dir ./evals --spec greeter --case tc001_greeting

# Izolacja (wymagana przy --parallel > 1)
node bin/agent-eval.js run --project-dir <path> --isolation worktree --parallel 3

# Ten sam plik SQLite, który czyta dashboard
# (dashboard ustawia AGENT_EVAL_DB na <cwd>/agent-eval.db)
node bin/agent-eval.js run --project-dir examples/greeter-project \
  --evals-dir examples/greeter-project/evals --spec greeter
node bin/agent-eval.js dashboard --port 3003
```

`--project-dir` / `--cwd` nadpisują `runner.cwd`. Run bez `--project-dir` trafia do **Unassigned** i łatwo go przegapić w przełączniku Project.

---

## 7. Dashboard

- **Project** i **Branch** w nawigacji zawężają Overview / Runs / Trends. Wybierz bezwzględne `--project-dir`, którego użyłeś, albo „Unassigned”.
- Wejdź w run → każdy case pokazuje prompt, output, asercje i **Session logs** (`SessionLogsTable`). Rozwiń wiersz, żeby zobaczyć stdout / stderr / eventy JSONL; pobieranie używa UUID test case.
- **Mark pass / Mark fail / Clear override** nadpisuje efektywny status runa; werdykt automatyczny zostaje zapisany.
- **Editor** sprawdza tylko strukturę YAML; pełny schemat Zod i tak leci przy `agent-eval run`.

Logi sesji pojawiają się tylko gdy `session_logs.test_case_id` równa się `test_cases.id` (UUID nadany przy wykonaniu). Eval do innej bazy niż dashboard (np. `/tmp/...`) całkowicie ukrywa run.

---

## 8. Pułapki

| Objaw | Przyczyna |
|-------|-----------|
| `Invalid enum value … 'integration'` | `level` musi być `e2e` albo `unit` |
| `Invalid enum value` przy `type: file_contains` | Stary schemat Zod; obecny enum ma `file_exists` i `file_contains` |
| Spec w ogóle nie leci (0 case’ów) | Agent/skill nie ma w `--project-dir/.opencode`; stub `example-agent` |
| Pusty dashboard po zielonym CLI | Inny `AGENT_EVAL_DB` / cwd albo przełącznik Project na innej ścieżce |
| Pusta tabela Session logs | Log zapisany YAML-owym `id` zamiast UUID (w CLI naprawione: `testCaseId` to UUID) |
| Odrzucony `parent` | Ustaw `mode: subagent` |
| Odrzucony `--parallel > 1` | Ustaw `--isolation worktree` albo `copy` |
| `llm-judge` / `guideline-check` padają bez OpenCode | Uruchom `opencode serve`; te asercje nie są stubowane |
| Ścieżka Windows w `runner.cwd` na Linuksie | Nadpisz `--project-dir` |

Zcommitowany `agent-eval.config.yaml` może nadal wskazywać `runner.cwd` na checkout Weles na Windows — w tym środowisku zawsze podawaj `--project-dir`.
