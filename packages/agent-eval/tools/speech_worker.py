#!/usr/bin/env python
"""
Local speech worker for the voice-eval experiment: offline text-to-speech (Piper) and speech-to-text (faster-whisper).

Protocol: one JSON object per line on stdin, one JSON object per line on stdout.
  {"id": 1, "op": "tts", "text": "...", "lang": "pl", "out": "C:/x/out.wav"}
      -> {"id": 1, "ok": true, "out": "...", "durationMs": 1234, "elapsedMs": 560}
  {"id": 2, "op": "stt", "audio": "C:/x/in.wav", "lang": "pl" | null}
      -> {"id": 2, "ok": true, "text": "...", "language": "pl", "languageProbability": 0.98,
          "segments": [{"start": 0.0, "end": 1.2, "text": "..."}], "durationMs": 1234, "elapsedMs": 900}
  {"id": 3, "op": "ping"} -> {"id": 3, "ok": true, "voices": [...], "whisper": "small"}
Models load on first use and stay in memory. Nothing is sent to any service: voices and the Whisper model are local files
(the Whisper model is downloaded once from Hugging Face on first use, voices with `python -m piper.download_voices`).

Environment:
  VOICE_LAB_HOME        directory with `voices/` (default: ~/src/voice-lab)
  VOICE_WHISPER_MODEL   tiny | base | small | medium | large-v3   (default: small)
  VOICE_WHISPER_DEVICE  cpu | cuda                                (default: cpu)
"""
import json
import os
import sys
import time
import wave

HOME = os.environ.get("VOICE_LAB_HOME") or os.path.join(os.path.expanduser("~"), "src", "voice-lab")
VOICES_DIR = os.path.join(HOME, "voices")
WHISPER_MODEL = os.environ.get("VOICE_WHISPER_MODEL", "small")
WHISPER_DEVICE = os.environ.get("VOICE_WHISPER_DEVICE", "cpu")

# language -> Piper voice file (stem inside VOICES_DIR)
VOICE_FOR = {"pl": "pl_PL-gosia-medium", "en": "en_US-lessac-medium"}

_voices = {}
_whisper = None


def voice(lang):
    from piper import PiperVoice

    stem = VOICE_FOR.get(lang)
    if not stem:
        raise ValueError("no voice for language %r (have: %s)" % (lang, ", ".join(sorted(VOICE_FOR))))
    if stem not in _voices:
        path = os.path.join(VOICES_DIR, stem + ".onnx")
        if not os.path.exists(path):
            raise FileNotFoundError("voice model missing: %s (python -m piper.download_voices %s)" % (path, stem))
        _voices[stem] = PiperVoice.load(path)
    return _voices[stem]


def whisper():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel

        _whisper = WhisperModel(WHISPER_MODEL, device=WHISPER_DEVICE, compute_type="int8" if WHISPER_DEVICE == "cpu" else "float16")
    return _whisper


def load_wav_16k(path):
    """16-bit PCM WAV -> float32 mono 16 kHz (what Whisper wants). No ffmpeg / PyAV needed, so any WAV this tool makes works."""
    import numpy as np

    with wave.open(path, "rb") as w:
        if w.getsampwidth() != 2:
            raise ValueError("only 16-bit PCM WAV is supported (got %d-bit)" % (8 * w.getsampwidth()))
        rate, ch, raw = w.getframerate(), w.getnchannels(), w.readframes(w.getnframes())
    x = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if rate != 16000 and len(x) > 1:
        n = int(round(len(x) * 16000.0 / rate))
        x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)
    return x


def wav_ms(path):
    with wave.open(path, "rb") as w:
        return int(round(w.getnframes() * 1000.0 / w.getframerate()))


def do_tts(req):
    t0 = time.time()
    out = req["out"]
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    v = voice(req.get("lang") or "en")
    with wave.open(out, "wb") as f:
        v.synthesize_wav(req["text"], f)
    return {"out": out, "durationMs": wav_ms(out), "elapsedMs": int((time.time() - t0) * 1000)}


def do_stt(req):
    t0 = time.time()
    lang = req.get("lang") or None
    segments, info = whisper().transcribe(load_wav_16k(req["audio"]), language=lang, vad_filter=False, beam_size=5)
    segs = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segments]
    return {
        "text": " ".join(s["text"] for s in segs).strip(),
        "language": info.language,
        "languageProbability": round(float(info.language_probability), 3),
        "segments": segs,
        "durationMs": int(round(info.duration * 1000)),
        "elapsedMs": int((time.time() - t0) * 1000),
    }


def do_ping(_req):
    return {"voices": sorted(VOICE_FOR), "whisper": WHISPER_MODEL, "device": WHISPER_DEVICE}


OPS = {"tts": do_tts, "stt": do_stt, "ping": do_ping}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            res = OPS[req["op"]](req)
            out = {"id": rid, "ok": True, **res}
        except Exception as e:  # report, never die: the caller decides
            out = {"id": rid, "ok": False, "error": "%s: %s" % (type(e).__name__, e)}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
