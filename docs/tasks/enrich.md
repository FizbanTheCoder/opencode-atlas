# S3 — Warstwa LLM: `enrich/llm.ts`, `cache.ts`, `merge.ts`, `atlas enrich`

Branch `feat/enrich`, worktree `C:/Users/lzie2/src/atlas-wt/enrich`. Plan produktu: `PLAN-opencode-atlas.md` §3 faza 3.
Kontrakt: `docs/PLAN-parallel.md` §2.5. Decyzje D-5 i D-6 — jeśli nie są jeszcze podjęte, realizuj rekomendacje
(D-5 = opcja b, D-6 = grupa z LLM tylko gdy węzeł nie ma grupy).

## Cel
LLM czyta prozę promptów agentów/skilli/komend i zwraca ustrukturyzowany JSON; wynik trafia do grafu jako krawędzie
`source: "llm"` z `confidence < 1` i obowiązkowym `evidence`. Cache po hashu — drugie uruchomienie bez zmian = 0 wywołań.

## Własność plików
- `src/enrich/llm.ts` (interfejs `Enricher` + implementacja `AnthropicEnricher`), `src/enrich/prompt.ts` (prompt +
  `PROMPT_VERSION`), `src/enrich/cache.ts`, `src/enrich/merge.ts`, `src/enrich/index.ts` (`enrichGraph`)
- `src/cli/commands/enrich.ts`
- `tests/enrich-*.test.ts` (Enricher zawsze mockowany; **żadnych** wywołań sieci w testach)
- README: sekcja „Enrich (LLM)"; `.gitignore`: `.opencode-atlas/`

Zależność `@anthropic-ai/sdk` już jest w `package.json`. Nie dodawaj innych.

## Zakres
1. **Przed napisaniem `llm.ts` załaduj skill `claude-api`** (w Claude Code: `Skill claude-api`) i z niego weź: aktualny
   identyfikator domyślnego modelu (wybierz model klasy Sonnet — koszt), sposób wymuszenia JSON (structured output /
   tool use z jednym narzędziem `report`), obsługę `max_tokens` i błędów. Nie zgaduj id modelu z pamięci. Model z env
   `ATLAS_MODEL`, klucz z `ANTHROPIC_API_KEY`; brak klucza → czytelny błąd przy pierwszym wywołaniu, nie przy `--dry-run`.
2. **Prompt** (`prompt.ts`): wejście = ścieżka, kind, pełna treść pliku, lista **istniejących** nazw agentów/skilli/
   komend/plików stanu w projekcie (żeby LLM odnosił się do rzeczywistych bytów). Wyjście JSON dokładnie wg `EnrichResult`:
   `summary` (1 zdanie), `group` + `groupConfidence`, `findings[]` z `{target, kind, evidence (cytat ≤ 1 linii, dosłowny),
   confidence 0–1}`, `checkpoints[]` (miejsca, gdzie agent czeka na decyzję człowieka), `risks[]`. Instrukcja: nie
   zgłaszaj relacji, które są już oczywiste z `@nazwa`/ścieżek (statyczne pokrywa D1–D17); zgłaszaj delegacje opisane
   prozą („pass the diff to the reviewer"), użycie skilli po nazwie bez backticków, odczyt/zapis plików stanu z
   czasownikiem. `PROMPT_VERSION` bump przy każdej zmianie promptu.
3. **Cache** (`cache.ts`): klucz `sha256(content + "\n" + PROMPT_VERSION + "\n" + model)`, plik
   `<cacheDir>/<key>.json` z `{ input: {nodeId, path}, result, model, createdAt }`. `cacheDir` = `--cache-dir` albo
   `<cwd narzędzia>/.opencode-atlas/cache/` (NIE w skanowanym repo — jest read-only). `--force` ignoruje cache przy
   odczycie, ale zapisuje.
4. **Merge** (`merge.ts`, `mergeEnrichment(graph, results): AtlasGraph`) wg §2.5: cel rozwiązywany jak w grafie
   statycznym (pełna nazwa, alias krótkiej nazwy, nazwa skilla, ścieżka pliku stanu); istniejąca krawędź statyczna
   `from|to|kind` → nie duplikuj, dopisz `rules: [..., "LLM"]` i nic więcej; nowa → `source: "llm"`, `confidence` z LLM
   (clamp do ≤ 0.95), `evidence` = cytat; brak `evidence` lub pusty → odrzuć finding i policz w `meta.llmRejected`;
   cel nieistniejący → issue `llm-unresolved-reference` (warning, z cytatem), bez węzła `external`; `mentions` statyczne
   do pliku stanu + finding `reads`/`writes` → dodaj krawędź `reads`/`writes` `source: "llm"` (statyczna `mentions`
   zostaje); `summary`: jeśli węzeł ma `summary` z frontmatteru → `meta.llmSummary`, inaczej `summary` + `meta.summarySource: "llm"`;
   `group`: tylko gdy brak, `meta.groupSource: "llm"`, `meta.groupConfidence`; `checkpoints`/`risks` → `meta`.
5. **`atlas enrich <dir> [--out graph.json] [--force] [--dry-run] [--cache-dir <p>] [--model <id>] [--concurrency 4] [--kinds agent,skill,command]`**
   — buduje graf statyczny, wybiera węzły z `path` i kind z listy, liczy cache hit/miss, `--dry-run` wypisuje
   `N plików wymaga wywołania, M z cache` i kończy; inaczej wywołuje Enricher z limitem współbieżności, merguje, zapisuje
   graf i podsumowanie `llm edges: +K, rejected: R, unresolved: U, api calls: C`.
6. Testy: mock `Enricher` zwracający ustalone wyniki; test cache (2. wywołanie `enrichGraph` z tym samym mockiem = 0
   `analyze`), test „zmiana jednego pliku = dokładnie jedno wywołanie", testy merge (dedup, reject bez evidence,
   unresolved, summary/group precedence, reads/writes na state-file), test `--dry-run` nie tworzy klienta Anthropic.

## Poza zakresem
Renderery (S1; krawędzie `llm` rysuje S1 na podstawie `source`), watcher (S2), dashboard.

## Ręczny test (wymaga `ANTHROPIC_API_KEY`)
```bash
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --dry-run          # N plików
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --out out/enriched.json
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --dry-run          # 0 plików
```
Sprawdź w `out/enriched.json`, czy LLM znalazł np. `test-wizard/test-wizard-tagger` jako *wywoływany przez* orkiestratory
(a nie odwrotnie) i czy każdy finding ma cytat, który naprawdę jest w pliku. W Statusie wpisz koszt i czas jednego pełnego
przebiegu.

## Status

**Stan 2026-09-30: kod, testy i README gotowe; DoD §3 pkt 1, 3, 4, 5, 6 spełnione. Pkt 2 (pełny przebieg z LLM na
weles-js) NIE wykonany — w środowisku worktree nie ma `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` ani profilu `ant`.**
Wszystko poza samym wywołaniem API zweryfikowano (szczegóły niżej). Ostatni commit kodu: `c7be686`; ten Status jest
osobnym commitem po nim.

### Zrobione (branch `feat/enrich`, 4 commity + Status)
- `src/enrich/prompt.ts` — `PROMPT_VERSION = "1"`, `SYSTEM_PROMPT` (zakaz powtarzania tego, co widzą D1–D17; delegacje
  prozą, skille po nazwie, `reads`/`writes` plików stanu z czasownikiem; cytat dosłowny ≤ 1 linii), `RESULT_SCHEMA`
  (JSON Schema dokładnie wg `EnrichResult`, `kind` jako enum), `formatKnownEntities` (agenci z aliasem krótkiej nazwy,
  skille, komendy, pliki stanu), `buildUserMessage`.
- `src/enrich/llm.ts` — interfejsy z §2.5 (`EnrichInput` ma dodatkowe, opcjonalne `known`), `normalizeEnrichResult`,
  `AnthropicEnricher`: model `claude-sonnet-5-5` (`--model` > `ATLAS_MODEL` > domyślny), JSON wymuszony przez
  **structured outputs** `output_config.format: { type: "json_schema" }` (na Sonnet 5.5 wymuszony `tool_choice` daje
  400, więc nie „tool use z jednym narzędziem"), `effort: "low"` (pomijane dla Haiku), `max_tokens` 16000, lista bytów
  w bloku systemowym z `cache_control` (prompt caching między plikami jednego biegu), `maxRetries: 3`, licznik tokenów
  `usage`. Klient tworzony leniwie przy pierwszym `analyze()`; poświadczenia rozwiązuje SDK (env albo profil
  `ant auth login`); brak → komunikat z `NO_CREDENTIALS_MESSAGE` (wskazuje `--dry-run`). `refusal` → pusty wynik z wpisem
  w `risks`; `max_tokens` i nie-JSON → błąd; błędy SDK mapowane od najbardziej szczegółowego (401/403/404/429/400/sieć).
- `src/enrich/cache.ts` — `cacheKey = sha256(content + "\n" + promptVersion + "\n" + model)`, plik
  `<dir>/<key>.json` `{ input: {nodeId, path}, result, model, promptVersion, createdAt }`, `defaultCacheDir(cwd)` =
  `<cwd>/.opencode-atlas/cache` (nie w skanowanym repo), uszkodzony wpis = miss.
- `src/enrich/merge.ts` — `mergeEnrichment(graph, results, { contents? })`, czysta (nie mutuje wejścia). Rozwiązywanie
  celu z samego grafu: `id`, nazwa agenta, alias `meta.shortName` (tylko jednoznaczny), nazwa lub `meta.dirName`
  skilla, `/komenda`, ścieżka (`.opencode/` dopełniane, unikalna nazwa bazowa), z `@`/`/`/cudzysłowami zdjętymi;
  kolejność prób zależna od `kind`. Reguły wg briefu: dedup → `rules: [..., "LLM"]`; nowa → `source: "llm"`,
  `confidence ≤ 0.95`, `rule/rules: "LLM"`; brak cytatu → `meta.llmRejected`; cel nieznany → `llm-unresolved-reference`
  (warning, z cytatem, bez `external`); `mentions` + `reads`/`writes` → dodatkowa krawędź llm; `summary`/`group`
  wg precedencji (D-6: grupa tylko gdy brak, inaczej `meta.llmGroupSuggestion` + `meta.llmGroupConfidence`);
  `checkpoints`/`risks` → `meta`; per węzeł `meta.llm = {edges, confirmed, rejected, unresolved}`; w `graph.meta`:
  `llmEdges`, `llmRejected`, `llmUnresolved`, `llmConfirmed`, `llmEnrichedNodes` (typ `LlmProjectMeta`, dopisany przez
  `Object.assign`, bo `model.ts` jest zamrożony).
- `src/enrich/index.ts` — `selectNodes`, `knownEntities`, `planEnrichment` (hit/miss bez API), `enrichGraph`
  (pula współbieżności, zapis cache po każdym wyniku, merge z weryfikacją cytatów); błąd jednego pliku →
  warning `llm-analysis-failed` i bieg trwa, błąd poświadczeń/modelu → przerwanie biegu.
- `src/cli/commands/enrich.ts` — `atlas enrich <dir> [--out] [--force] [--dry-run] [--cache-dir] [--model]
  [--concurrency 4] [--kinds agent,skill,command] [--quiet] [-c]`; testowalne `runEnrich(dir, opts, deps)`;
  `--dry-run` planuje ze stubem `Enricher` (tylko `PROMPT_VERSION`) i nigdy nie woła `createEnricher`. Wyjście:
  `enrich: N files need an API call, M from cache (model …, prompt v1, cache …)`, postęp per plik, `summarize`,
  `llm edges: +K, confirmed static: S, rejected: R, unresolved: U, failed: F, api calls: C, cache hits: H`, tokeny i czas.
- Testy (`tests/enrich-{merge,cache,cli,llm}.test.ts`, 33 nowe, żadnej sieci): merge (dedup, reject bez evidence,
  reject cytatu spoza pliku, unresolved, precedencja summary/group, reads/writes na pliku stanu, alias/katalog/slash,
  self-ref, niemutowanie), cache (2. bieg = 0 `analyze`, zmiana jednego pliku = dokładnie 1 wywołanie, bump wersji
  promptu/modelu = wszystko, `--force`, `--kinds`, błąd jednego pliku, przerwanie na braku klucza, kształt wpisu,
  uszkodzony wpis), CLI (`--dry-run` nie tworzy `Enricher`, pełny bieg zapisuje graf, drugi dry-run = 0), LLM
  (fałszywy klient SDK: kształt żądania — model, `output_config`, blok systemowy z `cache_control`, treść pliku;
  `refusal`/`max_tokens`/nie-JSON; mapowanie błędów SDK; brak poświadczeń; `ATLAS_MODEL`).
- README: sekcja „Enrich (LLM)", wpis w „Struktura", zdanie o fazie 3 w nagłówku. `.gitignore` już miał `.opencode-atlas/`.

### Weryfikacja
- `pnpm test` 69/69, `pnpm typecheck` 0 błędów, `pnpm build` OK; `node bin/atlas.js enrich … --dry-run` działa z `dist/`.
- `pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --dry-run` → **33 files need an API call, 0 from cache**
  (13 agentów + 15 skilli + 5 komend; 233 KB, największy plik 30 KB, ≈ 68k tokenów treści).
- Bez klucza, bez `--dry-run`: `ANTHROPIC_API_KEY is not set — … --dry-run works without a key`, kod wyjścia 2,
  po wypisaniu planu — zgodnie z pkt 1 zakresu.
- Zamiast biegu z LLM: `enrichGraph` na prawdziwym grafie weles-js z mockiem (skrypt jednorazowy, poza repo) —
  finding `test-wizard → "test-wizard-tagger" delegates-to` trafił w statyczną krawędź D1+D2 (`rules: [D1, D2, LLM]`,
  bez duplikatu), `"test-wizard-state.json" writes` rozwiązany do `state-file:.opencode/test-wizard-state.json` jako
  nowa krawędź `llm` 0.8, `"nonexistent-agent"` → `llm-unresolved-reference`, cytat spoza pliku → odrzucony,
  `summary` z frontmatteru został (`meta.llmSummary`), grupa `test-wizard` została (`meta.llmGroupSuggestion`).

### Do zrobienia przez integratora / właściciela klucza (5 minut)
```bash
export ANTHROPIC_API_KEY=…
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --dry-run                      # 33 files
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --out out/enriched.json        # 33 api calls; wypisze tokeny i czas
pnpm atlas enrich C:/Users/lzie2/src/1und1/weles-js --dry-run                      # 0 files
```
Sprawdzić w `out/enriched.json`: krawędzie `source: "llm"` mają cytaty obecne w plikach (merge odrzuca cytaty, których
nie znajdzie — `meta.llmRejected` mówi, ile LLM zmyśliło), kierunek `orkiestrator → tagger`, liczbę
`llm-unresolved-reference`. **Szacunek kosztu i czasu** (nie zmierzony): ≈ 68k tokenów treści + 33 × ~0,9k tokenów
promptu (lista bytów cache'owana) ≈ 100k wejścia, ≈ 30–50k wyjścia przy `effort: low` → ok. **0,5–0,7 USD** na Sonnet 5.5;
33 wywołania przy `--concurrency 4` → **ok. 2–4 min**. Jeśli `tokens: … cache read 0` — prefix systemowy jest poniżej
minimum cache'owalnego dla modelu; nieszkodliwe.

### Odstępstwa i decyzje własne (do akceptacji)
1. **Weryfikacja cytatu względem pliku** — brief każe odrzucać tylko *brak* evidence; merge odrzuca też cytat, którego
   nie ma w treści (po normalizacji białych znaków, bez rozróżniania wielkości liter, z obciętym „…"). Bez tego
   halucynowany cytat wchodziłby do grafu jako „dowód". Liczone razem w `meta.llmRejected`.
2. Skill `claude-api` domyślnie zaleca `claude-opus-5-5`; brief wprost żąda klasy Sonnet → `claude-sonnet-5-5`
   (2 USD / 10 USD za MTok). Skill zaleca też włączenie `fallbacks: "default"` (beta) dla Sonnet 5.5 — **nie włączone**
   (wymaga `client.beta.messages` i nagłówka beta; odmowa modelu jest obsłużona jako pusty wynik + wpis w `risks`).
3. `EnrichInput.known` (lista bytów) to rozszerzenie kontraktu §2.5 — opcjonalne, mocki go ignorują.
4. Nowe reguły issues: `llm-unresolved-reference` (z briefu) i `llm-analysis-failed` (własna, warning). Nie ma ich w
   `src/core/lint.ts` ani w liście reguł w README (sekcja lintu należy do S4) — do dopisania przy merge.
5. Liczniki `llm*` w `graph.meta` są poza typem `ProjectMeta` (model zamrożony). Propozycja dla S4: dodać
   `LlmProjectMeta` z `src/enrich/merge.ts` do `ProjectMeta` jako pola opcjonalne.
6. `src/index.ts` (eksporty biblioteki) nie jest na liście własności — nie dotknięty. Przy merge dodać
   `export * from "./enrich/index.js";` (jedna linia).
7. Komunikaty CLI po angielsku (jak `scan`/`lint`), nie dosłownie „N plików wymaga wywołania" z briefu.

### Otwarte pytania
- D-5/D-6 zrealizowane wg rekomendacji (b / grupa tylko gdy brak). Jeśli D-6 pójdzie inaczej (np. LLM nadpisuje
  grupę z prefiksu przy `groupConfidence ≥ x`), zmiana jest lokalna w `merge.ts` (blok `result.group`).
- `effort: "low"` i `PROMPT_VERSION = "1"` to pierwsze przybliżenie — po realnym biegu na weles-js ocenić jakość
  cytatów i liczbę `llmRejected`; każda zmiana promptu = bump wersji (unieważnia cache).
- Structured outputs ze schematem zawierającym `enum` i `additionalProperties: false` sprawdzone tylko względem typów
  SDK 0.129, nie na żywo.
