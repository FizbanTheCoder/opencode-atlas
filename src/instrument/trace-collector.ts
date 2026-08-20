import type { TraceEntry } from '../types.js';

/**
 * Collects trace entries and auto-stamps each with a relative timestamp
 * (milliseconds since the collector was created or last reset).
 */
export class TraceCollector {
  private entries: TraceEntry[] = [];
  private origin: number;

  constructor() {
    this.origin = Date.now();
  }

  /**
   * Record a trace entry.
   *
   * The entry's `timestamp` is overwritten with the elapsed time (ms) since
   * this collector was created (or last reset).
   */
  push(entry: TraceEntry): void {
    this.entries.push({
      ...entry,
      timestamp: Date.now() - this.origin,
    });
  }

  /**
   * Return all collected entries sorted by timestamp (ascending).
   */
  getEntries(): TraceEntry[] {
    return [...this.entries].sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Discard all entries and reset the origin clock.
   */
  reset(): void {
    this.entries = [];
    this.origin = Date.now();
  }
}
