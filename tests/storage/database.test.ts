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

  it('creates session_logs table on init', () => {
    const db = initDatabase(':memory:');
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name='session_logs'
    `).all();
    expect(tables).toHaveLength(1);
    db.close();
  });

  it('session_logs has correct columns', () => {
    const db = initDatabase(':memory:');
    const columns = db.prepare(`PRAGMA table_info(session_logs)`).all() as Array<{ name: string; type: string }>;
    const colNames = columns.map(c => c.name);

    expect(colNames).toContain('id');
    expect(colNames).toContain('test_case_id');
    expect(colNames).toContain('runner');
    expect(colNames).toContain('session_id');
    expect(colNames).toContain('command');
    expect(colNames).toContain('args');
    expect(colNames).toContain('cwd');
    expect(colNames).toContain('stdout');
    expect(colNames).toContain('stderr');
    expect(colNames).toContain('events');
    expect(colNames).toContain('exit_code');
    expect(colNames).toContain('started_at');
    expect(colNames).toContain('completed_at');
    expect(colNames).toContain('duration_ms');
    expect(colNames).toContain('metadata');

    db.close();
  });

  it('creates indexes on session_logs', () => {
    const db = initDatabase(':memory:');
    const indexes = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='session_logs'
    `).all() as Array<{ name: string }>;
    const indexNames = indexes.map(i => i.name);

    expect(indexNames).toContain('idx_session_logs_test_case');
    expect(indexNames).toContain('idx_session_logs_runner');

    db.close();
  });

  it('session_logs foreign key references test_cases', () => {
    const db = initDatabase(':memory:');
    const fkList = db.prepare(`PRAGMA foreign_key_list(session_logs)`).all() as Array<{ table: string; from: string; to: string }>;
    const fk = fkList.find(f => f.from === 'test_case_id');
    expect(fk).toBeDefined();
    expect(fk!.table).toBe('test_cases');
    expect(fk!.to).toBe('id');
    db.close();
  });
});
