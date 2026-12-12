import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { closeAllAppDbs, getAppDb } from '../server/db/bootstrap.ts';
import { resolveDbPathForDataDir } from '../server/db/sqliteAdapter.ts';
import { Phase5ArchiveStore } from '../server/phase5/archiveStore.ts';
import { migrateAllToSqlite } from './migrateToSqlite.ts';

const MAX_GITHUB_BLOB_BYTES = 95 * 1024 * 1024;

function parseArg(prefix: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`${prefix}=`));
  return hit ? hit.slice(prefix.length + 1).trim() : null;
}

export interface SqliteBundleSyncResult {
  dbPath: string;
  gzPath: string;
  sha256Path: string;
  rawBytes: number;
  gzBytes: number;
  sha256: string;
  skippedMigrate: boolean;
  durationMs: number;
}

export function syncUnifiedSqliteBundle(options?: {
  projectRoot?: string;
  dataDir?: string;
  skipMigrate?: boolean;
  verify?: boolean;
}): SqliteBundleSyncResult {
  const started = Date.now();
  const projectRoot = path.resolve(options?.projectRoot || process.cwd());
  const dataDir = path.resolve(
    options?.dataDir || process.env.NEPSE_DATA || path.join(projectRoot, 'data')
  );
  const skipMigrate = Boolean(options?.skipMigrate);
  const verify = options?.verify !== false;

  if (!skipMigrate) {
    migrateAllToSqlite({ projectRoot, dataDir, verify });
  }

  // Ensure Phase 5 schema & legacy migration are applied and WAL is cleanly checkpointed
  const db = getAppDb(dataDir);
  const phase5 = new Phase5ArchiveStore(dataDir);
  phase5.init();
  db.checkpointWal();
  closeAllAppDbs();

  const dbPath = resolveDbPathForDataDir(dataDir);
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Unified SQLite database not found at ${dbPath}`);
  }

  const rawBuf = fs.readFileSync(dbPath);
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  if (gzBuf.length > MAX_GITHUB_BLOB_BYTES) {
    throw new Error(
      `Compressed SQLite bundle (${(gzBuf.length / (1024 * 1024)).toFixed(2)} MB) exceeds 95 MB safe GitHub limit.`
    );
  }

  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  const gzPath = `${dbPath}.gz`;
  const sha256Path = `${gzPath}.sha256`;

  const tmpGz = `${gzPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpGz, gzBuf);
  fs.renameSync(tmpGz, gzPath);

  const tmpSha = `${sha256Path}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpSha, `${sha256}\n`, 'utf8');
  fs.renameSync(tmpSha, sha256Path);

  const extractedMarkerPath = `${dbPath}.extracted.sha256`;
  const tmpExtracted = `${extractedMarkerPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpExtracted, `${sha256}\n`, 'utf8');
  fs.renameSync(tmpExtracted, extractedMarkerPath);

  return {
    dbPath,
    gzPath,
    sha256Path,
    rawBytes: rawBuf.length,
    gzBytes: gzBuf.length,
    sha256,
    skippedMigrate: skipMigrate,
    durationMs: Date.now() - started,
  };
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('scripts', 'sync-sqlite-bundle.ts'));

if (isMain) {
  const skipMigrate = process.argv.includes('--compress-only') || process.argv.includes('--skip-migrate');
  const verify = !process.argv.includes('--no-verify');
  const projectRoot = parseArg('--project-root') || undefined;
  const dataDir = parseArg('--data-dir') || undefined;

  const result = syncUnifiedSqliteBundle({ projectRoot, dataDir, skipMigrate, verify });
  console.log(
    '[sync-sqlite-bundle] Completed:',
    JSON.stringify(
      {
        ...result,
        rawMB: Number((result.rawBytes / (1024 * 1024)).toFixed(2)),
        gzMB: Number((result.gzBytes / (1024 * 1024)).toFixed(2)),
      },
      null,
      2
    )
  );
  process.exit(0);
}
