import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { DbAdapter, DbPrimitive, DbRow, DbRunResult, DbStatement } from './types.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probe = path.join(dirPath, `.sqlite-probe.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveFallbackRuntimeDir(sourceDataDir: string): string {
  const override = (process.env.NEPSE_SQLITE_RUNTIME_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  const hash = crypto.createHash('sha1').update(path.resolve(sourceDataDir)).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), 'nepse-sqlite-runtime', hash);
}

function isSqliteIoOrReadonlyError(err: unknown): boolean {
  const e = err as { errcode?: number; code?: string; message?: string } | null;
  const errcode = typeof e?.errcode === 'number' ? e.errcode : null;
  if (errcode !== null) {
    const baseCode = errcode & 0xff;
    // SQLITE_READONLY (8), SQLITE_IOERR (10), SQLITE_CANTOPEN (14), extended 2570/776/etc.
    if (baseCode === 8 || baseCode === 10 || baseCode === 14) {
      return true;
    }
  }
  const code = String(e?.code || '');
  const msg = String(e?.message || err || '').toLowerCase();
  if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM' || code === 'EIO') {
    return true;
  }
  return (
    code === 'ERR_SQLITE_ERROR' ||
    msg.includes('disk i/o error') ||
    msg.includes('readonly database') ||
    msg.includes('read-only file system') ||
    msg.includes('unable to open database file')
  );
}

function gunzipFileToTemp(gzPath: string, tmpPath: string): void {
  const decompressed = zlib.gunzipSync(fs.readFileSync(gzPath));
  fs.writeFileSync(tmpPath, decompressed);
}

function removeWalSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(sidecar)) {
        fs.rmSync(sidecar, { force: true });
      }
    } catch {
      // ignore cleanup failures
    }
  }
}

function ensureSqliteBootstrapped(sourceDbPath: string, targetDbPath: string): void {
  const gzPath = `${sourceDbPath}.gz`;
  const extractedMarkerPath = `${targetDbPath}.extracted.sha256`;
  const targetExists = fs.existsSync(targetDbPath);

  if (fs.existsSync(gzPath)) {
    let shouldExtract = !targetExists;
    let currentSha: string | null = null;

    if (targetExists) {
      currentSha = sha256File(gzPath);
      const savedSha = fs.existsSync(extractedMarkerPath)
        ? fs.readFileSync(extractedMarkerPath, 'utf8').trim()
        : null;
      if (savedSha !== currentSha) {
        const gzMtime = fs.statSync(gzPath).mtimeMs;
        const dbMtime = fs.statSync(targetDbPath).mtimeMs;
        if (targetDbPath !== sourceDbPath || gzMtime > dbMtime) {
          shouldExtract = true;
        }
      }
    }

    if (!shouldExtract) return;

    const sha = currentSha ?? sha256File(gzPath);
    const tmpPath = `${targetDbPath}.extract.${process.pid}.${Date.now()}.tmp`;
    gunzipFileToTemp(gzPath, tmpPath);
    removeWalSidecars(targetDbPath);
    fs.renameSync(tmpPath, targetDbPath);
    fs.writeFileSync(extractedMarkerPath, `${sha}\n`, 'utf8');
    return;
  }

  // Fallback copy if bundle only contains uncompressed .sqlite on a non-WAL/read-only mount
  if (targetDbPath !== sourceDbPath && fs.existsSync(sourceDbPath)) {
    let shouldCopy = !targetExists;
    if (targetExists) {
      const srcMtime = fs.statSync(sourceDbPath).mtimeMs;
      const dstMtime = fs.statSync(targetDbPath).mtimeMs;
      if (srcMtime > dstMtime) {
        shouldCopy = true;
      }
    }
    if (!shouldCopy) return;
    const tmpPath = `${targetDbPath}.copy.${process.pid}.${Date.now()}.tmp`;
    fs.copyFileSync(sourceDbPath, tmpPath);
    removeWalSidecars(targetDbPath);
    fs.renameSync(tmpPath, targetDbPath);
  }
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
    const bundleDbPath = path.resolve(this.dataDir, dbFileName);
    if (!bundleDbPath.startsWith(this.dataDir + path.sep)) {
      throw new Error(`Unsafe SQLite path rejected: ${bundleDbPath}`);
    }

    const runtimeOverride = (process.env.NEPSE_SQLITE_RUNTIME_DIR || '').trim();
    if (runtimeOverride) {
      const targetPath = path.resolve(runtimeOverride, dbFileName);
      this.db = this.openAndConfigureDb(targetPath, bundleDbPath, false);
      this.location = targetPath;
      return;
    }

    if (isDirectoryWritable(this.dataDir)) {
      try {
        this.db = this.openAndConfigureDb(bundleDbPath, bundleDbPath, true);
        this.location = bundleDbPath;
        return;
      } catch (err) {
        if (!isSqliteIoOrReadonlyError(err)) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[sqlite] Primary path ${bundleDbPath} hit storage/I/O constraint (${msg}); falling back to writable runtime temp directory.`
        );
      }
    } else {
      console.warn(
        `[sqlite] Data directory ${this.dataDir} is read-only or unavailable; falling back to writable runtime temp directory.`
      );
    }

    const fallbackDir = resolveFallbackRuntimeDir(this.dataDir);
    const fallbackDbPath = path.resolve(fallbackDir, dbFileName);
    this.db = this.openAndConfigureDb(fallbackDbPath, bundleDbPath, false);
    this.location = fallbackDbPath;
  }

  private openAndConfigureDb(
    targetDbPath: string,
    bundleDbPath: string,
    allowWalRethrow: boolean
  ): DatabaseSync {
    fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
    ensureSqliteBootstrapped(bundleDbPath, targetDbPath);
    const db = new DatabaseSync(targetDbPath);
    try {
      this.configurePragmas(db, allowWalRethrow);
      db.prepare('SELECT 1 AS ok').get();
      return db;
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore close error during fallback
      }
      throw err;
    }
  }

  private configurePragmas(db: DatabaseSync, allowWalRethrow: boolean): void {
    const isRender = process.env.RENDER === 'true';
    const isBun = typeof (process.versions as Record<string, string | undefined>)?.bun === 'string';
    const cacheSize = isRender ? -16000 : -64000;
    const mmapSize = isRender ? 33554432 : 268435456;

    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch (err) {
      if (allowWalRethrow && isSqliteIoOrReadonlyError(err)) {
        throw err;
      }
      try {
        db.exec('PRAGMA journal_mode = DELETE;');
      } catch {
        // continue with default journal mode if directory/filesystem restricts changes
      }
    }

    const safePragmas = [
      'PRAGMA busy_timeout = 10000;',
      'PRAGMA synchronous = NORMAL;',
      'PRAGMA foreign_keys = ON;',
      `PRAGMA cache_size = ${cacheSize};`,
      'PRAGMA temp_store = MEMORY;',
    ];
    for (const pragma of safePragmas) {
      try {
        db.exec(pragma);
      } catch {
        // ignore unsupported pragmas on constrained filesystems
      }
    }

    if (!isBun) {
      try {
        db.exec(`PRAGMA mmap_size = ${mmapSize};`);
      } catch {
        // ignore unsupported mmap on constrained container mounts
      }
    }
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
