# docs/tasks/ — briefy strumieni pracy

Każdy plik to samodzielne zadanie dla jednego agenta (Claude Code, Codex, OpenCode) lub człowieka. Protokół:

1. Przeczytaj `docs/PLAN-parallel.md` (kontrakty §2, DoD §3) i swój brief.
2. Pracuj **tylko** w swoim worktree i branchu; dotykaj **tylko** plików z sekcji „Własność plików" (+ własna sekcja README).
3. Nie zmieniaj `src/core/model.ts`, `src/cli/index.ts`, `package.json` (chyba że brief mówi inaczej). Jeśli musisz —
   zatrzymaj się i zapisz pytanie w sekcji Status.
4. Commituj małymi krokami na swoim branchu. Nie rebase'uj, nie merguj `main`.
5. Na koniec uzupełnij sekcję **Status** na dole briefu i zacommituj ją. To jedyny kanał raportu.

Weryfikacja przed Statusem: `pnpm install && pnpm test && pnpm typecheck && pnpm build` oraz ręczny test na
`C:/Users/lzie2/src/1und1/weles-js` (na innej maszynie: dowolny projekt z `.opencode/`, np. `fixtures/gauge-wizard`).
