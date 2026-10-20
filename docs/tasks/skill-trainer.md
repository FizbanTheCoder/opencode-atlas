# Skill/Agent Trainer — wymagania (DRAFT do akceptacji)

Branch: `skillagentrainer`. Status: **wymagania niezatwierdzone — kodu nie ma**. Podstawa: analiza microsoft/SkillOpt (MIT, Python)
i przegląd agent-eval (runnery, sesje, asercje, llm-providers).

## 1. Cel

Dostroić plik **skilla** lub **agenta** do konkretnego modelu (np. gpt-5-luna) tak, by działał jak najlepiej, bez zmiany wag:
model zamrożony, trenowany jest tylko markdown. Zadania treningowe pochodzą z istniejących sesji. Całość w TypeScript,
jako **osobna zakładka** dashboardu (+ CLI), częścią agent-eval.

## 2. Poza zakresem (v1)

- Trening wag, fine-tuning.
- Uruchamianie Pythona/SkillOpt jako zależności.
- Automatyczna adopcja wyniku bez przeglądu człowieka.
- Trening wielu skilli naraz (fan-out), pamięć agenta (memory) — dopiero po v1.

## 3. Wymagania funkcjonalne

| ID | Wymaganie | Kryterium akceptacji |
|---|---|---|
| F1 | Trening jednego pliku (skill `SKILL.md` lub agent `.md`) pod wskazany model docelowy | wejście: ścieżka + model + dataset; wyjście: `best` + raport; oryginał nietknięty |
| F2 | Frontmatter agenta jest zamrożony; zmienia się tylko treść | test: frontmatter bajt w bajt identyczny po treningu |
| F3 | Rollout = realne uruchomienie agenta przez istniejący runner (opencode / copilot / claude) w izolowanym workspace | kandydat trafia tylko do kopii; projekt źródłowy nie jest modyfikowany |
| F4 | Dwa tryby wpięcia skilla: (a) inline w prompt (jak `mode: skill`), (b) instalacja w `.opencode/skills/` workspace'u (realne ładowanie) | wybierany flagą; (b) mierzy też, czy skill został załadowany (`invocation`) |
| F5 | Pętla: rollout → reflect → aggregate → select (budżet edycji L) → apply → **gate** | kandydat przyjęty wyłącznie przy ścisłej poprawie na val; każdy krok zapisany |
| F6 | Operacje edycji: append / insert_after / replace / delete; obszary chronione | edycja w obszarze chronionym jest pomijana i raportowana |
| F7 | Optymalizator = osobny model, rola `optimize` w llm-providers | konfigurowalny jak `judge`/`generate` w Settings → Providers |
| F8 | Dataset zadań z sesji: import, normalizacja do `Session`, redakcja sekretów | źródła v1: patrz pytanie Q2; każdy adapter ma fixtures |
| F9 | Kreator testów: sesja → zadanie → propozycja asercji/rubryki → akceptacja człowieka → zapis | żadne zadanie nie trafia do treningu bez zatwierdzenia |
| F10 | Podział train/val/test per sesja; test nigdy nie widziany przez optymalizator; warianty syntetyczne tylko w train | test automatyczny wykrywa przeciek |
| F11 | Ostrzeżenie dla asercji „tylko kształt" (nagłówki, długość) | oznaczone w kreatorze i raporcie |
| F12 | Budżet: limit tokenów/uruchomień/czasu na trening, twarde zatrzymanie | trening przerywa się i raportuje, co pominął |
| F13 | Adopcja: diff + jawne zatwierdzenie; zapis do projektu tylko na polecenie, nigdy do projektu read-only | zgodnie z istniejącą regułą Settings |
| F14 | Wynik per model: `trained/<model>/…`, oryginał zachowany | wiele modeli = wiele wariantów obok siebie |
| F15 | Zakładka `/train`: datasety, kreator, przebieg (krzywa val per krok), diff, adopcja | osobna pozycja w nawigacji; włączana per projekt (patrz Q1) |
| F16 | CLI `agent-eval train …` (uruchom, status, adopt) | to samo, co dashboard, bez UI |

## 4. Wymagania niefunkcjonalne

- **N1 Uczciwość pomiaru:** minimalny rozmiar val, powtórzenia (`repeats`), test parowany; końcowy pomiar na nietkniętym teście. Raport mówi „zysk w granicach szumu", gdy tak jest.
- **N2 Koszt widoczny przed startem:** szacunek liczby uruchomień agenta i tokenów; start wymaga potwierdzenia.
- **N3 Prywatność:** sesje idą do providera optymalizatora tylko po jawnej zgodzie; redakcja sekretów przy imporcie; surowe dane lokalnie.
- **N4 Odporność formatów:** adaptery wersjonowane, wykrywają nieznany format i zawodzą głośno (z ostrzeżeniem), nie cicho.
- **N5 Windows i macOS/Linux** jak reszta agent-eval; Node ≥ 22.13.
- **N6 Jakość kodu:** konwencje repo (`docs/conventions.md`), testy vitest, typecheck; runner i optymalizator wstrzykiwalne (testy bez modelu).

## 5. Założenia do zweryfikowania (ryzyka)

| ID | Założenie | Jak sprawdzić | Status |
|---|---|---|---|
| A1 | Zysk z treningu pojawia się też przy ocenie rubryką LLM na zadaniach z sesji (ich wyniki są z benchmarków z twardym scoringiem) | spike: 1 skill, 1 model, ~10 zadań | **niezweryfikowane** |
| A2 | Zadania z sesji da się uczciwie odtworzyć (stan repo z czasu sesji) | zapisywać commit/branch przy imporcie; ocenić na realnych sesjach | niezweryfikowane |
| A3 | Format sesji omp i Copilot CLI da się zmapować na `Session` | obejrzeć prawdziwe pliki | **nieznane** (omp), nieczytane (Copilot CLI) |
| A4 | Model „gpt-5-luna" jest osiągalny przez któryś runner | `agent-eval providers models` | nieznane |
| A5 | Koszt ≈ 150–200 uruchomień agenta na epokę jest akceptowalny | policzyć w spike'u | zgrubna wycena |
| A6 | Skill wytrenowany pod model A nie musi działać na B | pomiar krzyżowy w v2 | z założenia nie przenosimy |

## 6. Plan wdrożenia (po akceptacji)

1. **Spike (F1,F3,F5 minimalnie):** pętla bez UI, ręczny dataset. Bramka decyzyjna: czy A1 się potwierdza; jeśli nie — zatrzymujemy się przed budową UI i adapterów.
2. **Adaptery sesji (F8)** według Q2.
3. **Kreator testów + dataset (F9–F11).**
4. **Zakładka, adopcja, CLI (F13–F16), budżety (F12).**
5. **Pomiar na realnym skillu/agencie** i raport zgodności z wymaganiami.

## 7. Decyzje użytkownika (2026-10-20)

- Q1: **addon włączany per projekt** (wzorzec `src/addons`, zakładka widoczna po włączeniu w Settings → Add-ons).
- Q2: źródła sesji v1: **OpenCode, Claude Code, Pi, Copilot CLI i omp** — wszystkie. Kolejność wdrażania: OpenCode → Claude Code → Pi → Copilot CLI → omp (A3 ryzyko: formaty omp/Copilot CLI do obejrzenia na prawdziwych plikach; adapter bez fixtures nie wchodzi).
- Q3: cel v1: **skill i agent** (F2 obowiązuje od początku, w tym tryb subagent).
- Q4: optymalizator: **rola `optimize` dziedzicząca binding z `judge`**; budżet spike ≈ 200 uruchomień agenta.

## 8. Wciąż otwarte

- Q5: kryterium sukcesu spike'u (o ile punktów val/test uznajemy za „działa"). Propozycja robocza: test nie gorszy niż baseline i val ≥ +10 pkt na ≥ 15 zadaniach; w przeciwnym razie A1 uznajemy za niepotwierdzone i nie budujemy UI.
- Q6: dataset spike'u: który realny skill/agent i który model docelowy (A4).
