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

**Stan: zrobione** (2026-09-30, branch `feat/render`, 4 commity ponad `main`, worktree czysty).

### Zrobione
- `src/render/d2.ts` — kontener per grupa (`grp_<grupa>`), `classes` per `kind` (kształt + fill/stroke, stała mapa w pliku),
  etykieta = `name`, `tooltip` = `summary` ≤ 60 znaków, krawędź z etykietą `kind`, LLM `{ class: llm }` (`stroke-dash: 3`),
  węzły z issue `error` → `class: [kind; error]` (czerwona obwódka). Id: prefiks `kind` + `[a-z0-9_]` (D2 jest
  case-insensitive), kolizje → suffix `_2`; mapa id → d2id w `d2IdMap`. Binarka `d2`: `spawnSync("d2", ["--version"],
  {shell:false})`; gdy jest, SVG przez `d2 - -` (stdin→stdout, bez plików tymczasowych) zwracany jako drugi
  `RenderedFile` obok `.d2`; brak binarki = `RenderResult.note`, nie błąd. Opcja `svg: false` / CLI `--no-svg`.
- `src/render/mermaid.ts` — `flowchart LR`, `subgraph g_<grupa>["…"]`, kształt per kind + `classDef`/`class` per kind
  (tylko obecne rodzaje), `-->|kind|` / `-.->|kind|`, `style <id> stroke:#DC2626` dla błędów, `"` → `#quot;`.
  Bez ogrodzenia; `fence: true` / CLI `--fence` dodaje ```` ```mermaid ````.
- `src/render/obsidian.ts` — `<grupa|_ungrouped>/<kind>/<safe-name>.md` z frontmatterem (`id`, `kind`, `name`, `group`,
  `path`, `summary`, `tags: [atlas, kind, group]`, `issues`, `severity`, `outgoing`, `incoming`, `meta_*` spłaszczone
  rekurencyjnie do skalarów/list skalarów), sekcje **Outgoing** / **Incoming** z wikilinkami
  `[[grupa/kind/safe-name|name]]` (ścieżkowe, więc jednoznaczne) i `evidence` w cytacie, LLM oznaczone
  `_(llm, confidence x)_`; `<grupa>/_index.md` (węzły per kind + issues grupy), `_atlas.md` (grupy, liczności kinds,
  wszystkie issues, external tools). Nazwy plików: `/`→`__`, znaki `<>:"|?*#^[]` → `_`, bez wiodących kropek (Obsidian
  ukrywa dotfiles), bez końcowych kropek/spacji, `CON`/`NUL`… z prefiksem `_`, unikalność per folder case-insensitive.
- `src/render/index.ts` — trzy importy + trzy wpisy w tablicy `renderers` (nic więcej).
- `src/cli/commands/render.ts` — `atlas render <dir|graph.json> --format d2|mermaid|obsidian|json [--out] [--groups]
  [--kinds] [--only-issues] [--no-llm] [--force] [--fence] [--no-svg] [--config]`. Plik `*.json` → `JSON.parse` + sanity
  (`version === 1`, tablice `nodes/edges/issues`, `meta`); katalog → `loadConfig` + `buildGraph`. Bez `--out` formaty
  plikowe idą na stdout (obsidian wymaga `--out`). Dla `outputKind: "dir"` odmowa zapisu do istniejącego niepustego
  katalogu bez `--force`; dla formatów plikowych odmowa, gdy `--out` jest katalogiem. Wypisuje `nodes/edges/issues`
  po filtrach vs. całość, listę zapisanych plików i notę renderera.
- `tests/fixtures/graph.small.json` — 12 węzłów, 2 grupy (`test-wizard`, `test-summoner`) + 4 luzem, **każdy** z 10
  `NodeKind` i 7 `EdgeKind`, jedna krawędź `source: "llm"` (`writes`, confidence 0.8), 2 issues (error + warning).
- Testy (35 nowych, razem 74 zielone): `render-d2`, `render-mermaid`, `render-obsidian` — snapshot każdego formatu,
  filtry (`--groups`, `--kinds`, `--only-issues`, `--no-llm`) zmniejszają wynik, bezpieczeństwo/injektywność id,
  escapowanie, wikilinki rozwiązują się do istniejących notatek, frontmatter płaski, izolacja (źródło renderera nie
  importuje `node:fs`; graf z nieistniejącym `projectRoot` renderuje się); `render-cli` — end-to-end przez
  `node --import tsx` (plik/stdout/obsidian/`--force`/błędy/skan katalogu `fixtures/synthetic`).
- README: sekcja „Render".
- `pnpm test` ✅ (74/74), `pnpm typecheck` ✅, `pnpm build` ✅ (`dist/render/*`, `dist/cli/commands/render.js`).

### Ręczny test (weles-js, 2026-09-30)
```
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format d2       --out out/weles.d2      → 76/76 węzłów, 119/119 krawędzi, 23 issues; nota: brak d2 w PATH
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format mermaid  --out out/weles.mmd     → 1 plik
pnpm atlas render C:/Users/lzie2/src/1und1/weles-js --format obsidian --out out/weles-vault   → 83 plików: _atlas.md + 6 grup (gauge, openspec, opsx, test-summoner, test-wizard, _ungrouped)
node bin/atlas.js render …weles-js --format mermaid --only-issues --no-llm                    → 43 węzły / 73 krawędzie na stdout (dist działa)
```
`out/weles.d2` i `out/small.d2` skompilowane i wyrenderowane do SVG oficjalnym pakietem `@terrastruct/d2` (wasm, w
scratchpadzie, nie w repo) — składnia `classes`, `class: [a; b]`, `{ class: llm }` i kontenery są poprawne. Vault ma
foldery `test-wizard/` i `test-summoner/` z 8 + 5 agentami i wikilinkami między nimi.

### Pominięte / nie zweryfikowane
- **Binarka `d2` nie jest zainstalowana na tej maszynie** — ścieżka `hasD2Binary()` → `d2 - -` → `.svg` jest napisana i
  typowana, ale przetestowana tylko w gałęzi „brak binarki" (nota). Do sprawdzenia po `scoop install d2`.
- Mermaid nie był walidowany maszynowo (parser flowchart wymaga DOM); składnia wg gramatyki flowchart (kształty `{{}}`,
  `([])`, `[[]]`, `[()]`, `[/ /]`, `[/ \]`, `>]`, `(())`, `#quot;`, `-.->|x|`). Warto wkleić `out/weles.mmd` w mermaid.live.
- Obsidian: nie otwierałem vaultu w aplikacji (agent bez GUI); struktura, wikilinki ścieżkowe i frontmatter są takie,
  jakich Obsidian/Dataview oczekuje.
- `--format graphify` (D-12) — backlog po merge, zgodnie z planem.

### Otwarte pytania / uwagi dla integratora
1. `RenderOptions` w `src/render/types.ts` (nie moje) nie ma `svg` ani `fence` — dodałem `D2RenderOptions` i
   `MermaidRenderOptions` (rozszerzenia) i CLI typuje opcje jako ich część wspólną. Po merge warto przenieść oba pola do
   `RenderOptions` (trzy linie) i usunąć rzutowania `(options as …)`.
2. `.gitignore` (nie moje) nie ignoruje `out/` — katalog z ręcznego testu z briefu ląduje jako untracked; sugeruję dopisać.
3. Krawędź `mentions` i `writes`(llm) między tą samą parą węzłów rysuje się jako dwie krawędzie (celowo — D-5(b) mówi,
   że LLM *zamienia* `mentions` na `reads/writes` w merge S3, więc po S3 duplikat zniknie; renderer nie scala).
4. `weles-js`: część węzłów `script` ma `name` = basename (`map-builder.js`), część = pełna ścieżka — to sprawa
   `core/graph.ts`, renderery pokazują to, co dostają.

Ostatni commit: `c8739b4 docs(render): README section for atlas render` (+ ten commit ze Statusem).
