# opencode-atlas — plan realizacji

Narzędzie w TypeScript, które skanuje konfigurację OpenCode we wskazanym projekcie (agenci, skille, komendy, skrypty, pliki stanu), buduje z niej graf zależności i renderuje go w kilku widokach (D2/Mermaid, vault Obsidian, dashboard web). Graf aktualizuje się automatycznie przy zmianach plików. Warstwa LLM wzbogaca graf o relacje, których nie da się wyciągnąć deterministycznie (np. delegacje opisane prozą w promptach).

Ten dokument jest zadaniem dla Claude Code. Pracuj fazami — każda faza kończy się działającym stanem, testami i commitem. Nie przeskakuj do dashboardu, dopóki faza 1–2 nie działa na prawdziwym projekcie.

---

## 1. Zasady twarde

- **TypeScript, Node ≥ 20, ESM.** Uruchamianie przez `tsx`, testy w `vitest`. Bez Pythona, bez PowerShella, bez zależności od narzędzi systemowych (grep, sed). Wszystko musi działać na Windows i Linux/macOS — używaj `node:path`, `node:fs/promises`, spawnuj procesy przez `execa` lub `child_process` z `shell: false`.
- **Logika deterministyczna w kodzie, LLM tylko tam, gdzie tekst jest niejednoznaczny.** Parser frontmatteru, wykrywanie referencji po nazwie/ścieżce, wykrywanie sierot — to kod. LLM czyta prozę promptów i zwraca ustrukturyzowany JSON, a jego wynik jest zawsze oznaczony `source: "llm"` z `confidence`.
- **Nie wymyślaj konwencji.** Struktura `.opencode/` i pola frontmatteru mają być wyprowadzone z rzeczywistych plików projektu (faza 0) i z aktualnej dokumentacji OpenCode (sprawdź ją — układ katalogów `agent/`, `skill/`, `command/`, `plugin/` i pola takie jak `mode`, `model`, `tools`, `permission` mogły się zmienić). Jeśli coś jest niejasne, zapytaj zamiast zgadywać.
- **Graf JSON jest jedynym źródłem prawdy dla widoków.** Każdy renderer czyta `graph.json`, nigdy pliki projektu bezpośrednio.
- **Cache LLM po hashu pliku.** Zmiana jednego promptu = ponowna analiza jednego pliku.
- Repozytorium docelowe (skanowane) jest tylko do odczytu, chyba że użytkownik jawnie włączy zapis (np. generowanie vaultu Obsidian do wskazanego katalogu).

---

## 2. Architektura

Monorepo (pnpm workspaces) lub jeden pakiet z katalogami — wybierz prostsze, ale zachowaj granice modułów:

```
opencode-atlas/
  src/
    core/
      model.ts        # typy grafu (poniżej)
      scanner.ts      # znajduje pliki OpenCode w projekcie
      parsers/        # frontmatter + wykrywanie referencji per typ pliku
      graph.ts        # budowa grafu, deduplikacja, walidacja
      lint.ts         # sieroty, brakujące referencje, niespójności
      diff.ts         # porównanie dwóch snapshotów grafu
    enrich/
      llm.ts          # Anthropic SDK, structured output
      cache.ts        # sha256 → wynik, katalog .opencode-atlas/cache/
      merge.ts        # łączenie grafu statycznego z wynikami LLM
    render/
      d2.ts
      mermaid.ts
      obsidian.ts
      json.ts
    cli/
      index.ts        # commander / citty
    watch/
      watcher.ts      # chokidar → rescan → rerender → event
  web/                # faza 4: Next.js + React Flow
  fixtures/           # zanonimizowane próbki .opencode/ do testów
  docs/
    conventions.md    # wynik fazy 0
```

### Model grafu (`core/model.ts`)

```ts
type NodeKind = "agent" | "skill" | "command" | "script" | "plugin" | "state-file" | "mcp-server" | "external";

interface AtlasNode {
  id: string;                 // np. "agent:composer", "skill:gauge-spec-guard"
  kind: NodeKind;
  name: string;
  path?: string;              // ścieżka względem katalogu projektu
  summary?: string;           // 1 zdanie; z frontmatteru description lub LLM
  meta: Record<string, unknown>; // model, mode, tools, permissions, tags…
  group?: string;             // rodzina: "TW2", "TWU", "Summoner", "QA Wizard" (heurystyka po prefiksie nazwy lub katalogu + LLM)
}

type EdgeKind =
  | "uses-skill"      // agent → skill
  | "delegates-to"    // agent → agent (handoff, @wywołanie, Task)
  | "runs-script"     // agent/skill → script
  | "reads" | "writes"// → state-file
  | "invokes-command" // → command
  | "mentions";       // słaba referencja, do weryfikacji

interface AtlasEdge {
  from: string; to: string;
  kind: EdgeKind;
  source: "static" | "llm";
  confidence: number;         // static = 1.0
  evidence?: string;          // fragment tekstu / linia, skąd wynika krawędź
}

interface AtlasGraph {
  version: 1;
  projectRoot: string;
  generatedAt: string;
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  issues: LintIssue[];
}
```

`evidence` jest obowiązkowe dla krawędzi z LLM — użytkownik musi móc kliknąć i zobaczyć, skąd narzędzie wzięło relację.

---

## 3. Fazy

### Faza 0 — rozpoznanie (bez kodu produkcyjnego)

1. Przejrzyj `.opencode/` (i `opencode.json`, jeśli jest) we wskazanym projekcie. Zanotuj w `docs/conventions.md`: jakie katalogi występują, jakie pola frontmatteru się pojawiają i z jaką częstością, jak agenci odwołują się do siebie (`@nazwa`, "przekaż do", nazwa skilla w tekście, ścieżki skryptów), gdzie leżą skrypty i pliki stanu.
2. Zbuduj `fixtures/` — 3–5 reprezentatywnych plików każdego typu (zanonimizowane, jeśli trzeba), które będą podstawą testów.
3. Sprawdź w dokumentacji OpenCode aktualny układ konfiguracji i zapisz link + datę w `conventions.md`.
4. Wypisz w `conventions.md` listę wzorców referencji, które da się wykryć deterministycznie, i listę tych, które wymagają LLM.

**Gotowe, gdy:** `docs/conventions.md` istnieje, fixtures są w repo, a lista wzorców jest zatwierdzona przez użytkownika.

### Faza 1 — skaner i graf statyczny

- `scanner.ts`: znajduje pliki OpenCode w projekcie (globy wyprowadzone z fazy 0), zwraca listę z typem.
- `parsers/`: frontmatter przez `gray-matter`; ciało promptu skanowane wzorcami z fazy 0 (referencje `@agent`, nazwy skilli, ścieżki `*.js`/`*.ts`/`*.sh`, ścieżki plików stanu). Każda krawędź statyczna ma `evidence` = dopasowana linia.
- `graph.ts`: buduje `AtlasGraph`, normalizuje id, wykrywa referencje do nieistniejących węzłów (tworzy `kind: "external"` + issue).
- `lint.ts`: sieroty (skill bez użycia, agent bez wejścia, skrypt bez referencji), referencje do nieistniejących bytów, duplikaty nazw, agent bez `description`.
- CLI: `atlas scan <dir> --out graph.json`, `atlas lint <dir>`.
- Testy: snapshoty grafu z fixtures; testy jednostkowe parserów.

**Gotowe, gdy:** `atlas scan` na prawdziwym projekcie użytkownika daje graf, który użytkownik potwierdza jako zgodny z rzeczywistością (przynajmniej dla relacji statycznych).

### Faza 2 — renderery + watch

- `render/d2.ts`: kontenery per `group`, kolory per `kind`, krawędzie LLM przerywaną linią. Wyjście `.d2`; jeśli binarka `d2` jest w PATH, opcjonalnie od razu `.svg`.
- `render/mermaid.ts`: to samo w Mermaid (do wklejenia w README / PR).
- `render/obsidian.ts`: generuje katalog notatek — jedna notatka per węzeł z frontmatterem (dla Dataview) i wikilinkami per krawędź; notatka `_index.md` per grupa. Zapis tylko do katalogu podanego przez użytkownika.
- `watch/watcher.ts`: chokidar na skanowanych ścieżkach, debounce, rescan → rerender → emit zdarzenia (użyje go faza 4).
- CLI: `atlas render --format d2|mermaid|obsidian --out <path>`, `atlas watch <dir> --format …`.
- `diff.ts` + `atlas diff a.json b.json`: dodane/usunięte węzły i krawędzie — czytelny raport tekstowy.

**Gotowe, gdy:** `atlas watch` odświeża plik `.d2` przy każdej zmianie promptu, a vault Obsidian pokazuje graf w Graph view bez ręcznej edycji.

### Faza 3 — wzbogacanie LLM

- `enrich/llm.ts`: Anthropic SDK (TypeScript). Dla każdego pliku agenta/skilla prompt zwracający wyłącznie JSON: `summary` (1 zdanie), `group` (propozycja), `delegatesTo[]`, `usesSkills[]`, `readsFiles[]`, `writesFiles[]`, `checkpoints[]`, `risks[]` — każde z `evidence` (cytat ≤ 1 linia) i `confidence`. Model i klucz z env (`ANTHROPIC_API_KEY`, `ATLAS_MODEL`), sensowny domyślny model do sprawdzenia w dokumentacji.
- `enrich/cache.ts`: klucz = sha256(zawartość pliku + wersja promptu enrichera). Katalog `.opencode-atlas/cache/` w repo narzędzia lub w `--cache-dir`.
- `enrich/merge.ts`: krawędź LLM, która pokrywa się ze statyczną, nie duplikuje jej (statyczna wygrywa); nowe krawędzie wchodzą z `source: "llm"`. Konflikty (LLM twierdzi, że agent używa skilla, który nie istnieje) → issue.
- CLI: `atlas enrich <dir>` (używa cache), `--force` odświeża wszystko, `--dry-run` pokazuje, ile plików wymaga wywołania.
- Testy: enricher za interfejsem, w testach mock; test merge'u i cache'u.

**Gotowe, gdy:** drugie uruchomienie `atlas enrich` bez zmian w plikach nie wykonuje żadnego wywołania API, a zmiana jednego pliku wykonuje dokładnie jedno.

### Faza 4 — dashboard web

- `web/`: Next.js (App Router) + React Flow (lub Cytoscape.js, jeśli graf > ~150 węzłów okaże się za ciężki dla React Flow — zdecyduj po pomiarze na prawdziwym projekcie).
- Źródło danych: `graph.json` + SSE/WebSocket z watchera → live update bez przeładowania.
- Widoki:
  - graf z filtrami po `kind`, `group`, `source` (statyczne / LLM / oba) i przełącznikiem "tylko sieroty i problemy";
  - karta węzła: meta z frontmatteru, summary, krawędzie wchodzące/wychodzące z `evidence`, link do pliku (`vscode://file/...`);
  - panel Lint: lista issues z możliwością przejścia do węzła;
  - panel Diff: porównanie z ostatnim zapisanym snapshotem (`.opencode-atlas/snapshots/`), podświetlenie zmian na grafie.
- CLI: `atlas serve <dir> --port 4321` uruchamia watcher + serwer.

**Gotowe, gdy:** edycja promptu agenta w edytorze jest widoczna na grafie w przeglądarce w < 2 s, a karta agenta pokazuje pełną listę jego skilli i delegacji z dowodami.

### Faza 5 (opcjonalna) — warstwa runtime

Nałożenie na graf deklarowany faktycznych przebiegów: które agenty/skille były rzeczywiście wywołane w sesjach OpenCode. Najpierw research: gdzie OpenCode trzyma sesje i czy `opencode serve` / SDK udostępnia historię wywołań; alternatywnie parsowanie plików stanu TW2. Zaprojektuj jako osobny adapter, który dodaje `meta.runtime = { invocations, lastSeen }` do węzłów i krawędzi. Nie zaczynaj bez potwierdzenia użytkownika, że warstwa 1–4 działa.

---

## 4. Specyfikacja CLI (docelowa)

```
atlas scan   <dir> [--out graph.json]
atlas lint   <dir> [--json]
atlas render <dir> --format d2|mermaid|obsidian|json --out <path> [--enriched]
atlas enrich <dir> [--force] [--dry-run] [--cache-dir <path>]
atlas diff   <a.json> <b.json>
atlas watch  <dir> --format … --out <path>
atlas serve  <dir> [--port 4321] [--no-enrich]
```

Wszystkie komendy przyjmują `--config atlas.config.ts` (globy, wzorce referencji, mapowanie grup) — domyślne wartości pochodzą z fazy 0.

---

## 5. Definition of Done dla całości

- `pnpm test` zielone, `pnpm build` czyste, `tsc --noEmit` bez błędów (strict).
- README z instrukcją: instalacja, pierwsze uruchomienie na cudzym projekcie w 3 komendach, jak dodać nowy wzorzec referencji, jak dodać renderer.
- Działa na Windows (użytkownik pracuje na Windows) — ścieżki, watcher, spawn.
- Żaden renderer nie czyta plików projektu bezpośrednio.
- Każda krawędź ma `evidence`; każda krawędź LLM ma `confidence < 1`.

---

## 6. Sugerowany pierwszy prompt dla Claude Code

> Przeczytaj `PLAN-opencode-atlas.md`. Zacznij od fazy 0: przeanalizuj katalog `.opencode/` w projekcie `<ścieżka>`, spisz `docs/conventions.md` i przygotuj `fixtures/`. Nie pisz jeszcze kodu produkcyjnego. Zakończ listą pytań, jeśli jakieś konwencje są niejednoznaczne, oraz propozycją wzorców referencji do wykrywania deterministycznie vs przez LLM. Czekaj na moje zatwierdzenie przed fazą 1.
