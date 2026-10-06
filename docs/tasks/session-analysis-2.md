# S25 — Analiza sesji, etap 2: nowe klasy problemów, porównywanie sesji, oczekiwane zachowanie

Status: **plan do akceptacji** (2026-10-05). Rozszerza S24 (`docs/tasks/session-analysis.md`, v0.10.1). Zasada bez zmian: moduł addytywny, nic nie psuje istniejących funkcji, każdy etap na osobnej gałęzi z zielonym CI, narzędzie ogólne (nie analiza jednej sesji).

## 1. Ocena pomysłów 1–6

| # | Pomysł | Sens | Jak rozwiązać | Ryzyko |
|---|--------|------|---------------|--------|
| 1 | Pominięte kroki (skill niewywołany, przeskoczony etap) | **Wysoki**, ale wymaga wiedzy „co powinno się wydarzyć” | Trzy źródła oczekiwań, od najtańszego: (a) **z korpusu** — krok obecny w ≥70% podobnych sesji, a brak w tej = odchylenie od rówieśników (zależy od porównywania, pkt 3); (b) **z instrukcji** — wzorce „zawsze załaduj skill X przed Y” wydobyte z markdownów agentów (atlas ma już `readInstructionPatterns`); (c) **jawny config** — opcjonalna sekcja `sessions.expect` (kolejność etapów, „po etapie X wymagany skill Y”) | (a) fałszywe alarmy przy małym korpusie → próg min. 4 podobnych sesji; (b) niepewne wzorce → severity info |
| 2 | Rozjazd słowa z czynem | **Średni**, tylko wąskie przypadki są wiarygodne | Wdrażamy tylko: sukces w ostatniej odpowiedzi mimo nieudanego ostatniego wywołania narzędzia; plik wskazany w odpowiedzi jako zapisany, którego nie ma w wywołaniach write/edit. „Agent pyta o to samo ponownie” wymaga semantyki → tylko recenzent LLM | Heurystyki tekstowe → etykieta „hipoteza”, domyślnie warning, nie error |
| 3 | Jakość komunikacji | **Wysoki** dla części deterministycznych | Wdrażamy: język odpowiedzi ≠ język użytkownika (pl/en po znakach i słowach funkcyjnych), wyciek wewnętrznych znaczników (`STATE phase:`, składnia wywołań narzędzi) do tekstu dla człowieka, powtórzenie polecenia przez użytkownika (podobieństwo kolejnych wiadomości), korekta użytkownika („nie o to”, „źle”). Pomijamy „ściana tekstu” (subiektywne) i „brak wniosku” (słabe) | Język: mieszane wiadomości → próg pewności |
| 4 | Bezpieczeństwo | **Wysoki**, tanie i deterministyczne | `permission-denied` (wzorce w wyniku narzędzia), `secret-in-output` (licznik zamaskowanych sekretów z importu — dziś maskujemy po cichu, nie zgłaszamy), `destructive-command` (rm -rf, push --force, reset --hard, DROP) jako info „wykonano”, bo „bez potwierdzenia” nie da się wiarygodnie ustalić | Znaleziska o sekretach nie mogą same wyciekać: pokazujemy typ i miejsce, nie wartość |
| 5 | Dopasowanie modelu/kosztu | **Częściowo**; bez dolarów (decyzja: tokeny) | Zostają reguły tokenowe: `tiny-answer-big-context` (krótka odpowiedź przy ogromnym wejściu), `fat-baseline-context` (pierwsza tura już ma duży kontekst = rozbudowane instrukcje agenta), subagent z całym kontekstem (rozszerzenie `duplicate-payload`). „Za drogi model” odpada: wymaga cennika/warstw modeli, których nie chcemy utrzymywać | — |
| 5b | Analiza między sesjami (regresja, najdroższy etap, klastrowanie błędów) | **Wysoki** — to jest Twój pkt 3 | Patrz §3 (porównywanie) | Średni nakład |
| 6 | Recenzent LLM | **Średni**, tylko opt-in | Rola `analyze` w `llm-providers`: ocenia wybrane okna (znalezisko ± kontekst), nie całe sesje; dwa tryby: (i) *weryfikacja* heurystycznych znalezisk (filtr precyzji), (ii) *opinie* o jakości odpowiedzi, wyraźnie oznaczone jako opinia modelu. Wysyła tekst sesji do dostawcy (sekrety zamaskowane) → wymaga Twojej zgody (pytanie P2) | Prywatność i koszt tokenów |

## 2. Co pominąłem w pierwszej liście (dodane do planu)

- **Błędy użycia narzędzi** — wywołanie nieistniejącego narzędzia / zły schemat argumentów (deterministyczne, częste przy słabszych modelach).
- **Przerwana lub obcięta sesja** — przerwanie przez użytkownika, odpowiedź obcięta limitem (o ile eksport ma `finish`/`error`).
- **Sekwencyjne delegacje, które można równoległe** — kilka `task` w kolejnych turach bez tekstu pomiędzy (poprawa szybkości). Niski priorytet.
- **Triage znalezisk** — „odrzuć jako fałszywy alarm / zaakceptowane”, zapamiętane per reguła+agent. Bez tego narzędzie używane wielokrotnie robi się szumem. **Wysoki priorytet.**
- **Progi per projekt** — `sessions.thresholds` w configu (dziś stałe domyślne).
- **Tagi / grupy sesji** (np. „przed zmianą promptu”, „po zmianie”) — warunek porównań przed/po.
- **Domknięcie pętli z evalami** — nowe reguły muszą generować asercje (język odpowiedzi, brak sekretów, wymagany skill), a po uruchomieniu evala widać, czy problem zniknął.

## 3. Porównywanie podobnych sesji (Twój pkt 3)

**Co znaczy „podobne”** (obliczane, nie deklarowane): ten sam agent główny, podobna pierwsza wiadomość (podobieństwo zbioru słów/shingli), podobna ścieżka delegacji, podobna sekwencja etapów. Wynik 0–1 + powód. Użytkownik zawsze może wybrać ręcznie; automat tylko podpowiada klastry („te 3 wyglądają jak to samo zadanie”).

**Funkcje:**
1. **Para / grupa obok siebie**: różnice metryk (tury, narzędzia, tokeny, czas) ogółem i per etap / agent / delegacja.
2. **Punkt rozjazdu ścieżek**: dopasowanie sekwencji zdarzeń (agent, narzędzie, delegacja) — „do kroku 7 identyczne, tu A wywołuje skill, B nie”.
3. **Różnice znalezisk**: problem tylko w A / tylko w B / w obu (pomaga ocenić, czy poprawka zadziałała).
4. **Linia bazowa grupy** (mediana + rozrzut per metryka i krok) → zasila: odchylenia od rówieśników (pkt 1a), lepsze outliery, „najdroższy etap w typowym przebiegu”.
5. **Przed/po**: grupy po tagach/dacie; widok „zmiana mediany tokenów po zmianie”.

Implementacja: czysty moduł `src/sessions/compare.ts` (podpis sesji, podobieństwo, dopasowanie sekwencji, porównanie, linia bazowa, klastry) + `POST /api/sessions/compare` + zakładka „Compare” na stronie Sessions. Bez zmian schematu; korzysta z istniejącego magazynu.

## 4. Plan wdrożenia (kolejność = wartość / ryzyko)

| Etap | Zakres | Nakład | Zależności |
|------|--------|--------|-----------|
| **S25a — Fundament** | triage znalezisk (odrzuć/zaakceptuj, trwałe), tagi i grupy sesji, `sessions.thresholds` w configu, licznik redakcji sekretów z importu | S–M | — |
| **S25b — Paczka reguł deterministycznych** | `secret-in-output`, `permission-denied`, `destructive-command`, `language-mismatch`, `user-repeat`, `user-correction`, `internal-marker-leak`, `success-claim-after-error`, `claimed-file-not-written`, `tool-arg-error`, `fat-baseline-context`, `tiny-answer-big-context`, `truncated/interrupted` (jeśli dane są) | M | S25a (triage, progi) |
| **S25c — Porównywanie** | `compare.ts`, klastry podobieństwa, diff metryk i ścieżek, linia bazowa, `/api/sessions/compare`, zakładka Compare, reguła `deviates-from-peers` (pkt 1a, min. 4 sesje) | M–L | S25a (tagi) |
| **S25d — Oczekiwane zachowanie** | wydobycie obowiązków z instrukcji agentów, opcjonalny `sessions.expect` (kolejność etapów, wymagany skill), reguły `expected-step-missing`, `stage-skipped` | M | S25c (baseline do kalibracji) |
| **S25e — Evale z nowych reguł** | rozszerzenie generatora (język, brak sekretów, wymagany skill/etap), podpowiedź „po uruchomieniu evala problem zniknął?” | S–M | S25b, S25d |
| **S25f — Recenzent LLM (opt-in)** | rola `analyze`, weryfikacja znalezisk + opinie, jawny przycisk, licznik tokenów analizy, tylko po Twojej zgodzie | M | S25a; decyzja P2 |

Każdy etap: nowa gałąź od `main`, testy (jak S24: fixtury, brak zależności od konkretnej sesji), `tsc` + testy + build dashboardu, PR, CI (5 jobów), merge `--no-ff`, tag, restart dashboardu 3003. weles-js tylko do odczytu.

## 5. Decyzje (2026-10-05)

- **P1 — oczekiwane zachowanie:** wszystkie trzy źródła (korpus + instrukcje agentów + opcjonalny config). Domyślnie działają dwa pierwsze bez konfiguracji; config nadpisuje.
- **P2 — recenzent LLM:** tak, **opt-in per analiza**: osobny przycisk, podgląd tego, co zostanie wysłane (po maskowaniu sekretów), licznik tokenów analizy, domyślnie wyłączony.
- **P3 — porównania:** wszystkie trzy scenariusze, więc S25c obejmuje: (1) grupy przed/po przez tagi lub daty, (2) klastry „to samo zadanie, wiele przebiegów” z auto-podobieństwa, (3) porównanie różnych agentów/modeli na tym samym wejściu (podobieństwo nie wymaga równego agenta głównego — agent staje się wymiarem porównania, nie warunkiem).

## Status

- **S25a — fundament:** ✅ triage znalezisk (`rule|agent|tool`, odrzucone znikają z analiz, liczb i evali; zaakceptowane oznaczone), tagi sesji (filtr w UI), progi per projekt (`sessionThresholds` / `--thresholds`), licznik zamaskowanych sekretów (baza pod `secret-in-output`).
- **S25b — reguły deterministyczne:** ✅ 13 nowych reguł (33 łącznie, nowa kategoria `security`): `secret-in-output`, `permission-denied`, `destructive-command`, `language-mismatch` (pl/en), `user-repeat`, `user-correction`, `internal-marker-leak`, `success-claim-after-error`, `claimed-file-not-written` (milczy, gdy brakuje sesji subagenta), `tool-arg-error`, `truncated-or-interrupted` (finish/error komunikatu, urwane wywołanie), `fat-baseline-context`, `tiny-step-big-context`. Nowe progi: `repeatSimilarity`, `baselineContextTokens`, `tinyStep*`. Na prawdziwej sesji: jedyne nowe znalezisko to `internal-marker-leak` na nagłówku `STATE phase:`, który ten agent pokazuje celowo — do odrzucenia triage'em per agent.
- **S25c — porównywanie:** ✅ `compare.ts` (ścieżka wykonania z wplecionymi sesjami subagentów, dopasowanie LCS i punkt rozjazdu, podobieństwo 0–1 z powodami, klastry, kolumny = sesje / grupy / tagi z medianami, udział kroków, tokeny per etap i agent, odchylenia od rówieśników przy ≥4 podobnych), `/api/sessions/compare`, CLI `similar` / `compare`, sekcja Compare w UI. Pokrywa trzy scenariusze P3 (przed/po przez tagi, wiele przebiegów, różne agenty). Nie zweryfikowane na prawdziwych danych (w magazynie jest jedna sesja root) — tylko fixtury.
- **S25d — oczekiwane zachowanie:** ✅ `expect.ts`: obowiązki wydobywane z instrukcji agentów (tylko bezwarunkowe, modalne, z czasownikiem ładowania/wywołania, tylko dla zadeklarowanych skilli i delegacji — na prawdziwym projekcie 0 fałszywych trafień kosztem niskiej czułości), `sessionExpect` / `--expect` (kolejność etapów, requireSkills/Delegations/Tools, forbidTools, mineInstructions), reguły `expected-step-missing`, `forbidden-tool-used`, `stage-skipped`, `stage-out-of-order`; etapy w ścieżce porównania (odchylenia od rówieśników obejmują teraz etapy).
- **Poprawka po uwadze z użycia (1 agent główny + 22 sesje subagentów, hierarchia 3-poziomowa):** limit dotyczy wyłącznie *sesji głównych* i wynosi 50 (było 10); sesje subagentów na dowolnej głębokości nigdy się do niego nie liczą. Przyczyna problemu: luźno zaimportowane sesje subagentów były traktowane jak osobne sesje główne — dodano `autolink` (dopasowanie po tytule „(@agent subagent)” i czasie delegacji, także między poziomami, z powiązaniem wywołania `task`), pole `depth` w raporcie, drzewo w liście sesji i tabelę Hierarchy (tokeny własne / poddrzewa / udział) w analizie. Testy 3-poziomowe: rollupy, dziedziczenie etapu, delegacje na obu poziomach, ścieżka, porównanie.
- **Generator promptu / opisu zadania (na prośbę z użycia):** ✅ `fixprompt.ts`: z ostrzeżeń i błędów powstaje zwięzły tekst — prompt do wklejenia w Claude / OpenCode albo opis issue (Jira) z kryteriami akceptacji; jeden wpis na problem (reguła × agent), plik agenta z grafu, etap, sesja, tura, krótki dowód, koszt, kierunek; limit 15 problemów, EN/PL; dla całej analizy lub pojedynczego znaleziska; UI + CLI `fix-prompt` + `/api/sessions/fixprompt`. Nic nie jest wysyłane.
- **S25e — evale z nowych reguł:** ✅ `language-mismatch` → `llm-judge` (język odpowiedzi), `internal-marker-leak` → `not_contains` znacznika, `secret-in-output` → `not_contains` prefiksów kluczy, `expected-step-missing` (tylko dla agenta pod testem) → `invocation` (skill / subagent / narzędzie), `stage-skipped` → `contains phase: X`, `claimed-file-not-written` → `file_exists`; reszta w „not covered” z powodem. Nagłówek draftu opisuje domknięcie pętli (eval przechodzi → nowa sesja → analiza bez tych ustaleń). Drafty przechodzą prawdziwy loader specyfikacji.
- **S25f — recenzent LLM (opt-in):** ✅ `review.ts`: tryb *verify* (model ocenia, czy ostrzeżenie/błąd to realny problem czy fałszywy alarm — okno ±1 tura, reguła, dowód) i *opinion* (czy końcowa odpowiedź obsłużyła prośbę, czytelność 1–5, język). Domyślnie wyłączony: bez potwierdzenia powstaje tylko **podgląd** tego, co zostałoby wysłane (z dostawcą i modelem, szacunek tokenów); dopiero „Send” woła model, max 10 pozycji, sekrety zamaskowane ponownie, treść sesji w bloku `<data>` z instrukcją ignorowania poleceń w niej. Odpowiedzi to opinia modelu — nie zmieniają znalezisk. **Odchylenie od planu:** zamiast nowej roli `analyze` w llm-providers użyto istniejącej roli `judge` (bez zmian w drugim pakiecie, mniejsze ryzyko); zużycie trafia do dziennika użycia. CLI `sessions review [--mode] [--send]`, `/api/sessions/review`, karta w UI. Testowane atrapą klienta; wywołania prawdziwego modelu nie sprawdzano.
- **S26 — zestaw sesji i automatyczne drzewo:** ✅ `set.ts`: `importSet` (do 100 plików / 80 MB, w dowolnej kolejności, pliki lub katalog) importuje wszystko, taguje nazwą zestawu (`set-<nazwa>`), odtwarza drzewo agent → subagenci → ich subagenci (id dzieci z eksportów, `parentID`, tytuł „(@agent subagent)” + czas delegacji; wiązanie wywołania `task`), a niepewne zwraca jako `loose` / `ambiguous` zamiast zgadywać. Drzewo w odpowiedzi, w UI (`TreeView`) i w CLI (`import --set`, katalogi). Ikona ⚙ (Settings → providers) w pasku nawigacji — wcześniej nie było żadnego linku do ustawień.
