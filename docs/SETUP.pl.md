# Przewodnik instalacji — uruchomienie opencode-atlas / agent-eval na innym komputerze

*(Wersja angielska: [SETUP.md](SETUP.md). Przy rozbieżnościach obowiązuje angielska — ta jest jej tłumaczeniem z kilkoma dodatkami.)*

Ten przewodnik prowadzi od pustego komputera do działającej instalacji, a potem przez konfiguracje, z których ludzie faktycznie
korzystają. Każdy krok sprawdzono na czystym klonie z pustym katalogiem domowym (zob. [§12 Weryfikacja](#12-jak-sprawdzono-ten-przewodnik)).

**Co dostajesz**

| Element | Co to jest | Do czego służy |
|---|---|---|
| CLI `agent-eval` | `node packages/agent-eval/bin/agent-eval.js …` | uruchamianie evali, analiza zapisanych sesji (`sessions …`), dostawcy modeli |
| Dashboard | lokalna aplikacja webowa (Next.js) na `127.0.0.1:<port>` | przebiegi, mapa agentów, analiza **Sessions**, ustawienia |
| CLI `atlas` | `node packages/atlas/bin/atlas.js …` | statyczna mapa / lint projektu z `.opencode/` |

> **Analiza sesji nie wymaga LLM, klucza API ani OpenCode.** Możesz zaimportować wyeksportowane sesje i dostać znaleziska,
> porównania, szkice evali, prompty naprawcze i sugestie oszczędności na komputerze, który ma tylko Node. Modele są potrzebne
> wyłącznie do *uruchamiania* evali i do opcjonalnego przycisku „sprawdź modelem".

---

## 1. Wymagania

| Potrzebne | Wersja | Uwagi |
|---|---|---|
| **Node.js** | **22.13 lub nowszy** (22 LTS albo 24) | Repozytorium używa pnpm 11, który nie uruchomi się na starszym Node. **Node 20 nie wystarcza** do instalacji ze źródeł. Sprawdź: `node -v` |
| **pnpm** | **11.1.1** (przypięty w `package.json`) | Najłatwiej przez Corepack, zob. §2. Sprawdź: `pnpm -v` |
| **git** | dowolny nowszy | do `git clone`; evale z `isolation: worktree` też go używają |
| Dysk / RAM | ok. 1 GB dysku, ≥ 2 GB wolnej pamięci | pierwszy produkcyjny build dashboardu to najcięższy krok (ok. 2 minuty) |
| **OpenCode CLI** | opcjonalnie | tylko do *uruchamiania* evali, importu sesji po id (`opencode export` w OpenCode 1, `opencode session export` w OpenCode 2 — narzędzie rozpoznaje wersję) albo do domyślnego modelu `judge` bez klucza API. Obsługiwane są OpenCode 1.x i 2.x (2.0.27 uruchomiono od początku do końca) |
| `d2` | opcjonalnie | tylko dla `atlas render --format d2` |
| Narzędzia C/C++ | **niepotrzebne** | `better-sqlite3` ma gotowe binaria dla Windows / macOS / Linux (x64 i arm64) w samej paczce, a to repozytorium go nie kompiluje, więc świeża maszyna bez `make` / `g++` / Visual Studio instaluje się bez problemu. Tylko na platformie bez gotowego binarium: zainstaluj narzędzia budowania i uruchom `pnpm rebuild better-sqlite3` (§10) |

Systemy: **Windows 11** (używany na co dzień przez autora), **Linux** (Ubuntu w CI), **macOS** (kod jest wieloplatformowy,
CI go nie pokrywa).

## 2. Instalacja

### Windows (PowerShell)

```powershell
# 1. Node 22.13+ : https://nodejs.org (LTS) albo  winget install OpenJS.NodeJS.LTS
node -v                       # v22.13.0 lub nowszy

# 2. pnpm 11.1.1 — przez Corepack ...
corepack enable               # może wymagać PowerShella jako administrator, jeśli Node jest w Program Files
# ... albo, jeśli to niedozwolone:
npm install -g pnpm@11.1.1

# 3. pobierz kod i zbuduj
git clone https://github.com/FizbanTheCoder/opencode-atlas.git
cd opencode-atlas
pnpm install --frozen-lockfile
pnpm build
```

### Linux / macOS

```bash
node -v                       # v22.13.0 lub nowszy (nvm: `nvm install 22`, brew: `brew install node@22`)
corepack enable               # albo: npm install -g pnpm@11.1.1   (sudo, jeśli globalny prefiks jest systemowy)
git clone https://github.com/FizbanTheCoder/opencode-atlas.git
cd opencode-atlas
pnpm install --frozen-lockfile
pnpm build
```

Jeśli repozytorium jest prywatne, sklonuj je zwykłymi danymi dostępu (`gh auth login`, klucz SSH, token).

### Skąd uruchamiać CLI (przeczytaj raz)

Plik CLI to **`packages/agent-eval/bin/agent-eval.js`**, a nie `bin/agent-eval.js` w katalogu głównym repozytorium. Te trzy formy
są równoważne, użyj dowolnej:

```bash
# 1. z katalogu głównego repozytorium, ze ścieżką pakietu (z dowolnego katalogu, jeśli podasz ścieżkę bezwzględną)
node packages/agent-eval/bin/agent-eval.js --version
# 2. z katalogu głównego repozytorium, przez skrypt główny
pnpm agent-eval --version
# 3. z katalogu pakietu
cd packages/agent-eval && node bin/agent-eval.js --version
```

`node bin/agent-eval.js …` w katalogu głównym kończy się błędem `Cannot find module '…/bin/agent-eval.js'` — to właśnie ta pomyłka
(§10). To samo dotyczy atlasa: `node packages/atlas/bin/atlas.js …` albo `pnpm atlas …`.

### Sprawdzenie instalacji

```bash
node packages/agent-eval/bin/agent-eval.js --version
node packages/agent-eval/bin/agent-eval.js sessions --help
pnpm test                     # opcjonalnie, kilka minut; na mocno obciążonej maszynie test uruchamiający CLI może przekroczyć czas — uruchom go osobno, żeby potwierdzić
```

Wskazówka: zdefiniuj alias na długą formę, np. `alias agent-eval='node /abs/path/opencode-atlas/packages/agent-eval/bin/agent-eval.js'`
(PowerShell: dodaj `function agent-eval { node C:\abs\path\opencode-atlas\packages\agent-eval\bin\agent-eval.js @args }` do `$PROFILE`).
Przykłady poniżej używają długiej formy, która działa zawsze.

## 3. Uruchomienie dashboardu

```bash
# z katalogu głównego repozytorium (działa z dowolnego katalogu)
node packages/agent-eval/bin/agent-eval.js dashboard --prod --port 3003
# albo: pnpm dashboard --prod --port 3003
```

* **Pierwszy** start z `--prod` uruchamia `next build` (ok. 2 minuty) i wypisuje postęp. Kolejne starty trwają sekundy; build
  powtarza się automatycznie po zmianie źródeł (po `git pull`). Na Windowsie build może zakończyć się informacją, że kopiowanie do
  `.next/standalone` się nie udało (uprawnienie do symlinków): dashboard tego katalogu nie potrzebuje, więc jest usuwany, a start
  trwa dalej — nic nie trzeba robić.
* Bez `--prod` działa serwer deweloperski (wolniejszy, z czasem rośnie) — używaj go tylko przy zmianach w dashboardzie.
* Otwórz <http://127.0.0.1:3003>. Zatrzymanie: `Ctrl+C`.
* **Bezpieczeństwo:** dashboard nasłuchuje wyłącznie na `127.0.0.1` i **nie ma uwierzytelniania**. Nie wystawiaj portu. Dostęp
  zdalny: zob. §6 H.
* Windows: przy pierwszym buildzie zdarza się błąd `EPERM` przy tworzeniu symlinków (wyrażenie „Failed to build the dashboard").
  Usuń `packages/agent-eval/src/dashboard/.next/standalone` i uruchom komendę jeszcze raz; zwykle przechodzi.

### Dodanie projektu (pierwsze uruchomienie)

Dashboard dotyka tylko projektów, które dodasz jawnie (lista dozwolonych).

1. Otwórz **Sessions** (albo Map / Editor) — gdy nie wybrano projektu, pojawi się pole *„Add the folder that contains your `.opencode/`"*.
2. Wpisz **ścieżkę bezwzględną** projektu (folder zawierający `.opencode/`), opcjonalnie nazwę, i naciśnij **Add**.
   W Windows możesz użyć ukośników `/` (`C:/work/my-project`).
3. Projekt zapisze się w `agent-eval.projects.json` i zostanie wybrany w selektorze w prawym górnym rogu.

Ustawienia (⚙ w prawym górnym rogu) pokazują, których dostawców i modeli używa każda rola, i pozwalają je zmienić.

## 4. Gdzie leżą dane (ważne, gdy używasz CLI **i** dashboardu)

Wszystko jest zapisywane **względem katalogu, do którego dane należą**, więc CLI i dashboard muszą się zgadzać co do miejsca.
Reguła, która działa zawsze: **ustaw raz `AGENT_EVAL_DB`** (profil powłoki / zmienne systemowe) na ścieżkę bezwzględną; pozostałe
pliki idą jej śladem.

| Co | Domyślna lokalizacja | Zmiana |
|---|---|---|
| Baza evali (SQLite) | `./agent-eval.db` w **bieżącym katalogu** komendy | `AGENT_EVAL_DB=/abs/path/agent-eval.db` |
| Lista projektów | `agent-eval.projects.json` obok bazy | `AGENT_EVAL_PROJECTS=/abs/path/file.json` |
| Zaimportowane sesje | `agent-eval.sessions/` obok bazy | `AGENT_EVAL_SESSIONS=/abs/dir` |
| Przebiegi voice (dodatek) | `agent-eval.voice/` obok bazy | `AGENT_EVAL_VOICE=/abs/dir` |
| Ustawienia LLM (użytkownik) | `~/.config/agent-eval/agent-eval.llm.yaml` (Windows: `C:\Users\<ty>\.config\…`) | `XDG_CONFIG_HOME` |
| Ustawienia LLM (projekt) | `<projekt>/.agent-eval/agent-eval.llm.yaml` albo `llm:` w `agent-eval.config.yaml` | — |
| Log zużycia LLM | `~/.config/opencode-atlas/usage.jsonl` | `LLM_USAGE_LOG` |
| Build dashboardu | `packages/agent-eval/src/dashboard/.next` | usuń, by wymusić przebudowę |

Dwa praktyczne wnioski:

* Uruchamiaj komendy CLI i dashboard z **tego samego katalogu** (`packages/agent-eval` albo przez skrypty z korzenia
  `pnpm agent-eval …` / `pnpm dashboard …`) **albo** ustaw `AGENT_EVAL_DB`. Inaczej `sessions import` zapisze do jednego
  magazynu, a dashboard będzie czytał inny i strona Sessions wyda się pusta.
* Zaimportowane sesje są pod kluczem wyliczanym z **bezwzględnej ścieżki projektu**. Po przeniesieniu danych na inny komputer,
  gdzie projekt leży gdzie indziej, sesje będą niewidoczne — wystarczy zaimportować pliki eksportu ponownie (kilka sekund).

Do analizowanego projektu nic nie jest zapisywane, chyba że jawnie zapiszesz szkice evali lub stuby (zob. §6, projekty tylko do odczytu).

## 5. Wczytywanie sesji

Analiza sesji działa na **eksportach** sesji OpenCode:

| Źródło | Jak | Jakość |
|---|---|---|
| `opencode export <sessionId> > session.json` (OpenCode 1) albo `opencode session export <sessionId> > session.json` (OpenCode 2), na komputerze, gdzie działał OpenCode | JSON z tokenami, kosztem, czasami, wejściami narzędzi, id sesji potomnych; pliki obu wersji są czytane | **najlepsza** |
| Eksport markdown z TUI (`/export` w OpenCode, zapis jako `.md`) | czytelny, bez liczników tokenów i czasów — liczby są szacowane i oznaczone `~` | dobra |
| **Import po id** (`sessions import --id ses_…` albo pole w dashboardzie) | uruchamia lokalną komendę eksportu (właściwą dla Twojej wersji OpenCode) dla sesji **i jej sesji subagentów** | najlepsza, wymaga `opencode` w `PATH` |

**Nie używaj** `--sanitize` przy eksporcie: zeruje wejścia narzędzi i metadane, więc nie da się odtworzyć struktury.

**Dodanie całego zestawu naraz** (sesja główna i jej subagenci, w dowolnej kolejności i na dowolnej głębokości): w dashboardzie
użyj **Add a set of files** albo **Add a folder** na stronie Sessions (opcjonalnie z nazwą zestawu); w CLI:

```bash
node packages/agent-eval/bin/agent-eval.js sessions import path/to/folder --set "run 1" --project /abs/path/to/project
```

Drzewo agent → subagenci → ich subagenci odtwarza się automatycznie (id potomnych w eksportach, `parentID` albo tytuł
„… (@agent subagent)" plus czas delegacji). Czego nie da się jednoznacznie umieścić, jest zgłaszane, nigdy zgadywane — dopnij
ręcznie („Make subagent of…" albo `sessions attach <potomek> <rodzic>`).

### 5a. Brakujące sesje subagentów, zwijanie, eksport, sugestie

* **Brakujące sesje subagentów.** Jeśli sesja wskazuje potomka, którego nie ma w magazynie, przy sesji pojawia się „N not imported"
  i przycisk **fetch**; nad listą jest **Fetch N missing subagent session(s)**. Narzędzie samo pobiera braki na każdym poziomie
  lokalną komendą eksportu OpenCode (tylko odczyt; limit 40 sesji na kliknięcie). CLI: `sessions fetch-missing [--list]`.
  Wymaga `opencode` w `PATH` i sesji obecnych w lokalnym OpenCode.
* **Zwijanie grup.** Każda sesja z potomkami ma przycisk ▼ / ▶; są też **Fold all** / **Unfold all**. Przy więcej niż 3 sesjach
  głównych zaczynają zwinięte; stan jest pamiętany w przeglądarce.
* **Eksport do ZIP (md).** Zaznacz sesje główne i kliknij **Export N as ZIP (md)**: dla każdej folder z przeglądem drzewa,
  jednym plikiem md na sesję i `analysis.md`. CLI: `sessions export <ids…> --out sessions.zip [--no-analysis]`.
* **Oszczędność i szybkość.** Analiza zawiera kartę **Savings & speed**: sugestie (scalenie powtarzanych wywołań, uruchomienie
  niezależnych delegacji razem, skrócenie stałego kontekstu itd.) z zyskiem jako **zakresem**, pewnością i przestrogami.
  CLI: `sessions advice [ids] [--prices prices.json]`. Cennik jest opcjonalny (§6, `sessionPrices`).

### Test na dołączonym demo (2 minuty, bez OpenCode, bez sieci)

```bash
cd packages/agent-eval            # trzyma CLI i dashboard na tych samych danych (zob. §4)
node bin/agent-eval.js sessions import examples/sessions-demo --set demo --project examples/orchestrator-project
node bin/agent-eval.js sessions analyze --project examples/orchestrator-project
node bin/agent-eval.js sessions fix-prompt --project examples/orchestrator-project --format issue
```

Powinieneś zobaczyć drzewo 2 sesji (orchestrator i subagent `calc-helper`) oraz znaleziska takie jak *Reply to the user is raw
JSON*, *User had to ask "what?"*, *Script failed* i *Retried a failing call unchanged*. Potem dodaj
`examples/orchestrator-project` jako projekt w dashboardzie i otwórz **Sessions**.

## 6. Konfiguracje

Wszystkie opcje per projekt leżą w `agent-eval.projects.json` (plik, który dashboard zapisuje po dodaniu projektu). Edytuj go przy
zatrzymanym dashboardzie albo użyj dashboardu do nazwy i ścieżki, a resztę ustaw ręcznie:

```json
[
  {
    "id": "…",
    "name": "my-project",
    "path": "C:/work/my-project",
    "readOnly": false,
    "evalsDir": "C:/work/my-project-evals",
    "atlasConfig": "C:/work/my-project-evals/atlas.config.mjs",
    "sessionThresholds": { "largeToolOutputChars": 50000, "slowTurnMs": 120000, "reworkRounds": 3, "idleGapMs": 600000, "fanout": 8 },
    "sessionPrices": { "my-model-id": { "input": 1.0, "output": 4.0, "cacheRead": 0.1 }, "cheaper-model-id": { "input": 0.2, "output": 0.8 } },
    "sessionExpect": {
      "validateAfterWrite": { "validators": ["gauge-spec-validator", "gauge validate"] },
      "stages": ["PLAN", "CHECKPOINT_A", "CHECKPOINT_B", "DONE"],
      "mineInstructions": true,
      "agents": {
        "orchestrator": { "requireSkills": ["guard"], "requireDelegations": ["team/validator"], "forbidTools": ["bash"] }
      }
    }
  }
]
```

| Klucz | Znaczenie |
|---|---|
| `path` | bezwzględna ścieżka projektu (folder z `.opencode/`) — musi dokładnie odpowiadać wybranej |
| `readOnly` | dashboard nigdy nie zapisuje do projektu (stuby, szkice) |
| `evalsDir` | gdzie leżą pliki `*.eval.yaml` projektu, gdy trzymasz je **poza** repozytorium (bezwzględna albo względna do `path`); szkice z analizy sesji trafiają do `<evalsDir>/drafts/` |
| `atlasConfig` | konfiguracja atlas trzymana poza repozytorium (grupy, poziomy lintu) |
| `sessionThresholds` | nadpisania progów reguł (nieznane / niepoprawne klucze są zgłaszane, nigdy stosowane) |
| `sessionExpect` | oczekiwane zachowanie: kolejność etapów, wymagane skille / delegacje / narzędzia na agenta, zakazane narzędzia, `validateAfterWrite` (agent walidujący / narzędzie / fragment polecenia powłoki, który musi nastąpić po ostatnim zapisie) |
| `sessionPrices` | opcjonalny cennik, USD za milion tokenów na id modelu (`input`, `output`, opcjonalnie `cacheRead`); bez niego sugestie mówią tylko o tokenach, z nim może pojawić się sugestia `cheaper-model` |
| `addons.voice` | dodatek Voice (§6 E2): `enabled`, `provider`, `specsDir`, `judge` |

Progi dodane razem z regułami przepływu: `reworkRounds` (ile rund tego samego subagenta w jednym żądaniu, domyślnie 3),
`idleGapMs` (pauza w ms, domyślnie 600000 = 10 min), `fanout` (liczba delegacji w jednym żądaniu, domyślnie 8).

### A. Własny projekt, wszystko na jednym komputerze
Instalacja (§2), start dashboardu (§3), dodanie projektu, import sesji (§5). Nic więcej nie trzeba konfigurować.

### B. Repozytorium klienta / tylko do odczytu, którego nie wolno zmieniać
Oznacz je `readOnly: true` i trzymaj evale oraz konfigurację atlas **poza** nim:

```json
{ "name": "client-x", "path": "D:/clients/x", "readOnly": true, "evalsDir": "D:/my-evals/client-x", "atlasConfig": "D:/my-evals/client-x/atlas.config.mjs" }
```

Opcjonalnie ustaw też `AGENT_EVAL_READONLY_PATHS="D:/clients"` (separator `;` w Windows, `:` lub `;` w Linux/macOS), żeby dashboard
odmawiał każdego zapisu pod tymi ścieżkami niezależnie od pliku projektów. Sesje trafiają do `agent-eval.sessions/`, **nie**
do repozytorium klienta; szkice evali wymagają `evalsDir` poza repozytorium, inaczej zapis jest odrzucany z wyjaśnieniem.

### C. Komputer bez OpenCode (tylko analiza)
Skopiuj tam pliki eksportu (§5) i zaimportuj je. Analiza sesji, porównania, triage, szkice evali, prompty naprawcze i sugestie
działają. Import po id, uruchamianie evali i domyślna rola `judge` wymagają OpenCode albo klucza API (zob. E).

### D. Serwer bez ekranu / CI (bez przeglądarki)
Wszystko w CLI:

```bash
node packages/agent-eval/bin/agent-eval.js sessions import ./exports --set nightly --project /srv/project
node packages/agent-eval/bin/agent-eval.js sessions analyze --project /srv/project --format md --out report.md
node packages/agent-eval/bin/agent-eval.js sessions fix-prompt --project /srv/project --format issue --out issue.md
node packages/agent-eval/bin/agent-eval.js sessions advice --project /srv/project --format md
```

Ustaw `AGENT_EVAL_DB`, żeby magazyn przetrwał między zadaniami. Zamiast pliku projektów używaj `--thresholds plik.json` /
`--expect plik.json` / `--prices plik.json`, jeśli nie uruchamiasz dashboardu.

### E. Wybór modelu do uruchomień i opcjonalnego przeglądu
Role: `runner` (uruchamia agenta w evalach), `judge` (asercje LLM **i** przegląd „sprawdź modelem"), `generate`.
Domyślnie wszystkie trzy używają **harnessu OpenCode** (Twoje istniejące logowanie, bez klucza API). Inny dostawca:

```bash
node packages/agent-eval/bin/agent-eval.js providers list      # co skonfigurowano i skąd pochodzi każda wartość
node packages/agent-eval/bin/agent-eval.js providers doctor    # problemy z poświadczeniami / PATH
# klucz API Anthropic ze środowiska:
export ANTHROPIC_API_KEY=sk-ant-…                              # PowerShell: $env:ANTHROPIC_API_KEY = "sk-ant-…"
node packages/agent-eval/bin/agent-eval.js providers set --role judge --provider anthropic --scope user
node packages/agent-eval/bin/agent-eval.js providers test
```

Inni dostawcy: `claude-code`, `openrouter` (`OPENROUTER_API_KEY`), `opencode-zen` (`OPENCODE_API_KEY` albo `opencode auth login`),
dowolny endpoint zgodny z OpenAI. Szczegóły: [packages/llm-providers/README.md](../packages/llm-providers/README.md). Przycisk
przeglądu zawsze pokazuje, co wyśle i do którego dostawcy / modelu, i nic nie wysyła bez Twojego potwierdzenia.

### E2. Evale dla agenta głosowego (opcjonalny dodatek)
Domyślnie wyłączony; włącza się per projekt. Włącz w dashboardzie (**Add-ons**) albo `agent-eval voice enable --project …`, potem
postępuj według [voice-addon.md](voice-addon.md) (jednorazowa konfiguracja lokalnej mowy: Python 3.10–3.13, ok. 1 GB, głosy
polski i angielski, Whisper). Uwaga: zapis ustawień dodatku w starszych wersjach dashboardu usuwał pole `specsDir`; używaj
aktualnej wersji.

Próbki głosowe i asercje dźwiękowe działają też w zwykłych evalach (`audio:` / `audio_reply:` / `type: audio` w `*.eval.yaml`) gdy dodatek Voice jest włączony dla projektu (przy wyłączonym dźwięk w evalach jest odrzucany z komunikatem); `audio_agent:` kieruje eval na agenta czatu za API, który przyjmuje i zwraca dźwięk: sekcja README *Audio in classic evals*, przykład `packages/agent-eval/examples/audio-chat-project`.

Przebiegi specyfikacji głosowych (`*.voice.yaml`) są też na liście **Runs** (runner `voice`), a strona Run potrafi je uruchamiać;
w widoku przypadku sekcja **Audio** odtwarza pytanie, które poszło, i odpowiedź, która wróciła. `agent-eval voice sync` dodaje
przebiegi Voice zrobione wcześniej. Nagrania z Twojego mikrofonu nigdy nie trafiają do gita (`.gitignore`): to dane osobowe.

### E3. Skille, agenci i komendy dla OpenCode i Claude Code
`agent-eval skill install` instaluje gotowy zestaw, dzięki któremu agent pisze evale tak jak w tym repozytorium, uruchamia je, sprawdza regresje
i diagnozuje nieudany run (skille `agent-eval-spec`, `-author`, `-verify`, `-diagnose`, `-sessions`, `-voice`, `-skill-kit`; agenci `eval-writer`,
`eval-critic`; komendy `/write-eval`, `/verify-evals`, `/diagnose-run`, `/eval-doctor`). Jedno źródło, renderowane dla obu narzędzi:

```bash
node packages/agent-eval/bin/agent-eval.js skill install --project-dir <projekt> --evals-dir <evale>    # do projektu (.opencode/ i / lub .claude/)
node packages/agent-eval/bin/agent-eval.js skill install --global                                      # na poziomie użytkownika: każdy projekt, nic nie trafia do projektu
node packages/agent-eval/bin/agent-eval.js skill list                                                  # co jest zainstalowane i gdzie, aktualne czy nie
```

`--target opencode|claude|all` wybiera narzędzie (domyślnie te, których folder już istnieje, a w razie braku OpenCode); `--update` odświeża po `git pull`.
Do projektu klienta tylko do odczytu nic nie jest zapisywane (użyj `--global`). Potem uruchom nową sesję: narzędzia wczytują skille, agentów i komendy
przy starcie. Ustaw `AGENT_EVAL_DB` (§4), żeby to, co agent uruchamia, i punkty odniesienia były w tej samej bazie co dashboard. Dodanie lub zmiana skilla:
skill `agent-eval-skill-kit` oraz `agent-eval skill new` / `skill check`. Szczegóły: [packages/agent-eval/README.md](../packages/agent-eval/README.md#letting-an-agent-run-the-evals-verify--opencode-skill).

### F. OpenCode / Claude / Copilot zainstalowany w niestandardowym miejscu
```bash
export AGENT_EVAL_OPENCODE_BIN=/path/to/opencode     # Windows: $env:AGENT_EVAL_OPENCODE_BIN = "C:\tools\opencode.cmd"
# także AGENT_EVAL_CLAUDE_BIN, AGENT_EVAL_COPILOT_BIN
```

### G. Kilka projektów, kilka osób
* Wiele projektów: dodaj każdy; selektor (prawy górny róg) przełącza je; sesje są trzymane osobno dla projektu.
* Zespół wymieniający wyniki: udostępniajcie **pliki eksportu** (albo folder z nimi) i niech każdy je importuje — sam magazyn jest
  związany z lokalnymi ścieżkami bezwzględnymi (§4). Dzielcie się fragmentami `agent-eval.projects.json` z `sessionThresholds` /
  `sessionExpect`, żeby wszyscy analizowali tymi samymi regułami. Eksport ZIP (§5a) nadaje się do przekazania wyników osobie bez dostępu.

### H. Dostęp do dashboardu z innego komputera
Dashboard nie ma logowania, więc nie wiąż go z publicznym adresem. Użyj tunelu SSH:
`ssh -L 3003:127.0.0.1:3003 user@server`, a potem otwórz <http://127.0.0.1:3003> lokalnie. W zaufanej sieci prywatnej możesz postawić
przed nim reverse proxy z uwierzytelnianiem; sam dashboard musi zostać na `127.0.0.1`.

## 7. Zmienne środowiskowe

| Zmienna | Przeznaczenie |
|---|---|
| `AGENT_EVAL_DB` | bezwzględna ścieżka bazy evali; plik projektów i magazyn sesji podążają za nią |
| `AGENT_EVAL_PROJECTS` | bezwzględna ścieżka pliku listy projektów |
| `AGENT_EVAL_SESSIONS` | katalog magazynu zaimportowanych sesji |
| `AGENT_EVAL_VOICE` | katalog przebiegów dodatku Voice |
| `AGENT_EVAL_ROOT` | ustawiana przez komendę dashboardu (katalog, w którym leży plik projektów) |
| `AGENT_EVAL_READONLY_PATHS` | ścieżki, do których dashboard nigdy nie zapisuje (rozdzielone `;`) |
| `AGENT_EVAL_OPENCODE_BIN`, `AGENT_EVAL_CLAUDE_BIN`, `AGENT_EVAL_COPILOT_BIN` | jawne ścieżki binariów CLI |
| `AGENT_EVAL_OPENCODE_MAJOR` | `1` albo `2`: wymusza wiersz poleceń OpenCode zamiast rozpoznawania go przez `opencode --version` |
| `AGENT_EVAL_CLAUDE_PERMISSION_MODE` | tryb uprawnień runnera Claude Code (domyślnie `bypassPermissions`) |
| `AGENT_EVAL_SPEECH` | silnik mowy dla dźwięku w evalach: `local` (domyślnie), `mock`, `openai` (za zgodą); w przeciwnym razie `provider` dodatku Voice |
| `VOICE_LAB_HOME` | gdzie leży lokalny zestaw mowy (venv Pythona, głosy, modele, zachowane audio evali); domyślnie `~/src/voice-lab` |
| `VOICE_PYTHON` | Python lokalnego zestawu mowy, jeśli to nie ten z `VOICE_LAB_HOME/venv` |
| `AGENT_EVAL_VOICE` | katalog raportów dodatku Voice (domyślnie obok bazy, `agent-eval.voice/`) |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | tylko dla silnika mowy `openai` (za zgodą; wysyła audio i tekst do strony trzeciej) |
| `AGENT_EVAL_LLM_*` | nadpisanie ustawień LLM (ten sam kształt co plik ustawień; zob. README llm-providers) |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY` | poświadczenia dostawców |
| `XDG_CONFIG_HOME` | baza ustawień LLM na poziomie użytkownika (domyślnie `~/.config`) |
| `LLM_USAGE_LOG` | plik logu zużycia |
| `ATLAS_RUNTIME_FILE`, `ATLAS_MODEL` | wejście overlay / model dla `atlas enrich` |
| `VOICE_LAB_HOME`, `VOICE_PYTHON`, `VOICE_WHISPER_MODEL`, `VOICE_WHISPER_DEVICE` | lokalna mowa dodatku Voice (zob. voice-addon.md) |

## 8. Aktualizacja

```bash
git pull
pnpm install --frozen-lockfile
pnpm build
# zrestartuj dashboard: Ctrl+C, potem uruchom ponownie (zmiana źródeł wywoła przebudowę produkcyjną)
```
Po aktualizacji zrób twarde odświeżenie w przeglądarce (Ctrl+Shift+R) — stara strona może być jeszcze w pamięci podręcznej.

## 9. Bezpieczeństwo danych i prywatność

* Tekst sesji jest przechowywany lokalnie; ciągi wyglądające jak sekrety (klucze API, tokeny, hasła) są maskowane **przy imporcie**,
  a liczba zamaskowanych ciągów jest pokazana przy sesji. Oryginalny plik eksportu nie jest kopiowany.
* Nic nie opuszcza komputera, dopóki nie naciśniesz **Send** w oknie przeglądu albo nie uruchomisz komend `providers` / `run`,
  które wołają model. Sugestie oszczędności i reguły są liczone lokalnie, bez modelu.
* Usuń sesję przyciskiem **Remove** (albo `sessions rm <id>`); wszystko usuniesz, kasując `agent-eval.sessions/`.
* Nagrania rozmów prawdziwych klientów (dodatek Voice) to dane osobowe: nie trzymaj ich w repozytorium.

## 10. Rozwiązywanie problemów

| Objaw | Przyczyna / rozwiązanie |
|---|---|
| `ERR_PNPM_UNSUPPORTED_ENGINE` albo „Unsupported engine" | Node starszy niż 22.13. Zainstaluj Node 22 LTS lub 24 i otwórz terminal ponownie |
| `pnpm: command not found` | uruchom `corepack enable` (w Windows w powłoce administratora) albo `npm install -g pnpm@11.1.1` |
| `corepack enable` → permission denied / EPERM | użyj `npm install -g pnpm@11.1.1` albo raz uruchom terminal jako administrator |
| `gyp ERR! … not found: make` przy instalacji `better-sqlite3` | starszy checkout, który jeszcze go kompilował. `git pull` (repozytorium już go nie kompiluje; gotowe binarium jest w paczce), potem `pnpm install --frozen-lockfile` |
| `Could not locate the bindings file` / „no prebuilt binary" przy starcie | Twoja kombinacja Node/OS/arch nie ma gotowego binarium. Zainstaluj narzędzia budowania — Windows: Visual Studio Build Tools „Desktop development with C++" + Python; Linux: `build-essential python3`; macOS: `xcode-select --install` — i uruchom `pnpm rebuild better-sqlite3` |
| `Dashboard not found at: …` | stara wersja komendy; zaktualizuj (obecne wersje znajdują dashboard z dowolnego katalogu) |
| Port zajęty (`EADDRINUSE`) | wybierz inny port `--port 3010` albo zatrzymaj drugi proces |
| Pierwszy start `--prod` wygląda na zawieszony | trwa `next build` (≈ 2 min, potrzeba ok. 2 GB RAM). Poczekaj na „Ready" |
| „Failed to build the dashboard" z `EPERM … symlink` (Windows) | usuń `packages/agent-eval/src/dashboard/.next/standalone` i uruchom ponownie; można też włączyć w Windows tryb dewelopera (tworzenie symlinków bez administratora) |
| Strona pusta / stary interfejs po aktualizacji | twarde odświeżenie (Ctrl+Shift+R); jeśli nadal stare, zatrzymaj dashboard, usuń `packages/agent-eval/src/dashboard/.next` i uruchom ponownie |
| *Not an allowlisted project directory* | projekt nie jest dodany albo ścieżka się różni (ukośniki, ukośnik na końcu, wielkość liter w Windows). Dodaj go ponownie w dashboardzie |
| Strona Sessions pusta mimo udanego `sessions import` | CLI i dashboard używają różnych magazynów (§4). Ustaw `AGENT_EVAL_DB` albo uruchamiaj oba z tego samego katalogu |
| Sesje zaimportowane na innym komputerze są niewidoczne | magazyn jest kluczowany bezwzględną ścieżką projektu (§4) — zaimportuj pliki eksportu ponownie |
| `sessions import --id` zawodzi: nie znaleziono `opencode` | zainstaluj OpenCode albo ustaw `AGENT_EVAL_OPENCODE_BIN`; albo wyeksportuj na komputerze, który go ma, i zaimportuj plik |
| „Fetch missing" nic nie pobiera | sesji potomnych nie ma w lokalnym OpenCode (inna maszyna lub usunięte). Zaimportuj ich pliki eksportu ręcznie |
| `unrecognised session file` | to nie jest JSON z `opencode export` ani markdown z TUI; albo użyto `--sanitize` (§5) |
| Brakuje znalezisk „declared but never used" | wymagają grafu projektu (`.opencode/` albo `atlasConfig`) i co najmniej dwóch sesji głównych |
| Brakuje znaleziska `unvalidated-final-artifact` | reguła działa tylko po ustawieniu `sessionExpect.validateAfterWrite` (§6) |
| Przegląd / `judge` zawodzi z błędem poświadczeń | `providers doctor`; skonfiguruj dostawcę (§6 E) albo zaloguj się do OpenCode |
| Voice: `openai tts 401` z kluczem `sk-or-…` | to klucz OpenRouter, a nie OpenAI. Mowa ma działać lokalnie (`provider: local`); model oceniający wybierasz osobno (§6 E2) |
| PowerShell: skrypty wyłączone | skryptów nie potrzebujesz; używaj form `node …` albo `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `Cannot find module '…/bin/agent-eval.js'` | komendę uruchomiono w katalogu głównym repozytorium ze ścieżką względną `bin/…`. Plik to `packages/agent-eval/bin/agent-eval.js`: użyj `pnpm agent-eval …`, `node packages/agent-eval/bin/agent-eval.js …` albo najpierw `cd packages/agent-eval` (§2) |
| `opencode run exited 1: Unrecognized flag: --dir` | checkout sprzed obsługi OpenCode 2 (wydanie `v0.21.3`) użyty z OpenCode 2. `git pull`, `pnpm build` (obsługiwane są OpenCode 1 i 2) |
| *audio in evals … belongs to the Voice add-on, which is off* | specyfikacja używa `audio` / `audio_agent` / `type: audio`; włącz dodatek dla projektu (§6 E2) |
| Test pada lub przekracza czas w `pnpm test` | test uruchamiający CLI albo budujący duży log bywa wolny na obciążonej maszynie; uruchom ten plik osobno, np. `pnpm --filter agent-eval exec vitest run tests/dashboard/graph-events.test.ts` |
| `pnpm install` bierze inny pnpm niż 11.1.1 | uruchom go wewnątrz repozytorium (Corepack czyta `packageManager` z `package.json`); poza nim Corepack używa własnej domyślnej wersji |
| `git`: „detected dubious ownership" w worktree | właściciel katalogu `.git` jest inny niż bieżący użytkownik; dodaj wyjątek: `git config --global --add safe.directory <ścieżka>` |

## 11. Odinstalowanie
Zatrzymaj dashboard, usuń sklonowany folder i (opcjonalnie) `~/.config/agent-eval`, `~/.config/opencode-atlas`. Analizowane
projekty pozostają nietknięte.

## 12. Jak sprawdzono ten przewodnik
**2026-10-19** procedurę z §2–§5 wykonano od świeżego `git clone` gałęzi `main`, bez zmiennych `AGENT_EVAL_*`, na dwóch systemach:

| | Windows 11 | Ubuntu 24.04 (WSL2), maszyna **bez** Node, `make` i `g++` |
|---|---|---|
| Node / pnpm | 24.18 / 11.1.1 | 22.23 przez nvm / 11.1.1 przez Corepack |
| `pnpm install --frozen-lockfile` | 27 s | 32 s (5 s przy ciepłej pamięci pakietów) |
| `pnpm build` | 25 s | 11 s |
| trzy formy CLI z §2 i pomyłka `Cannot find module` | jak opisano | jak opisano |
| demo z §5 (import, analiza, prompt naprawczy) | działa | działa |
| `pnpm test` | agent-eval 911, atlas 225, llm-providers 58 zaliczone | agent-eval 912, atlas 224, llm-providers 58 zaliczone, ≈ 1 min (kilka testów zależy od platformy, więc liczby się różnią) |
| `dashboard --prod`, pierwszy start | buduje, kończy notatką o standalone z §3, **Ready**; `/`, `/sessions`, `/runs`, `/run`, `/voice` odpowiadają 200 | buduje, **Ready**; `/`, `/sessions`, `/runs`, `/run`, `/map`, `/voice`, `/settings/providers` odpowiadają 200 |

Ta weryfikacja znalazła i naprawiła trzy problemy świeżej maszyny: instalacja bez kompilatora C++ padała (repozytorium nie kompiluje już
`better-sqlite3`), cztery testy przekraczały czas na wolniejszym dysku (limit testu to teraz 30 s), a pierwszy start `--prod` na
Windowsie wymagał ręcznego kroku (teraz jest automatyczny). OpenCode 2.0.27 uruchomiono też naprawdę (przebieg evala w katalogu
roboczym, import sesji, wywołanie sędziego); nie jest to część testu dymnego tego przewodnika, który nie potrzebuje OpenCode. Nie
sprawdzono: macOS, Node 20 (nieobsługiwany), instalacji bez pamięci podręcznej pakietów (brak sieci) i wywołania modelu przez sam
przewodnik.
