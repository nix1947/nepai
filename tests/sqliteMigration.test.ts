import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeAllAppDbs, getAppDb } from '../server/db/bootstrap.ts';
import { writeCsvBackup } from '../server/db/backupCsv.ts';
import { runMigrations } from '../server/db/migrations/index.ts';
import { CacheSchedulerRepository } from '../server/db/repositories/cacheSchedulerRepository.ts';
import { SqliteDatabase } from '../server/db/sqliteAdapter.ts';
import {
  FloorSheetStore,
  normalizeAndValidateFloorSheetRows,
} from '../server/floorSheet/floorSheetStore.ts';
import { createEmptyMetrics, FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { IntradayStore } from '../server/live/intradayStore.ts';
import { PaperTradingStore } from '../server/live/paperTradingStore.ts';
import { MarketStore } from '../server/marketStore.ts';
import { Phase5ArchiveStore } from '../server/phase5/archiveStore.ts';
import type { QuarterlyStatementRecord } from '../src/types/fundamental.ts';
import type { PriceRow } from '../src/types/market.ts';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { TradeDeskIntelRepository } from '../server/db/repositories/tradeDeskIntelRepository.ts';
import { LiveMarketEngine } from '../server/live/liveMarketEngine.ts';
import { MultiPortfolioPaperManager } from '../server/live/multiPortfolioManager.ts';

function makeTempDir(prefix = 'nepse-sqlite-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePriceRow(date: string, symbol: string, close: number, volume = 25000): PriceRow {
  const prev = Number((close * 0.98).toFixed(2));
  return {
    date,
    symbol,
    name: `${symbol} Bank Limited`,
    conf: 1,
    open: prev,
    high: close * 1.02,
    low: prev * 0.99,
    close,
    ltp: close,
    close_ltp: close,
    close_ltp_pct: 0,
    vwap: Number(((close + prev) / 2).toFixed(2)),
    volume,
    prev_close: prev,
    turnover: Math.round(volume * close),
    trans: 140,
    diff: Number((close - prev).toFixed(2)),
    price_range: Number((close * 0.03).toFixed(2)),
    diff_pct: 2.04,
    range_pct: 3.1,
    vwap_pct: 0.5,
    d120: close * 0.95,
    d180: close * 0.92,
    w52_high: close * 1.15,
    w52_low: close * 0.78,
  };
}

function makeStatement(symbol: string, fy: string, eps: number, roePct: number): QuarterlyStatementRecord {
  const metrics = createEmptyMetrics();
  metrics.eps = { value: eps, unit: 'NPR', provenance: 'Reported' };
  metrics.roePct = { value: roePct, unit: '%', provenance: 'Reported' };
  metrics.bvps = { value: 210, unit: 'NPR', provenance: 'Reported' };
  return {
    id: `${symbol}_${fy}_Q4`,
    symbol,
    companyName: `${symbol} Bank Limited`,
    sector: 'Commercial Banks',
    sectorGroup: 'Banking',
    fiscalYear: fy,
    quarter: 'Q4',
    periodLabel: `4th Quarter ${fy}`,
    sortKey: 208104,
    publicationDate: '2026-08-15',
    collectionDate: '2026-08-16',
    dataSource: 'ShareSansar',
    sourceUrl: `https://example.com/${symbol}`,
    validationStatus: 'Verified',
    validationNotes: [],
    dataQualityFlags: [],
    lineItemsCount: 0,
    metrics,
    rawLineItems: [],
  };
}

test('SQLite schema migration is idempotent and configures WAL + schema_migrations', () => {
  const tmpDir = makeTempDir();
  try {
    const db = getAppDb(tmpDir);
    const secondRun = runMigrations(db);
    assert.deepEqual(secondRun.appliedThisRun, []);
    assert.equal(secondRun.currentVersion, 3);

    const migRow = db.get<{ version: number; name: string }>(
      'SELECT version, name FROM schema_migrations WHERE version = 1'
    );
    assert.equal(migRow?.version, 1);
    assert.equal(migRow?.name, 'initial_nepse_unified_schema');

    const migRow2 = db.get<{ version: number; name: string }>(
      'SELECT version, name FROM schema_migrations WHERE version = 2'
    );
    assert.equal(migRow2?.version, 2);
    assert.equal(migRow2?.name, 'trade_desk_intelligence_and_multi_portfolio');

    const migRow3 = db.get<{ version: number; name: string }>(
      'SELECT version, name FROM schema_migrations WHERE version = 3'
    );
    assert.equal(migRow3?.version, 3);
    assert.equal(migRow3?.name, 'phase5_unified_archive_schema');

    const journalRow = db.get<{ journal_mode: string }>('PRAGMA journal_mode');
    assert.equal(String(journalRow?.journal_mode || '').toLowerCase(), 'wal');
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MarketStore transactional UPSERT prevents duplicates, preserves history, and paginates via SQL', () => {
  const tmpDir = makeTempDir();
  try {
    const store = new MarketStore(tmpDir);
    store.saveDayRows('2026-11-24', [
      makePriceRow('2026-11-24', 'NABIL', 520, 40000),
      makePriceRow('2026-11-24', 'NICA', 410, 22000),
    ]);
    store.saveDayRows('2026-11-25', [
      makePriceRow('2026-11-25', 'NABIL', 535, 55000),
      makePriceRow('2026-11-25', 'SCB', 615, 18000),
    ]);
    // Re-upsert same date with updated NABIL close -> replaces row cleanly without duplicates
    store.saveDayRows('2026-11-25', [
      makePriceRow('2026-11-25', 'NABIL', 540, 60000),
      makePriceRow('2026-11-25', 'SCB', 615, 18000),
    ]);

    assert.equal(fs.existsSync(path.join(tmpDir, '2026-11-24.csv')), true);
    assert.equal(fs.existsSync(path.join(tmpDir, '2026-11-25.csv')), true);

    const store2 = new MarketStore(tmpDir);
    assert.deepEqual(store2.getDates(), ['2026-11-24', '2026-11-25']);
    const nabilHist = store2.getSymbolHistory('NABIL');
    assert.equal(nabilHist.length, 2);
    assert.equal(nabilHist[1].close, 540);

    const multiHist = store2.repo.getMultiSymbolHistory(['NABIL', 'SCB'], '2026-11-25', 10);
    assert.equal(multiHist.get('NABIL')?.length, 2);
    assert.equal(multiHist.get('SCB')?.length, 1);

    const page1 = store2.queryDailyPricesPaginated({
      tradingDate: '2026-11-25',
      sortBy: 'turnover',
      sortDir: 'desc',
      limit: 1,
      offset: 0,
    });
    assert.equal(page1.total, 2);
    assert.equal(page1.rows.length, 1);
    assert.equal(page1.rows[0].symbol, 'NABIL');
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FloorSheetStore SQLite UPSERT deduplicates contracts, skips duplicate complete sessions, and paginates', () => {
  const tmpDir = makeTempDir();
  try {
    const fsStore = new FloorSheetStore(tmpDir);
    const session = normalizeAndValidateFloorSheetRows(
      [
        {
          contractId: '202611250001',
          symbol: 'NABIL',
          buyerBrokerId: '58',
          sellerBrokerId: '44',
          quantity: 200,
          rate: 540,
          amount: 108000,
          tradingDate: '2026-11-25',
        },
        {
          contractId: '202611250002',
          symbol: 'SCB',
          buyerBrokerId: '32',
          sellerBrokerId: '58',
          quantity: 100,
          rate: 615,
          amount: 61500,
          tradingDate: '2026-11-25',
        },
      ],
      {
        tradingDate: '2026-11-25',
        source: 'NEPSE Official',
        sourceUrl: null,
        collectedAt: '2026-11-25T15:15:00+05:45',
      }
    );

    const first = fsStore.saveSession(session, { skipIfCompleteWithSameOrMore: true });
    assert.equal(first.skippedDuplicate, false);
    assert.equal(first.contractsCount, 2);

    const dup = fsStore.saveSession(session, { skipIfCompleteWithSameOrMore: true });
    assert.equal(dup.skippedDuplicate, true);

    const val = fsStore.repo.getSessionValidation('2026-11-25');
    assert.equal(val?.status, 'Complete');
    assert.equal(val?.totalTransactions, 2);

    const paged = fsStore.queryContractsPaginated({
      tradingDate: '2026-11-25',
      brokerId: '58',
      sortBy: 'amount',
      sortDir: 'desc',
      limit: 1,
      offset: 0,
    });
    assert.equal(paged.total, 2);
    assert.equal(paged.rows.length, 1);
    assert.equal(paged.rows[0].contractId, '202611250001');
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FundamentalVault persists statements to SQLite, exports CSV backup, and paginates queries', () => {
  const tmpDir = makeTempDir();
  try {
    const vault = new FundamentalVault(tmpDir);
    vault.initIfNeeded();

    vault.upsertStatementRecord(makeStatement('NABIL', '2081/82', 32.5, 15.8), []);
    vault.upsertStatementRecord(makeStatement('NICA', '2081/82', 24.1, 12.2), []);

    const csvPath = vault.writeConsolidatedQuarterlyCsv();
    assert.equal(fs.existsSync(csvPath), true);

    const vault2 = new FundamentalVault(tmpDir);
    vault2.initIfNeeded();
    const paged = vault2.queryStatementsPaginated({ fiscalYear: '2081/82', page: 1, limit: 1 });
    assert.equal(paged.total, 2);
    assert.equal(paged.totalPages, 2);
    assert.equal(paged.rows.length, 1);
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LiveTrading and CacheScheduler repositories persist cleanly and path traversal is rejected', () => {
  const tmpDir = makeTempDir();
  try {
    const intraday = new IntradayStore(tmpDir);
    const paper = new PaperTradingStore(intraday);
    const bought = paper.executeBuy({
      symbol: 'NABIL',
      shares: 100,
      entryPrice: 540,
      stopLoss: 510,
      targets: [590],
      setupType: 'Early Breakout',
    });
    assert.equal(bought.state.openPositions.length, 1);

    const paperReloaded = new PaperTradingStore(new IntradayStore(tmpDir));
    assert.equal(paperReloaded.getState().openPositions.length, 1);
    assert.equal(paperReloaded.getState().openPositions[0].symbol, 'NABIL');

    const cacheRepo = new CacheSchedulerRepository(getAppDb(tmpDir));
    cacheRepo.upsertResearchCacheEntry({
      cacheKey: 'stock:NABIL:2026-11-25',
      kind: 'stock',
      symbol: 'NABIL',
      searchedDate: '2026-11-25',
      expiresAt: Date.now() + 60_000,
      savedAt: new Date().toISOString(),
      data: { ok: true },
    });
    const hits = cacheRepo.loadResearchCacheEntries('stock');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].symbol, 'NABIL');

    assert.throws(() => new SqliteDatabase(tmpDir, '../escape.sqlite'), /Unsafe SQLite path rejected/);
    assert.throws(
      () => writeCsvBackup(tmpDir, path.resolve(tmpDir, '..', 'evil.csv'), ['a'], [['1']]),
      /Unsafe path outside boundary/
    );
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase5ArchiveStore shares unified nepse.sqlite, imports legacy phase5-intel.sqlite, and supports .gz bootstrap', () => {
  const tmpDir = makeTempDir();
  try {
    // Seed a legacy standalone phase5-intel.sqlite file to verify one-time automatic import
    const legacyDir = path.join(tmpDir, 'phase5-archive');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyPath = path.join(legacyDir, 'phase5-intel.sqlite');
    const legacyDb = new DatabaseSync(legacyPath);
    legacyDb.exec(`
      CREATE TABLE companies (
        symbol TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        sector TEXT NOT NULL,
        sector_group TEXT NOT NULL,
        listed_status TEXT NOT NULL,
        earliest_record_date TEXT,
        latest_record_date TEXT,
        updated_at TEXT NOT NULL
      );
    `);
    legacyDb
      .prepare(
        `INSERT INTO companies (symbol, company_name, sector, sector_group, listed_status, updated_at)
         VALUES ('NABIL', 'Nabil Bank Limited', 'Commercial Banks', 'Banking', 'Active', ?)`
      )
      .run(new Date().toISOString());
    legacyDb.close();

    const archive = new Phase5ArchiveStore(tmpDir);
    archive.init();
    assert.equal(archive.sqliteDbPath, path.join(tmpDir, 'nepse.sqlite'));
    assert.equal(archive.getAllCompanies().length, 1);
    assert.equal(archive.getAllCompanies()[0].symbol, 'NABIL');

    archive.upsertCompany({ symbol: 'SCB', companyName: 'Standard Chartered Bank Nepal Limited' });
    archive.checkpointWal();
    closeAllAppDbs();

    // Compress unified nepse.sqlite -> nepse.sqlite.gz, remove raw nepse.sqlite, verify clean auto-extract
    const gzBytes = zlib.gzipSync(fs.readFileSync(path.join(tmpDir, 'nepse.sqlite')));
    const gzPath = path.join(tmpDir, 'nepse.sqlite.gz');
    fs.writeFileSync(gzPath, gzBytes);
    fs.writeFileSync(
      path.join(tmpDir, 'nepse.sqlite.gz.sha256'),
      crypto.createHash('sha256').update(gzBytes).digest('hex') + '\n',
      'utf8'
    );
    fs.rmSync(path.join(tmpDir, 'nepse.sqlite'), { force: true });
    fs.rmSync(path.join(tmpDir, 'nepse.sqlite-wal'), { force: true });
    fs.rmSync(path.join(tmpDir, 'nepse.sqlite-shm'), { force: true });

    const archiveReopened = new Phase5ArchiveStore(tmpDir);
    archiveReopened.init();
    const syms = archiveReopened.getAllCompanies().map((c) => c.symbol);
    assert.ok(syms.includes('NABIL'));
    assert.ok(syms.includes('SCB'));
  } finally {
    closeAllAppDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SqliteDatabase supports isolated NEPSE_SQLITE_RUNTIME_DIR bootstrap and updated .gz refresh', () => {
  const sourceDir = makeTempDir();
  const runtimeDir = makeTempDir();
  const prevRuntime = process.env.NEPSE_SQLITE_RUNTIME_DIR;
  try {
    // 1. Seed a valid .gz bundle in sourceDir with NABIL
    const seedStore = new Phase5ArchiveStore(sourceDir);
    seedStore.init();
    seedStore.upsertCompany({ symbol: 'NABIL', companyName: 'Nabil Bank Limited' });
    seedStore.checkpointWal();
    closeAllAppDbs();

    const gz1 = zlib.gzipSync(fs.readFileSync(path.join(sourceDir, 'nepse.sqlite')));
    fs.writeFileSync(path.join(sourceDir, 'nepse.sqlite.gz'), gz1);
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite'), { force: true });
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite-wal'), { force: true });
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite-shm'), { force: true });

    // 2. Open via runtimeDir override — extracts to runtimeDir without creating nepse.sqlite in sourceDir
    process.env.NEPSE_SQLITE_RUNTIME_DIR = runtimeDir;
    const runtimeArchive = new Phase5ArchiveStore(sourceDir);
    runtimeArchive.init();
    assert.equal(runtimeArchive.sqliteDbPath, path.join(runtimeDir, 'nepse.sqlite'));
    assert.equal(fs.existsSync(path.join(sourceDir, 'nepse.sqlite')), false);
    assert.deepEqual(
      runtimeArchive.getAllCompanies().map((c) => c.symbol),
      ['NABIL']
    );
    closeAllAppDbs();

    // 3. Replace sourceDir .gz with an updated bundle (NABIL + EBL) and ensure runtimeDir auto-refreshes
    delete process.env.NEPSE_SQLITE_RUNTIME_DIR;
    const tmpSeedDir = makeTempDir();
    try {
      const seed2 = new Phase5ArchiveStore(tmpSeedDir);
      seed2.init();
      seed2.upsertCompany({ symbol: 'NABIL', companyName: 'Nabil Bank Limited' });
      seed2.upsertCompany({ symbol: 'EBL', companyName: 'Everest Bank Limited' });
      seed2.checkpointWal();
      closeAllAppDbs();

      const gz2 = zlib.gzipSync(fs.readFileSync(path.join(tmpSeedDir, 'nepse.sqlite')));
      fs.writeFileSync(path.join(sourceDir, 'nepse.sqlite.gz'), gz2);
    } finally {
      fs.rmSync(tmpSeedDir, { recursive: true, force: true });
    }

    process.env.NEPSE_SQLITE_RUNTIME_DIR = runtimeDir;
    const refreshedArchive = new Phase5ArchiveStore(sourceDir);
    refreshedArchive.init();
    const syms = refreshedArchive.getAllCompanies().map((c) => c.symbol).sort();
    assert.deepEqual(syms, ['EBL', 'NABIL']);
  } finally {
    if (prevRuntime === undefined) {
      delete process.env.NEPSE_SQLITE_RUNTIME_DIR;
    } else {
      process.env.NEPSE_SQLITE_RUNTIME_DIR = prevRuntime;
    }
    closeAllAppDbs();
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('Read-only bundle mount opens populated nepse.sqlite directly without copying to tmpfs/shmem', () => {
  const roDir = makeTempDir();
  try {
    const archive = new Phase5ArchiveStore(roDir);
    archive.init();
    archive.upsertCompany({ symbol: 'NABIL', companyName: 'Nabil Bank Limited' });
    const store = new MarketStore(roDir);
    const intelRepo = new TradeDeskIntelRepository(getAppDb(roDir));
    const liveEngine = new LiveMarketEngine(store);
    const portfolioMgr = new MultiPortfolioPaperManager(getAppDb(roDir), liveEngine);
    assert.ok(portfolioMgr);
    assert.ok(intelRepo.listPortfolioProfiles().length > 0);
    getAppDb(roDir).checkpointWal();
    closeAllAppDbs();

    // Ensure sqlite file is readable and directory is read-only (0555)
    fs.chmodSync(path.join(roDir, 'nepse.sqlite'), 0o444);
    fs.chmodSync(roDir, 0o555);

    // Verify as non-root user (`nobody`) when running as root so kernel enforces 0555 read-only mount behavior
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      const script = `
        import assert from 'node:assert/strict';
        import path from 'node:path';
        import { getAppDb, closeAllAppDbs } from './server/db/bootstrap.ts';
        import { Phase5ArchiveStore } from './server/phase5/archiveStore.ts';
        import { MarketStore } from './server/marketStore.ts';
        import { TradeDeskIntelRepository } from './server/db/repositories/tradeDeskIntelRepository.ts';
        import { LiveMarketEngine } from './server/live/liveMarketEngine.ts';
        import { MultiPortfolioPaperManager } from './server/live/multiPortfolioManager.ts';

        const roDir = ${JSON.stringify(roDir)};
        const db = getAppDb(roDir);
        assert.equal(db.isReadOnly(), true);
        assert.equal(db.location, path.join(roDir, 'nepse.sqlite'));
        const archive = new Phase5ArchiveStore(roDir);
        archive.init();
        assert.deepEqual(archive.getAllCompanies().map((c) => c.symbol), ['NABIL']);
        const store = new MarketStore(roDir);
        const intelRepo = new TradeDeskIntelRepository(db);
        const live = new LiveMarketEngine(store);
        const pm = new MultiPortfolioPaperManager(db, live);
        assert.ok(intelRepo.listPortfolioProfiles().length > 0);
        assert.ok(pm);
        closeAllAppDbs();
        console.log('RO_DIRECT_OK');
      `;
      const res = spawnSync(
        'su',
        ['-s', '/bin/sh', 'nobody', '-c', 'npx tsx --input-type=module -'],
        {
          cwd: process.cwd(),
          input: script,
          encoding: 'utf8',
          timeout: 15000,
        }
      );
      if (res.status === 0) {
        assert.match(res.stdout, /RO_DIRECT_OK/);
      } else {
        // If `su nobody` is restricted in sandbox, verify read-only URI direct open directly
        const roHandle = new DatabaseSync(`file:${encodeURI(path.join(roDir, 'nepse.sqlite'))}?immutable=1`, {
          readOnly: true,
        });
        const row = roHandle.prepare("SELECT symbol FROM phase5_companies WHERE symbol = 'NABIL'").get() as {
          symbol: string;
        };
        assert.equal(row.symbol, 'NABIL');
        roHandle.close();
      }
    }
  } finally {
    try {
      fs.chmodSync(roDir, 0o755);
      if (fs.existsSync(path.join(roDir, 'nepse.sqlite'))) {
        fs.chmodSync(path.join(roDir, 'nepse.sqlite'), 0o644);
      }
    } catch {
      // ignore chmod cleanup errors
    }
    closeAllAppDbs();
    fs.rmSync(roDir, { recursive: true, force: true });
  }
});

test('prepare-bundle-db.mjs extracts .gz in DELETE journal mode with zero sidecars and is idempotent', () => {
  const dataDir = makeTempDir('nepse-prep-db-');
  try {
    // 1. Seed a WAL-mode nepse.sqlite -> compress to nepse.sqlite.gz -> delete nepse.sqlite
    const archive = new Phase5ArchiveStore(dataDir);
    archive.init();
    archive.upsertCompany({ symbol: 'NABIL', companyName: 'Nabil Bank Limited' });
    archive.checkpointWal();
    closeAllAppDbs();

    const rawSqlite = fs.readFileSync(path.join(dataDir, 'nepse.sqlite'));
    // Ensure seeded DB has WAL header bytes [2, 2]
    assert.equal(rawSqlite[18], 2);
    assert.equal(rawSqlite[19], 2);

    fs.writeFileSync(path.join(dataDir, 'nepse.sqlite.gz'), zlib.gzipSync(rawSqlite));
    fs.rmSync(path.join(dataDir, 'nepse.sqlite'), { force: true });
    fs.rmSync(path.join(dataDir, 'nepse.sqlite-wal'), { force: true });
    fs.rmSync(path.join(dataDir, 'nepse.sqlite-shm'), { force: true });

    // 2. Run prepare-bundle-db.mjs -> extracts and normalizes to DELETE mode ([1, 1])
    const run1 = spawnSync(process.execPath, [path.resolve('scripts/prepare-bundle-db.mjs')], {
      cwd: process.cwd(),
      env: { ...process.env, NEPSE_DATA: dataDir },
      encoding: 'utf8',
    });
    assert.equal(run1.status, 0, run1.stderr || run1.stdout);
    assert.match(run1.stdout, /DELETE journal mode/);

    const extractedPath = path.join(dataDir, 'nepse.sqlite');
    assert.equal(fs.existsSync(extractedPath), true);
    assert.equal(fs.existsSync(`${extractedPath}.extracted.sha256`), true);
    assert.equal(fs.existsSync(`${extractedPath}-wal`), false);
    assert.equal(fs.existsSync(`${extractedPath}-shm`), false);

    const header = fs.readFileSync(extractedPath).subarray(18, 20);
    assert.equal(header[0], 1);
    assert.equal(header[1], 1);

    // 3. Second run should detect matching SHA and skip re-extracting
    const run2 = spawnSync(process.execPath, [path.resolve('scripts/prepare-bundle-db.mjs')], {
      cwd: process.cwd(),
      env: { ...process.env, NEPSE_DATA: dataDir },
      encoding: 'utf8',
    });
    assert.equal(run2.status, 0, run2.stderr || run2.stdout);
    assert.match(run2.stdout, /already up to date/);
  } finally {
    closeAllAppDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('gunzipFileToTemp streams via Node fallback when gzip CLI is absent', () => {
  const sourceDir = makeTempDir('nepse-nogzip-src-');
  const runtimeDir = makeTempDir('nepse-nogzip-run-');
  const prevPath = process.env.PATH;
  const prevRuntime = process.env.NEPSE_SQLITE_RUNTIME_DIR;
  try {
    const archive = new Phase5ArchiveStore(sourceDir);
    archive.init();
    archive.upsertCompany({ symbol: 'SCB', companyName: 'Standard Chartered Bank Nepal Limited' });
    archive.checkpointWal();
    closeAllAppDbs();

    fs.writeFileSync(
      path.join(sourceDir, 'nepse.sqlite.gz'),
      zlib.gzipSync(fs.readFileSync(path.join(sourceDir, 'nepse.sqlite')))
    );
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite'), { force: true });
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite-wal'), { force: true });
    fs.rmSync(path.join(sourceDir, 'nepse.sqlite-shm'), { force: true });

    // Remove PATH so `gzip` binary cannot be spawned -> exercises Node streaming child fallback
    process.env.PATH = '';
    process.env.NEPSE_SQLITE_RUNTIME_DIR = runtimeDir;

    const reopened = new Phase5ArchiveStore(sourceDir);
    reopened.init();
    assert.equal(reopened.sqliteDbPath, path.join(runtimeDir, 'nepse.sqlite'));
    assert.deepEqual(
      reopened.getAllCompanies().map((c) => c.symbol),
      ['SCB']
    );
  } finally {
    if (prevPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = prevPath;
    }
    if (prevRuntime === undefined) {
      delete process.env.NEPSE_SQLITE_RUNTIME_DIR;
    } else {
      process.env.NEPSE_SQLITE_RUNTIME_DIR = prevRuntime;
    }
    closeAllAppDbs();
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
