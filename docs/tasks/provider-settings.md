# S11 — Ustawienia źródeł poświadczeń i wyboru modelu (atlas + agent-eval + dashboard)

Monorepo, branch `feat/provider-settings`. Nowy mały pakiet `packages/llm-providers` (biblioteka współdzielona; atlas i
agent-eval zależą od niej przez `workspace:*`). Decyzja użytkownika 2026-10-01: *„Brakuje settings, gdzie można ustawić
źródło tokenów używane przez atlas i agent-eval: tokeny z harnessa albo wskazanie klucza API (Anthropic, OpenCode Zen,
OpenRouter) i wybór modelu."* Zasada: architekt ma widzieć, **skąd** idzie każde wywołanie LLM i **ile** kosztuje.

## Stan dzisiejszy (rozpoznanie 2026-10-01)
| Miejsce | Jak dziś dostaje model/poświadczenia |
|---|---|
| `atlas enrich` (`packages/atlas/src/enrich/llm.ts`) | `@anthropic-ai/sdk`, `ANTHROPIC_API_KEY` / profil `ant`, model `--model` > `ATLAS_MODEL` > `claude-sonnet-5-5` |
| agent-eval runner (`src/runner/opencode-cli-runner.ts`) | `opencode run [--model provider/model]`; poświadczenia z `~/.local/share/opencode/auth.json` (Copilot OAuth, OpenCode Zen, Go, Z.AI, MiniMax) i env `OPENAI_API_KEY` |
| agent-eval sędzia `llm-judge` (`src/assertions/judge.ts`, `OpenCodeJudge`) | REST do `opencode serve` (`runner.server`), `parseModel("provider/model")` |
| agent-eval generator (`src/generator/case-generator.ts`) | `@opencode-ai/sdk` → `opencode serve` |
| runner Copilot (`src/runner/copilot-cli-runner.ts`) | `copilot` CLI z własnym logowaniem |
| runner Claude Code (S7, w toku) | `claude -p` z subskrypcją Claude użytkownika |
| config | `agent-eval.config.yaml → runner.{type,model,server}`; `atlas.config.*` bez sekcji LLM; dashboard bez strony ustawień |

## Model docelowy

### 1. Jedna biblioteka: `packages/llm-providers`
```ts
type CredentialSource =
  | { kind: "env"; name: string }                      // $ANTHROPIC_API_KEY
  | { kind: "file"; path: string }                     // plik z samym kluczem (0600)
  | { kind: "harness"; harness: "opencode" | "claude-code" | "copilot" } // tokeny narzędzia-hosta, bez klucza
  | { kind: "inline"; value: string };                 // dozwolone, ale `providers doctor` ostrzega
interface ProviderConfig { id: string; type: "anthropic" | "openai-compatible" | "openrouter" | "opencode-zen" | "harness";
                           baseUrl?: string; credential: CredentialSource; defaultModel?: string; headers?: Record<string,string> }
type Role = "enrich" | "judge" | "generate" | "runner";
interface RoleBinding { provider: string; model: string; maxTokens?: number; temperature?: number }
interface LlmSettings { version: 1; providers: ProviderConfig[]; roles: Record<Role, RoleBinding>; usage?: { logFile?: string } }
```
- **Osobne ustawienia per narzędzie (decyzja użytkownika 2026-10-01: „eval i atlas powinny mieć możliwość wyboru
  odrębnego rozwiązania").** Biblioteka jest wspólna, ale **nie ma jednego pliku**: każde narzędzie ma własny zestaw
  dostawców, własne role i własne pliki:
  | narzędzie | role | plik użytkownika | plik projektu (gitignored) | env | flagi |
  |---|---|---|---|---|---|
  | atlas | `enrich`, `group-suggest` (S9/LLM), przyszłe | `~/.config/opencode-atlas/atlas.llm.yaml` | `<projekt>/.opencode-atlas/atlas.llm.yaml` | `ATLAS_LLM_PROVIDER`, `ATLAS_LLM_MODEL`, `ATLAS_LLM_<PROVIDER>_API_KEY` | `atlas … --provider --model` |
  | agent-eval | `runner`, `judge`, `generate` | `~/.config/agent-eval/agent-eval.llm.yaml` | `<projekt>/.agent-eval/agent-eval.llm.yaml` (lub sekcja `llm:` w `agent-eval.config.yaml`) | `AGENT_EVAL_LLM_*` | `agent-eval run … --runner-model --judge-provider --judge-model` |
  Atlas może używać Anthropic, a agent-eval w tym samym projekcie OpenRouter — nic ich nie łączy poza kodem klientów.
  Opcjonalnie oba pliki mogą **importować** wspólne definicje dostawców (`extends: ~/.config/opencode-atlas/providers.yaml`),
  żeby nie dublować kluczy; import jest jawny, nigdy domyślny.
- **`resolveSettings({ tool: "atlas" | "agent-eval", projectRoot })`** — warstwy, od najsłabszej: wbudowane domyślne
  narzędzia → plik użytkownika narzędzia → plik projektu narzędzia → zmienne env narzędzia → flagi CLI. Każde pole pamięta
  warstwę (`origin`), żeby `providers list` i dashboard mogły pokazać, skąd pochodzi wybór.
- **`createClient(role)`** zwraca jeden interfejs `LlmClient { complete({system, messages, json?: schema}) → {text|json, usage: {input, output, cost?}, provider, model} }`
  z implementacjami: `AnthropicClient` (SDK, structured outputs — przeniesiony z atlas `enrich/llm.ts`), `OpenAICompatibleClient`
  (`fetch` do `baseUrl/chat/completions`; obsługuje **OpenRouter** `https://openrouter.ai/api/v1`, **OpenCode Zen**
  `https://opencode.ai/zen/v1` (sprawdź aktualny URL w docs OpenCode), dowolny vLLM/Ollama), `HarnessClient` (`opencode run
  --format json --model …` albo `claude -p --output-format json`, bez kluczy — koszt/tokeny z odpowiedzi harnessa).
- **`listModels(providerId)`** — Anthropic `GET /v1/models`, OpenAI-compatible `GET /models`, harness `opencode models`
  (parsowanie wyjścia) — do dropdownu w dashboardzie i do `providers models`.
- **Rejestr użycia** `recordUsage({role, provider, model, usage, caller})` → append JSONL `~/.config/opencode-atlas/usage.jsonl`
  (nadpisywalne); atlas zapisuje też sumę w `graph.meta.llm.usage`, agent-eval ma już kolumny tokenów w `runs`.
- Bezpieczeństwo: klucze nigdy nie trafiają do `graph.json`, `atlas-runtime.json`, logów ani odpowiedzi API dashboardu
  (zawsze maskowane `sk-…abcd`); `providers doctor` ostrzega przy `inline`, przy pliku bez ograniczonych uprawnień i przy
  kluczu w repo.

### 2. Integracja
- **atlas**: `enrich` używa `createClient("enrich")` (usuwa własny kod SDK); nowe komendy `atlas providers list|doctor|models|set|test`
  (`set` edytuje YAML użytkownika lub projektu `--scope user|project`; `test` = jedno tanie wywołanie „ping"). Dzięki
  `HarnessClient` **`atlas enrich` działa bez klucza Anthropic na tokenach OpenCode** (`roles.enrich.provider: opencode`).
- **agent-eval**: `runner.model` i `judge` czytane z `roles.runner` / `roles.judge` (stare pola `agent-eval.config.yaml` nadal
  działają jako warstwa „projekt" z ostrzeżeniem o migracji); `OpenCodeJudge` staje się jednym z klientów (`HarnessClient`),
  sędzia może iść przez Anthropic/OpenRouter bezpośrednio; `generate` analogicznie. Te same komendy `agent-eval providers …`
  (re-eksport z biblioteki).
- **dashboard**: strona `/settings/providers` z **dwiema niezależnymi sekcjami: „Atlas" i „Agent-eval"** — w każdej
  tabela dostawców (typ, źródło poświadczeń z `origin`, status testu, klucz zamaskowany), przypisanie ról tego narzędzia
  (dropdown modeli z `listModels`), przycisk „Test", edycja zapisuje do pliku **projektu** lub użytkownika danego narzędzia
  (`?tool=atlas|agent-eval`); kafelek „LLM usage (7 dni)" na overview z podziałem na narzędzie/rolę/dostawcę/model i kosztem;
  na stronie runu — provider/model/koszt z `runs`. API: `GET/PUT /api/settings/providers?tool=`,
  `POST /api/settings/providers/test`, `GET /api/settings/models?tool=&provider=`, `GET /api/usage`.

### 3. Dostawcy w pierwszej wersji
`anthropic` (klucz), `opencode` (harness: tokeny z `auth.json`, model `provider/model` jak w OpenCode), `claude-code`
(harness: `claude -p`, bez wyboru klucza), `openrouter` (klucz, `baseUrl` stały, nagłówki `HTTP-Referer`/`X-Title`),
`opencode-zen` (klucz), `openai-compatible` (dowolny `baseUrl`). Copilot tylko jako runner (jak dziś).

## Własność plików
- `packages/llm-providers/**` (nowy pakiet: `src/{settings,resolve,clients/*,models,usage,mask}.ts`, testy, README),
  `pnpm-workspace.yaml` (wpis), root `package.json` (filtry skryptów)
- `packages/atlas/src/enrich/llm.ts` (adapter na bibliotekę), `src/cli/commands/{enrich,providers}.ts`, `src/config.ts`
  (sekcja `llm` jako warstwa projektu — opcjonalnie), testy enrich (mock klienta zamiast mock SDK)
- `packages/agent-eval/src/config.ts`, `src/types.ts` (addytywnie), `src/assertions/judge.ts`, `src/generator/case-generator.ts`,
  `src/cli/{run,index}.ts` (tylko podpięcie), `src/cli/providers.ts`, `src/dashboard/app/settings/**`, `app/api/settings/**`,
  `app/api/usage/route.ts`, `app/page.tsx` (kafelek), testy
- README obu pakietów + root README (sekcja „Credentials & models")

## Testy / DoD
- Jednostkowe: warstwy i `origin`, maskowanie, każdy klient na mocku `fetch`/SDK, `HarnessClient` na nagranym wyjściu
  `opencode run --format json`, `recordUsage`. Bez sieci.
- Ręczne (opisz w Statusie): `atlas providers list` pokazuje 5 poświadczeń OpenCode z `auth.json` jako dostępne źródło
  `harness`; `atlas enrich fixtures/gauge-wizard --provider opencode --dry-run`, potem 1 plik bez `--dry-run` na tokenach
  OpenCode (koszt w `usage.jsonl`); `agent-eval run … --spec greeter` z `roles.judge.provider: openrouter` **tylko jeśli**
  użytkownik poda klucz (inaczej test na mocku); dashboard `/settings/providers` → test dostawcy, zmiana modelu roli, kafelek usage.
- Nie wysyłaj kluczy w żadnym logu; `grep -r "sk-" out/ *.json` pusty.

## Poza zakresem
Keyring systemowy (Windows Credential Manager) — zanotuj jako następny krok; billing per użytkownik; limity kosztów (osobny S12:
budżety i alerty w dashboardzie).

## Status
_(uzupełnia wykonawca)_
