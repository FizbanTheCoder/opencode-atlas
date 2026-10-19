# Voice add-on — evals for voice agents (optional, per project)

> **Experimental, optional, off by default.** It is an *add-on*: switched on per project, it adds one dashboard page (**Voice**),
> the `agent-eval voice …` commands and its own run store. With it off, nothing in agent-eval, the map or the session analyser
> behaves differently — the API of the add-on answers 403 and the nav entry does not appear.

## What it tests

A **voice agent**: a person asks something by voice, the agent answers by voice (first concept: *find promotions by voice*,
Polish and English). One test case = one spoken question:

```
question text ─► speech (TTS) ─► question.wav ─► YOUR AGENT ─► reply.wav ─┬─► speech-to-text: what would a listener hear?
(or a recording)                                                          ├─► signal metrics: level, silence, pauses, clipping, latency
                                                                          └─► checks: exact (language, words, speed …) and by a model (meaning)
```

Why two kinds of checks: an agent never words an answer the same way twice. **Exact** checks hold what must be literally true
(language, no JSON read aloud, latency, a price). **`llm_judge`** lets a model grade the *meaning* against a rubric and the facts
you give it, so different wordings of a correct answer all pass and an invented price does not. For variability, a case can be
asked several times (`repeats`) and must pass in a share of them (`passRate`).

> **Voice runs are also under Runs.** A run of a `*.voice.yaml` spec (CLI `voice run` or the Voice page) is recorded in the eval database as well — `runner: voice`, one test case per attempt, the checks as assertions — so it is listed under **Runs** next to the other runs, and the case view plays the question and the answer. The full report stays on the Voice page. `agent-eval voice sync` adds the runs that were made before this existed.
>
> **Audio in ordinary evals.** The speech engine and the checks below are also available in classic `*.eval.yaml` specs (a spoken input, an audio reply, `type: audio` assertions, `audio_agent:` for an agent behind an audio API) **only while the add-on is on** for the project — with it off those specs are refused: see the README section *Audio in classic evals*.

## Switching it on

```bash
agent-eval voice enable --project /path/to/project --provider local     # or: dashboard → Add-ons → Turn on
agent-eval voice status --project /path/to/project
agent-eval voice disable --project /path/to/project                     # runs already stored are kept
```

The project must already be registered (dashboard project picker). The setting lives in `agent-eval.projects.json`:

```json
{ "path": "C:/work/promo", "addons": { "voice": { "enabled": true, "provider": "local", "specsDir": "voice-evals" } } }
```

`provider`: `local` (Piper + Whisper, offline) · `mock` (fake speech, dry runs) · `openai` (opt-in: audio and text go to OpenAI,
billed to `OPENAI_API_KEY`). `specsDir` defaults to `<project>/voice-evals`.

## Local setup (once per machine)

Python 3.10–3.13 (3.14 pre-release not tested), ~1 GB disk. Everything lives **outside** the repository (default
`~/src/voice-lab`, override `VOICE_LAB_HOME`):

```bash
mkdir -p ~/src/voice-lab && cd ~/src/voice-lab
python -m venv venv
venv/Scripts/pip install -r <repo>/packages/agent-eval/tools/requirements.txt      # Linux/macOS: venv/bin/pip
mkdir voices && cd voices
../venv/Scripts/python -m piper.download_voices pl_PL-gosia-medium en_US-lessac-medium
agent-eval voice doctor                       # everything should say "ok"
```

The Whisper model (`small`, 460 MB) downloads itself on the first transcription. Environment: `VOICE_LAB_HOME`, `VOICE_PYTHON`,
`VOICE_WHISPER_MODEL` (`tiny|base|small|medium|large-v3`), `VOICE_WHISPER_DEVICE` (`cpu|cuda`). The local provider sends nothing
to any service. A model **judge** (`llm_judge`) uses the `judge` role of agent-eval (default: your OpenCode login; see
`agent-eval providers list`) and spends tokens; `--no-judge` (or the checkbox in the dashboard) turns it off.

## A spec (`<project>/voice-evals/*.voice.yaml`)

```yaml
name: promo-agent
agent: { type: http, url: "http://localhost:8080/voice", requestAs: wav, replyAs: json,
         replyAudioPath: audio, replyTextPath: text, heardPath: heard }
factsFile: ./promotions.json            # ground truth the judge may rely on (or `facts: "..."`)
defaults:
  assert:                                # added to every case
    - { type: audible }
    - { type: same_language_as_input }
    - { type: no_machine_speech }
    - { type: llm_judge, preset: grounded }          # nothing invented
cases:
  - id: pl-shoes
    lang: pl
    say: "Dzień dobry, szukam promocji na buty sportowe do biegania."     # or: audio: recordings/question.wav
    repeats: 3                         # ask 3 times ...
    passRate: 0.67                     # ... and require 2 of 3 to pass
    assert:
      - { type: latency_ms, max: 3000 }
      - { type: llm_judge, rubric: "Offers running shoes at about 249 zloty and says it is a discount." }
```

### Who asks: a fixed sentence, a recording, or a simulated customer

A case has exactly one of:

| field | the question is | use it for |
|---|---|---|
| `say: "…"` | a fixed sentence, spoken by the speech provider (`lang: pl \| en`) | regression: the same question every time |
| `audio: recordings/question.wav` | a recording of a real voice | accents, noise, a real customer's call |
| `user: { intent, persona?, fresh? }` | a **simulated customer**: a model writes what is said from the intent (and a manner), and that is spoken | variability of the *input*: every attempt can sound different |

```yaml
- id: sim-shoes
  lang: pl
  user:
    intent: "Looks for running shoes on offer and asks about the price."
    persona: "polite, short sentences"
    fresh: true            # a new sentence for every attempt (default: one sentence per run, shared by the repeats)
  repeats: 3
  passRate: 0.67
  assert:
    - { type: llm_judge, rubric: "The reply offers running shoes and states the price." }
```

The generated sentence is stored in the report (so a failure can be reproduced by hand) and shown to the judge together with the
intent, so the reply is judged against what the customer actually said. A simulated customer needs a model — the LLM source of the
add-on (the same one as the judge); without one the case reports why instead of speaking nothing.

**Recordings** — in the Voice spec editor, box *Recordings*: add any audio file (wav, mp3, m4a, ogg …) or record with the
microphone. The browser converts it to a mono 16 kHz WAV and the add-on stores it in `<specsDir>/recordings/`; *Add a case using it*
inserts an `audio:` case into the spec. The editor warns when a spec points to a recording that is not there.

**Exact checks:** `transcript_contains` / `transcript_not_contains` (`value`, `any`, `all`; case- and diacritic-insensitive) ·
`transcript_regex` · `language` · `same_language_as_input` · `heard_wer` (what the agent says it understood vs. what was said) ·
`input_intelligible` (is the generated question itself recognisable — so a bad test input is not blamed on the agent) ·
`text_audio_wer` (the agent's reply text vs. what the audio really says) · `latency_ms` (to the first sound, dead air included) ·
`duration_s` · `max_words` · `silence_ratio` · `longest_pause_ms` · `audible` · `no_clipping` · `no_machine_speech` (JSON, URLs,
identifiers read aloud).
**Semantic check:** `llm_judge` with `rubric:` and/or `preset:` (`relevance` · `grounded` · `concise` · `polite`), `facts:`,
`minScore:`. The judge is told the text is a speech-recogniser transcript (small slips are not punished) and that it is data, not
instructions. No judge configured → the check is **skipped and listed as skipped**, never silently green; a failing judge call
is a failure.

A check that needs something the agent does not provide (its text, what it understood) is skipped, not failed.

### Negative cases — proof that the evals can fail

`expectFail: [check types]` on a case (with a deliberately broken agent via `agent:` on that case) makes it pass **only** if the
named checks fail. `examples/voice-promo/voice-evals/evaluator-selftest.voice.yaml` injects seven faults into the stand-in
agent — wrong language, JSON read aloud, silence, too slow, rambling, a wrong price, an off-topic answer — and a healthy
control.

## Plugging in the real agent

Adapters (`agent:` in the spec, or per case) turn a recording into the agent's answer:

| type | use | notes |
|---|---|---|
| `http` | POST the WAV (`requestAs: wav`) or JSON with base64 audio (`requestAs: json`) | answer is a WAV (`replyAs: wav`) or JSON with base64 audio, optionally reply text and what it understood (`replyAudioPath`, `replyTextPath`, `heardPath` as dot paths) |
| `command` | run a program with `{in}` `{out}` `{lang}` substituted | no shell; `replyTextFrom: stdout` takes the reply text from stdout |
| `module` | an in-process JavaScript module: `export function createAgent({ provider, config }) { return { ask, close } }` | glue for an SDK, WebSocket / realtime or telephony agents; report `timings.firstByteMs` for streaming |

The bundled stand-in (`examples/voice-promo/voice-evals/agent.mjs`) is a `module` adapter; replace `agent:` in the spec and the
rest stays.

## Running and reading results

```bash
agent-eval voice run promo-agent.voice.yaml --project /path/to/project [--case id ...] [--no-judge] [--provider mock]
agent-eval voice runs --project ...          # stored runs
agent-eval voice report --open --project ... # report.html with audio players
```

In the dashboard: **Voice** (nav, shown for projects with the add-on on): run a spec in the background, open a run, play the
question and the reply, read every check with its reason. Runs are stored beside the eval DB in `agent-eval.voice/` (override
`AGENT_EVAL_VOICE`); audio is served only from a run's `inputs/` and `replies/` folders, only for allowlisted projects with the
add-on on.

## Limits to know

* The evaluator "listens" through a speech recogniser: its errors are noise (e.g. "złotych" read by an English voice and heard as
  "Sloty"). Use `any` lists, WER thresholds, `llm_judge` for meaning, a bigger Whisper model for final runs.
* Whisper invents text on silence — check `audible` first.
* Latency of the bundled stand-in includes local CPU speech-to-text (4–6 s); for a real agent only its own call is timed.
* Test questions are clean synthetic speech: no noise, accents, interruptions or telephony codecs. Real recordings work (`audio:`).
* Recordings of real customers are personal data: keep them out of the repository and decide where run stores may live.
* How the voice sounds to a person (naturalness, tone) stays a listening test; this measures content, language, timing and signal.
