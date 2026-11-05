# Issue #58 — Poświadczenia LLM: konfiguracja lokalna zamiast pliku w projekcie klienta

GitHub: `FizbanTheCoder/opencode-atlas#58` · branch `fix/issue-58-local-llm-config` · plan powstał 2026-11-05 na `main` @ `00d8dee`.

## Problem: zgłoszenie jest nieprecyzyjne — ale jego sedno jest realne

Zgłoszenie: „plik `atlas.llm.yaml` musi być obecny w projekcie testowym, żeby diagram działał. Żeby nie commitować go do projektu klienta, można by przenieść go do lokalnej konfiguracji."

**Część pierwsza zgłoszenia nie potwierdza się na `main`** — sprawdzone 2026-11-05:

| Twierdzenie | Stan | Dowód |
|---|---|---|
| „plik `atlas.llm.yaml` jest potrzebny w projekcie, żeby działał diagram" | **nieprawda** | `GET /api/map` → `buildGraph` → `packages/atlas/src/core/graph.ts:821` `assignGroups(nodes, edges, { configGroups, minGroupSize, parentHints })` — przypisanie grup jest statyczne, **bez LLM**. Żadna ścieżka mapy nie woła dostawcy. |
| „plik jest potrzebny do `atlas enrich`" | **nieprawda** | `packages/llm-providers/src/settings.ts:119-126`: wbudowane domyślne wiążą role `enrich` i `group-suggest` z providerem `opencode` (harness). `atlas providers list` bez żadnego pliku pokazuje `enrich → opencode (harness default)`, origin `default`, status `available` (lokalny `auth.json` ma 7 poświadczeń). Pliki nie ma — i `enrich` działa. |
| „trzeba przenieść do konfiguracji lokalnej" | **prawda, ale lokalna warstwa już istnieje** | `packages/llm-providers/src/settings.ts:172-180`: warstwa użytkownika `~/.config/opencode-atlas/atlas.llm.yaml` (albo `$XDG_CONFIG_HOME`), warstwa projektu `<projekt>/.opencode-atlas/atlas.llm.yaml`, potem env, potem flagi. Dashboard potrafi zapisać do warstwy użytkownika: `PUT /api/settings/providers` z `scope: 'user'`. |

**Sedno zgłoszenia jest realne i to ono jest do naprawy:** dashboard domyślnie zapisuje poświadczenia **do katalogu projektu klienta**:

- `packages/agent-eval/src/dashboard/app/settings/providers/page.tsx:72` → `useState<'project' | 'user'>('project')` → pierwszy zapis tworzy `<projekt-klienta>/.opencode-atlas/atlas.llm.yaml`;
- `packages/agent-eval/src/dashboard/app/api/settings/lib.ts:102` → `const scope: Scope = update.scope ?? 'project'` → to samo dla API.

Taki plik **nie jest gitignorowany przez repo klienta** (atlas gitignore'uje tylko własny katalog `.opencode-atlas/` w swoim repo) → ląduje w `git status` klienta jako „śmieć". Poświadczenia są z natury maszynowe, a warstwa użytkownika jest dokładnie po to, by ich nie mnożyć w cudzych repozytoriach.

Dodatkowo: interfejs nigdzie nie mówi, że **plik w ogóle nie jest potrzebny** — `providers list` pokazuje oba pliki jako `(missing)`, co wygląda jak brak konfiguracji do naprawienia, choć wszystko działa.

## Zmiany

### T1 — domyślny zapis poświadczeń idzie do pliku użytkownika

**Pliki:** `packages/agent-eval/src/dashboard/app/settings/providers/page.tsx`, `packages/agent-eval/src/dashboard/app/api/settings/lib.ts`, test: `packages/agent-eval/tests/dashboard/settings-lib.test.ts` (istniejący).
**Interfejs:** `Scope` w `app/api/settings/lib.ts` bez zmian (obie wartości zostają); zmienia się tylko **domyślna**.

- [ ] **Krok 1 — test (najpierw).** W `tests/dashboard/settings-lib.test.ts` dodaj: `applySettingsUpdate(tool, project, {})` **bez `scope`** → zapisuje do ścieżki użytkownika (`userSettingsPath`), a nie do `<projekt>/.opencode-atlas/…`; oraz: jawnie podany `scope: 'project'` nadal zapisuje do projektu.
- [ ] **Krok 2 — test pada.** `pnpm --filter agent-eval test -- tests/dashboard/settings-lib.test.ts` → FAIL (dziś bez `scope` → plik projektu).
- [ ] **Krok 3 — implementacja (API).** `app/api/settings/lib.ts:102` → `const scope: Scope = update.scope ?? 'user';` i dopisz komentarz: *domyślnie zapisujemy do pliku użytkownika — poświadczenia są maszynowe, a katalog projektu klienta ma pozostać czysty; warstwa projektu to świadomy wybór.*
- [ ] **Krok 4 — implementacja (UI).** `app/settings/providers/page.tsx:72` → `useState<'project' | 'user'>('user')`. Przy opcji „project file" dodaj ostrzeżenie (tylko gdy wybrany jest zakres project): `writes into the client project — it is not gitignored there`.
- [ ] **Krok 5 — test przechodzi.** Ten sam test → PASS; `pnpm --filter agent-eval test -- tests/dashboard/settings-lib.test.ts` → PASS.
- [ ] **Krok 6 — commit.** `git add packages/agent-eval/src/dashboard/app/settings/providers/page.tsx packages/agent-eval/src/dashboard/app/api/settings/lib.ts packages/agent-eval/tests/dashboard/settings-lib.test.ts && git commit -m "fix(dashboard): save provider settings to the user file by default"`

**Decyzja do zatwierdzenia:** zakres „project" zostaje dostępny (niektóre projekty naprawdę potrzebują własnego providera), ale nie jest domyślny. Alternatywa: usunąć zakres project w ogóle — odradzam, bo `agent-eval` używa pliku projektowego jako jednej z warstw (`llm:` w `agent-eval.config.yaml`).

### T2 — „nic nie skonfigurowano" nie znaczy „brakuje pliku"

**Pliki:** `packages/llm-providers/src/cli.ts` (`formatProviderList`), `packages/agent-eval/src/dashboard/app/settings/providers/page.tsx`, testy: `packages/llm-providers/tests/cli.test.ts`, `packages/agent-eval/tests/dashboard/settings-lib.test.ts`.

- [ ] **Krok 1 — test (CLI).** W `packages/llm-providers/tests/cli.test.ts`: `formatProviderList` dla ustawień bez plików (oba `exists === false`) zawiera linię informującą, że **plik nie jest potrzebny** i role używają wbudowanych domyślnych (harness OpenCode), oraz podpowiedź z komendą `atlas providers set --role enrich --provider anthropic --scope user`. Test ma paść.
- [ ] **Krok 2 — implementacja (CLI).** W `formatProviderList` po linii z plikiem projektu (obecnie 26–28) dodaj, gdy `!r.files.user.exists && !r.files.project.exists`:
  ```
  nothing configured — roles use the built-in defaults (OpenCode harness).
  Create a file only to change the provider or the model:
    atlas providers set --role enrich --provider anthropic --scope user
  ```
  (wiersze wypisane przez `lines.push(...)`; ścieżka użytkownika z `r.files.user.path`).
- [ ] **Krok 3 — test (dashboard).** W `tests/dashboard/settings-lib.test.ts`: gdy żaden plik nie istnieje, `settingsPayload` zwraca flagę `nothingConfigured: true` (albo równoważny sygnał), a strona Settings pokazuje ten sam komunikat zamiast pustego „(missing)".
- [ ] **Krok 4 — implementacja (dashboard).** Dodaj `nothingConfigured` do payloadu z `app/api/settings/lib.ts` (`settingsPayload`) i pokaż go w `app/settings/providers/page.tsx` jako jedno zdanie pod listą plików: „Nothing configured — the built-in OpenCode harness is used. Create a file only to change the provider or the model."
- [ ] **Krok 5 — testy przechodzą.** `pnpm --filter llm-providers test` i `pnpm --filter agent-eval test -- tests/dashboard/settings-lib.test.ts` → PASS.
- [ ] **Krok 6 — commit.** `git add packages/llm-providers/src/cli.ts packages/llm-providers/tests/cli.test.ts packages/agent-eval/src/dashboard/app/settings/providers/page.tsx packages/agent-eval/src/dashboard/app/api/settings/lib.ts packages/agent-eval/tests/dashboard/settings-lib.test.ts && git commit -m "feat(providers): say that no settings file is needed by default"`

### T3 — dokumentacja: gdzie żyją poświadczenia + migracja z projektu klienta

**Pliki:** `packages/atlas/README.md` (sekcja o LLM), `packages/llm-providers/README.md` (tabela warstw).

- [ ] **Krok 1 — atlas README.** Dodaj krótki podrozdział „Gdzie żyją poświadczenia" z tabelą: warstwa (plik użytkownika / plik projektu / env / flagi), kiedy używać, czy jest gitignorowana przez klienta (nie). Dodaj zdanie: **plik nie jest potrzebny**, dopóki chcesz wbudowanego harnessa OpenCode.
- [ ] **Krok 2 — llm-providers README.** Przy tabeli warstw dopisz regułę: *poświadczenia maszynowe → plik użytkownika; plik projektu tylko jako świadomy override dla konkretnego projektu (i wtedy dodaj `.opencode-atlas/` do `.gitignore` klienta).*
- [ ] **Krok 3 — instrukcja migracji.** W obu README: przenieś zawartość `<projekt-klienta>/.opencode-atlas/atlas.llm.yaml` do `~/.config/opencode-atlas/atlas.llm.yaml`, usuń katalog `.opencode-atlas/` z projektu klienta, sprawdź `atlas providers list` (rola nadal wskazuje tego samego providera).
- [ ] **Krok 4 — commit.** `git add packages/atlas/README.md packages/llm-providers/README.md && git commit -m "docs(providers): where credentials live, and how to move them out of a client project"`

### T4 — jednorazowa migracja u Leszka (poza repo)

- [ ] **Krok 1.** Skopiuj bieżący `<projekt-klienta>/.opencode-atlas/atlas.llm.yaml` do `~/.config/opencode-atlas/atlas.llm.yaml` (albo zrób to przez CLI: `atlas providers set --role enrich --provider <id> --scope user`).
- [ ] **Krok 2.** Usuń `<projekt-klienta>/.opencode-atlas/` i sprawdź `git status` w repo klienta — plik zniknął, nic się nie commituje.
- [ ] **Krok 3.** `atlas providers list` → ta sama rola, ten sam provider.

## Własność plików
`packages/llm-providers/src/cli.ts`, `packages/llm-providers/tests/cli.test.ts`, `packages/llm-providers/README.md`, `packages/agent-eval/src/dashboard/app/settings/providers/page.tsx`, `packages/agent-eval/src/dashboard/app/api/settings/lib.ts`, `packages/agent-eval/tests/dashboard/settings-lib.test.ts`, `packages/atlas/README.md`, ten brief.

## Weryfikacja
```bash
pnpm install && pnpm build && pnpm typecheck && pnpm test
pnpm --filter agent-eval-dashboard exec tsc --noEmit
```
Ręcznie:
1. Dashboard → `/settings/providers` → sekcja Atlas → zapis providera **bez zmiany zakresu** → plik powstaje w `~/.config/opencode-atlas/atlas.llm.yaml`, a **nie** w katalogu projektu; `git status` w projekcie klienta jest czysty.
2. `atlas providers list` w katalogu bez plików → widoczna informacja „nothing configured — roles use the built-in defaults".

Kryterium akceptacji z issue: „konfiguracja jest lokalna, a w projekcie klienta nie ma po niej śladu" — spełnione, gdy T1 i T4 są zielone.

## Status

**Gałąź:** `fix/issue-58-local-llm-config` · **Commity:** `ddca3da` (T1 domyślny zakres), `350a52d` (T2 komunikat „nic nie skonfigurowane"), `b435106` (T3 dokumentacja).

**Zrobione:**
- T1 — `app/api/settings/lib.ts`: `update.scope ?? 'user'` (bez jawnego zakresu zapis idzie do pliku użytkownika); `app/settings/providers/page.tsx`: domyślny zakres w UI to „user file", przy wybranym zakresie „project file" strona ostrzega, że zapis wchodzi do repo klienta i nie jest tam ignorowany.
- T2 — `packages/llm-providers/src/cli.ts`: `providers list` mówi wprost „nothing configured — roles use the built-in defaults (OpenCode harness)" i podaje komendę tworzącą plik; dashboard: `settingsPayload.nothingConfigured` + to samo zdanie na stronie Settings.
- T3 — `packages/llm-providers/README.md` (nowa sekcja „Where credentials belong" + instrukcja migracji) i `packages/atlas/README.md` (skrót + odnośnik). Poprawiono też tabelę warstw: plik projektowy **nie jest** ignorowany przez repo klienta (był opisany jako „gitignored" — to prawda tylko dla tego repo).

**Weryfikacja (2026-11-05, macOS, Node 25.5.0, pnpm 11.1.1):**
- `pnpm build` → 3 pakiety OK; `pnpm typecheck` → 3 pakiety OK; `pnpm --filter agent-eval-dashboard exec tsc --noEmit` → OK.
- `pnpm test` → llm-providers **59** ✓ (+1 nowy), atlas **229** ✓ (+1 skip), agent-eval **1228** ✓ (+3 skip) — 2 nowe testy w `tests/dashboard/settings-lib.test.ts`.
- Nowe testy: zapis bez jawnego zakresu → plik użytkownika i **żadnego** katalogu `.opencode-atlas` w projekcie; `nothingConfigured` true przed zapisem i false po nim.

**Pominięte (do ręcznej weryfikacji w przeglądarce):** domyślny zakres w dropdownie i komunikat „Nothing configured" na stronie `/settings/providers` — repo nie ma testów komponentów React, więc te elementy sprawdzone tylko `tsc` + build. Do zrobienia przy najbliższym uruchomieniu dashboardu: zapisać dostawcę bez zmiany zakresu → plik powstaje w `~/.config/opencode-atlas/atlas.llm.yaml`, a `git status` w projekcie klienta pozostaje czysty.

**T4 (jednorazowa migracja u właściciela):** do zrobienia ręcznie — skopiować `<projekt-klienta>/.opencode-atlas/atlas.llm.yaml` do `~/.config/opencode-atlas/atlas.llm.yaml`, usunąć katalog z projektu klienta, sprawdzić `atlas providers list` i `git status` klienta.

**Uwaga o CI:** na Windows job `build · typecheck · test` jest czerwony przez 3 testy pre-existing (`db-schema`, `isolation` R8, `verify --changed`) — te same co na `main` (CI jest czerwone na `main` od 2026-10-26). Ten PR ich nie dotyka; szczegóły w briefie issue #57.

