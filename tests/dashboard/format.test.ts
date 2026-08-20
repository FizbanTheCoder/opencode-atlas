import { describe, it, expect } from 'vitest';
import { formatDurationMs, msToSeconds } from '../../src/dashboard/lib/format.js';

describe('formatDurationMs', () => {
  it('formats sub-minute millisecond durations as seconds', () => {
    expect(formatDurationMs(1558.3)).toBe('1.6s');
    expect(formatDurationMs(3382.8)).toBe('3.4s');
    expect(formatDurationMs(0)).toBe('0.0s');
  });

  it('formats durations over a minute as minutes + seconds', () => {
    expect(formatDurationMs(60000)).toBe('1m 0s');
    expect(formatDurationMs(90000)).toBe('1m 30s');
    expect(formatDurationMs(125000)).toBe('2m 5s');
  });

  it('handles missing / invalid values gracefully', () => {
    expect(formatDurationMs(null)).toBe('—');
    expect(formatDurationMs(undefined)).toBe('—');
    expect(formatDurationMs(-5)).toBe('—');
    expect(formatDurationMs(Number.NaN)).toBe('—');
  });
});

describe('msToSeconds', () => {
  it('converts milliseconds to seconds', () => {
    expect(msToSeconds(1500)).toBe(1.5);
    expect(msToSeconds(0)).toBe(0);
  });

  it('coerces invalid values to 0', () => {
    expect(msToSeconds(null)).toBe(0);
    expect(msToSeconds(undefined)).toBe(0);
    expect(msToSeconds(-1)).toBe(0);
  });
});
