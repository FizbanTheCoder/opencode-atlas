# S14 — Walidacja renderów prawdziwymi narzędziami

Monorepo, branch `feat/render-validation`. Backlog `docs/PLAN-next.md` §3: rendery były sprawdzane tylko strukturalnie
(snapshoty + asercje na tekst). Teraz każde wyjście przechodzi przez narzędzie, które je faktycznie konsumuje.

## Zakres
- `packages/atlas/tests/render-validate.test.ts` (środowisko `jsdom`): grafy `small`, `small+overlay`, `gauge-wizard`, `synthetic` (+ `ATLAS_VALIDATE_EXTRA`)
  × 4 warianty opcji (`full`, `no-llm`, `only-issues`, `agents+skills`).
  - **Mermaid**: `mermaid.parse()` (pakiet `mermaid` 12 + `jsdom`, devDependencies atlasu) → `flowchart-v2`.
  - **d2**: `d2 <plik> <svg>` (v0.7.1, `scoop install d2`), asercja `exit 0` i `<svg`; `skipIf` bez binarki, chyba że `REQUIRE_D2=1`.
  - **Obsidian**: frontmatter jako YAML (`yaml`), wikilinki rozwiązywalne (pełna ścieżka lub unikalna nazwa), bez duplikatów
    ścieżek ani kolizji wielkości liter, legalne nazwy plików Windows, `eval_coverage` ∈ {covered, stub, indirect, uncovered, failing}.
  - Test jednostkowy escapowania `$` w d2 (niezależny od binarki).
- **Poprawka znaleziona przez walidację**: `render/d2.ts` `quote()` nie escapowało `$`; opis komendy „Deploy … environment $1”
  trafiał do `tooltip` i `d2` odrzucał cały plik (`substitutions must begin on {`) — fixture `synthetic` nie kompilował się wcale.
  Snapshoty tego nie widziały.
- CI: Ubuntu instaluje `d2` v0.7.1 skryptem d2lang.com i ustawia `REQUIRE_D2=1`; Windows pomija tylko test d2.

## Własność plików
`packages/atlas/src/render/d2.ts`, `tests/render-validate.test.ts`, `package.json` (devDependencies: `mermaid`, `jsdom`, `yaml`),
`pnpm-lock.yaml`, `.github/workflows/ci.yml`, README atlasu, ten brief.

## Status

**Wykonane 2026-10-02, branch `feat/render-validation`.** Atlas: testy **218** (+4), build/typecheck czyste.

### Wyniki
| Walidator | Co sprawdzone | Wynik |
|---|---|---|
| Mermaid parser | 4 grafy × 4 warianty = 16 | przechodzi |
| d2 0.7.1 → SVG | 4 grafy × 4 warianty = 16 | **synthetic nie kompilował się** (`$1` w tooltipie) → naprawione, 16/16 |
| Obsidian (struktura) | frontmatter, wikilinki, nazwy | przechodzi (bez zerwanych linków) |
| weles-js (odczyt, `ATLAS_VALIDATE_EXTRA`) | wszystkie powyższe | przechodzi |

### Uwagi / otwarte
- **Obsidian jako aplikacja i Dataview nie były otwierane** (GUI nie da się sterować z terminala): sprawdzona jest struktura,
  którą aplikacja konsumuje, nie jej renderowanie. Zapytanie Dataview z README (`TABLE runtime_invocations WHERE eval_coverage =
  "uncovered" …`) opiera się na polach, których wartości test teraz pilnuje.
- d2 w CI na Windowsie pominięty (brak binarki na runnerze); Linux wymusza.
- `mermaid` + `jsdom` to ciężkie devDependencies (lockfile +1195 linii) — tylko do testów, nie trafiają do paczki.
