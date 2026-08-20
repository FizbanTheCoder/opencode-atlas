import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initDatabase } from '../../src/storage/database.js';

describe('initDatabase', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-db-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates all expected tables', () => {
    const db = initDatabase(join(tmpDir, 'test.db'));
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain('runs');
    expect(names).toContain('test_cases');
    expect(names).toContain('assertions');
    db.close();
  });

  it('is idempotent — calling twice does not throw', () => {
    const dbPath = join(tmpDir, 'idem.db');
    const db1 = initDatabase(dbPath);
    db1.close();
    const db2 = initDatabase(dbPath);
    const tables = db2
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toContain('runs');
    db2.close();
  });

  it('enables WAL mode', () => {
    const db = initDatabase(join(tmpDir, 'wal.db'));
    const mode = db.pragma('journal_mode', { simple: true }) as string;
    expect(mode).toBe('wal');
    db.close();
  });

  it('enables foreign keys', () => {
    const db = initDatabase(join(tmpDir, 'fk.db'));
    const fk = db.pragma('foreign_keys', { simple: true }) as number;
    expect(fk).toBe(1);
    db.close();
  });

  it('creates expected indexes', () => {
    const db = initDatabase(join(tmpDir, 'idx.db'));
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'")
      .all() as { name: string }[];
    const names = indexes.map((i) => i.name);
    expect(names).toContain('idx_runs_agent');
    expect(names).toContain('idx_runs_timestamp');
    expect(names).toContain('idx_test_cases_run');
    expect(names).toContain('idx_assertions_tc');
    db.close();
  });
});
