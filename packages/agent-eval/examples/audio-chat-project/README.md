# Audio chat example — a spoken agent behind an HTTP API

A small shop assistant (`chat-service/server.mjs`) that takes a **recording** and answers with a **recording**, plus an eval
(`evals/shop-assistant.eval.yaml`) that speaks to it, sends the audio to the API, receives the audio answer and checks it.

```
test case  audio: { say: "..." }  ──TTS──►  question.wav ──POST /chat──►  [ your agent ]  ──►  answer.wav + text + meta
                                                                                                │
                      type: audio checks (transcript, language, latency, ...)  ◄── STT of the answer
```

## Run it

0. Audio in evals is part of the **Voice add-on**: register this folder as a project in the dashboard and switch the add-on on
   (`agent-eval voice enable --project examples/audio-chat-project --provider local`, or `mock` for a dry run). With the add-on off,
   `agent-eval run` refuses the spec and says so.
1. Start the service (second terminal): `node chat-service/server.mjs` — uses the local speech engine of the Voice add-on
   (see `docs/voice-addon.md`). Without it: `AGENT_EVAL_SPEECH=mock node chat-service/server.mjs` (the evals must use the same engine).
2. From `packages/agent-eval`:
   ```bash
   agent-eval run --project-dir examples/audio-chat-project --evals-dir examples/audio-chat-project/evals
   ```

## Pointing it at your own agent

Edit `audio_agent:` in the spec — where the recording goes and where the answer comes from:

| key | meaning |
|---|---|
| `type: http` | `url` (POST), `requestAs: wav` (raw `audio/wav`) or `json` (`{ [audioField]: base64, language }`), `headers`, `extra` (more JSON fields) |
| `replyAs: wav \| json` | `wav`: the response body is the audio. `json`: `replyAudioPath` (base64 wav), optional `replyTextPath`, `heardPath` (what the agent understood), `metaPath` (an object, for `meta_includes`) |
| `type: command` | `command` + `args` with `{in}` `{out}` `{lang}`; no shell |
| `type: module` | `path` to a JS module exporting `createAgent({ provider, config })` — glue for an SDK or a websocket |

Checks: any check of the Voice add-on through `type: audio` + `audio_check:` — `transcript_contains`, `language`, `same_language_as_input`,
`heard_wer`, `input_intelligible`, `text_audio_wer`, `latency_ms`, `duration_s`, `max_words`, `silence_ratio`, `audible`, `no_clipping`,
`no_machine_speech`, `meta_includes`, `llm_judge`. Ordinary assertions (`contains`, `regex`, `llm-judge`…) read the spoken words.

## Judge the result by ear

Open the run in the dashboard (**Runs** → the run → expand a case): **Audio** shows two players — the question that was sent and the
answer that came back — with the sentence that was said, what the speech engine heard in each, and what the service reported
(`reply_text`, `heard`). Play both and compare with the assertions to see whether a passing case really passed.
