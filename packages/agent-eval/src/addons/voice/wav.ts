// Minimal WAV (RIFF, PCM 16-bit) reader / writer, no dependencies. Anything else (mp3, opus, 24-bit, float) is rejected clearly.

export interface Wav {
  sampleRate: number;
  channels: number;
  /** mono, [-1, 1] (channels averaged) */
  samples: Float32Array;
  durationMs: number;
  /** extra chunks by id (LIST, xtxt …) */
  chunks: Record<string, Buffer>;
}

const tag = (b: Buffer, o: number): string => b.toString('ascii', o, o + 4);

export function parseWav(buf: Buffer): Wav {
  if (buf.length < 44 || tag(buf, 0) !== 'RIFF' || tag(buf, 8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let pos = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | undefined;
  let data: Buffer | undefined;
  const chunks: Record<string, Buffer> = {};
  while (pos + 8 <= buf.length) {
    const id = tag(buf, pos);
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

/** Writes mono PCM16. `extra` chunks are appended after the data (the mock provider carries its text that way). */
export function writeWav(samples: Float32Array, sampleRate: number, extra: Record<string, string | Buffer> = {}): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((samples[i] ?? 0) * 32767))), i * 2);
  const parts: Buffer[] = [];
  const chunk = (id: string, body: Buffer): void => {
    const h = Buffer.alloc(8);
    h.write(id, 0, 'ascii');
    h.writeUInt32LE(body.length, 4);
    parts.push(h, body);
    if (body.length % 2) parts.push(Buffer.alloc(1));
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
