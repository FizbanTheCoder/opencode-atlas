import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ensureTrainSchema } from './store.js';

/**
 * Saved results, so a run that is stopped (closed terminal, a machine short of memory) continues instead of starting over: every
 * finished execution and every optimizer reply is stored under a key that holds EVERYTHING the result depends on (the document, the
 * task, the repeat number, the model, the judge, the workspace …). A change in any of them is a miss, never a wrong hit.
 *
 * Only real outcomes are stored: a run that could not complete (connection lost, tool failed to start) is not, so a transient
 * problem is never remembered.
 */

export const hashKey = (...parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);

export interface CacheStats {
  hits: number;
  misses: number;
  writes: number;
}

export interface ResultCache {
  get<T>(kind: string, key: string): T | undefined;
  set(kind: string, key: string, value: unknown): void;
  readonly stats: CacheStats;
}

export function memoryCache(): ResultCache {
  const map = new Map<string, string>();
  const stats: CacheStats = { hits: 0, misses: 0, writes: 0 };
  return {
    stats,
    get<T>(kind: string, key: string): T | undefined {
      const v = map.get(`${kind}:${key}`);
      if (v === undefined) {
        stats.misses++;
        return undefined;
      }
      stats.hits++;
      return JSON.parse(v) as T;
    },
    set(kind, key, value) {
      map.set(`${kind}:${key}`, JSON.stringify(value));
      stats.writes++;
    },
  };
}

export interface SqliteCacheOptions {
  /** Results older than this are ignored (providers and models drift). Default 14 days. */
  ttlDays?: number;
  now?: () => number;
}

/** Cache in the agent-eval database (table `train_cache`, created by `ensureTrainSchema`). */
export function sqliteCache(db: Database.Database, o: SqliteCacheOptions = {}): ResultCache {
  ensureTrainSchema(db); // the table exists whichever command opened the database first
  const now = o.now ?? Date.now;
  const ttlMs = (o.ttlDays ?? 14) * 86_400_000;
  const stats: CacheStats = { hits: 0, misses: 0, writes: 0 };
  const select = db.prepare(`SELECT value, created_at FROM train_cache WHERE kind = ? AND key = ?`);
  const upsert = db.prepare(`INSERT OR REPLACE INTO train_cache (kind, key, value, created_at) VALUES (?, ?, ?, ?)`);
  return {
    stats,
    get<T>(kind: string, key: string): T | undefined {
      const row = select.get(kind, key) as { value: string; created_at: number } | undefined;
      if (!row || now() - row.created_at > ttlMs) {
        stats.misses++;
        return undefined;
      }
      try {
        const parsed = JSON.parse(row.value) as T;
        stats.hits++;
        return parsed;
      } catch {
        stats.misses++;
        return undefined;
      }
    },
    set(kind, key, value) {
      upsert.run(kind, key, JSON.stringify(value), now());
      stats.writes++;
    },
  };
}
