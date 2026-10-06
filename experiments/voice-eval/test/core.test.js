import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeAudio } from '../src/audio-metrics.js';
import { detectLanguage, machineSpeech, normalize, wer } from '../src/text.js';
import { parseWav, resample, writeWav } from '../src/wav.js';

const tone = (ms, rate = 16000, amp = 0.3, f = 220) => Float32Array.from({ length: Math.round((ms * rate) / 1000) }, (_, n) => amp * Math.sin((2 * Math.PI * f * n) / rate));
const silence = (ms, rate = 16000) => new Float32Array(Math.round((ms * rate) / 1000));
const concat = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

test('wav: write then parse gives the same audio, keeps extra chunks, rejects what it cannot read', () => {
  const s = tone(100);
  const w = parseWav(writeWav(s, 16000, { xtxt: 'pl\nwitaj' }));
  assert.equal(w.sampleRate, 16000);
  assert.equal(w.durationMs, 100);
  assert.equal(w.samples.length, s.length);
  assert.ok(Math.abs(w.samples[40] - s[40]) < 1e-3);
  assert.equal(w.chunks.xtxt.toString('utf-8'), 'pl\nwitaj');
  assert.throws(() => parseWav(Buffer.from('not a wav file at all, definitely not riff data......')), /RIFF/);
  const bad = Buffer.from(writeWav(s, 16000));
  bad.writeUInt16LE(3, 20); // float format
  assert.throws(() => parseWav(bad), /only 16-bit PCM/);
});

test('wav: resample keeps the duration', () => {
  assert.equal(resample(tone(1000, 8000), 8000, 16000).length, 16000);
});

test('audio metrics: leading / trailing silence, pauses, level, clipping, and a silent file', () => {
  const m = analyzeAudio(concat(silence(300), tone(400), silence(500), tone(400), silence(200)), 16000);
  assert.equal(m.audible, true);
  assert.ok(Math.abs(m.leadingSilenceMs - 300) <= 40);
  assert.ok(Math.abs(m.trailingSilenceMs - 200) <= 40);
  assert.ok(Math.abs(m.longestPauseMs - 500) <= 40);
  assert.ok(m.silenceRatio > 0.4 && m.silenceRatio < 0.6);
  assert.ok(m.rmsDb < -10 && m.rmsDb > -25);
  assert.equal(m.clippedRatio, 0);
  const s = analyzeAudio(silence(1000), 16000);
  assert.equal(s.audible, false);
  assert.equal(s.silenceRatio, 1);
  assert.ok(analyzeAudio(tone(200, 16000, 1.0), 16000).clippedRatio > 0);
});

test('text: Polish-aware normalisation and word error rate', () => {
  assert.equal(normalize('Słuchawki, BEZPRZEWODOWE!'), 'sluchawki bezprzewodowe');
  assert.equal(normalize('Żółć'), 'zolc');
  assert.equal(normalize('Żółć', { fold: false }), 'żólć');
  assert.equal(wer('szukam promocji na buty', 'szukam promocji na buty'), 0);
  assert.equal(wer('szukam promocji na buty', 'szukam promocji na buty z portową'), 0.5);
  assert.equal(wer('', ''), 0);
  assert.equal(wer('', 'cokolwiek'), 1);
});

test('text: language guess and machine-speech detector', () => {
  assert.equal(detectLanguage('Znalazłem promocję, teraz 249 złotych zamiast 399.'), 'pl');
  assert.equal(detectLanguage('I found a deal, now 249 zloty instead of 399, that is 38 percent off.'), 'en');
  assert.equal(detectLanguage('ok'), undefined);
  assert.deepEqual(machineSpeech('Sure, the price is 249'), []);
  assert.ok(machineSpeech('Status colon OK, results curly brace').length >= 2);
  assert.ok(machineSpeech('wejdź na h t t p s www kropka pl').length >= 1);
});
