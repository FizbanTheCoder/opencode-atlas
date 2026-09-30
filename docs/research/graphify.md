# graphify (Graphify-Labs) — czy i jak użyć w opencode-atlas

Rozpoznanie 2026-09-30. Źródła: https://github.com/Graphify-Labs/graphify, lokalny skill `~/.claude/skills/graphify/`
(0.9.53; upstream 0.9.72), pakiet `graphifyy` w `uv tool` na tej maszynie (bez graspologic, bez `mcp`).

## Czym jest
- **Python ≥ 3.10**, Apache-2.0, YC S26, ~123k gwiazdek, repo od 2026-04, release niemal codziennie, ~1,5k otwartych
  issues. Rdzeń: networkx, tree-sitter (~37 języków), rapidfuzz; opcjonalnie Leiden (graspologic), MCP, PDF, wideo.
- **Wejście:** kod (AST, zero LLM), docs/PDF/obrazy (ekstrakcja semantyczna przez LLM). W trybie skilla LLM-em jest
  **host-agent** (Claude Code dispatchuje subagentów z promptem `references/extraction-spec.md`); headless
  `graphify extract --backend claude|openai|gemini|ollama|claude-cli…`.
- **Wyjście:** `graphify-out/graph.json` (networkx `node_link_data`), `GRAPH_REPORT.md` (god nodes, „surprising
  connections"), `graph.html` (viewer); eksporty Obsidian/wiki/SVG/GraphML/Cypher; **MCP server** nad grafem
  (`query_graph`, `get_neighbors`, `get_community`, `shortest_path`…); `--update` inkrementalne, `--watch`, `merge-graphs`.
- **Community detection:** Leiden, fallback Louvain (`seed=42`, ale „order-sensitive even with a fixed seed").
- Uwaga: na PATH jest też npm-owy `graphify.cmd` (`@sentropic/graphify`, inny projekt) — kolizja nazw.

## Model danych vs AtlasGraph
graphify: `node {id, label, file_type: code|document|concept…, source_file, source_location, community}`,
`link {source, target, relation (calls|imports|references|conceptually_related_to…), confidence: EXTRACTED|INFERRED|AMBIGUOUS,
confidence_score, source_location}`; graf domyślnie nieskierowany; **brak cytatu/evidencji tekstowej**.
Atlas: domenowe `kind`/`EdgeKind`, `source: static|llm`, `evidence = plik:linia: treść`, `rules`, `issues`.

**Atlas → graphify:** proste. `graphify.build.build_from_json({nodes, edges}, directed=True)` + `cluster()` +
`to_json(force=True)`; mapowanie: `name→label`, `kind→file_type:"concept"` + `atlas_kind`, `path→source_file`,
`edge.kind→relation`, `static→EXTRACTED`, `llm→INFERRED`, `evidence→source_location`.
**graphify → atlas:** stratne i bez sensu (nie zna bytów OpenCode ani reguł D1–D17).

## Ocena zastosowań
| | Werdykt | Dlaczego |
|---|---|---|
| (a) zastąpić fazę 3 (enrich LLM) ekstrakcją graphify | **NIE** | `.md` → ścieżka semantyczna: generyczne relacje, niedeterministyczne chunkowanie, bez cytatu, ID z nazw plików zamiast nazw agentów; łamie wymóg `evidence` i domenowych `EdgeKind` |
| (b) warstwa eksploracji nad `graph.json` atlasu (viewer, report, query/path, MCP) | **TAK, opcjonalnie** | mapper + `graphify export html` ≈ 1 dzień; darmowe „second opinion"; dla użytkownika z `/graphify`. Po stronie atlasu tylko `atlas render --format graphify` (zapis JSON w schemacie graphify, **bez wywoływania Pythona**) |
| (c) Louvain/Leiden do wyprowadzania `group` | **CZĘŚCIOWO** | jako trzecia heurystyka (po config → folder/prefiks → parent), w TS (`graphology-communities-louvain`, deterministyczny rng), wynik tylko `meta.suggestedGroup` + confidence, nigdy nie nadpisuje configu; na 76 węzłach z hubami (skille wspólne) tnie nieintuicyjnie |
| (d) indeksowanie kodu atlasu do developmentu | TAK, ale to nie decyzja produktowa | `/graphify .` lub istniejący `codegraph`; bez wpływu na architekturę |
| (e) nic | NIE | nakładanie się realne w post-processingu (klastrowanie, raport, viewer, MCP), powierzchowne w ekstrakcji |

## Ryzyka
Python w toolchainie Node (plan §1 zakazuje — graphify może być tylko zewnętrznym konsumentem `graph.json`);
niedeterminizm ekstrakcji i klastrowania (snapshoty testowe nie mogą od niego zależeć); Python 3.14rc2 lokalnie vs
binarki tree-sitter/graspologic; 6-miesięczny projekt z codziennymi release'ami i zmieniającym się schematem `graph.json`
(ochrona „shrink" wymaga `force=True`); kolizja nazwy z npm `graphify`.

## Rekomendacja
Fazy 3 nie ruszać. Do backlogu po S1: renderer `graphify` (opcja b) jako czwarty format `atlas render`, ocena po jednym
eksperymencie. Louvain w TS (opcja c) jako osobny spike po D-6.

**Eksperyment (~1 h, bez zmian w atlasie):**
1. `pnpm atlas scan fixtures/gauge-wizard --out %TEMP%\atlas-gw.json`
2. Skrypt Pythona w scratchpadzie: mapper → `build_from_json` + `cluster` + `to_json(force=True)`; `graphify export html`;
   `graphify query "who delegates to test-wizard-composer"`. Ocena: czy community = grupy z `fixtures/README.md`, czy god
   nodes = spodziewane skille.
3. Kontrola (a): `/graphify fixtures/gauge-wizard/.opencode --directed --no-viz` **dwa razy**, `diff` obu `graph.json`;
   porównać z 77 krawędziami atlasu (ile z D1/D2/D7 znalazł, ile ma `source_location`).
   Interpreter: `C:\Users\lzie2\AppData\Roaming\uv\tools\graphifyy\Scripts\python.exe`; wcześniej `uv tool upgrade graphifyy`.
