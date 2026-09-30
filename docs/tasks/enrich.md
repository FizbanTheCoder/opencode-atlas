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
_(uzupełnia wykonawca)_
