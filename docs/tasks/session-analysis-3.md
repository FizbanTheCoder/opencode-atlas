# S26 — Analiza sesji, etap 3: pętle poprawek, bezczynność, walidacja wyniku i sugestie oszczędności / wydajności

Status: **wdrożone w gałęzi `feat/session-advice`** (2026-10-07; decyzje: tokeny, próg 10 min, całość, merge PR #24 przed startem). Odstępstwa od planu: patrz §8. Rozszerza S24 (`session-analysis.md`) i S25 (`session-analysis-2.md`).
Zasady bez zmian: moduł addytywny, nic nie psuje istniejących funkcji, każdy etap na osobnym commicie z testami, cel to **narzędzie**, a nie analiza jednej sesji, koszt liczymy w **tokenach** (dolary tylko opcjonalnie, przy podanym cenniku).

## 1. Skąd to się bierze (dowody z sesji CARTORD-9, 15 sesji, 3 poziomy)

| Obserwacja | Dlaczego dziś nie jest widoczna |
|---|---|
| `test-summoner-matcher` ×3 (Map → Correct → Finalize), `test-wizard-tagger` ×4, walidator ×2 | prompty się różnią, więc `retry-without-change` i `ping-pong` milczą |
| `questmaster → test-summoner`: 7 delegacji, załadowana 1 sesja | tylko ostrzeżenie tekstowe o pokryciu, nie znalezisko |
| ok. 30 min przerwy przed „Fix validator formatting" | brak analizy przerw między turami |
| analyzer i pathfinder uruchomione jeden po drugim | brak oceny niezależności delegacji |
| 1,29 mln z 1,56 mln tokenów to cache read; `test-summoner` 694k | `impact` jest szacunkiem straty na znalezisko, nie rekomendacją z zyskiem |
| tagger: ok. 33k tokenów na dodanie jednego tagu | `fat-baseline-context` jest tylko informacją |

## 2. Co budujemy (zakres)

**A. Nowe reguły (deterministyczne, bez LLM)**

| Reguła | Wykrywa | Waga | Konfiguracja |
|---|---|---|---|
| `subagent-rework` | ten sam agent wywołany ≥ N razy przez jednego rodzica w jednym zadaniu; liczba rund, tokeny rund po pierwszej | warning | `sessions.thresholds.reworkRounds` (domyślnie 3) |
| `unvalidated-final-artifact` | po ostatnim zapisie (narzędzia piszące) nie było walidacji (wskazany agent lub skrypt) | warning | `sessions.expect.validateAfterWrite` — brak konfiguracji = reguła milczy |
| `delegation-without-session` | `task` wskazuje sesję, której nie ma w magazynie (liczba, poziom, rodzic) | info; warning, gdy brakuje > 30% drzewa | brak; przycisk „fetch" już istnieje |
| `idle-gap` | przerwa > T między turami; **przerwa przed turą użytkownika = oczekiwanie na człowieka** (info), reszta = zastój (warning) | warning/info | `idleGapMs` (domyślnie 10 min) |
| `sequential-independent-delegations` | kolejne `task` w kolejnych turach bez tekstu pomiędzy, a późniejszy prompt nie zawiera wyniku (ani id) wcześniejszego | info | brak |
| `delegation-fanout` / `tree-too-deep` | rozgałęzienie > N lub głębokość > 3 | info | `fanout` (domyślnie 8) |

Każda reguła: wpis w katalogu (`findings.ts` / `rules-catalogue-extra.ts`: opis, rekomendacja), implementacja w `rules-extra.ts` lub nowym `rules-flow.ts`, mapowanie na draft evala tam, gdzie ma sens (limit rund, walidacja po zapisie), automatycznie obsługa w prompcie naprawczym i w eksporcie.

**B. Moduł sugestii `advice` (oszczędność i wydajność)** — nowy `src/sessions/advice.ts`, osobny od reguł. Wejście: znaleziska plus agregaty plus rejestr delegacji. Wynik: lista `Advice`:

```ts
interface Advice {
  id: string; kind: 'merge-calls'|'parallelize'|'shrink-context'|'cheaper-model'|'trim-output'|'reduce-reasoning'|'share-payload'|'cap-rounds';
  title: string; why: string;                 // jedno zdanie, bez żargonu
  agent?: string; sessionIds: string[];
  evidence: Array<{ sessionId: string; turn?: number; note: string }>;
  saving: { tokens?: { min: number; max: number }; ms?: { min: number; max: number } };
  confidence: 'measured' | 'estimated' | 'hypothesis';
  caveats: string[];                           // np. zmiana kolejności promptu unieważnia cache
}
```

| Sugestia | Podstawa | Zysk (zakres) |
|---|---|---|
| `merge-calls` | `subagent-rework`: N rund tego samego agenta | tokeny startowe rund po pierwszej |
| `parallelize` | `sequential-independent-delegations` | suma czasów szeregowych − najdłuższy |
| `shrink-context` | duży stały kontekst × liczba tur agenta | kontekst × tury × udział do usunięcia (zakres) |
| `trim-output` | duże wyjście narzędzia i ile razy wraca w kontekście | rozmiar × kolejne tury |
| `reduce-reasoning` | udział rozumowania > próg | tokeny rozumowania × współczynnik |
| `share-payload` | `duplicate-payload` | rozmiar × (N−1) |
| `cap-rounds` | rundy bez zbieżności | tokeny rund ponad limit |
| `cheaper-model` | mało tur i narzędzi, dużo tokenów; **tylko z cennikiem**; hipoteza wymagająca evala jakości | różnica cen |

**Reguła rzetelności:** zyski się nie sumują naiwnie. Każda sugestia „zajmuje" konkretne tury i tokeny (ledger); przy nakładaniu wygrywa sugestia o wyższym priorytecie, a łączny zysk raportujemy jako **zakres**. Pewność: `measured` (z danych sesji), `estimated` (współczynnik), `hypothesis` (zakłada niezależność lub zgodną jakość). Sugestia o zmianie modelu i o równoległości zawsze ma przestrogę, że narzędzie nie ocenia jakości wyniku.

**C. Rejestr delegacji (podstawa A i B)** — `src/sessions/delegations.ts`: dla każdego `task`: wywołujący, agent, sesja dziecka, start/koniec, tokeny dziecka z poddrzewem, hash promptu, rozmiar kontekstu wywołującego, czy wynik został użyty w kolejnym prompcie. Liczony raz na analizę, używany przez reguły i advice.

**D. UI / CLI / eksport**
- Karta „Savings & speed" w widoku analizy: sortowanie po zysku, filtr pewności, zakres zysku, dowody z linkiem do tury, przycisk „Prompt naprawczy" (rozszerzenie `fixprompt.ts` o `Advice`), zwijanie.
- Nowe reguły w „Problem classes found" bez zmian UI (katalog je podchwytuje).
- `agent-eval sessions advice [ids] [--format md]`; `analysis.md` w eksporcie ZIP zawiera sugestie.
- Konfiguracja w „Settings": progi (`reworkRounds`, `idleGapMs`, `fanout`), opcjonalny cennik (`sessions.prices`: model → tokeny wejścia / wyjścia / cache).

**E. Domknięcie pętli**
- Sugestie, których skutek da się zmierzyć, dostają „zrealizowano?": porównanie grup tagowanych „przed/po" (mamy porównanie) pokazuje zmierzony zysk obok oszacowanego.
- Drafty evali: `cap-rounds` → asercja „maks. N wywołań agenta X"; `unvalidated-final-artifact` → asercja „walidacja po ostatnim zapisie".

## 3. Etapy (kolejność = wartość / ryzyko), każdy osobny commit z testami

| Etap | Zawartość | Rozmiar | Kryterium akceptacji |
|---|---|---|---|
| S26a | Rejestr delegacji, przerwy między turami, kontekst na turę | M | testy jednostkowe na budowniczych sesji; CARTORD-9: 15 sesji, 14 delegacji z poprawnymi rodzicami i czasami |
| S26b | Reguły `subagent-rework`, `delegation-without-session`, `idle-gap` | M | na CARTORD-9 znajduje matcher ×3 i tagger ×4 oraz przerwę ok. 30 min; zero nowych znalezisk na sesjach kontrolnych bez pętli |
| S26c | `unvalidated-final-artifact` (+ `expect.validateAfterWrite`), `sequential-independent-delegations`, `delegation-fanout` | M | testy z konfiguracją i bez (bez konfiguracji reguła milczy) |
| S26d | Moduł `advice` + ledger zysków + zakresy | L | testy: brak podwójnego liczenia, zakres min ≤ max, zawsze `confidence` i `caveats`; zero sugestii bez dowodów |
| S26e | UI karta, CLI `sessions advice`, eksport, prompt naprawczy dla `Advice` | M | ręczny przegląd na 3004; snapshot treści md |
| S26f | Progi i cennik w Settings; drafty evali dla nowych reguł | S | zapis ustawień nie gubi innych pól (lekcja z `specsDir`) |
| S26g | Pomiar „przed/po", dokumentacja (`docs/`, README, SETUP), przegląd na prawdziwych sesjach | S | akceptacja wg §5 |

## 4. Ryzyka i decyzje projektowe
- **Fałszywe alarmy** (szczególnie `idle-gap`, `parallelize`): każda reguła ma triage (mamy), progi per projekt i oznaczenie pewności; `idle-gap` odróżnia czekanie na człowieka.
- **Cache:** sugestie skracania kontekstu mogą zwiększyć koszt przez utratę cache — zawsze w `caveats`.
- **Wydajność analizy:** 50 sesji głównych × ok. 15 = ok. 750 sesji; wszystko liniowe, ledger liczony raz. Test na zestawie syntetycznym 750 sesji z limitem czasu.
- **Brak wiedzy domenowej:** reguły zależne od konfiguracji (`validateAfterWrite`) są wyłączone, dopóki nie zostaną skonfigurowane.
- **Zgodność wstecz:** nowe pola w wyniku analizy są opcjonalne; stare zapisy i eksporty działają bez zmian.
- **Prywatność:** nic nie opuszcza maszyny; opcjonalny recenzent LLM (S25) pozostaje opt-in i nie jest wymagany.

## 5. Akceptacja całości
1. Sesja CARTORD-9 po analizie pokazuje: pętle poprawek matchera i taggera, delegacje bez sesji (przed „fetch" i po), przerwę bezczynności, co najmniej sugestie `merge-calls` i `shrink-context` z zakresem zysku, dowodami i przestrogami.
2. Sesje kontrolne bez pętli i bez przerw nie dostają nowych znalezisk ani sugestii.
3. Wszystkie dotychczasowe testy przechodzą; nowe testy dla każdego etapu; CI zielone.
4. Dokumentacja opisuje każdą regułę i sugestię jednym zdaniem „po ludzku" (do wklejenia w notatkę dla handlowca).

## 6. Gałąź i kolejność prac
- Nowa gałąź `feat/session-advice` od `main`. Dwa commity sesji, które dziś leżą na `feat/voice-addon` (`72ef124` pobieranie brakujących i eksport ZIP, `5c777c9` zwijanie), przenosimy cherry-pickiem, żeby PR Voice (#24) pozostał czysty.
- Merge: etapami do `main` po zielonym CI, tagi wersji jak dotąd.

## 7. Decyzje do podjęcia
1. **Cennik modeli**: tylko tokeny (rekomendacja: tak na start) czy opcjonalny cennik już w S26f?
2. **Próg przerwy** `idleGapMs`: 10 min domyślnie (rekomendacja) — czy inny dla tego projektu?
3. **Kolejność**: zacząć od S26a–S26b (dane i reguły) i pokazać wyniki przed `advice` (rekomendacja), czy robić całość do końca bez przerwy?
4. **PR #24 (Voice)**: zmergować przed startem, czy równolegle?

## 8. Co wdrożono i czym różni się od planu

- S26a–c: `delegations.ts` (rejestr delegacji, przerwy, kontekst startowy), `rules-flow.ts` (6 reguł), `expect.validateAfterWrite`; progi `reworkRounds` (3), `idleGapMs` (10 min), `fanout` (8). Sesja subagenta traktowana jako jedno żądanie (jej „user" to polecenia rodzica), więc `subagent-rework` działa też na wznawianych sesjach (na CARTORD-9: matcher ×3, tagger ×4 — zmierzony koszt rund).
- S26d: `advice.ts` — 8 rodzajów sugestii, zakresy zysku, pewność, przestrogi, „claims" zapobiegające podwójnemu liczeniu; `cheaper-model` tylko z cennikiem (`sessionPrices`).
- S26e: karta „Savings & speed" (zwijane pozycje, „Copy as task"), `sessions advice`, sugestie w `analysis.md` i w eksporcie ZIP.
- **Odstępstwa:** (1) `tree-too-deep` pominięte — głębokość jest już ograniczona do 3 przy imporcie; (2) `delegation-without-session` ma kategorię `reliability` (niekompletne dane), nie `structure`; (3) progi i cennik ustawia się w `agent-eval.projects.json` (`sessionThresholds`, `sessionPrices`), bez osobnego formularza w Settings — tak jak dotychczasowe progi; (4) prompt naprawczy dla sugestii to przycisk „Copy as task" (tekst budowany w przeglądarce), bez zmian w `fixprompt.ts`; (5) drafty evali dla nowych reguł: brak asercji, które potrafią je wyrazić, więc wpisy „not covered" z uzasadnieniem; (6) „zrealizowano?" realizuje pole `verify` każdej sugestii + istniejące porównanie grup tagów (przed/po) — bez automatycznego przypisywania zmierzonego zysku do sugestii.
