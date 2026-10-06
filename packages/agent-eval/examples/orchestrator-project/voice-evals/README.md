# Voice pretest of the orchestrator example

The customer asks a calculation **by voice**; the answer is **spoken back**. The orchestrator of this project (it must delegate to
`calc-helper`) sits behind a voice wrapper (`agent.mjs`): question audio → speech-to-text → orchestrator → text-to-speech.

| spec | what answers | cost | time |
|---|---|---|---|
| `orchestrator-voice-stub.voice.yaml` | a deterministic calculator that understands the spoken arithmetic | no model, no tokens (the model judge is optional) | ~1.5 min for 4 questions with local speech |
| `orchestrator-voice.voice.yaml` | the **real orchestrator** through `opencode run` (your OpenCode model) | tokens (~15k input per question) + the model judge | 1–2 min **per question** — the real agent takes ~100 s |

Both: 4 questions, Polish and English (`pl-add`, `pl-mul`, `en-add`, `en-sub`).

## Run it

Dashboard: **Voice** (nav; visible because the add-on is on for this project) → press **Run** next to a spec → open the run when it
is done → play the question and the reply, read every check. Start with the stub spec.

CLI (from `packages/agent-eval`):

```bash
agent-eval voice run orchestrator-voice-stub.voice.yaml --project examples/orchestrator-project --no-judge
agent-eval voice run orchestrator-voice.voice.yaml      --project examples/orchestrator-project --case pl-add
agent-eval voice report --open --project examples/orchestrator-project
```

(`--no-judge` skips the model that grades meaning; `--case` runs one question.)

## What the checks say about the real orchestrator

* **Voice readiness, exact:** audible, no machine speech, ≤ 25 spoken words, the text marker `DONE` is **not** spoken (the wrapper
  strips it), the answer is in the language of the question, the first sound within 120 s.
* **Contract:** `meta_includes delegatedTo calc-helper` — the orchestrator must delegate the arithmetic (reported by the wrapper
  from the OpenCode trace).
* **Meaning (model judge):** the reply states the correct result (42, 84, 53); nothing invented.
* **Variability:** `en-add` is asked twice in the real spec; both answers must be right (`repeats: 2`, `passRate: 1`).

## Findings to expect from the pretest (not bugs of the add-on)

* The real orchestrator answers with a bare number (`42 DONE`): fine for a text eval, thin for a voice reply (no sentence).
* ~100 s to the first sound is far beyond what a voice conversation tolerates — the latency limit in the spec is set high only so
  the case can finish; tighten `latency_ms` to what the voice product needs and the real agent will fail it.
* Whisper writes numbers as digits ("17 plus 25"); comparisons treat words and digits as the same number.

## Switching back

The add-on is optional per project: **Add-ons** → Turn off, or `agent-eval voice disable --project …`. Stored runs are kept in
`agent-eval.voice/` beside the eval DB.
