# S1 — Renderery D2 / Mermaid / Obsidian + `atlas render`

Branch `feat/render`, worktree `C:/Users/lzie2/src/atlas-wt/render`. Plan produktu: `PLAN-opencode-atlas.md` §3 faza 2
(renderery). Kontrakty: `docs/PLAN-parallel.md` §2.1, §2.2.

## Cel
Trzy renderery czytające **wyłącznie** `AtlasGraph` (nigdy pliki projektu) i komenda `atlas render`.

## Własność plików
- `src/render/d2.ts`, `src/render/mermaid.ts`, `src/render/obsidian.ts`
- `src/render/index.ts` — tylko dopisanie rendererów do tablicy `renderers`
- `src/cli/commands/render.ts`
- `tests/render-*.test.ts`, `tests/fixtures/graph.small.json` (ręcznie napisany graf ~12 węzłów: 2 grupy, każdy
  `NodeKind` i `EdgeKind` co najmniej raz, jedna krawędź `source: "llm"`, dwa issues), `tests/__snapshots__/render-*.snap`
- README: sekcja „Render"

## Zakres
1. **`atlas render <dir|graph.json> --format d2|mermaid|obsidian|json --out <path> [--groups a,b] [--kinds …] [--only-issues] [--no-llm]`**
   - argument będący plikiem `*.json` → graf z pliku (`JSON.parse` + sanity check `version === 1`); katalog → `buildGraph`.
   - Wspólne filtry przez `filterGraph` z `src/render/json.ts`.
   - Dla `outputKind: "dir"` (obsidian) `--out` to katalog; odmów zapisu, jeśli katalog istnieje i nie jest pusty, chyba że
     `--force` (repo skanowane jest read-only; zapis tylko tam, gdzie użytkownik wskazał).
2. **d2.ts**: kontener per `group` (węzły bez grupy luzem), kształt/kolor per `kind` (stała mapa w pliku), etykieta =
   `name` (+ `summary` skrócone do 60 znaków w tooltipie), krawędzie z etykietą `kind`, LLM `style.stroke-dash: 3`,
   węzły z issues `error` obramowane na czerwono. Id węzłów D2 muszą być bezpieczne (`test-wizard/test-wizard-composer`
   zawiera `/` → escapuj do `"…"` lub zamień na `__`; utrzymaj mapę id → d2id). Jeśli binarka `d2` jest w PATH
   (`spawnSync("d2", ["--version"], {shell:false})`), po zapisie `.d2` wygeneruj też `.svg` obok; brak binarki = tylko
   nota w `RenderResult.note`, nie błąd.
3. **mermaid.ts**: `flowchart LR`, `subgraph` per grupa, `classDef` per kind, krawędź LLM `-.->`, statyczna `-->`, tekst
   krawędzi = kind. Wynik do wklejenia w README/PR (bez ogrodzenia ```` ``` ```` — CLI dodaje `--fence` opcjonalnie).
4. **obsidian.ts**: jedna notatka per węzeł `<group|_ungrouped>/<kind>/<safe-name>.md` z frontmatterem (`id`, `kind`,
   `name`, `group`, `path`, `tags: [atlas, kind, group]`, pola `meta` płaskie) i sekcjami „Outgoing" / „Incoming" z
   wikilinkami `[[safe-name]]` + `evidence` w cytacie; `_index.md` per grupa i `_atlas.md` główny z listą grup i issues.
   Dataview-friendly (frontmatter proste typy). Nazwy plików bez `/` i znaków zabronionych na Windows.
5. Testy: snapshot każdego formatu z `graph.small.json`; test, że filtry (`--groups`, `--only-issues`, `--no-llm`)
   zmniejszają wynik; test, że renderer nie czyta plików projektu (mock `fs` nie jest potrzebny — wystarczy, że
   funkcja `render(graph, options)` nie dostaje `projectRoot` poza polem grafu i nie importuje `node:fs`).

## Poza zakresem
Watcher (S2), dane LLM (S3), dashboard (S6). Nie zmieniaj `src/core/**`.

## Ręczny test
```bash
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format d2 --out out/weles.d2
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format mermaid --out out/weles.mmd
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format obsidian --out out/weles-vault
```
Otwórz `out/weles-vault` w Obsidian → Graph view pokazuje rodziny `test-wizard` i `test-summoner` bez ręcznej edycji.

## Status
_(uzupełnia wykonawca: co zrobione, co pominięte i dlaczego, otwarte pytania, ostatni commit)_
