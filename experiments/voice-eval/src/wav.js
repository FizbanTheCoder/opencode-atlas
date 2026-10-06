// Minimal WAV (RIFF, PCM 16-bit) reader / writer. No dependencies.
// The experiment keeps everything in this one format: it is what the local TTS writes, what Whisper is fed after a trivial
// conversion, and what simple agents accept. Anything else (mp3, opus, 24-bit, float) is rejected with a clear message.

/** @typedef {{ sampleRate: number, channels: number, samples: Float32Array, durationMs: number, chunks: Record<string, Buffer> }} Wav */

const readTag = (b, o) => b.toString('ascii', o, o + 4);

/** Parses a PCM16 WAV. `samples` is mono float [-1, 1] (channels are averaged); extra chunks (LIST, xtxt ...) are kept by id. */
export function parseWav(buf) {
  if (buf.length < 44 || readTag(buf, 0) !== 'RIFF' || readTag(buf, 8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let pos = 12;
  let fmt;
  let data;
  const chunks = {};
  while (pos + 8 <= buf.length) {
    const id = readTag(buf, pos);
    let size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (start + size > buf.length) size = buf.length - start; // streamed WAVs may claim more than they carry
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(start), channels: buf.readUInt16LE(start + 2), sampleRate: buf.readUInt32LE(start + 4), bits: buf.readUInt16LE(start + 14) };
    else if (id === 'data') data = buf.subarray(start, start + size);
    else chunks[id] = buf.subarray(start, start + size);
    pos = start + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV without fmt or data chunk');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported WAV (format ${fmt.format}, ${fmt.bits}-bit): only 16-bit PCM is supported`);
  const frames = Math.floor(data.length / (2 * fmt.channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += data.readInt16LE((i * fmt.channels + c) * 2);
    samples[i] = sum / fmt.channels / 32768;
  }
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, samples, durationMs: Math.round((frames * 1000) / fmt.sampleRate), chunks };
}

/** Writes mono PCM16. `extra` = { chunkId: Buffer } appended after the data (used by the mock provider to carry text). */
export function writeWav(samples, sampleRate, extra = {}) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
  const parts = [];
  const chunk = (id, body) => {
    const h = Buffer.alloc(8);
    h.write(id, 0, 'ascii');
    h.writeUInt32LE(body.length, 4);
    parts.push(h, body, ...(body.length % 2 ? [Buffer.alloc(1)] : []));
  };
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * 2, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  chunk('fmt ', fmt);
  chunk('data', data);
  for (const [id, body] of Object.entries(extra)) chunk(id.padEnd(4, ' ').slice(0, 4), Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf-8'));
  const total = parts.reduce((n, p) => n + p.length, 0) + 4;
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(total, 4);
  head.write('WAVE', 8, 'ascii');
  return Buffer.concat([head, ...parts]);
}

/** Linear resample (good enough for measuring; not for listening). */
export function resample(samples, from, to) {
  if (from === to || samples.length < 2) return samples;
  const n = Math.round((samples.length * to) / from);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * (samples.length - 1)) / Math.max(1, n - 1);
    const i0 = Math.floor(x);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    out[i] = samples[i0] + (samples[i1] - samples[i0]) * (x - i0);
  }
  return out;
}
