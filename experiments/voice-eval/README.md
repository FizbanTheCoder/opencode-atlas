# voice-eval — EXPERIMENT: evals for voice agents (Polish + English)

> **Status: experiment.** Independent of the rest of the repository: its own folder, **not** in the pnpm workspace, zero npm
> dependencies, nothing in `agent-eval` or `atlas` was changed. Heavy and machine-specific things (Python environment, voices,
> models, generated audio, run reports) live **outside** the repo in a "lab home" (`~/src/voice-lab`, override `VOICE_LAB_HOME`).

## The question

A *voice agent* (concept: a customer asks by voice for promotions, the agent answers by voice). Can an eval:

1. take **sound as input** (a spoken question),
2. **analyse sound as output** (what the agent said, how fast, how it sounded),
3. do it in **Polish and English**,
4. without access to the real agent yet?

## Answer (measured, 2026-10-06)

**Yes — fully offline, free, on a laptop CPU, Polish and English.** What was built and run:

* a pipeline *question text → speech (TTS) → agent → reply audio → speech-to-text → assertions + signal metrics*;
* a stand-in agent for the concept (`promo-mock`: hears the question, finds promotions in a small catalogue, answers by voice);
* adapters for the real agent (`http`, `command`) — writing the adapter is the only thing that changes when the agent exists;
* 16 assertion types for spoken replies, **including self-tests that make the agent misbehave on purpose** and require the
  evaluator to catch it.

### Real run, local models (Piper TTS + Whisper `small`, CPU)

`specs/promo-agent.voice-eval.json` — 6 cases (3 Polish, 3 English): **6/6 passed**, 2 min 12 s in total.

| case | asked | the agent understood | heard back from the agent |
|---|---|---|---|
| pl-shoes | Dzień dobry, szukam promocji na buty sportowe do biegania. | …buty **z portową** do biegania | Znalazłem promocje. Buty sportowe do biegania Aero teraz 249 zł zamiast 399 taniej o 38%. |
| pl-nothing | Szukam promocji na samochód elektryczny. | (exact) | Niestety nie znalazłem promocji **dlatego** zapytania. … |
| en-shoes | Hello, I am looking for discounts on running shoes. | (exact) | I found a deal, **Arrow** Running Shoes, now 249 **Sloty** instead of 399… |

`specs/evaluator-selftest.voice-eval.json` — the agent is made to fail on purpose; **all five faults were caught by the
intended check** (and the healthy control passed):

| injected fault | caught by |
|---|---|
| answers in the other language | `same_language_as_input` ("asked in pl, answered in en") |
| reads a JSON document aloud | `no_machine_speech` ("Status, OK, Results, ID … Price colon 249") |
| returns a silent recording | `audible` |
| answers too late | `latency_ms` |
| rambles (4× the answer) | `max_words` (53 > 45) |

### What this tells us about evaluating voice (read before relying on it)

1. **The evaluator listens through a speech recogniser, so ASR errors are noise in your results.** Examples from the real
   runs: "Shoes" heard as "Choose", "złotych" read by an English voice and heard as "Sloty", "sportowe" heard as "z portową".
   Therefore: match on `any` lists, compare with a word error rate (not equality), use a bigger model for final runs
   (`VOICE_WHISPER_MODEL=medium`), and run `input_intelligible` so a badly synthesised *question* is not blamed on the agent.
2. **Whisper invents text on silence** (a silent recording came back as language "cy" with an empty text). Put `audible` first;
   do not trust a transcript of audio that is not audible.
3. **Latency of the stand-in is not the agent's latency.** For `promo-mock` it includes local CPU Whisper (≈ 4–6 s per
   utterance, 12–25 s on the first call while models load). For a real agent the clock runs only around *its* call (time to the
   first byte), plus dead air at the start of the audio; the evaluator's own STT of the reply is not counted.
4. **Test input is clean synthetic speech.** It exercises language, understanding and answers — not noise, accents, barge-in or
   telephony codecs. Real recordings are supported (`"audio": "file.wav"`); noise injection would be the next step.
5. **Polish synthetic speech is good enough to test with** (Piper `pl_PL-gosia-medium`), but it is not a measure of how
   the *agent's* voice sounds to a human — that stays a listening test; here only signal metrics and the transcript are judged.

## Run it

```bash
cd experiments/voice-eval
npm test                                  # 13 tests, no models needed (mock provider)
npm run demo:mock                         # whole pipeline with fake speech — seconds, runs anywhere
node bin/voice-eval.js doctor             # is the local stack ready?
npm run demo                              # real speech: Piper + Whisper (needs the local setup below)
node bin/voice-eval.js run specs/evaluator-selftest.voice-eval.json --provider local --keep-going
```

**In the browser:** every run also writes `report.html` (question and reply with audio players, transcripts, per-check verdicts). `node bin/voice-eval.js report --open` opens the newest run (or `report <runDir> --open`); the file is self-contained, so you can also double-click it. Other commands: `say "text" --lang pl --out q.wav`, `hear q.wav [--lang pl]`, `analyze reply.wav`. Reports land in
`<lab home>/runs/<name>-<time>/` (`report.md`, `report.json`, all `inputs/` and `replies/` audio files).

### Local setup (once)

Needs Python 3.10–3.13 (3.14 pre-release not tested), ~1 GB disk (venv 330 MB, voices 120 MB, Whisper `small` 460 MB).

```bash
mkdir -p ~/src/voice-lab && cd ~/src/voice-lab
python -m venv venv
venv/Scripts/pip install -r <repo>/experiments/voice-eval/tools/requirements.txt     # Linux/macOS: venv/bin/pip
mkdir voices && cd voices
../venv/Scripts/python -m piper.download_voices pl_PL-gosia-medium en_US-lessac-medium
# the Whisper model downloads itself on the first transcription (Hugging Face)
```

Environment: `VOICE_LAB_HOME`, `VOICE_PYTHON` (interpreter), `VOICE_WHISPER_MODEL` (`tiny|base|small|medium|large-v3`, default
`small`), `VOICE_WHISPER_DEVICE` (`cpu|cuda`). Nothing is sent to any service by the local provider.

### Providers

| provider | what | cost / privacy |
|---|---|---|
| `local` (default for real runs) | Piper + faster-whisper via `tools/speech_worker.py` | free, offline |
| `mock` | fake speech (beeps + text inside the WAV), exact and instant | free — tests and dry runs |
| `openai` | OpenAI `/audio/speech` and `/audio/transcriptions` | **opt-in**: sends questions and replies to OpenAI, billed to `OPENAI_API_KEY`. Request shapes are unit-tested with a fake `fetch`; **never run against the real API in this experiment** |

## Spec format (`*.voice-eval.json`)

```json
{ "name": "promo-agent",
  "agent": { "type": "http", "url": "http://localhost:8080/voice", "requestAs": "wav", "replyAs": "json",
             "replyAudioPath": "audio", "replyTextPath": "text", "heardPath": "heard" },
  "defaults": { "assert": [ { "type": "audible" }, { "type": "same_language_as_input" } ] },
  "cases": [ { "id": "pl-shoes", "lang": "pl", "say": "Szukam promocji na buty sportowe",
               "assert": [ { "type": "transcript_contains", "any": ["buty", "aero"] }, { "type": "latency_ms", "max": 3000 } ] },
             { "id": "recorded", "lang": "en", "audio": "recordings/question.wav", "assert": [] } ] }
```

A case may name its own `agent` (negative cases use a faulty one) and `expectFail: [types]` — it then passes only if those
checks fail.

**Assertions:** `transcript_contains` / `transcript_not_contains` (`value`, `any`, `all`; diacritic- and case-insensitive) ·
`transcript_regex` · `language` (`is`) · `same_language_as_input` · `heard_wer` (what the agent says it understood vs. what was
said) · `input_intelligible` (is the generated question itself recognisable) · `text_audio_wer` (the agent's text vs. what the
audio actually says — finds TTS garbling) · `latency_ms` · `duration_s` · `max_words` · `silence_ratio` · `longest_pause_ms` ·
`audible` · `no_clipping` · `no_machine_speech` (URLs, JSON, identifiers read aloud). A check that needs something the agent
does not provide (its text, what it heard) is reported as **skipped**, not failed.

### Plugging in the real agent

The real agent's interface is unknown, so there are three adapters; pick the nearest, or write a 30-line one in `src/agents.js`:

* `http` — POST the WAV (`audio/wav`) or JSON with base64 audio; the answer is a WAV or JSON with base64 audio, optionally the
  reply text and what it understood (dot paths);
* `command` — run a program with `{in}` `{out}` `{lang}` substituted, optionally taking the reply text from stdout;
* anything else (WebSocket / realtime / telephony): implement `ask({audio, lang, caseId, outDir}) → { replyAudio, replyText?, heard?, timings }`.
  For streaming agents record the agent's audio into a WAV and report `timings.firstByteMs` (time to the first audio chunk).

## How this could join `agent-eval` (proposal — not done)

The experiment stays separate until the real agent shows what matters. When it does, the smallest safe integration is:

1. a case input `input: { say: {text, lang} | audio: path }` and an `output: audio` expectation in the YAML spec;
2. a runner `type: voice` that calls an adapter from this folder and stores the audio files as run artifacts (the DB keeps the
   transcript and the numbers);
3. the audio assertions above as new `AssertionDef` types (all pure functions of a transcript + signal metrics, already tested);
4. voice sessions in the Sessions analyser: per-turn latency, "reply read JSON aloud", language mismatch from the transcript.

## Open questions for the real agent

* How is it called — HTTP request/response, WebSocket (realtime / streaming), telephony (SIP), a vendor SDK?
* Does it return the text it understood and the text it speaks? (Both make checks far stronger.)
* What matters most: answer correctness, language handling, latency to first sound, voice quality, barge-in (interrupting it)?
* What does the promotions backend return, and can the eval use a fixed catalogue so answers are deterministic?
