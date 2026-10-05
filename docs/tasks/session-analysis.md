# S24 — Analiza zapisanych sesji agentów (zakładka „Sessions”)

Monorepo, branch `feat/session-analysis`. Zlecenie użytkownika (2026-10-05): zakładka, do której można dodać 1–10 zapisanych sesji
OpenCode (zorkiestrowany agent, w którym m.in. odpowiedź do użytkownika kończy się surowym JSON-em zamiast zwykłej odpowiedzi), żeby
(1) zdefiniować klasy problemów, (2) powiązać je ze strukturą i etapem, (3) analizować wiele sesji naraz, (4) mieć analizator
błędów i optymalizacji (tokeny, skuteczność, szybkość, komunikacja), (5) generować evale pokrywające znalezione problemy.
**Cel to narzędzie ogólne**, nie analiza konkretnej sesji — próbka (`session-ses_ef44.md`, tylko odczyt) posłużyła do rozpoznania formatu.

## 1. Co jest zasadne i wykonalne (ocena założeń)

| # | Założenie | Ocena | Dlaczego / ograniczenia |
|---|---|---|---|
| 1 | Zdefiniować klasy problemów | **Zasadne, w pełni wykonalne** | Większość klas to reguły deterministyczne na ustrukturyzowanych danych (statusy narzędzi, kontrakt „JSON only”, powtórzenia wywołań, rozmiary promptów). Katalog niżej. Klasy subiektywne (jakość wyjaśnień) wymagałyby LLM — poza zakresem tej wersji. |
| 2 | Powiązanie ze strukturą i etapem | **Zasadne, wykonalne** | `task.subagent_type`, wywołania `skill` i skrypty w `bash` mapują się na węzły grafu atlasu (agent/skill/script), a `delegates-to`/`uses-skill` dają „deklarowane vs zaobserwowane”. Etap: generyczny wykrywacz `phase: X` / `cycle: n/m` w tekście agenta (konwencja zorkiestrowanych agentów) + agent i indeks tury; **bez konwencji etap = agent**. |
| 3 | Wiele sesji (1–10) naraz | **Zasadne, wykonalne** | Agregacja metryk per agent/subagent/etap, rekurencja reguł (w ilu sesjach), outliery, „deklarowane, ale nigdy nie użyte” rośnie w wiarygodności z liczbą sesji. Limit 10 na analizę jest twardy w UI/API (koszt parsowania i czytelność). |
| 4 | Analizator: błędy, tokeny, skuteczność, szybkość, komunikacja | **Zasadne w części deterministycznej; ostrożnie w „skuteczności”** | Tokeny, koszt i czasy są **mierzalne** w eksporcie JSON; marnowanie (powtórzenia, zduplikowane ładunki, rozrost kontekstu) da się oszacować i wycenić. „Skuteczność” = proxy (błędy, pętle, ponowienia, user musiał dopytać „?”), nie dowód poprawności biznesowej. Przyczynowości nie dowodzimy — każdy finding to **hipoteza z dowodem** (tura, fragment). Opcjonalny recenzent LLM (rola `analyze`) jest zaprojektowany, ale nie jest częścią tej wersji. |
| 5 | Generowanie evali z problemów | **Zasadne jako szkice do przeglądu, nie jako automat** | Znaleziony problem → asercja istniejącego typu (`regex`, `not_contains`, `invocation`, `delegation`, `metrics`). Prompt do odtworzenia = pierwsza wiadomość użytkownika (+ `continue_on_checkpoint` dla wieloturowych). **To nie są stuby** (lekcja S22): każdy przypadek ma realne asercje i tag `from-session`. Szkice trafiają do `evals/drafts/` (runner czyta tylko `*.eval.yaml` w katalogu głównym), czyli nic nie uruchamia się samo ani nie kosztuje tokenów. Przeuczenie na jednej sesji jest realnym ryzykiem — dlatego szkic niesie listę „czego nie pokrywa”. |

### Czego NIE obiecujemy
- Automatycznej naprawy promptów ani dowodu, że dana zmiana poprawi wynik.
- Oceny merytorycznej poprawności odpowiedzi (np. czy scenariusz testowy jest dobry).
- Dokładnych tokenów dla eksportu **markdown** (brak liczb w pliku) — tylko szacunek z długości tekstu, jawnie oznaczony.

## 2. Dane wejściowe (rozpoznane na prawdziwym eksporcie)

| Źródło | Co zawiera | Użycie |
|---|---|---|
| `opencode export <id>` (JSON) | tokeny (input/output/reasoning/cache), koszt, czasy wiadomości i narzędzi, statusy, `task.input` (`subagent_type`, `prompt`), `metadata.sessionId` sesji potomnej | **źródło główne**; pełna dokładność |
| `opencode export <id> --sanitize` | to samo, ale `input`/`metadata` narzędzi zamazane (`redacted`) — gubi `subagent_type` i identyfikatory potomne | **niewspierane dla struktury**; narzędzie samo maskuje sekrety |
| eksport markdown z TUI (`session-*.md`) | tytuł, id, daty, tury z agentem/modelem/czasem, wywołania narzędzi z `Input`/`Output` | zapas; tokeny **szacowane** |

Sesja potomna (subagent) to osobna sesja: sam eksport rodzica ma wyniki `task`, ale nie tokeny dziecka. Import po identyfikatorze (CLI
`opencode export`, lokalnie) pobiera potomków rekurencyjnie (głębokość ≤ 3) — wtedy wiadomo, ile naprawdę kosztował każdy podagent.

## 3. Katalog problemów (reguły)

Kategorie: `communication` (użytkownik), `contract` (umowa między agentami), `reliability` (błędy), `loop` (powtórki), `tokens` (spalanie),
`latency` (czas), `structure` (niezgodność z grafem). Każda reguła ma id, poziom, dowód (tura + fragment), szacowany wpływ (tokeny/ms)
i rekomendację.

| Reguła | Kategoria | Co wykrywa |
|---|---|---|
| `final-reply-json` | communication | końcowa odpowiedź tury (bez wywołań narzędzi) jest surowym JSON-em zamiast tekstu dla człowieka |
| `user-confusion` | communication | krótka wiadomość użytkownika tuż po odpowiedzi agenta (`?`, „co”, „why”) — musiał dopytywać |
| `no-final-answer` | communication | sesja kończy się turą bez tekstu dla użytkownika |
| `subagent-contract-violation` | contract | prompt żąda „JSON only”, a wynik podagenta nie jest czystym JSON-em (proza, płotki ```), albo wynik pusty |
| `task-not-completed` | reliability | `task` zakończył się innym stanem niż `completed` |
| `tool-error` | reliability | status `error` lub wzorce błędów w wyniku narzędzia; dla `bash` rozpoznaje skrypt |
| `repeated-tool-call` | loop | to samo wywołanie (narzędzie + identyczne wejście) ≥ N razy; wycena zmarnowanych tokenów/czasu |
| `ping-pong` | loop | naprzemienne A,B,A,B delegacji |
| `retry-without-change` | loop | ponowienie nieudanego wywołania z identycznym wejściem |
| `cycle-limit-reached` | loop | licznik cykli `n/m` doszedł do limitu |
| `duplicate-payload` | tokens | duże fragmenty promptów powtórzone w wielu delegacjach (zamiast przekazania plikiem/artefaktem) |
| `large-tool-output` / `large-prompt` | tokens | wyjątkowo duży wynik narzędzia / prompt delegacji |
| `context-bloat` | tokens | pojedyncza tura z bardzo dużym kontekstem |
| `low-cache-hit` | tokens | cache promptu prawie nie działa mimo dużego wejścia |
| `reasoning-heavy` | tokens | reasoning dominuje nad odpowiedzią |
| `slow-turn` | latency | tura wyraźnie wolniejsza od mediany i od progu bezwzględnego |
| `unknown-subagent` / `undeclared-delegation` | structure | delegacja do agenta spoza grafu / bez krawędzi `delegates-to` od wywołującego |
| `skill-never-loaded` | structure | agent deklaruje skill (`uses-skill`), a w analizowanych sesjach nigdy go nie załadował (rośnie z liczbą sesji) |
| `declared-delegation-unused` | structure | zadeklarowana delegacja nigdy nie wystąpiła w żadnej z sesji, choć agent działał |

Progi są konfigurowalne (`SessionThresholds`); domyślne są ostrożne (mało fałszywych alarmów, bo to narzędzie ma budować zaufanie).

## 4. Architektura (bezpieczna, addytywna)

- **Nowy kod tylko w nowych miejscach**: `packages/agent-eval/src/sessions/*` (czysty rdzeń: model, parsery, reguły, agregacja, generator
  evali, magazyn), CLI `agent-eval sessions …`, trasy `app/api/sessions/*`, strona `app/sessions/*`. Istniejące pliki: tylko link w nawigacji
  i rejestracja komendy CLI.
- **Magazyn plikowy** (bez zmian schematu bazy): `<repoRoot>/agent-eval.sessions/<projectKey>/<sessionId>.json` (znormalizowana, zredagowana
  sesja; oryginał nie jest kopiowany). Wszystko lokalnie; nic nie opuszcza maszyny.
- **Bezpieczeństwo**: identyfikatory sesji walidowane (`^[A-Za-z0-9_.-]{1,80}$`), limit rozmiaru uploadu 20 MB, JSON.parse w try/catch,
  maskowanie sekretów (`llm-providers.redact`) przed zapisem, treść sesji wyświetlana wyłącznie jako tekst (React), zapis evali tylko przez
  `writableEvalsDir` (projekty read-only chronione), import po id uruchamia `opencode export` bez powłoki (argumenty tablicą).
- **Regresja**: gałąź `feat/session-analysis`, PR z pełnym CI (Ubuntu + Windows × Node 22/24); żaden istniejący test nie jest modyfikowany poza
  testem listy komend CLI, jeśli taki istnieje.

## 5. Etapy

1. Rdzeń + parsery + reguły + agregacja + testy (na syntetycznych fixture’ach powielających kształt eksportu).
2. CLI `agent-eval sessions import|analyze|evals`.
3. API + zakładka (lista do 10 sesji, oś czasu z tabelą per-etap, findings, struktura, generowanie szkiców evali).
4. Weryfikacja na prawdziwych eksportach (JSON i markdown) oraz na serwerze produkcyjnym dashboardu.

## Status

✅ **Wykonane na gałęzi `feat/session-analysis` (2026-10-05)** — moduł addytywny, istniejące funkcje bez zmian (jedyna zmiana w istniejącym UI: link „Sessions” w nawigacji).

- Rdzeń `src/sessions/*`: parsery (JSON `opencode export` + markdown TUI), maskowanie sekretów, wykrywanie etapów (`phase:` / `cycle n/m`, dziedziczone przez sesje subagentów), 20 reguł / 7 kategorii, analizator (oś czasu z kotwicami znalezisk, czas własny agenta vs wall-clock, statystyki etap/narzędzie/delegacja z realnymi tokenami dzieci, nawroty reguł przez ≤10 sesji, outliery), powiązanie z grafem atlasa, generator evali (`drafts/`, prawdziwe asercje), magazyn plikowy, import przez `opencode export`.
- CLI `agent-eval sessions import|list|analyze|evals|rm`; dashboard: `/sessions` + `/api/sessions[/analyze|/evals]`.
- Testy: 46 w `tests/sessions/`. Zweryfikowane na żywo na prawdziwej sesji (root + 9 subagentów) w izolowanym magazynie; weles-js nietknięty.
- Świadome ograniczenia: eksport markdown nie ma tokenów/kosztów/czasów narzędzi (szacunki oznaczone `~`); `--sanitize` czyni eksport bezużytecznym dla struktury; werdykty „zadeklarowane, nieużyte” wymagają ≥2 sesji root; reguły to heurystyki (hipotezy z dowodem).
- Później: opcjonalny recenzent LLM (rola `analyze`), eksport sesji jako overlay mapy (`source: 'sessions'`).
