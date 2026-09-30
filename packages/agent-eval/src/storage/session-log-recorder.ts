import type Database from 'better-sqlite3';
import type { SessionLogData } from '../types.js';
import { insertSessionLog } from './session-logs.js';

/**
 * Records session logs with graceful error handling.
 * Recording failures do not throw - they log warnings and continue.
 */
export class SessionLogRecorder {
  constructor(private db: Database.Database | null) {}

  /**
   * Record a session log. Failures are logged but do not throw.
   */
  record(data: SessionLogData): void {
    if (!this.db) return;

    try {
      insertSessionLog(this.db, data);
    } catch (error) {
      console.warn(
        `Failed to record session log for test case ${data.testCaseId}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
