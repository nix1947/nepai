import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const MIN_POPULATED_BYTES = 32 * 1024;

function sha256File(filePath) {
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

function removeSidecars(dbPath) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const p = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}

function normalizeReadOnlyFriendlyJournalMode(dbPath) {
  try {
    const db = new DatabaseSync(dbPath);
    let journalMode = '';
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      const row = db.prepare('PRAGMA journal_mode = DELETE;').get();
      journalMode = String(row?.journal_mode || '').toLowerCase();
    } finally {
      db.close();
    }
    if (journalMode === 'delete') {
      removeSidecars(dbPath);
    }
  } catch (err) {
    console.warn(
      `[prepare-bundle-db] Warning: could not switch ${dbPath} to DELETE journal mode:`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

async function main() {
  const envData = (process.env.NEPSE_DATA || '').trim();
  const dataDir = envData ? path.resolve(envData) : path.resolve(process.cwd(), 'data');
  const dbPath = path.join(dataDir, 'nepse.sqlite');
  const gzPath = `${dbPath}.gz`;
  const markerPath = `${dbPath}.extracted.sha256`;

  if (!fs.existsSync(gzPath)) {
    console.log(`[prepare-bundle-db] No ${gzPath} found; skipping bundle DB extraction.`);
    return;
  }

  const currentSha = sha256File(gzPath);
  const existingOk =
    fs.existsSync(dbPath) &&
    fs.statSync(dbPath).size >= MIN_POPULATED_BYTES &&
    fs.existsSync(markerPath) &&
    fs.readFileSync(markerPath, 'utf8').trim() === currentSha;

  if (existingOk) {
    normalizeReadOnlyFriendlyJournalMode(dbPath);
    console.log(`[prepare-bundle-db] ${dbPath} already up to date (${(fs.statSync(dbPath).size / (1024 * 1024)).toFixed(1)} MB).`);
    return;
  }

  const tmpPath = `${dbPath}.extract.${process.pid}.${Date.now()}.tmp`;
  console.log(`[prepare-bundle-db] Streaming decompression ${gzPath} -> ${dbPath}...`);
  try {
    await pipeline(
      fs.createReadStream(gzPath, { highWaterMark: 64 * 1024 }),
      zlib.createGunzip({ chunkSize: 64 * 1024 }),
      fs.createWriteStream(tmpPath, { highWaterMark: 64 * 1024 })
    );
    removeSidecars(dbPath);
    fs.renameSync(tmpPath, dbPath);
    normalizeReadOnlyFriendlyJournalMode(dbPath);
    fs.writeFileSync(markerPath, `${currentSha}\n`, 'utf8');
    const mb = (fs.statSync(dbPath).size / (1024 * 1024)).toFixed(1);
    console.log(`[prepare-bundle-db] Ready: ${dbPath} (${mb} MB, DELETE journal mode for zero-copy read-only mounts).`);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

await main();
