# Skill/Agent Trainer — lista TODO

Źródło prawdy wymagań: `skill-trainer.md` (F1–F16, N1–N6, A1–A6). Cel spike'u: **questmaster** (agent) i **gauge-code-guard**
(skill + `reference/`) z `C:/Users/lzie2/src/1und1/weles-js` — **tylko do odczytu** (nigdy nie zapisujemy do tego repo;
trening pracuje na kopiach w katalogu tymczasowym, adopcja tam nie jest w zakresie spike'u).
Kryterium spike'u (zatwierdzone): test ≥ baseline, val ≥ +10 pkt przy ≥ 15 zadaniach; inaczej nie budujemy UI.

Legenda: `[x]` zrobione, `[ ]` do zrobienia. Każdy punkt ma wymaganie, które zamyka.

## 0. Gotowe
- [x] Wymagania i decyzje (Q1–Q4) — `skill-trainer.md`
- [x] Edycje dokumentu, frontmatter zamrożony, LOCKED (F2, F6) — `src/train/document.ts`
- [x] Walidacja datasetu, anty-przeciek (F10) — `dataset.ts`
- [x] Gate (F5) — `gate.ts`
- [x] Pętla z budżetem uruchomień (F5, F12 część) — `loop.ts`
- [x] Optymalizator LLM, feedback bez wewnętrzności weryfikatora (F5, F7 część) — `reflect.ts`
- [x] Evaluator na prawdziwym runnerze + izolacja (F3, F4) — `evaluate.ts`
- [x] Testy rdzenia (19)

## 1. Spike (bramka A1) — najpierw to
- [x] 1.1 Loader datasetu z `*.eval.yaml` (spec → `TrainTask`, split deterministyczny po id/sesji, tylko zadania z asercjami)
- [x] 1.2 Cel „agent + skill": `questmaster` (`.opencode/agents/questmaster.md`) i `gauge-code-guard` (`SKILL.md`; `reference/` zostaje nietknięte i jest kopiowane razem z projektem)
- [x] 1.3 Rola `optimize` w llm-providers (dziedziczy binding z `judge`) + testy, `providers list` ją pokazuje (F7)
- [x] 1.4 CLI `agent-eval train run` : `--project-dir --target --model --optimizer --steps --batch --max-runs --dry-run`; `--dry-run` drukuje szacunek uruchomień i nic nie uruchamia (N2)
- [x] 1.5 Zapis przebiegu do SQLite: `train_runs`, `train_steps` (kandydat, wynik val, decyzja gate, raport edycji) (F5, F15 dane)
- [x] 1.6 Wynik na dysku: `trained/<model>/<nazwa>.md` + `report.md` w katalogu danych agent-eval, **nigdy** w projekcie źródłowym (F13, F14)
- [x] 1.7 Model docelowy (A4): w OpenCode użytkownika jest `github-copilot/gpt-6-luna` (nie gpt-5-luna) i to on jest używany w evalach weles — przyjęty jako cel; optymalizator: `github-copilot/claude-sonnet-5.5`
- [x] 1.8 (napisane: gauge-code-guard 34, questmaster 29 w `evals/train/<cel>/`; val 10 i 9) Zbiór ≥ 15 zadań dla gauge-code-guard (z istniejącego `evals/gauge-code-guard.eval.yaml` + dopisane + z sesji po kroku 3) i ≥ 15 dla questmaster
- [~] 1.9 (pełny przebieg obu celów wystartowany 2026-10-20, `--stratify --repeats 2 --steps 5 --batch 6`; wynik w raporcie) Uruchomienie spike'u i raport A1 (val/test przed/po, liczba uruchomień, koszt, szum) — decyzja go/no-go

## 1b. Dopisane po smoke teście (2026-10-20)
- [x] `--repeats` (szum: ten sam skill dał val 83% i 100%), `--judge-provider/--judge-model`, ostrzeżenie gdy sędzia = trenowany model
- [x] Wyniki per zadanie baseline'u w raporcie (odróżnia słaby skill od błędu uruchomienia)
- [x] Naprawione zbyt surowe rubryki (poprawna dodatkowa uwaga o JSDoc oblewała zadanie)
- [x] Cel „target model” domyślnie z roli `runner` (`train models` i okno Train pokazują role i modele)
- [x] Podział stratyfikowany wg baseline'u (`--stratify`): oryginał oceniany na wszystkich zadaniach, val/test dostają proporcjonalnie zadania, które jeszcze oblewa; baseline val/test używany ponownie (bez płacenia dwa razy); ostrzeżenie, gdy val nie ma czego poprawiać
- [x] Poprawione wątpliwe zadania gauge (`gcg_write_into_specs`, `gcg_write_into_playwright`, zadania zgodne z zakresem JSDoc)
- [x] Błędy sieci/providera nie są porażkami skilla: ponawianie (2×, rosnąca pauza), po wyczerpaniu zadanie jest `errored` i nie liczy się do średnich, bramki ani refleksji; raport je oznacza (znalezione w pierwszym pełnym przebiegu: 2 z 3 oblanych zadań val to były `Transport: socket closed`)
- [ ] Przegląd diffu przed adopcją: pierwszy przyjęty skill dopasował się do notek zbioru (np. „JSDoc poza zakresem”) i zaprzeczał odsyłaczowi karty do `gauge-step-jsdoc` — adopcja musi pokazywać diff i pozwalać odrzucić pojedynczą edycję
- [ ] Reguła przyjęcia kandydata przy szumie (np. wymaga poprawy ≥ 1 zadania i ≥ 2 powtórzeń, albo test parowany)
- [x] Profil workspace'u per harness (`--workspace auto|minimal|full`, `--include`): domyślnie kopiowane jest tylko to, co czyta harness (opencode: `.opencode`, `opencode.json`, `AGENTS.md`, `.agents`, `.claude/skills`; claude: `.claude`, `CLAUDE.md`, `.mcp.json`; copilot: `.github/{copilot-instructions.md,instructions,agents,skills,prompts}`; wszędzie `.opencode`), bez `.env`/kluczy/`node_modules`/`.git`; `full` = cały projekt jak dawniej

## 1c. Sprawdzian na świeżych zadaniach i podgląd postępu (2026-10-20)
- [x] `train compare`: oryginał vs wytrenowany na zadaniach, których optymalizator nie widział; parowo, z powtórzeniami; test McNemara, przedział ufności, wynik „lepszy / gorszy / nie do odróżnienia od szumu”; odmawia, gdy zadania kontrolne są też w zbiorze treningowym (`--trained-on`)
- [x] Zbiory kontrolne `evals/holdout/` (gauge-code-guard 17, questmaster 15), niezależne od treningowych
- [x] Postęp na żywo: etap, liczba wykonanych uruchomień z limitu, czas, „stalled” gdy brak sygnału 20 min; karta „Running now” w UI, odświeżanie co 4 s, kropka przy „Train” w nawigacji; działa też dla przebiegów z CLI
- [x] Oszczędzanie pamięci (2026-10-21): (1) powtórzenia jednego zadania szły równolegle mimo `--parallel` — teraz jedna pula wykonań, `--parallel` = realna liczba procesów agenta; (2) zapis wyniku każdego wykonania i odpowiedzi optymalizatora w bazie (`train_cache`), więc zatrzymany przebieg po ponownym uruchomieniu tej samej komendy kontynuuje, nie zaczyna od zera (klucz zawiera dokument, zadanie, powtórzenie, model, sędziego, workspace; nie zapisuje przebiegów, które nie mogły się wykonać); (3) strażnik pamięci: wykonanie startuje dopiero gdy wolne ≥ `--min-free-mem` MB (domyślnie 1536), czeka do `--max-wait` min, potem zatrzymuje z komunikatem; (4) `--low-memory`: 1 wykonanie naraz, próg 3072 MB, 3 s przerwy, do 180 min czekania; `--no-cache` wymusza przeliczenie; `AGENT_EVAL_MIN_FREE_MEM` ustawia domyślny próg dla całej maszyny; w UI pole „save memory”, a „waiting for memory” widać jako etap przebiegu
- [x] Import plików `.jsonl` na stronie Sessions i w `sessions import` (katalog); analiza reguł strony Sessions NIE była sprawdzana dla źródeł innych niż OpenCode (kreator tak)
- [ ] Wynik `compare` w UI (dziś tylko CLI + raport .md)
- [ ] Postęp przebiegów `compare` w UI

## 2. Adaptery sesji (F8, N4) — po go
Każdy: parser → `Session`, redakcja, fixtures z prawdziwych (zanonimizowanych) plików, nieznany format = ostrzeżenie, nie cichy błąd.
- [x] 2.1 Wykrywanie formatu w `parseSession`: OpenCode JSON/markdown, Claude Code `.jsonl`, Pi `.jsonl` (plik JSONL wykrywany po tym, że pierwsza linia sama jest obiektem JSON); nieznany format = czytelny błąd; nieznane typy wpisów = ostrzeżenia, nie wyjątki
- [x] 2.2 OpenCode (istniejący parser eksportu; kreator czyta sesje zapisane na stronie Sessions)
- [~] 2.3 Claude Code (`~/.claude/projects/*/*.jsonl`): adapter `parse-claude.ts`; sprawdzony na 2 prawdziwych plikach (wiadomości tekstowe, usage, wpisy techniczne pomijane, nowe typy `api-request*`/`cost-state`); bloki `tool_use`/`tool_result` (Read/Skill/Task, błędy) sprawdzone TYLKO na pliku syntetycznym — brak prawdziwej próbki z narzędziami. Subagenci (`isSidechain`) pomijani z ostrzeżeniem, nie jako dzieci
- [x] 2.4 Pi (`~/.pi/agent/sessions`): adapter `parse-pi.ts`; aktywna gałąź drzewa wpisów, wywołania narzędzi i wyniki po id (błędy zachowane), usage i koszt; sprawdzony na prawdziwym pliku (5 tur, 3× bash, 2 błędy)
- [ ] 2.5 Copilot CLI — brak próbki pliku i zgody na odczyt; format nieznany (A3)
- [ ] 2.6 omp — format nieznany; potrzebne prawdziwe pliki (A3)
- [ ] 2.7 Zapis commita/brancha przy imporcie (odtwarzalność zadania — A2)

## 3. Kreator testów (F9, F10, F11)
- [x] 3.1 Sesja → kandydaci zadań (pierwsza prośba, wymiana z agentem, sygnały: korekta użytkownika PL/EN, błąd narzędzia, brak odpowiedzi, subagenci, skille), ranking „najwięcej do nauczenia pierwsze”, ostrzeżenia o powtarzalności (odwołania do wcześniejszego kontekstu, pliki/linie z tamtego dnia, stack trace, zbyt krótka prośba); sesje subagentów pomijane. Źródło: sesje OpenCode zapisane na stronie Sessions
- [x] 3.2 Model proponuje rubrykę (rola `generate`): wynik/zachowanie, nie dosłowne brzmienie, korekta użytkownika traktowana jako sygnał, że odpowiedź agenta mogła być zła; to, czego użył agent (skill/subagent), proponowane jako opcjonalne sprawdzenia, domyślnie wyłączone. Treść sesji wychodzi do modelu dopiero po potwierdzeniu, UI pokazuje dokładny tekst i providera
- [x] 3.3 Ostrzeżenie „tylko kształt” (F11): zadanie sprawdzane wyłącznie wzorcami tekstu (contains/regex/schema) jest zgłaszane w kontroli zbioru i nie da się go zaakceptować bez świadomej zgody
- [x] 3.4 Akceptacja człowieka: edycja prośby i asercji, przyjmij/odrzuć, notatka; przyjęcie wymaga rubryki ≥ 30 znaków i asercji o wyniku; nic nie trafia do zbioru bez przyjęcia
- [x] 3.5 Podział per sesja: każde zadanie niesie tag `session-<id>`, loader trzyma sesję w jednym zbiorze (train/val/test). Warianty syntetyczne tylko w train — bez generatora wariantów jeszcze
- [x] 3.6 Publikacja zaakceptowanych szkiców jako zwykły `from-sessions.eval.yaml` w folderze zbioru (czytany przez loader, `agent-eval run` i trening); ponowna publikacja nic nie zmienia. UI: zakładka „Tasks from sessions”. Sprawdzone na żywo na sztucznej sesji z prawdziwym wywołaniem modelu

## 4. Zakładka i addon (F15, F16, Q1)
- [x] 4.1 Addon `train` w `src/addons/registry.ts` (flaga per projekt w `agent-eval.projects.json`), Settings → Add-ons
- [x] 4.2 API `/api/train/*` za flagą addonu: `status`, `runs`, `runs/[id]` (kroki, edycje, diff, raport), `adopt` (podgląd i zapis), `start` (estymata `--dry-run` i start w tle) + lista zadań; wejście z przeglądarki walidowane (`src/train/args.ts`)
- [x] 4.3 Strona `/train`: zakładki Runs (historia, krzywa val, tabela kroków z decyzjami bramki, edycje z checkboxami, diff), Start (formularz → koszt → potwierdzenie → log), Models (role + lista modeli z providerów). Zweryfikowane przez API na prawdziwych wynikach; sam render w przeglądarce niesprawdzony
- [x] 4.4 Adopcja: wybór pojedynczych edycji, podgląd diffu dla wyboru, zapis tylko do projektu nie-read-only, kopia zapasowa poza projektem, odmowa gdy plik zmienił się od przebiegu (chyba że „overwrite”), odmowa ścieżki spoza projektu
- [x] 4.5 Pozycja w nawigacji widoczna tylko przy włączonym addonie
- [ ] 4.6 CLI: `train status`, `train adopt`

## 5. Jakość pomiaru (N1)
- [~] 5.1 `repeats` per zadanie jest (`--repeats`, zadanie zaliczone tylko gdy przejdą wszystkie; budżet i szacunek liczą powtórzenia); zasada przyjęcia przy granicznym wyniku — jeszcze nie
- [ ] 5.2 Test parowany (McNemar/bootstrap) na końcowym teście; raport „w granicach szumu"
- [ ] 5.3 Pomiar krzyżowy: skill wytrenowany pod model A oceniony na B (A6)
- [ ] 5.4 Tryb `installed` (realne ładowanie skilla) vs `inline` — porównanie, czy skill w ogóle się wyzwala (F4)

## 6. Zamknięcie
- [ ] 6.1 Przegląd zgodności z F1–F16 / N1–N6, tabela zrobione/niezrobione
- [ ] 6.2 Dokumentacja (`README`, `docs/tasks/skill-trainer.md` status)
- [ ] 6.3 Testy, typecheck, build; `pnpm test` w całym monorepo
- [ ] 6.4 Commit/PR dopiero na Twoją prośbę (tożsamość git: Leszek Zieliński / FizbanTheCoder)
