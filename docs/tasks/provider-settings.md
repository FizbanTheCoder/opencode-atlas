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

**Wykonane (2026-10-01, branch `feat/provider-settings`, 5 commitów: `6476ad0` biblioteka → `5294971` CLI → `d8955c8` dashboard → `7947a7c` przepięcie enrich/judge → docs/Status).**
Wszystkie testy bez sieci; `pnpm typecheck && pnpm build` zielone; `pnpm test`: llm-providers 55, atlas 187, agent-eval 574
(+3 skipped). Jeden raz padł `tests/dashboard/db-schema.test.ts` (7,5 s, timeout) przy pełnym `pnpm -r test` równolegle
z działającym dev-serverem — pojedynczo i w kolejnym pełnym biegu przechodzi; to nie mój plik, odnotowuję jako flaky.

### Co jest
1. **`packages/llm-providers`** (nowy pakiet, `workspace:*` w atlas, agent-eval i dashboardzie; wpis w `pnpm-workspace.yaml`, filtry w root `package.json`):
   `settings.ts` (typy z briefu + `pricing` per model, definicje narzędzi: pliki, role, prefiks env, wbudowani dostawcy, walidacja YAML z precyzyjnymi ścieżkami),
   `resolve.ts` (warstwy built-in → user → project → env → cli, `origin` per dostawca/rola/model, `extends` tylko dla `providers`, scalanie pól dostawcy o tym samym id,
   ścieżki względne plików z kluczem względem projektu/pliku), `credentials.ts` (env/file/inline/harness; `auth.json` OpenCode czytany tylko jako lista id+typ, Zen = klucz wpisu `opencode`),
   `clients/{anthropic,openai-compatible,harness}.ts` + `LlmClient`/`LlmError(kind, fatal)`, `client-factory.ts` (`createClient(role)`, `createClientFor`, `testProvider`, `withUsageLog`),
   `models.ts`, `usage.ts` (JSONL + `summarizeUsage`), `doctor.ts`, `edit.ts` (zapis YAML z zachowaniem komentarzy), `cli.ts` (`attachProvidersCli` — jedna implementacja `providers list|doctor|models|set|test|usage`), `mask.ts`.
   Fixtures: nagrane `opencode run --format json` i `claude -p --output-format json` (zanonimizowane id sesji).
2. **CLI**: `atlas providers …` (`src/cli/commands/providers.ts`), `agent-eval providers …` (`src/cli/providers.ts`, re-eksport biblioteki + `resolveAgentEvalLlm` z warstwą `llm:` / legacy `runner.model` z `agent-eval.config.yaml`; `Config.llm` addytywnie w `types.ts`/`config.ts`).
3. **Dashboard**: `/settings/providers` (sekcje Atlas / Agent-eval: tabela dostawców z origin/status/maską, przycisk Test, role z dropdownem modeli z `listModels`, zapis do pliku projektu lub użytkownika, dodawanie dostawcy, findings doctora),
   `GET/PUT /api/settings/providers?tool=&project=`, `POST /api/settings/providers/test`, `GET /api/settings/models`, `GET /api/usage`; kafelek „LLM usage (7 days)" na overview (`app/page.tsx`). Logika serwerowa w `app/api/settings/lib.ts` (testy `tests/dashboard/settings-lib.test.ts`).
4. **Przepięcie (osobny commit, minimalne)**: `enrich/llm.ts` → `ClientEnricher` nad `LlmClient` (`AnthropicEnricher` zostaje jako cienka nakładka, ten sam prompt/schemat/normalizacja), `enrich.ts` → `resolveSettings` + `--provider`, klucz cache `provider:model` (Anthropic zachowuje stare klucze), `graph.meta.llm = {provider, model, usage}`;
   `judge.ts` → `ClientJudge` (obok nietkniętego `OpenCodeJudge`), `run.ts` → `createJudge` (domyślne wiązanie + `runner.server` = stara ścieżka; inaczej biblioteka), flagi `--runner-model --judge-provider --judge-model`, `defaultModel` z `roles.runner`.
   `generator/case-generator.ts` **nie tknięty** (nadal `@opencode-ai/sdk` → `opencode serve`): rola `generate` jest zdefiniowana i widoczna w `providers list`, przepięcie generatora to 1 mały krok po merge S7.

### Testy ręczne (ta maszyna, Windows)
- `atlas providers list --project C:/Users/lzie2/src/1und1/weles-js` (odczyt): `opencode` = `auth.json: 5 credentials — opencode (api), github-copilot (oauth), zai-coding-plan (api), opencode-go (api), minimax (api)` jako dostępne źródło `harness`; `claude-code` dostępny (`claude.exe`); `opencode-zen` z kluczem `sk-…ct2b` z auth.json; `anthropic`/`openrouter` missing (brak env). weles-js nie był modyfikowany.
- `atlas enrich <kopia gauge-wizard w scratch> --provider opencode --model opencode/gpt-5-nano --dry-run` → 24 pliki; bieg `--kinds command` bez `--dry-run` → 3 wywołania przez `opencode run` na tokenach OpenCode, 48 832/593 tokenów, **$0.0038** (koszt raportowany przez OpenCode), 26 s; drugi `--dry-run` → `0 files, 3 from cache`; `graph.meta.llm` zapisany; `usage.jsonl` ma 3 wpisy `atlas/enrich/opencode`. `providers doctor --scan gauge-enriched.json usage.jsonl` → brak kluczy w plikach (jedyny błąd: brak `ANTHROPIC_API_KEY` dla domyślnej roli).
- Dashboard na porcie **3011** (3003 zajęty): `GET /api/settings/providers` dla obu narzędzi (maski, brak surowego `sk-` w JSON), `PUT` roli enrich → zapis `.opencode-atlas/atlas.llm.yaml` kopii projektu i origin `project`, `PUT` z zamaskowanym kluczem inline → 400, `GET /api/settings/models?provider=opencode` → 230 modeli z `opencode models`, `POST …/test` opencode/gpt-5-nano → `ok, "pong", $0.00074`, `GET /api/usage?days=1` → 1 wywołanie; strona `/settings/providers` i overview renderują się (SSR 200, brak błędów w logu Next). Nie robiłem zrzutu ekranu przeglądarki (brak narzędzia) — UI sprawdzone tylko przez typecheck Next + API.
- `agent-eval run … --spec greeter` z `roles.judge.provider: openrouter`: **nie uruchomione** (brak klucza OpenRouter w env — zgodnie z briefem test na mocku: `tests/assertions/client-judge.test.ts` przez `OpenAICompatibleClient` z fałszywym `fetch`). `createJudge` przetestowany jednostkowo.
- Znalezione i naprawione po drodze: na Windows `findExecutable` wybierał bezrozszerzeniowy shim `%APPDATA%\npm\opencode` (skrypt sh → `spawn ENOENT`); teraz tylko `.exe/.cmd/.bat`, a `opencode.exe` z `opencode-ai/bin` ma pierwszeństwo. Inline klucz musi być drukowalnym ASCII (odrzuca `sk-…abcd` i mojibake z `curl` na Windows).

### Decyzje / odstępstwa
- `opencode` jako dostawca **nie ma `defaultModel`**: pusty model = model domyślny OpenCode (`opencode run` bez `--model`), żeby nie zmienić dzisiejszego zachowania runnera. `claude-code` ma `sonnet`.
- Dostawca o tym samym `id` w wyższej warstwie **scala pola** (ten sam `type`), więc plik użytkownika może podmienić tylko poświadczenie.
- `agent-eval.config.yaml` → warstwa `project`: `runner.model` (legacy, origin pokazuje „legacy — move to llm.roles.runner.model") i sekcja `llm:`; dashboard czyta ten plik z `getRepoRoot()` (10-liniowy duplikat `configLlmLayers`, żeby nie zależeć od `dist/` w testach).
- `src/dashboard/package.json` dostał `llm-providers: workspace:*` (nie było na liście własności, ale bez tego route'y nie zaimportują biblioteki; `next.config.ts` nie ruszałem — bundlowanie przez Turbopack działa).
- `~/.config/...` także na Windows (jak w briefie); `XDG_CONFIG_HOME` nadpisuje.

### Dla integratora / otwarte
- `packages/atlas/src/enrich/index.ts` (nie moje) rozpoznaje błędy fatalne regexem po treści komunikatu — komunikaty biblioteki zostały dopasowane (`credentials (401)`, `permission denied (403)`, `model not found (404)`, `ANTHROPIC_API_KEY`); czystsze byłoby `err instanceof LlmError && err.fatal` (1 linia).
- Link „Settings" w nawigacji dashboardu: `app/layout.tsx` nie jest na liście własności — strona dostępna z kafelka „LLM usage" na overview i pod `/settings/providers`.
- `.agent-eval/` nie jest w żadnym `.gitignore` (`.opencode-atlas/` jest w atlasie) — do dodania w `agent-eval init`/szablonie `.gitignore` (nie moje pliki).
- Strona runu już pokazuje `used_models` i `total_cost` z `runs`; nie dodawałem tam dostawcy (plik poza własnością), koszt sędziego ląduje w `usage.jsonl` (`caller: agent-eval run`), nie w `runs`.
- Następny krok poza zakresem: keyring systemowy (Windows Credential Manager) jako `credential.kind`; S12 budżety/alerty na `usage.jsonl`; przepięcie `generate`.
