import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { DbAdapter, DbPrimitive, DbRow, DbRunResult, DbStatement } from './types.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function ensureSqliteBootstrappedFromGz(resolvedDb: string): void {
  const gzPath = `${resolvedDb}.gz`;
  if (!fs.existsSync(gzPath)) return;
  const markerPath = `${resolvedDb}.gz.sha256`;
  const dbExists = fs.existsSync(resolvedDb);

  let shouldExtract = !dbExists;
  let currentSha: string | null = null;
  if (dbExists && fs.existsSync(markerPath)) {
    const savedSha = fs.readFileSync(markerPath, 'utf8').trim();
    currentSha = sha256File(gzPath);
    if (savedSha !== currentSha) {
      const gzMtime = fs.statSync(gzPath).mtimeMs;
      const dbMtime = fs.statSync(resolvedDb).mtimeMs;
      if (gzMtime > dbMtime) {
        shouldExtract = true;
      }
    }
  }

  if (!shouldExtract) return;

  const sha = currentSha ?? sha256File(gzPath);
  const decompressed = zlib.gunzipSync(fs.readFileSync(gzPath));
  const tmpPath = `${resolvedDb}.extract.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, decompressed);
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${resolvedDb}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.rmSync(sidecar, { force: true });
    }
  }
  fs.renameSync(tmpPath, resolvedDb);
  fs.writeFileSync(markerPath, `${sha}\n`, 'utf8');
}

class SqliteStatementWrapper implements DbStatement {
  private readonly stmt: StatementSync;

  constructor(stmt: StatementSync) {
    this.stmt = stmt;
  }

  private normalizeParams(params: DbPrimitive[]): DbPrimitive[] {
    return params.map((p) => (p === undefined ? null : p));
  }

  public get<T = DbRow>(...params: DbPrimitive[]): T | undefined {
    return this.stmt.get(...this.normalizeParams(params)) as T | undefined;
  }

  public all<T = DbRow>(...params: DbPrimitive[]): T[] {
    return this.stmt.all(...this.normalizeParams(params)) as T[];
  }

  public run(...params: DbPrimitive[]): DbRunResult {
    const res = this.stmt.run(...this.normalizeParams(params));
    return {
      changes: Number(res.changes ?? 0),
      lastInsertRowid: res.lastInsertRowid,
    };
  }
}

export class SqliteDatabase implements DbAdapter {
  public readonly engine = 'sqlite' as const;
  public readonly location: string;
  public readonly dataDir: string;
  private readonly db: DatabaseSync;
  private readonly stmtCache = new Map<string, SqliteStatementWrapper>();
  private inTransaction = false;
  private closed = false;
  private migrated = false;

  constructor(dataDir: string, dbFileName = 'nepse.sqlite') {
    this.dataDir = path.resolve(dataDir);
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    const resolvedDb = path.resolve(this.dataDir, dbFileName);
    if (!resolvedDb.startsWith(this.dataDir + path.sep)) {
      throw new Error(`Unsafe SQLite path rejected: ${resolvedDb}`);
    }
    ensureSqliteBootstrappedFromGz(resolvedDb);
    this.location = resolvedDb;
    this.db = new DatabaseSync(resolvedDb);
    this.configurePragmas();
  }

  private configurePragmas(): void {
    const isRender = process.env.RENDER === 'true';
    const cacheSize = isRender ? -16000 : -64000;
    const mmapSize = isRender ? 33554432 : 268435456;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA cache_size = ${cacheSize};
      PRAGMA temp_store = MEMORY;
      PRAGMA mmap_size = ${mmapSize};
      PRAGMA busy_timeout = 10000;
    `);
  }

  public isMigrated(): boolean {
    return this.migrated;
  }

  public markMigrated(): void {
    this.migrated = true;
  }

  public exec(sql: string): void {
    this.db.exec(sql);
  }

  public prepare(sql: string): DbStatement {
    let cached = this.stmtCache.get(sql);
    if (!cached) {
      cached = new SqliteStatementWrapper(this.db.prepare(sql));
      if (this.stmtCache.size >= 400) {
        this.stmtCache.clear();
      }
      this.stmtCache.set(sql, cached);
    }
    return cached;
  }

  public query<T = DbRow>(sql: string, params: DbPrimitive[] = []): T[] {
    return this.prepare(sql).all<T>(...params);
  }

  public get<T = DbRow>(sql: string, params: DbPrimitive[] = []): T | undefined {
    return this.prepare(sql).get<T>(...params);
  }

  public run(sql: string, params: DbPrimitive[] = []): DbRunResult {
    return this.prepare(sql).run(...params);
  }

  public transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failures after connection error
      }
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  public getMetaVersion(scope: string): number {
    try {
      const row = this.get<{ version: number }>(
        'SELECT version FROM app_kv_meta WHERE key = ?',
        [`ver:${scope}`]
      );
      return Number(row?.version ?? 0);
    } catch {
      return 0;
    }
  }

  public bumpMetaVersion(scope: string): number {
    const key = `ver:${scope}`;
    const now = new Date().toISOString();
    this.run(
      `INSERT INTO app_kv_meta (key, value_json, version, updated_at)
       VALUES (?, NULL, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         version = app_kv_meta.version + 1,
         updated_at = excluded.updated_at`,
      [key, now]
    );
    return this.getMetaVersion(scope);
  }

  public getMetaValue<T>(key: string): T | null {
    try {
      const row = this.get<{ value_json: string | null }>(
        'SELECT value_json FROM app_kv_meta WHERE key = ?',
        [key]
      );
      if (!row?.value_json) return null;
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setMetaValue(key: string, value: unknown): void {
    const now = new Date().toISOString();
    const json = value === null || value === undefined ? null : JSON.stringify(value);
    this.run(
      `INSERT INTO app_kv_meta (key, value_json, version, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         version = app_kv_meta.version + 1,
         updated_at = excluded.updated_at`,
      [key, json, now]
    );
  }

  public checkpointWal(): void {
    if (!this.closed) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // ignore checkpoint error on read-only handles
      }
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stmtCache.clear();
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}

const pool = new Map<string, SqliteDatabase>();

export function resolveDbPathForDataDir(dataDir: string, dbFileName = 'nepse.sqlite'): string {
  const resolvedDir = path.resolve(dataDir);
  return path.resolve(resolvedDir, dbFileName);
}

export function resolveDataDirForProjectRoot(projectRoot: string): string {
  const resolvedRoot = path.resolve(projectRoot);
  const envData = (process.env.NEPSE_DATA || '').trim();
  if (envData && resolvedRoot === path.resolve(process.cwd())) {
    return path.resolve(envData);
  }
  if (
    fs.existsSync(path.join(resolvedRoot, 'nepse.sqlite')) ||
    path.basename(resolvedRoot) === 'data'
  ) {
    return resolvedRoot;
  }
  return path.resolve(resolvedRoot, 'data');
}

export function getRawSqliteHandle(dataDir: string, dbFileName = 'nepse.sqlite'): SqliteDatabase {
  const resolvedPath = resolveDbPathForDataDir(dataDir, dbFileName);
  let inst = pool.get(resolvedPath);
  if (!inst) {
    inst = new SqliteDatabase(dataDir, dbFileName);
    pool.set(resolvedPath, inst);
  }
  return inst;
}

export function closeSqliteDb(dataDir: string, dbFileName = 'nepse.sqlite'): void {
  const resolvedPath = resolveDbPathForDataDir(dataDir, dbFileName);
  const inst = pool.get(resolvedPath);
  if (inst) {
    inst.close();
    pool.delete(resolvedPath);
  }
}

export function closeAllSqliteDbs(): void {
  for (const inst of pool.values()) {
    inst.close();
  }
  pool.clear();
}
