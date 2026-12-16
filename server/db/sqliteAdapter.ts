import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { DbAdapter, DbPrimitive, DbRow, DbRunResult, DbStatement } from './types.ts';

const MIN_POPULATED_SQLITE_BYTES = 32 * 1024;

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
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

function getAvailableDiskBytes(dirPath: string): number {
  try {
    const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number; bsize: number } }).statfsSync;
    if (typeof statfs === 'function') {
      const info = statfs(dirPath);
      return Number(info.bavail) * Number(info.bsize);
    }
  } catch {
    // ignore statfs unavailability
  }
  return Number.POSITIVE_INFINITY;
}

function resolveFallbackRuntimeDir(sourceDataDir: string): string {
  const override = (process.env.NEPSE_SQLITE_RUNTIME_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  const hash = crypto.createHash('sha1').update(path.resolve(sourceDataDir)).digest('hex').slice(0, 12);
  const candidates = Array.from(
    new Set([os.tmpdir(), '/var/tmp'].map((d) => path.resolve(d)))
  );
  let bestBase = os.tmpdir();
  let bestAvail = -1;
  for (const base of candidates) {
    const candidate = path.join(base, 'nepse-sqlite-runtime', hash);
    if (!isDirectoryWritable(candidate)) continue;
    const avail = getAvailableDiskBytes(candidate);
    if (avail > bestAvail) {
      bestAvail = avail;
      bestBase = base;
    }
  }
  return path.join(bestBase, 'nepse-sqlite-runtime', hash);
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
  const outFd = fs.openSync(tmpPath, 'w');
  let usedStreamGzip = false;
  try {
    // Stream decompression directly to fd via system gzip (~2MB RAM instead of 280MB+ JS Buffers)
    const res = spawnSync('gzip', ['-dc', gzPath], {
      stdio: ['ignore', outFd, 'pipe'],
      maxBuffer: 1024 * 1024,
    });
    if (res.status === 0 && !res.error) {
      usedStreamGzip = true;
    }
  } catch {
    // fallback below
  } finally {
    fs.closeSync(outFd);
  }

  if (usedStreamGzip) return;

  try {
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
  } catch {
    // ignore cleanup error
  }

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

function hasPopulatedBundleSqlite(bundleDbPath: string): boolean {
  try {
    if (!fs.existsSync(bundleDbPath)) return false;
    const st = fs.statSync(bundleDbPath);
    if (!st.isFile()) return false;
    if (st.size >= MIN_POPULATED_SQLITE_BYTES) return true;
    // If there is no .gz companion, any non-empty existing sqlite file is the primary bundle DB
    return st.size > 0 && !fs.existsSync(`${bundleDbPath}.gz`);
  } catch {
    return false;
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
  private readonly readOnly: boolean;

  constructor(stmt: StatementSync, readOnly = false) {
    this.stmt = stmt;
    this.readOnly = readOnly;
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
    if (this.readOnly) {
      return { changes: 0, lastInsertRowid: 0 };
    }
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
  public readonly readOnly: boolean;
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
      this.readOnly = false;
      this.db = this.openAndConfigureDb(targetPath, bundleDbPath, false);
      this.location = targetPath;
      return;
    }

    if (isDirectoryWritable(this.dataDir)) {
      try {
        this.readOnly = false;
        this.db = this.openAndConfigureDb(bundleDbPath, bundleDbPath, true);
        this.location = bundleDbPath;
        return;
      } catch (err) {
        if (!isSqliteIoOrReadonlyError(err)) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[sqlite] Primary path ${bundleDbPath} hit storage/I/O constraint (${msg}); trying read-only direct open or writable runtime fallback.`
        );
      }
    } else {
      console.warn(
        `[sqlite] Data directory ${this.dataDir} is read-only or unavailable.`
      );
    }

    // Critical memory safety on read-only mounts (e.g., tmpfs/shmem microVMs):
    // If nepse.sqlite already exists in the read-only bundle, open it directly read-only
    // rather than copying/decompressing 200+ MB into RAM-backed /tmp.
    if (hasPopulatedBundleSqlite(bundleDbPath)) {
      try {
        this.readOnly = true;
        this.db = this.openBundleReadOnly(bundleDbPath);
        this.location = bundleDbPath;
        console.warn(
          `[sqlite] Opened bundled SQLite directly in zero-copy read-only mode: ${bundleDbPath}`
        );
        return;
      } catch (roErr) {
        const roMsg = roErr instanceof Error ? roErr.message : String(roErr);
        console.warn(
          `[sqlite] Direct read-only open of ${bundleDbPath} failed (${roMsg}); falling back to writable runtime temp directory.`
        );
      }
    }

    this.readOnly = false;
    const fallbackDir = resolveFallbackRuntimeDir(this.dataDir);
    const fallbackDbPath = path.resolve(fallbackDir, dbFileName);
    this.db = this.openAndConfigureDb(fallbackDbPath, bundleDbPath, false);
    this.location = fallbackDbPath;
  }

  private openBundleReadOnly(bundleDbPath: string): DatabaseSync {
    const candidates = [
      bundleDbPath,
      `file:${encodeURI(bundleDbPath)}?immutable=1`,
    ];
    let lastErr: unknown = null;
    for (const target of candidates) {
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(target, { readOnly: true });
        this.configureReadOnlyPragmas(db);
        db.prepare('SELECT 1 AS ok').get();
        return db;
      } catch (err) {
        lastErr = err;
        try {
          db?.close();
        } catch {
          // ignore close error
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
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

  private configureReadOnlyPragmas(db: DatabaseSync): void {
    const safePragmas = [
      'PRAGMA query_only = ON;',
      'PRAGMA busy_timeout = 5000;',
      'PRAGMA cache_size = -8000;',
      'PRAGMA temp_store = DEFAULT;',
      'PRAGMA mmap_size = 0;',
    ];
    for (const pragma of safePragmas) {
      try {
        db.exec(pragma);
      } catch {
        // ignore unsupported pragmas in immutable/read-only mode
      }
    }
  }

  private configurePragmas(db: DatabaseSync, allowWalRethrow: boolean): void {
    const isRender = process.env.RENDER === 'true';
    const isBun = typeof (process.versions as Record<string, string | undefined>)?.bun === 'string';
    const totalMemBytes = os.totalmem();
    const isLowMemory = totalMemBytes > 0 && totalMemBytes <= 1.5 * 1024 * 1024 * 1024;
    const isVeryLowMemory = totalMemBytes > 0 && totalMemBytes <= 768 * 1024 * 1024;

    const cacheSize = isVeryLowMemory ? -8000 : isRender || isLowMemory ? -16000 : -64000;
    const mmapSize = isLowMemory ? 0 : isRender ? 33554432 : 134217728;
    const tempStore = isLowMemory || isRender ? 'DEFAULT' : 'MEMORY';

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
      `PRAGMA temp_store = ${tempStore};`,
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

  public isReadOnly(): boolean {
    return this.readOnly;
  }

  public isMigrated(): boolean {
    return this.migrated;
  }

  public markMigrated(): void {
    this.migrated = true;
  }

  public exec(sql: string): void {
    if (this.readOnly) {
      return;
    }
    this.db.exec(sql);
  }

  public prepare(sql: string): DbStatement {
    let cached = this.stmtCache.get(sql);
    if (!cached) {
      cached = new SqliteStatementWrapper(this.db.prepare(sql), this.readOnly);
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
    if (this.readOnly) {
      return { changes: 0, lastInsertRowid: 0 };
    }
    return this.prepare(sql).run(...params);
  }

  public transaction<T>(fn: () => T): T {
    if (this.readOnly || this.inTransaction) {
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
    if (this.readOnly) {
      return this.getMetaVersion(scope);
    }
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
    if (this.readOnly) {
      return;
    }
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
    if (!this.closed && !this.readOnly) {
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
