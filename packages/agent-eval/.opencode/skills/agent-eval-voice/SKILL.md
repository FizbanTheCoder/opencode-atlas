---
name: agent-eval-voice
description: >-
  Write and run evals for an agent that is spoken to, with agent-eval's optional Voice add-on: a question as audio goes
  in, a spoken answer comes out, and the checks run on the sound and on what was heard. Use when someone wants to test a
  voice or chat agent behind an audio API, record their own voice as a test, or check language, latency, silence,
  clipping or the words in a spoken answer.
---
<!-- agent-eval-pack 0.1.0 6e3ae8d53140 d7e95f7b -->

# Spoken evals (Voice add-on)

Two kinds of spec, both need the **Voice add-on switched on for the project**; with it off `run` refuses the spec and names it:

| | classic eval with audio | voice spec |
|---|---|---|
| file | `<evals>/<name>.eval.yaml` | `<voice specs dir>/<name>.voice.yaml` (default `<project>/voice-evals`) |
| for | the agent under test from the evals (an OpenCode agent, or a service via `audio_agent`) | a voice agent behind an HTTP / command / module adapter |
| appears in | **Runs** | the Voice page **and** Runs (runner `voice`) |
| run with | `agent-eval run …` / `verify` | `agent-eval voice run <spec> --project .` or the Run page |

Setup: CLI `agent-eval`, project `the current directory`, evals `./evals`, database `./agent-eval.db` (set `AGENT_EVAL_DB` to one absolute path (bash: `export AGENT_EVAL_DB=/abs/agent-eval.db`, PowerShell: `$env:AGENT_EVAL_DB = "C:/abs/agent-eval.db"`)).

## 1. Switch it on and check the speech engine

```bash
agent-eval voice enable --project . --provider local     # local: Piper + Whisper, offline, Polish and English (one-time setup: docs/voice-addon.md)
agent-eval voice doctor                                            # is the local speech stack ready
agent-eval voice say "Dzień dobry" --lang pl --out q.wav           # make a sample;  voice hear q.wav  recognises one
```

`--provider mock` is a dry run with fake speech (everything passes by construction: use it only to test the plumbing); `openai` sends audio and
text to a third party and costs money — never without the user's explicit agreement.

## 2. A classic eval that speaks to an API

```yaml
agent: shop-assistant            # only a label
audio_agent:
  type: http
  url: http://127.0.0.1:8787/chat
  requestAs: json                # { "audio": "<base64 wav>", "language": "pl" }   or: wav (raw audio/wav)
  replyAs: json                  # { "audio": "<base64 wav>", "reply_text": "...", "heard": "...", "meta": { ... } }
  replyAudioPath: audio
  replyTextPath: reply_text      # optional
  heardPath: heard               # optional: what the agent understood (enables heard_wer)
  metaPath: meta                 # optional (enables meta_includes)
test_cases:
  - id: pl-hours
    audio: { say: "O której godzinie jesteście otwarci?", lang: pl }     # or: file: recordings/question.wav
    assert:
      - { type: audio, audio_check: heard_wer, max: 0.4 }
      - { type: audio, audio_check: transcript_contains, any: ["ósmej", "8"] }
      - { type: audio, audio_check: latency_ms, max: 20000 }
      - { type: contains, value: "poniedziałku" }        # ordinary assertions read the spoken words too
```

Every case needs `audio:`; the recording itself is sent (never only its transcript). The agent types are `http`, `command` (`{in}` `{out}` `{lang}`)
and `module` (a JS file exporting `createAgent`). Full field list: `agent-eval-spec` → `references/cookbook.md` §2 and §5 (`audio`). A working service to
copy: `examples/audio-chat-project`.

## 3. Checks that hear the sound

`audible`, `no_clipping`, `silence_ratio`, `longest_pause_ms`, `duration_s` (measured on the waveform, no recogniser involved), `language`,
`same_language_as_input`, `no_machine_speech` (JSON or code read aloud), `latency_ms`, `max_words`, `transcript_contains` / `transcript_regex`,
`heard_wer`, `input_intelligible`, `text_audio_wer`, `meta_includes`, `llm_judge`.

## 4. Your own voice as a test

On the dashboard's **Voice** page: *Recordings → Record*, then add a case that uses the recording (`audio: recordings/mic-….wav`) to a voice spec and
**Run**. The run keeps a copy of your question and the answer; the case view plays both so a person can confirm a passing case really passed.
Recordings are personal data: they stay on this machine and are ignored by git.

## Rules

- **A test that cannot fail proves nothing.** Prove the checks fail on a broken agent: `examples/audio-chat-project/voice-evals/demo-uszkodzony-agent.voice.yaml`
  has a healthy agent and four broken ones (silent, reads JSON aloud, wrong language, rambling).
- Transcripts come from a recogniser and can mishear or **drop repeated phrases** (`max_words` then undercounts: prefer `duration_s` for "too long").
  Listen to the audio before trusting a verdict.
- A check that cannot apply (for example `heard_wer` when the agent reports nothing it heard) is shown as `skipped` and **passes**: make sure the
  field it needs (`heardPath`, `metaPath`) is really mapped.
- The latency of a stand-in agent is simulated; only a real agent over HTTP gives a measured time.
- Do not commit recordings or put personal data in `say:` text.
