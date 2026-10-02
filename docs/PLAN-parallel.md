# Plan pracy równoległej — opencode-atlas × agent-eval

> **Wznowienie pracy: zacznij od `docs/PLAN-next.md`** (stan na 2026-10-01, backlog S12+, decyzje D-13..D-17, checklisty).

> **2026-09-30 19:00 — S8 wykonane.** Repo jest monorepo `github.com/FizbanTheCoder/opencode-atlas` (prywatne): `packages/atlas` (dawny korzeń; `pnpm --filter opencode-atlas atlas …`), `packages/agent-eval` (subtree z historią; stare repo nietknięte), `packages/agent-eval/src/dashboard`. Root: `pnpm install && pnpm build && pnpm test`. Tag `v0.3.0-monorepo`. Ścieżki `src/…` w briefach S1–S4 czytaj jako `packages/atlas/src/…`. Worktree S1–S3 zmergowane (tag `v0.2.0-rc1`).

Stan na 2026-09-30. Ten dokument jest **źródłem prawdy o podziale pracy**: kto (który agent/worktree) robi co, w jakich
plikach, na jakim kontrakcie i w jakiej kolejności to mergujemy. Jest napisany tak, żeby dowolny agent (Claude Code, Codex,
OpenCode, człowiek) na dowolnej maszynie mógł podjąć strumień, czytając tylko ten plik i `docs/tasks/<strumień>.md`.

Plan produktu (fazy 0–5) pozostaje w `PLAN-opencode-atlas.md`. Tutaj jest tylko organizacja realizacji faz 2–3 oraz
integracji z agent-eval.

---

## 0. Decyzje (podjęte 2026-09-30 wieczorem; zasada użytkownika: rekomenduj opcję dającą architektowi najwięcej wglądu w potencjalne problemy)

| # | Decyzja | Rekomendacja | Blokuje | **Wynik (2026-09-30)** |
|---|---|---|---|---|
| D-1 | **Potwierdzenie grafu weles-js** jako zgodnego z rzeczywistością (kryterium „gotowe" fazy 1). | Graf przejrzany 2026-09-30: delegacje, skille, skrypty i importy zgodne; jedyne wątpliwości to D-2. Uznać za potwierdzony. | formalne zamknięcie fazy 1 | **TAK** — faza 1 zamknięta. |
| D-2 | **`@wzmianka` w treści bez `permission.task`.** Dziś każda `@agent` w ciele promptu = `delegates-to`. W weles-js daje to 2 błędne krawędzie (tagger → orkiestratory „on behalf of", qualify → validator „metadata extracted by"). Propozycja: gdy agent źródłowy **nie ma w ogóle** `permission.task`, wzmianka daje `mentions`; `delegates-to` tylko gdy `permission.task` dopuszcza cel (D1) lub jawnie zabrania (wtedy `delegation-not-permitted` jak dotąd). | Przyjąć. Zmienia decyzję #4 z `docs/conventions.md` §9 tylko dla agentów bez `permission.task`. | S4 lint-refinements | **A** — bez `permission.task` wzmianka = `mentions`; `delegates-to` tylko z D1 lub z jawnym deny (błąd). |
| D-3 | **`meta.unresolvedPaths` → ostrzeżenie lintu** `referenced-path-missing` (np. `weles-js-code-convention` wskazuje nieistniejące `cart-service.steps.ts`). | Przyjąć jako `warning`. | S4 | **TAK, warning** `referenced-path-missing`. |
| D-4 | **`orphan-skill`: warning czy info?** OpenCode ładuje skille na żądanie przez narzędzie `skill`, więc skill bez statycznej referencji nadal działa. | `info` domyślnie, `warning` przez `atlas.config.ts` (`lint.orphanSkill: "warning"`). | S4 | **warning, wyraźnie oznaczony** (nie info); + `lint.severity` w configu. |
| D-5 | Kierunek `reads`/`writes` dla plików stanu (pyt. A z §9). | Opcja (b): statycznie tylko `mentions`, LLM (S3) zamienia na `reads`/`writes` z cytatem. | S3 (kontrakt merge) | **(b)** — statycznie `mentions`, LLM (S3) doprecyzowuje `reads`/`writes`. |
| D-6 | Grupa dla skilli bez prefiksu (pyt. B z §9). | Brak grupy; lista w `atlas.config.ts → groups`; LLM proponuje `group` z `confidence`. | S3 | **config + LLM + Louvain + sygnały rozbieżności**: `group-mismatch` (LLM/Louvain vs config) i `skill-shared-across-groups` (skill używany przez ≥2 rodziny). Louvain = spike S9 po S4. |
| D-7 | **Kształt ekosystemu atlas × agent-eval.** Opcje: (a) atlas = biblioteka, agent-eval zastępuje nią swój skaner; (b) agent-eval eksportuje dane runtime, atlas je nakłada na graf (faza 5); (c) oba. | **(c)**: atlas jest prawdą statyczną, agent-eval prawdą runtime; kontrakt = `graph.json` + `runtime-overlay.json` (§4). Dwa repozytoria, atlas jako zależność npm/git. | S5 | **(c)**, ale w **jednym nowym monorepo** (patrz D-9), nie w dwóch repo. |
| D-8 | **Jeden dashboard czy dwa.** Plan fazy 4 zakłada `web/` w atlasie (Next.js + React Flow). agent-eval ma już dashboard Next.js z tekstową stroną „Map". | **Jeden dashboard w agent-eval.** Atlas dostarcza `atlas serve` (graph.json + SSE z watchera) bez własnego UI; strona „Map" w agent-eval renderuje graf (React Flow/Cytoscape) i nakłada coverage z runów. Faza 4 z planu atlasu zmienia się w „API + adapter", UI powstaje w agent-eval. | faza 4, S5 | **Jeden dashboard** (ten z agent-eval, w monorepo `packages/dashboard`). |
| D-9 | **Remote dla atlasu.** Repo nie ma `origin`. Bez tego nie da się kontynuować pracy z innej maszyny ani zależeć od atlasu z agent-eval. | Utworzyć `github.com/FizbanTheCoder/opencode-atlas`, `git push -u origin main` + branche `feat/*`. | praca z innej maszyny, S5 | **Nowe prywatne repo GitHub `FizbanTheCoder/opencode-atlas` jako monorepo pnpm**: `packages/atlas` (dzisiejszy kod), `packages/agent-eval` (`git subtree add` z historią), `packages/dashboard`. **Stare repo agent-eval zostaje nietknięte.** Migracja = strumień S8 po merge S1–S4. |
| D-10 | **openevals** (`langchain-ai/openevals`) — agent-eval go **nie używa** (sprawdzone 2026-09-30). Rozpoznanie: `docs/research/openevals.md`. Czy wprowadzić? | **Częściowo, jako opcjonalny plugin**: nowy typ asercji `trajectory-judge` (`createTrajectoryLLMAsJudge`) + adapter `traceToMessages` i `OpenCodeModelClient`; reszta asercji zostaje własna. Alternatywa bez LangChain: skopiować same prompty (MIT). Zadanie S7 w agent-eval po S5. | S7 | **Własne rozwinięcie typów asercji** (openevals tylko jako wzorzec promptów, bez zależności), w tym `trajectory-judge` na własnym sędzim; **dodać runner Claude Code** obok OpenCode i Copilot. Strumień S7 (przeformułowany). |
| D-11 | Rodzaj agenta w Herdr dla workerów (`claude` / `codex` / `opencode`). | `claude` (skill Herdr, briefy pisane pod Claude Code; działa też z innymi). | start S1–S3 | **claude** — workerzy S1–S3 wystartowali 2026-09-30 przez Herdr. |
| D-12 | **graphify** (`Graphify-Labs/graphify`, Python) — rozpoznanie w `docs/research/graphify.md`. | **Nie** zastępować fazy 3 (generyczne relacje, bez cytatu, niedeterminizm). **Tak**, opcjonalnie: renderer `atlas render --format graphify` (JSON w schemacie graphify, bez Pythona po stronie atlasu) → viewer/report/MCP graphify jako zewnętrzny konsument; Louvain w TS jako trzecia heurystyka `group` (tylko `meta.suggestedGroup`) — spike po D-6. Zadanie w backlogu S1 po merge. | — | **Renderer `graphify` + spike Louvain** (S9); graphify tylko jako zewnętrzny konsument `graph.json`. |

Wyniki D-2..D-6 są też odnotowane w `docs/conventions.md` §9 (tabela „Decyzje 2026-09-30"). S4 aktualizuje tam szczegóły reguł.

---

## 1. Strumienie pracy

Każdy strumień = osobny branch + osobny git worktree + osobny agent. Strumień jest **własnością** plików z listy; nie
dotyka niczego poza nią (wyjątek: własna sekcja w README i własny plik w `docs/tasks/`). Dzięki temu merge jest
bezkonfliktowy.

| ID | Strumień | Branch | Worktree (Windows) | Brief | Zależy od | Status |
|---|---|---|---|---|---|---|
| S1 | Renderery D2 / Mermaid / Obsidian + `atlas render` | `feat/render` | `C:/Users/lzie2/src/atlas-wt/render` | `docs/tasks/render.md` | prep (zrobione) | ✅ zmergowane 2026-09-30 (v0.2.0-rc1) |
| S2 | `diff.ts` + `atlas diff`, watcher chokidar + `atlas watch` | `feat/watch-diff` | `C:/Users/lzie2/src/atlas-wt/watch-diff` | `docs/tasks/watch-diff.md` | prep (zrobione); `watch` używa rejestru rendererów, do testów wystarczy `json` | ✅ zmergowane 2026-09-30 (v0.2.0-rc1) |
| S3 | Warstwa LLM: `enrich/llm.ts`, `cache.ts`, `merge.ts`, `atlas enrich` | `feat/enrich` | `C:/Users/lzie2/src/atlas-wt/enrich` | `docs/tasks/enrich.md` | prep; D-5, D-6 (można zacząć z rekomendacją) | ✅ zmergowane 2026-09-30 (v0.2.0-rc1); bieg z API Anthropic nadal nie wykonany — po S11 enrich działa też na tokenach OpenCode (sprawdzone) |
| S4 | Doszlifowanie lintu po decyzjach D-2..D-4, D-6 (`skill-shared-across-groups`, `group-mismatch`) | `feat/lint-refinements` | `C:/Users/lzie2/src/atlas-wt/lint-refinements` | `docs/tasks/lint-refinements.md` | D-2..D-4, D-6 (podjęte) | ✅ zmergowane 2026-09-30 (v0.3.1) |
| S5a | agent-eval: adapter na atlas (jeden skaner), `export-atlas` (runtime + pokrycie evalami), walidacja speców | `feat/atlas-integration` | `C:/Users/lzie2/src/atlas-wt/atlas-integration` | `docs/tasks/agent-eval-integration.md` | S8 | ✅ zmergowane 2026-10-01 (v0.4.0) |
| S5b | atlas: `atlas overlay`, `atlas coverage`, reguły `no-eval-coverage`/`eval-failing`/`declared-never-invoked`/`runtime-undeclared-call`, kolory w renderach | `feat/overlay-coverage` | `C:/Users/lzie2/src/atlas-wt/overlay-coverage` | `docs/tasks/overlay-coverage.md` | S8 | ✅ zmergowane 2026-10-01 (v0.4.0-rc1) |
| S6 | Dashboard: interaktywna mapa (cytoscape) z pokryciem evalami, runtime, issues, SSE | `feat/dashboard-map` | `C:/Users/lzie2/src/atlas-wt/dashboard-map` | `docs/tasks/dashboard-map.md` | S8; kontrakty S5a/S5b | ✅ zmergowane 2026-10-01 (v0.4.0) |
| S7 | agent-eval: rozwinięcie typów asercji (własne, m.in. `trajectory-judge` na własnym sędzim, prompty wg wzorca openevals) + **runner Claude Code** | `feat/assertions-claude-runner` | `C:/Users/lzie2/src/atlas-wt/assertions-claude-runner` | `docs/tasks/assertions-claude-runner.md` | S5a (zmergowane) | ✅ zmergowane 2026-10-01 (v0.5.0); runner Claude Code sprawdzony na żywo (greeter 1/1) |
| S8 | ✅ 2026-09-30 19:00 — **Migracja do monorepo** `FizbanTheCoder/opencode-atlas` (prywatne): `packages/atlas` ← to repo, `packages/agent-eval` ← `git subtree add` z historią, `packages/dashboard`; pnpm workspaces, jeden CI; stare repo agent-eval nietknięte | `main` nowego repo | nowy klon | do napisania — robi integrator | merge S1–S4 | ✅ wykonane 2026-09-30 (v0.3.0-monorepo) |
| S10 | Pokrycie pośrednie jako osobny stan `indirect` (overlay/coverage/rendery/dashboard) | `feat/indirect-coverage` | `C:/Users/lzie2/src/atlas-wt/indirect-coverage` | `docs/tasks/indirect-coverage.md` | S5a, S5b, S6 (zmergowane) | ✅ zmergowane 2026-10-01 (v0.4.2) |
| S11 | Ustawienia źródeł poświadczeń i modelu — **osobno dla atlasu i agent-eval** (wspólna biblioteka `packages/llm-providers`: harness OpenCode/Claude Code, Anthropic, OpenRouter, OpenCode Zen, OpenAI-compatible; role per narzędzie; `providers` CLI; strona `/settings/providers` z sekcjami Atlas/Agent-eval; rejestr użycia tokenów) | `feat/provider-settings` | — | `docs/tasks/provider-settings.md` | S7, S10 (merge, bo dotykają judge/enrich) | ✅ zmergowane 2026-10-01 (v0.6.0); generator (`case-generator.ts`) jeszcze na starej ścieżce — 1 mały krok |
| S12 | CI dla monorepo: GitHub Actions (Ubuntu + Windows × Node 22/24: install/build/typecheck/test + smoke CLI; `next build`), flaky `db-schema`/`map-perf` ujarzmione, badge | `feat/ci` | `C:/Users/lzie2/orca/workspaces/fizban_open_code_visualization/grayling` | `docs/tasks/ci.md` | — | ✅ zmergowane 2026-10-01 (v0.6.1, dogrywka v0.6.2 = better-sqlite3 13); PR #1/#2, 3 biegi do zielonego (Node 20 niemożliwy z pnpm 11; 2 testy pisane pod Windows) |
| S13 | Generator przypadków na `llm-providers` (rola `generate`, `--provider/--model`, schemat JSON, raport odrzuconych), usunięcie `@opencode-ai/sdk` | `feat/generator-providers` | worktree Orca `grayling` | `docs/tasks/generator-providers.md` | S11 | ✅ zmergowane 2026-10-01 (v0.7.0); żywy test: greeter 7 przypadków przez harness OpenCode |
| S17 | Pokrycie weles-js evalami poza repo klienta (`C:/Users/lzie2/src/weles-evals`), 15 stubów + runy przez OpenCode w kopiach, overlay na realnych runach; dashboard `evalsDir` per projekt | `feat/weles-evals` | worktree Orca `grayling` | `docs/tasks/weles-evals.md` | S5, S10, S13 | ✅ zmergowane 2026-10-01 (v0.8.0); 23 runy, ~0,76 USD; 4 wnioski → S22/S23 |
| S22 | Stan `stub` w pokryciu: spec, którego wszystkie przypadki mają tag `stub`, to osobny stan (kolumna, kolor, reguła `eval-coverage-stub` info), nie liczy się do procentu; `declared-never-invoked` ze źródła-stubu = info | `feat/stub-coverage` | worktree Orca `grayling` | `docs/tasks/stub-coverage.md` | S10, S17 | ✅ zmergowane 2026-10-02 (v0.9.0); weles-js: 100 % → 34,8 % (+15 stub), warningi never-invoked 26 → 13 |
| S23 | `declared-never-invoked` tylko dla agent/skill/command; `export-atlas --db` powtarzalne (scalanie baz po `runId`) | `feat/never-invoked-scope` | worktree Orca `grayling` | `docs/tasks/never-invoked-scope.md` | S17, S22 | ✅ zmergowane 2026-10-02 (v0.9.1); weles-js: 57 → 20 info, wracają 2 starsze failingi |
| S15 | Pamięć dashboardu: backpressure + wspólna serializacja SSE, cache runtime, limity logów zadań, `dashboard --prod` buduje na żądanie | `feat/dashboard-memory` | worktree Orca `grayling` | `docs/tasks/dashboard-memory.md` | S6 | ✅ zmergowane 2026-10-02 (v0.9.2); pomiar: dev 650→950 MB rośnie, `--prod` 250→320 MB płasko |
| S14 | Walidacja renderów prawdziwymi narzędziami: parser Mermaid (mermaid+jsdom), kompilacja d2 → SVG, spójność sejfu Obsidian; poprawka escapowania `$` w d2 | `feat/render-validation` | worktree Orca `grayling` | `docs/tasks/render-validation.md` | S1 | ✅ zmergowane 2026-10-02 (v0.9.3); znaleziono i naprawiono błąd d2 (`$1` w opisach komend) |
| S18 | Grupy weles-js jawnie w `atlas.config.mjs` poza repo klienta (`--config` + `atlasConfig` w rejestrze dashboardu); `group-mismatch` dla grup z konfiguracji = decyzja | `feat/weles-groups` | worktree Orca `grayling` | `docs/tasks/weles-groups.md` | S9 | ✅ zmergowane 2026-10-02 (v0.9.6); weles-js: 2 warningi → 0 |
| S9 | Spike Louvain w TS (`graphology-communities-louvain`, deterministyczny rng) → `meta.suggestedGroup` + `group-mismatch`; renderer `graphify` (D-12) | `feat/louvain-graphify` | `C:/Users/lzie2/src/atlas-wt/louvain-graphify` | `docs/tasks/louvain-graphify.md` | S5b (zmergowane) | ✅ zmergowane 2026-10-01 (v0.4.1) |

### Co już jest na `main` (commit „prep")

- CLI ładuje komendy automatycznie z `src/cli/commands/*.ts` — każdy strumień **dodaje własny plik**, nikt nie edytuje
  `src/cli/index.ts`. Wspólne helpery (`summarize`, `formatIssue`) w `src/cli/shared.ts`.
- Interfejs rendererów `src/render/types.ts` (`Renderer`, `RenderOptions`, `RenderResult`), rejestr `src/render/index.ts`
  (`getRenderer`, `listRenderers`, `renderToDisk`) i renderer `json` z `filterGraph` (wspólne filtry `--groups`,
  `--kinds`, `--only-issues`, `--no-llm`). S1 dodaje kolejne renderery do tablicy w `index.ts` (jedyny wspólny punkt —
  trzy linie, konflikt trywialny).
- Zależności `chokidar` i `@anthropic-ai/sdk` już w `package.json`/`pnpm-lock.yaml` — strumienie nie dodają zależności.
  Jeśli strumień naprawdę potrzebuje nowej paczki, dodaje ją osobnym commitem „deps: …" i zgłasza to w Statusie.

---

## 2. Kontrakty między strumieniami

### 2.1 Wejście rendererów i watchera: `AtlasGraph`
Model w `src/core/model.ts` jest **zamrożony** na czas S1–S3. Zmiany modelu tylko przez S4 i tylko addytywne
(nowe pola `meta`, nowe reguły lintu). Renderery czytają wyłącznie `AtlasGraph`, nigdy pliki projektu (plan §1).

### 2.2 `atlas render <dir|graph.json>`
Argument może być katalogiem projektu (wtedy scan) **albo** ścieżką do `*.json` (wtedy graf z pliku — tak render
dostaje graf wzbogacony przez S3 bez zależności od S3). Opcje: `--format d2|mermaid|obsidian|json`, `--out <path>`,
`--groups a,b`, `--kinds agent,skill`, `--only-issues`, `--no-llm`. Krawędzie `source: "llm"` rysowane linią przerywaną.

### 2.3 Watcher (S2) → renderery (S1) i dashboard (S6)
```ts
// src/watch/watcher.ts
export interface WatchOptions { debounceMs?: number; config?: AtlasConfig }
export interface AtlasWatcher {
  on(event: "graph", cb: (graph: AtlasGraph, changedPaths: string[]) => void): this;
  on(event: "error", cb: (err: Error) => void): this;
  close(): Promise<void>;
}
export function watchProject(root: string, options?: WatchOptions): Promise<AtlasWatcher>;
```
CLI `atlas watch <dir> --format … --out …` = `watchProject` + `renderToDisk` na każde zdarzenie `graph`. S6 użyje tego
samego emitera do SSE.

### 2.4 Diff (S2)
```ts
// src/core/diff.ts
export interface GraphDiff { addedNodes: AtlasNode[]; removedNodes: AtlasNode[]; changedNodes: {before: AtlasNode; after: AtlasNode; fields: string[]}[];
                             addedEdges: AtlasEdge[]; removedEdges: AtlasEdge[]; addedIssues: LintIssue[]; resolvedIssues: LintIssue[] }
export function diffGraphs(a: AtlasGraph, b: AtlasGraph): GraphDiff;
export function formatDiff(d: GraphDiff): string; // czytelny raport tekstowy
```
Tożsamość węzła = `id`, krawędzi = `from|to|kind`, issue = `rule|nodeId|path`.

### 2.5 Enrich (S3)
```ts
// src/enrich/llm.ts — LLM za interfejsem, w testach mock
export interface EnrichInput { nodeId: string; kind: NodeKind; path: string; content: string }
export interface EnrichFinding { target: string; kind: EdgeKind; evidence: string; confidence: number }
export interface EnrichResult { summary?: string; group?: string; groupConfidence?: number; findings: EnrichFinding[]; checkpoints: string[]; risks: string[] }
export interface Enricher { analyze(input: EnrichInput): Promise<EnrichResult>; readonly promptVersion: string }
// src/enrich/cache.ts — klucz sha256(content + promptVersion + model), katalog .opencode-atlas/cache/ lub --cache-dir
// src/enrich/merge.ts — mergeEnrichment(graph, results): AtlasGraph
```
Zasady merge: statyczna krawędź wygrywa (LLM nie duplikuje); nowa krawędź wchodzi z `source: "llm"`, `confidence < 1`,
`evidence` obowiązkowe; cel nieistniejący → issue `llm-unresolved-reference` (bez węzła `external`); `summary` z LLM
tylko gdy węzeł nie ma `summary` z frontmatteru (inaczej `meta.llmSummary`); `group` z LLM tylko gdy węzeł nie ma
grupy. `mentions` → `reads`/`writes` na plikach stanu wg D-5(b).

### 2.6 Overlay runtime (S5, plan faza 5)
Plik produkowany przez agent-eval, konsumowany przez atlas:
```jsonc
// runtime-overlay.json
{ "version": 1, "projectRoot": "C:/…/weles-js", "generatedAt": "…", "source": "agent-eval",
  "window": { "from": "…", "to": "…", "runs": 42 },
  "nodes": { "agent:test-wizard": { "invocations": 42, "lastSeen": "…", "runIds": ["…"] },
             "skill:gauge-spec-guard": { "invocations": 17, "lastSeen": "…" } },
  "edges": { "agent:test-wizard->agent:test-wizard/test-wizard-composer": { "invocations": 40, "lastSeen": "…" } },
  "unmatched": ["some-name-agent-eval-could-not-map"] }
```
Atlas: `atlas overlay <graph.json> <runtime-overlay.json> --out graph.json` dopisuje `meta.runtime` do węzłów i krawędzi
oraz issues `runtime-undeclared-call` (wywołanie bez statycznej krawędzi) i `declared-never-invoked` (info).
Mapowanie nazw: agent-eval używa krótkich nazw (`test-wizard-composer`) — atlas rozwiązuje aliasem jak D2.

---

## 3. Definition of Done każdego strumienia

1. `pnpm test`, `pnpm typecheck`, `pnpm build` zielone **w worktree**; nowe testy dla nowego kodu (renderery: snapshot
   z małego, ręcznie napisanego grafu `tests/fixtures/graph.small.json`, NIE ze skanu fixtures — żeby zmiany lintu z S4
   nie psuły snapshotów S1).
2. Ręczny test na prawdziwym projekcie: `pnpm atlas <cmd> C:/Users/lzie2/src/1und1/weles-js …` — wynik opisany w Statusie.
3. Działa na Windows (ścieżki `node:path`, brak `sh`/`grep`, spawn z `shell: false`).
4. README: sekcja dla nowej komendy; `docs/conventions.md` tylko jeśli zmieniają się konwencje (S4).
5. Commity na branchu strumienia, wiadomości `feat(<strumień>): …`; bez rebase na main w trakcie (merguje integrator).
6. Na końcu: sekcja **Status** w `docs/tasks/<strumień>.md` (co zrobione, co pominięte i dlaczego, otwarte pytania,
   ostatni commit). To jest jedyny kanał raportu — integrator czyta tylko to.

---

## 4. Kolejność merge i test integracyjny

1. **S4 lint-refinements** (zmienia semantykę grafu; małe) → `main`, zaktualizować snapshoty.
2. **S1 render** → `main`.
3. **S2 watch-diff** → `main`; sprawdzić `atlas watch weles-js --format d2` na żywo (edycja promptu → nowy `.d2` < 2 s).
4. **S3 enrich** → `main`; test: `atlas enrich weles-js --dry-run` pokazuje N plików, drugie uruchomienie bez zmian = 0
   wywołań API, zmiana jednego pliku = 1 wywołanie.
5. Tag `v0.2.0`; **S8 migracja do monorepo** (integrator): nowe prywatne repo, `packages/atlas` = to repo (historia zachowana: `git filter-repo --to-subdirectory-filter packages/atlas` na kopii), `packages/agent-eval` przez `git subtree add --prefix packages/agent-eval <url-agent-eval> main`, `pnpm-workspace.yaml`, jeden CI. Od tej chwili praca toczy się w monorepo; ten katalog i `atlas-wt/*` stają się archiwum.
6. **S5 agent-eval-integration** → `main` monorepo; test: `agent-eval map --graph` daje ten sam Mermaid co
   `atlas render --format mermaid`; `agent-eval export-runtime` + `atlas overlay` na weles-js.
7. **S6 serve + dashboard** — brief po D-8.

Merge robi integrator (sesja w głównym workspace): `git merge --no-ff feat/<x>`, `pnpm install`, `pnpm test`,
`pnpm atlas lint weles-js`. Konflikty spodziewane tylko w `src/render/index.ts` (tablica rendererów) i README.

---

## 5. Odtworzenie środowiska (Herdr, worktree, agenci)

Worktree były tworzone przez Herdr z workspace atlasu (`wP` w sesji z 2026-09-30; ID są per serwer — odczytać z
`herdr workspace list`). Odtworzenie na innej maszynie (po D-9, po `git clone`):

```bash
# w katalogu klona atlasu
herdr worktree create --cwd "$PWD" --branch feat/render           --path ../atlas-wt/render           --label atlas:render           --no-focus
herdr worktree create --cwd "$PWD" --branch feat/watch-diff       --path ../atlas-wt/watch-diff       --label atlas:watch-diff       --no-focus
herdr worktree create --cwd "$PWD" --branch feat/enrich           --path ../atlas-wt/enrich           --label atlas:enrich           --no-focus
herdr worktree create --cwd "$PWD" --branch feat/lint-refinements --path ../atlas-wt/lint-refinements --label atlas:lint-refinements --no-focus
# bez Herdr: git worktree add -b feat/render ../atlas-wt/render main   (itd.)
```

Start agenta w worktree (root pane workspace'u z odpowiedzi `worktree create` → `.result.root_pane` lub `herdr pane list`):

```bash
herdr agent start atlas-render --kind claude --pane <pane-id>
herdr agent prompt atlas-render "Jesteś w worktree feat/render. Przeczytaj docs/PLAN-parallel.md i docs/tasks/render.md, wykonaj zadanie zgodnie z DoD, commituj na tym branchu, na końcu uzupełnij sekcję Status w docs/tasks/render.md. Nie dotykaj plików spoza listy własności." --wait --timeout 600000
```

Bez Herdr: otworzyć terminal w worktree i uruchomić `claude` (lub `codex`, `opencode`) z tym samym promptem. Z innej
maszyny: `git fetch && git checkout feat/render` i ten sam prompt.

Monitorowanie: `herdr agent list`, `herdr agent read atlas-render --source recent-unwrapped --lines 80`. Po zakończeniu
agent zostawia raport w `docs/tasks/<strumień>.md` → integrator merguje wg §4.

---

## 6. Dziennik

- 2026-09-30 (wieczór): rozpoznanie openevals (D-10) i graphify (D-12) w `docs/research/`; start workerów S1–S3 przez Herdr.
- 2026-09-30: faza 1 zweryfikowana na weles-js (76 węzłów, 119 krawędzi); fix D14 (importy w template literals);
  prep commit (rejestr komend CLI, interfejs rendererów, deps); rozpoznanie agent-eval (skaner-dubel, dashboard Next.js,
  `runs.used_*` jako źródło overlay runtime); worktree S1–S3 utworzone przez Herdr; decyzje D-1..D-11 otwarte.

- 2026-10-01: workerzy wznowieni po limicie; S5b, S5a, S6 zmergowane do main (atlas 184 testów, agent-eval 563); historia przepisana na tożsamość FizbanTheCoder (0 śladów konta służbowego, force-push); dashboard pod Turbopack naprawiony; end-to-end na prawdziwych runach: xport-atlas → tlas overlay → tlas coverage → /api/map.

- 2026-10-01 14:30: **wszystkie strumienie S1–S11 zmergowane** (ostatni tag v0.6.0). Poprawki integratora: duplicate-name tylko dla rodzajów rejestrowych, skrypty zawsze z basename; ochrona projektów read-only w dashboardzie; dashboard restartowany z AGENT_EVAL_READONLY_PATHS. Otwarte: generator na starej ścieżce (S11), map-perf i db-schema flaky pod obciążeniem, brak klucza Anthropic/OpenRouter do testów tych dostawców.
- 2026-10-01 17:30: **S12 zmergowane** (v0.6.1) — pierwsze CI monorepo (`.github/workflows/ci.yml`): Ubuntu+Windows × Node 22/24, `next build`. Pierwszy bieg na Linuksie wykrył 2 testy pisane pod Windows (plik klucza 644 → `doctor` warn; `C:/proj` nierelatywny na POSIX) i brak zgodności pnpm 11 z Node 20 (root `engines >= 22.13`). Kolejne: S13 (generator na llm-providers).
- 2026-10-01 18:30: **S13 zmergowane** (v0.7.0) — generator na `llm-providers`, `@opencode-ai/sdk` poza repo; wszystkie ścieżki LLM (enrich, judge, generate, runner) idą przez jedną bibliotekę i jeden rejestr użycia. Następne: S14/S15 lub S17.
- 2026-10-01 19:30: **S17 zmergowane** (v0.8.0) — pierwsze użycie narzędzia na realnym projekcie z evalami poza repo klienta: 100 % „pokrycia” po stubach, 5 zaobserwowanych delegacji dzięki `parent:`, 0 niezadeklarowanych wywołań, 2 failing (`shared/gauge-spec-validator` 4/6, `test-wizard-composer`), 26+44 `declared-never-invoked` (większość to artefakt stubów i krawędzie skrypt→skrypt). Dashboard czyta `evalsDir` z rejestru projektów. Backlog: S22 (stan `stub`), S23 (reguła never-invoked tylko dla agent/skill/command).
- 2026-10-02 08:30: **S22 zmergowane** (v0.9.0) — czwarty stan pokrycia `stub` w atlasie, eksporcie i dashboardzie; weles-js wraca do uczciwych 34,8 % (+15 stub), 13 realnych ostrzeżeń never-invoked zamiast 26. Incydent: dashboard 3003 (`next dev`) 5,4 GB RSS po 16 h → maszyna z 1,4 GB wolnej pamięci, `tsc` trwał 3 h; proces zrestartowany jako odłączony. S15 ma teraz twardy dowód. Następne: S23.
- 2026-10-02 10:00: **S23 zmergowane** (v0.9.1) — reguła never-invoked bez szumu skrypt→skrypt, eksport z wielu baz (weles-js: 28 runów z dwóch baz, 4 failing zamiast 2). Autor repo weles-js dodał commit `bfa799a` (questmaster) — nie nasza zmiana. Następne: S15 (pamięć dashboardu), S14.
- 2026-10-02 11:00: **S15 zmergowane** (v0.9.2) — SSE z „najnowszy wygrywa”, limity logów, `dashboard --prod` naprawione (budowanie na żądanie). Pomiar pokazał, że wzrost pamięci to `next dev` (idle płasko, pod przebudowami +300 MB/4 min), a produkcja jest ~3× mniejsza i płaska → dashboard długo działający uruchamiać z `--prod`. Następne: S14.
- 2026-10-02 12:15: **S14 zmergowane** (v0.9.3) — rendery walidowane parserem Mermaid, kompilatorem d2 i kontrolą sejfu Obsidian (też na weles-js). Znaleziony błąd: `$` w tekście psuł cały diagram d2. Następne: S16, S18–S21.
- 2026-10-02 14:00: **S18 zmergowane** (v0.9.6) — grupy weles-js zadane w `weles-evals/atlas.config.mjs`, `group-mismatch` z konfiguracji nie krzyczy po decyzji architekta (mocna niezgodność ≥ 0,8 → info). Następne: S19, S20.
