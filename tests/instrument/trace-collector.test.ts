import { describe, it, expect } from 'vitest';
import { TraceCollector } from '../../src/instrument/trace-collector.js';
import type { TraceEntry } from '../../src/types.js';

function makeEntry(overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    timestamp: 0,
    type: 'tool_call',
    name: 'test-tool',
    duration: 10,
    ...overrides,
  };
}

describe('TraceCollector', () => {
  it('starts empty', () => {
    const tc = new TraceCollector();
    expect(tc.getEntries()).toEqual([]);
  });

  it('records entries with auto-timestamps', () => {
    const tc = new TraceCollector();
    tc.push(makeEntry({ name: 'a' }));
    tc.push(makeEntry({ name: 'b' }));

    const entries = tc.getEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.name).toBe('a');
    expect(entries[1]!.name).toBe('b');
    // Timestamps should be non-negative relative values
    expect(entries[0]!.timestamp).toBeGreaterThanOrEqual(0);
    expect(entries[1]!.timestamp).toBeGreaterThanOrEqual(entries[0]!.timestamp);
  });

  it('returns entries sorted by timestamp', () => {
    const tc = new TraceCollector();
    tc.push(makeEntry({ name: 'first' }));
    tc.push(makeEntry({ name: 'second' }));

    const entries = tc.getEntries();
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i]!.timestamp).toBeGreaterThanOrEqual(entries[i - 1]!.timestamp);
    }
  });

  it('returns a copy — mutations do not affect internal state', () => {
    const tc = new TraceCollector();
    tc.push(makeEntry({ name: 'x' }));

    const copy = tc.getEntries();
    copy.pop();

    expect(tc.getEntries()).toHaveLength(1);
  });

  it('reset clears entries and restarts the clock', async () => {
    const tc = new TraceCollector();
    tc.push(makeEntry({ name: 'old' }));
    expect(tc.getEntries()).toHaveLength(1);

    tc.reset();
    expect(tc.getEntries()).toEqual([]);

    tc.push(makeEntry({ name: 'new' }));
    const entries = tc.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.name).toBe('new');
    // After reset the timestamp restarts near zero
    expect(entries[0]!.timestamp).toBeLessThan(100);
  });
});
