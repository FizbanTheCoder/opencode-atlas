/**
 * Duration values are stored in milliseconds (see the runner and
 * src/reporter/terminal.ts, which divides by 1000 for display). These helpers
 * present them as human-readable seconds/minutes in the dashboard.
 */

/** Format a millisecond duration as a human-readable string (e.g. "1.6s", "2m 3s"). */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !isFinite(ms) || ms < 0) return '—';
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${m}m ${rem}s`;
}

/** Convert a millisecond duration to seconds (for chart datasets/axes labeled in seconds). */
export function msToSeconds(ms: number | null | undefined): number {
  if (ms == null || !isFinite(ms) || ms < 0) return 0;
  return ms / 1000;
}
