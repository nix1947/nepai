import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type {
  FloorSheetCollectionLogEntry,
  FloorSheetCollectionMetadata,
  FloorSheetContract,
  StoredFloorSheetDay,
} from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import { classifyMarketCapTier, isValidDateStr, type MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import {
  getKathmanduTodayInfo,
  NepseMarketClient,
} from './nepseClient.ts';

const MAX_CACHE_DAYS = 8;

export interface CollectWithRetryOptions {
  targetDate?: string;
  force?: boolean;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  skipWeekendCheck?: boolean;
  collectTodayPrice?: boolean;
}

export class FloorSheetStore {
  public readonly baseDir: string;
  public readonly logPath: string;
  private dayCache = new Map<string, StoredFloorSheetDay>();
  private sortedDates: string[] = [];

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'floorsheet');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
    this.logPath = path.resolve(this.baseDir, 'collection-log.json');
    this.refreshIndex();
  }

  private safeDayPath(dateStr: string, ext: '.json.gz' | '.json' = '.json.gz'): string {
    if (!isValidDateStr(dateStr)) {
      throw new Error(`Invalid floor sheet date: ${dateStr}`);
    }
    const target = path.resolve(this.baseDir, `${dateStr}${ext}`);
    if (!target.startsWith(this.baseDir + path.sep)) {
      throw new Error('Unsafe floor sheet path rejected');
    }
    return target;
  }

  public refreshIndex(): string[] {
    if (!fs.existsSync(this.baseDir)) {
      this.sortedDates = [];
      return [];
    }
    const found = new Set<string>();
    for (const file of fs.readdirSync(this.baseDir)) {
      if (file.endsWith('.json.gz')) {
        const stem = file.slice(0, -8);
        if (isValidDateStr(stem)) found.add(stem);
      } else if (file.endsWith('.json')) {
        const stem = file.slice(0, -5);
        if (isValidDateStr(stem)) found.add(stem);
      }
    }
    this.sortedDates = Array.from(found).sort();
    return [...this.sortedDates];
  }

  public getAvailableDates(): string[] {
    return [...this.sortedDates];
  }

  public hasDate(dateStr: string): boolean {
    if (!isValidDateStr(dateStr)) return false;
    return (
      fs.existsSync(this.safeDayPath(dateStr, '.json.gz')) ||
      fs.existsSync(this.safeDayPath(dateStr, '.json'))
    );
  }

  public loadDay(dateStr: string): StoredFloorSheetDay | null {
    if (!isValidDateStr(dateStr)) return null;
    const cached = this.dayCache.get(dateStr);
    if (cached) {
      // Touch LRU order
      this.dayCache.delete(dateStr);
      this.dayCache.set(dateStr, cached);
      return cached;
    }

    const gzPath = this.safeDayPath(dateStr, '.json.gz');
    const jsonPath = this.safeDayPath(dateStr, '.json');
    let parsed: StoredFloorSheetDay | null = null;

    try {
      if (fs.existsSync(gzPath)) {
        const buf = fs.readFileSync(gzPath);
        const raw = zlib.gunzipSync(buf).toString('utf-8');
        parsed = JSON.parse(raw) as StoredFloorSheetDay;
      } else if (fs.existsSync(jsonPath)) {
        const raw = fs.readFileSync(jsonPath, 'utf-8');
        parsed = JSON.parse(raw) as StoredFloorSheetDay;
      }
    } catch {
      return null;
    }

    if (!parsed || !Array.isArray(parsed.contracts) || !parsed.metadata) {
      return null;
    }

    this.dayCache.set(dateStr, parsed);
    if (this.dayCache.size > MAX_CACHE_DAYS) {
      const oldest = this.dayCache.keys().next().value;
      if (oldest) this.dayCache.delete(oldest);
    }
    return parsed;
  }

  /**
   * Idempotently saves a trading day's floor sheet. If contracts already exist for the same
   * date, merges by unique contractId cleanly and updates metadata.
   */
  public saveDay(
    dateStr: string,
    contracts: FloorSheetContract[],
    metadata: FloorSheetCollectionMetadata,
    mode: 'replace_if_complete' | 'merge' = 'merge'
  ): { savedContracts: number; filePath: string } {
    if (!isValidDateStr(dateStr)) {
      throw new Error(`Invalid floor sheet date: ${dateStr}`);
    }

    let finalContracts = contracts;
    let finalMeta = { ...metadata };

    if (mode === 'merge' && this.hasDate(dateStr)) {
      const existing = this.loadDay(dateStr);
      if (existing && existing.contracts.length > 0 && !metadata.isComplete) {
        const byId = new Map<string, FloorSheetContract>();
        for (const c of existing.contracts) byId.set(c.contractId, c);
        for (const c of contracts) byId.set(c.contractId, c);
        finalContracts = Array.from(byId.values());
        let qty = 0;
        let amt = 0;
        for (const c of finalContracts) {
          qty += c.quantity;
          amt += c.amount;
        }
        finalMeta = {
          ...metadata,
          uniqueContracts: finalContracts.length,
          computedTotalQty: qty,
          computedTotalAmount: Math.round(amt * 100) / 100,
          isComplete:
            metadata.expectedContracts && metadata.expectedContracts > 0
              ? finalContracts.length >= Math.floor(metadata.expectedContracts * 0.985)
              : existing.metadata.isComplete || metadata.isComplete,
        };
      }
    }

    const payload: StoredFloorSheetDay = {
      metadata: finalMeta,
      contracts: finalContracts,
    };

    const gzPath = this.safeDayPath(dateStr, '.json.gz');
    const tmpPath = `${gzPath}.tmp`;
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8'), {
      level: 6,
    });
    fs.writeFileSync(tmpPath, compressed);
    fs.renameSync(tmpPath, gzPath);

    this.dayCache.set(dateStr, payload);
    this.refreshIndex();
    return { savedContracts: finalContracts.length, filePath: gzPath };
  }

  public getLogs(limit = 40): FloorSheetCollectionLogEntry[] {
    if (!fs.existsSync(this.logPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.logPath, 'utf-8')) as FloorSheetCollectionLogEntry[];
      return Array.isArray(parsed) ? parsed.slice(0, limit) : [];
    } catch {
      return [];
    }
  }

  public appendLog(entry: Omit<FloorSheetCollectionLogEntry, 'id' | 'timestamp'>): FloorSheetCollectionLogEntry {
    const full: FloorSheetCollectionLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    const existing = this.getLogs(100);
    const updated = [full, ...existing].slice(0, 100);
    fs.writeFileSync(this.logPath, JSON.stringify(updated, null, 2), 'utf-8');
    return full;
  }
}

export interface TodayPriceArchivePayload {
  businessDate: string;
  fetchedAt: string;
  source: 'nepse_official' | 'sharesansar';
  sourceUrl: string;
  marketStatus: string | null;
  totalMarketCapNpr: number | null;
  rowCount: number;
  rows: PriceRow[];
  rawRows?: unknown[];
}

export function saveTodayPriceArchive(
  dataDir: string,
  payload: TodayPriceArchivePayload
): string {
  if (!isValidDateStr(payload.businessDate)) {
    throw new Error(`Invalid today-price archive date: ${payload.businessDate}`);
  }
  const dir = path.resolve(dataDir, 'today-price');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const gzPath = path.resolve(dir, `${payload.businessDate}.json.gz`);
  if (!gzPath.startsWith(dir + path.sep)) {
    throw new Error('Unsafe today-price archive path rejected');
  }
  const tmpPath = `${gzPath}.tmp`;
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8'), { level: 6 });
  fs.writeFileSync(tmpPath, compressed);
  fs.renameSync(tmpPath, gzPath);
  return gzPath;
}

export function saveDistilledMarketCapSnapshot(
  dataDir: string,
  opts: {
    date: string;
    collectedAt: string;
    source: 'nepse_official' | 'sharesansar';
    sourceUrl: string;
    rows: PriceRow[];
  }
): string {
  const { date, collectedAt, source, sourceUrl, rows } = opts;
  if (!isValidDateStr(date)) {
    throw new Error(`Invalid market-cap snapshot date: ${date}`);
  }
  const capRows = rows
    .filter((r) => (r.market_cap ?? 0) > 0)
    .map((r) => {
      const marketCapNpr = Math.round(r.market_cap!);
      const marketCapCr = Math.round((marketCapNpr / 1e7) * 100) / 100;
      const tier = classifyMarketCapTier(marketCapNpr) ?? 'Micro';
      const impliedShares = r.close > 0 ? Math.round(marketCapNpr / r.close) : null;
      const turnoverToMarketCapPct =
        marketCapNpr > 0 && r.turnover > 0
          ? Math.round((r.turnover / marketCapNpr) * 10000) / 100
          : 0;
      return {
        symbol: r.symbol,
        name: r.name,
        sector: getNepseSector(r.symbol, r.name),
        close: r.close,
        diffPct: r.diff_pct,
        volume: r.volume,
        turnover: r.turnover,
        marketCapNpr,
        marketCapCr,
        marketCapTier: tier,
        impliedShares,
        turnoverToMarketCapPct,
      };
    })
    .sort((a, b) => b.marketCapNpr - a.marketCapNpr);

  const totalMarketCapNpr = capRows.reduce((s, r) => s + r.marketCapNpr, 0);
  const totalTurnoverNpr = rows.reduce((s, r) => s + (r.turnover || 0), 0);
  const tierCounts = {
    Large: capRows.filter((r) => r.marketCapTier === 'Large').length,
    Mid: capRows.filter((r) => r.marketCapTier === 'Mid').length,
    Small: capRows.filter((r) => r.marketCapTier === 'Small').length,
    Micro: capRows.filter((r) => r.marketCapTier === 'Micro').length,
  };

  const outPath = path.resolve(dataDir, 'market-cap-latest.json');
  const tmpPath = `${outPath}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify(
      {
        date,
        collectedAt,
        source,
        sourceUrl,
        totalSecuritiesWithMarketCap: capRows.length,
        totalMarketCapNpr,
        totalMarketCapCr: Math.round((totalMarketCapNpr / 1e7) * 10) / 10,
        totalTurnoverNpr,
        marketTurnoverVelocityPct:
          totalMarketCapNpr > 0
            ? Math.round((totalTurnoverNpr / totalMarketCapNpr) * 10000) / 100
            : null,
        tierCounts,
        rows: capRows,
      },
      null,
      2
    ),
    'utf-8'
  );
  fs.renameSync(tmpPath, outPath);
  return outPath;
}

/**
 * Orchestrates EOD Today's Price + Complete Floor Sheet collection with:
 * - Holiday / weekend skip
 * - Retry-until-published polling loop up to maxWaitMs
 * - Data completeness validation & deduplication
 * - Idempotent storage in MarketStore (YYYY-MM-DD.csv) & FloorSheetStore (YYYY-MM-DD.json.gz)
 */
export async function collectDailyMarketAndFloorsheetWithRetry(
  marketStore: MarketStore,
  floorStore: FloorSheetStore,
  opts: CollectWithRetryOptions = {}
): Promise<FloorSheetCollectionLogEntry> {
  const started = Date.now();
  const client = new NepseMarketClient();
  const ktm = getKathmanduTodayInfo();
  const targetDate = opts.targetDate && isValidDateStr(opts.targetDate)
    ? opts.targetDate
    : ktm.dateStr;
  const maxWaitMs = Math.max(0, opts.maxWaitMs ?? 0);
  const pollIntervalMs = Math.max(5000, opts.pollIntervalMs ?? 3 * 60 * 1000);
  const collectTodayPrice = opts.collectTodayPrice !== false;

  // NEPSE standard trading days: Sunday–Thursday, plus special Fridays/market checks; Sat is always closed.
  // In this project, user also checks Mon-Fri and Sun-Thu, so only hard-skip Saturday unless override.
  if (!opts.skipWeekendCheck && ktm.weekday === 'Sat' && !opts.force) {
    return floorStore.appendLog({
      targetDate,
      businessDate: null,
      status: 'holiday',
      source: 'nepse_official',
      contractsSaved: 0,
      todayPriceRowsSaved: 0,
      completenessRatio: null,
      attempts: 0,
      durationMs: Date.now() - started,
      message: `Skipped Saturday market holiday (${targetDate} NPT).`,
      warnings: [],
    });
  }

  let attempts = 0;
  let lastReason = '';
  const allWarnings: string[] = [];

  while (true) {
    attempts++;
    try {
      const mStatus = await client.fetchMarketStatus();
      const liveDate = mStatus.businessDate;

      // If market is still OPEN or today's businessDate hasn't appeared yet and we have retry budget, wait
      const isTargetDateReady = Boolean(liveDate && liveDate >= targetDate && mStatus.isOpen !== 'OPEN');
      if (!isTargetDateReady && !opts.force) {
        lastReason = mStatus.isOpen === 'OPEN'
          ? `NEPSE session is still OPEN (${mStatus.asOf}); waiting for market close.`
          : `NEPSE feed still shows previous business date ${liveDate ?? 'unknown'} (waiting for ${targetDate}).`;

        const elapsed = Date.now() - started;
        if (elapsed + pollIntervalMs <= maxWaitMs) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          continue;
        }

        // Wait budget exhausted -> holiday or delayed market close
        const isLikelyHoliday = Boolean(liveDate && liveDate < targetDate && ktm.hour >= 16);
        return floorStore.appendLog({
          targetDate,
          businessDate: liveDate,
          status: isLikelyHoliday ? 'holiday' : 'timeout',
          source: 'nepse_official',
          contractsSaved: 0,
          todayPriceRowsSaved: 0,
          completenessRatio: null,
          attempts,
          durationMs: Date.now() - started,
          message: isLikelyHoliday
            ? `No trading data published for ${targetDate} by timeout; latest remains ${liveDate} (probable market holiday).`
            : `${lastReason} Reached max wait (${Math.round(maxWaitMs / 60000)}m).`,
          warnings: allWarnings,
        });
      }

      // Skip idempotently if already completely collected unless force=true
      const effectiveDate = liveDate || targetDate;
      if (!opts.force && floorStore.hasDate(effectiveDate)) {
        const existing = floorStore.loadDay(effectiveDate);
        if (existing?.metadata.isComplete && (!collectTodayPrice || marketStore.hasDate(effectiveDate))) {
          return floorStore.appendLog({
            targetDate,
            businessDate: effectiveDate,
            status: 'skipped',
            source: existing.metadata.source,
            contractsSaved: existing.contracts.length,
            todayPriceRowsSaved: marketStore.getDayPrices(effectiveDate, false).length,
            completenessRatio: existing.metadata.completenessRatio,
            attempts,
            durationMs: Date.now() - started,
            message: `${effectiveDate} floor sheet (${existing.contracts.length} contracts) & prices already saved cleanly.`,
            warnings: [],
          });
        }
      }

      // 1. Pull Today's Price (primary NEPSE 3:30 PM close w/ Market Cap, ShareSansar fallback)
      let savedPriceRows = 0;
      let priceDate = effectiveDate;
      if (collectTodayPrice) {
        const hints = marketStore.getMarketCapHints();
        try {
          const tp = await client.fetchTodayPrices(hints);
          priceDate = tp.businessDate;
          allWarnings.push(...tp.warnings);
          if (tp.rows.length > 0) {
            let finalRows = tp.rows;
            // Merge any existing non-null MA120/d180/conf/market_cap if CSV for this date already exists
            if (marketStore.hasDate(tp.businessDate)) {
              const existingCsvRows = new Map(
                marketStore.getDayPrices(tp.businessDate, false).map((r) => [r.symbol, r])
              );
              finalRows = tp.rows.map((r) => {
                const prev = existingCsvRows.get(r.symbol);
                if (!prev) return r;
                return {
                  ...r,
                  conf: r.conf ?? prev.conf,
                  d120: r.d120 ?? prev.d120,
                  d180: r.d180 ?? prev.d180,
                  market_cap: r.market_cap ?? prev.market_cap ?? null,
                };
              });
            }
            savedPriceRows = marketStore.saveDayRows(tp.businessDate, finalRows);
            try {
              saveTodayPriceArchive(marketStore.dataDir, {
                businessDate: tp.businessDate,
                fetchedAt: tp.fetchedAt,
                source: tp.source,
                sourceUrl: tp.sourceUrl,
                marketStatus: tp.marketStatus,
                totalMarketCapNpr: tp.totalMarketCapNpr,
                rowCount: finalRows.length,
                rows: finalRows,
                rawRows: tp.rawRows,
              });
              saveDistilledMarketCapSnapshot(marketStore.dataDir, {
                date: tp.businessDate,
                collectedAt: tp.fetchedAt,
                source: tp.source,
                sourceUrl: tp.sourceUrl,
                rows: finalRows,
              });
            } catch (archErr) {
              allWarnings.push(
                `Today-price archive warning: ${archErr instanceof Error ? archErr.message : String(archErr)}`
              );
            }
          }
        } catch (tpErr) {
          allWarnings.push(
            `Today-price capture warning: ${tpErr instanceof Error ? tpErr.message : String(tpErr)}`
          );
        }
      }

      // 2. Pull Complete Floor Sheet
      const fsRes = await client.fetchCompleteFloorsheet({ concurrency: 3, pageSize: 500 });
      allWarnings.push(...fsRes.warnings);

      if (fsRes.contracts.length === 0) {
        const elapsed = Date.now() - started;
        if (elapsed + pollIntervalMs <= maxWaitMs) {
          lastReason = `Floor sheet for ${fsRes.businessDate} returned 0 contracts; retrying.`;
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          continue;
        }
        return floorStore.appendLog({
          targetDate,
          businessDate: fsRes.businessDate,
          status: 'holiday',
          source: fsRes.source,
          contractsSaved: 0,
          todayPriceRowsSaved: savedPriceRows,
          completenessRatio: 0,
          attempts,
          durationMs: Date.now() - started,
          message: `Floor sheet has 0 contracts for ${fsRes.businessDate} (market holiday or unpublished).`,
          warnings: allWarnings,
        });
      }

      const finalDate = fsRes.businessDate || priceDate;
      const meta: FloorSheetCollectionMetadata = {
        businessDate: finalDate,
        collectedAt: new Date().toISOString(),
        source: fsRes.source,
        sourceUrl: fsRes.sourceUrl,
        marketStatusAtFetch: fsRes.marketStatus,
        expectedContracts: fsRes.expectedContracts,
        fetchedContracts: fsRes.rawContractCount,
        uniqueContracts: fsRes.contracts.length,
        duplicateContractsRemoved: fsRes.duplicateContractsRemoved,
        rejectedMalformedRows: fsRes.rejectedMalformedRows,
        completenessRatio: fsRes.completenessRatio,
        isComplete: fsRes.isComplete,
        reportedTotalQty: fsRes.reportedTotalQty,
        reportedTotalAmount: fsRes.reportedTotalAmount,
        computedTotalQty: fsRes.computedTotalQty,
        computedTotalAmount: fsRes.computedTotalAmount,
        attempts,
        warnings: Array.from(new Set(allWarnings)),
      };

      const saved = floorStore.saveDay(finalDate, fsRes.contracts, meta, 'replace_if_complete');
      try {
        const { MarketMemoryStore, Phase2AlertStore } = await import('./patternMemoryEngine.ts');
        const { clearPhase2SessionCache } = await import('./phase2Engine.ts');
        clearPhase2SessionCache();
        const rootDataDir = path.dirname(floorStore.baseDir);
        new Phase2AlertStore(rootDataDir).evaluateAndPersist({
          date: finalDate,
          marketStore,
          floorStore,
          equityOnly: true,
        });
        new MarketMemoryStore(rootDataDir).syncDaily({
          date: finalDate,
          marketStore,
          floorStore,
          equityOnly: true,
        });
      } catch (p2Err) {
        allWarnings.push(
          `Phase 2 Market Memory sync warning: ${p2Err instanceof Error ? p2Err.message : String(p2Err)}`
        );
      }
      return floorStore.appendLog({
        targetDate,
        businessDate: finalDate,
        status: 'success',
        source: fsRes.source,
        contractsSaved: saved.savedContracts,
        todayPriceRowsSaved: savedPriceRows,
        completenessRatio: fsRes.completenessRatio,
        attempts,
        durationMs: Date.now() - started,
        message: `Collected ${saved.savedContracts.toLocaleString('en-US')} floor sheet contracts (Rs ${(fsRes.computedTotalAmount / 1e7).toFixed(2)} Cr) and ${savedPriceRows} price rows for ${finalDate}.`,
        warnings: meta.warnings,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastReason = msg;
      allWarnings.push(`Attempt ${attempts} failed: ${msg}`);
      const elapsed = Date.now() - started;
      if (elapsed + pollIntervalMs <= maxWaitMs) {
        await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, 45000)));
        continue;
      }
      return floorStore.appendLog({
        targetDate,
        businessDate: null,
        status: 'error',
        source: 'nepse_official',
        contractsSaved: 0,
        todayPriceRowsSaved: 0,
        completenessRatio: null,
        attempts,
        durationMs: Date.now() - started,
        message: `Collection failed after ${attempts} attempt(s): ${msg}`,
        warnings: Array.from(new Set(allWarnings)),
      });
    }
  }
}
