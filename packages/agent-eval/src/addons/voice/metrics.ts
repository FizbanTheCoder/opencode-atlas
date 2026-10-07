// Signal-level measurements of an audio reply — no model involved, so they are exact and cheap. They answer what a transcript
// cannot: was there sound at all, how long until it started, was it clipped, how much dead air, how long was the longest pause.

const FRAME_MS = 20;
const db = (x: number): number => (x <= 1e-9 ? -120 : 20 * Math.log10(x));

export interface AudioMetrics {
  durationMs: number;
  peakDb: number;
  rmsDb: number;
  clippedRatio: number;
  audible: boolean;
  leadingSilenceMs: number;
  trailingSilenceMs: number;
  silenceRatio: number;
  longestPauseMs: number;
}

/** `silenceDb`: frames below this RMS level count as silence (default -45 dBFS). */
export function analyzeAudio(samples: Float32Array, sampleRate: number, opts: { silenceDb?: number } = {}): AudioMetrics {
  const silenceDb = opts.silenceDb ?? -45;
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const frames = Math.floor(samples.length / frame);
  let peak = 0;
  let sumSq = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (a >= 0.999) clipped++;
    sumSq += v * v;
  }
  const silent: boolean[] = [];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) s += (samples[i] ?? 0) ** 2;
    silent.push(db(Math.sqrt(s / frame)) < silenceDb);
  }
  const first = silent.findIndex((x) => !x);
  const last = silent.length - 1 - [...silent].reverse().findIndex((x) => !x);
  const audible = first >= 0;
  let longest = 0;
  let run = 0;
  // a pause counts only between speech: leading and trailing silence are reported separately
  if (audible) {
    for (let f = first; f <= last; f++) {
      run = silent[f] ? run + 1 : 0;
      if (run > longest) longest = run;
    }
  }
  const total = Math.round((samples.length * 1000) / sampleRate);
  return {
    durationMs: total,
    peakDb: Math.round(db(peak) * 10) / 10,
    rmsDb: Math.round(db(Math.sqrt(sumSq / Math.max(1, samples.length))) * 10) / 10,
    clippedRatio: samples.length ? Math.round((clipped / samples.length) * 1e5) / 1e5 : 0,
    audible,
    leadingSilenceMs: audible ? first * FRAME_MS : total,
    trailingSilenceMs: audible ? (frames - 1 - last) * FRAME_MS : 0,
    silenceRatio: frames ? Math.round((silent.filter(Boolean).length / frames) * 1000) / 1000 : 1,
    longestPauseMs: longest * FRAME_MS,
  };
}
