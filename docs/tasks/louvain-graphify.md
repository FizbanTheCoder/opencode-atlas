# S9 — Louvain jako trzecie źródło grup + renderer `graphify`

Monorepo, pakiet `packages/atlas`, branch `feat/louvain-graphify`. Decyzje D-6 i D-12 (2026-09-30). Start po merge S5b
(żeby nie kolidować w `src/render/*`). Rozpoznanie: `docs/research/graphify.md`.

## Własność plików
- `src/core/communities.ts` (Louvain), `src/core/groups.ts` (tylko wpięcie kroku „suggestedGroup"), `src/render/graphify.ts`,
  `src/render/index.ts` (jeden wpis), `package.json` (zależność `graphology` + `graphology-communities-louvain` — jedyna
  nowa zależność; deterministyczny `rng` z seedem), testy `tests/communities.test.ts`, `tests/render-graphify.test.ts`,
  README (sekcje „Grupy" i „Render → graphify")

## Zakres
1. **Louvain** na grafie nieskierowanym z wagami (`delegates-to` 3, `uses-skill` 2, `runs-script` 2, `invokes-command` 2,
   `mentions` 1; krawędzie `llm` × confidence), tylko węzły agent/skill/command/script. Wynik: `meta.suggestedGroup`
   (nazwa = grupa dominująca w społeczności wg `group` z config/folder/prefix, inaczej `community-<n>`),
   `meta.suggestedGroupConfidence` (udział węzłów społeczności z tą samą grupą), `meta.suggestedGroupSource: "louvain"`.
   **Nigdy nie nadpisuje `group`.** Lint `group-mismatch` (już w S4) zaczyna odpalać — sprawdź komunikat na weles-js.
   Determinizm: seedowany rng + sortowanie węzłów po id przed algorytmem; snapshot na `fixtures/gauge-wizard`.
2. **Renderer `graphify`** (`outputKind: "dir"`): zapisuje `graph.json` w schemacie graphify (`nodes[] {id, label,
   file_type: "concept", atlas_kind, source_file, community?, community_name?}`, `links[] {source, target, relation,
   confidence: EXTRACTED|INFERRED, confidence_score, source_location}`, `hyperedges: []`, `directed: true`,
   `built_at_commit` = `git rev-parse HEAD` skanowanego repo, jeśli dostępne, inaczej null) + `GRAPH_REPORT.md`
   (god nodes = top stopień, grupy, issues). `community` = Louvain z pkt 1. **Bez wywoływania Pythona.** README: jak
   otworzyć wynik w graphify (`graphify export html`, `graphify serve` MCP) i uwaga o `force=True`.
3. Testy jak wyżej + test, że wynik `graphify` przechodzi walidację kształtu (`nodes`/`links` obecne, id unikalne).

## Ręczny test
`node bin/atlas.js render C:/Users/lzie2/src/1und1/weles-js --format graphify --out out/graphify-out` (weles-js tylko do
odczytu), potem — jeśli Python/graphify są dostępne — `graphify export html out/graphify-out/graph.json` i ocena
w przeglądarce; `atlas lint weles-js` → ile `group-mismatch` i czy mają sens (opisz w Statusie).

## Status
_(uzupełnia wykonawca)_
