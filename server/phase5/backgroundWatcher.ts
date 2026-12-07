import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { CompanyIntelDetailResponse } from '../../src/types/fundamental.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import { Phase5ArchiveStore, resolveSafeArchivePath, sanitizeSymbolForPath } from './archiveStore.ts';
import type { Phase5EntityResolver } from './entityResolver.ts';

export interface BackgroundWatcherStatus {
  mode: 'on_demand_browse';
  started: boolean;
  hydrating: boolean;
  hydrated: boolean;
  sweeping: boolean;
  watcherCount: number;
  queueLength: number;
  processedUpdates: number;
  lastSweepAt: string | null;
  lastUpdatedAt: string | null;
  lastSyncedSymbol: string | null;
  lastError: string | null;
}

export interface Phase5BackgroundWatcherOptions {
  dataDir: string;
  archive: Phase5ArchiveStore;
  resolver: Phase5EntityResolver;
  store: MarketStore;
  vault: FundamentalVault;
  kb?: RegulatoryKnowledgeBase | null;
  getCompanyIntel: (symbol: string) => CompanyIntelDetailResponse | null;
  onArchiveUpdated?: (summary: { reason: string; updatedCount: number }) => void;
  browseCheckTtlMs?: number;
  itemDelayMs?: number;
}

type QueueTask =
  | { kind: 'company'; key: string; symbol: string; mtimeMs?: number }
  | { kind: 'ledger'; key: string; symbol: string; mtimeMs?: number }
  | { kind: 'market'; key: string; mtimeMs?: number };

export class Phase5BackgroundArchiveWatcher {
  private readonly dataDir: string;
  private readonly archive: Phase5ArchiveStore;
  private readonly resolver: Phase5EntityResolver;
  private readonly store: MarketStore;
  private readonly vault: FundamentalVault;
  private readonly kb: RegulatoryKnowledgeBase | null;
  private readonly getCompanyIntel: (symbol: string) => CompanyIntelDetailResponse | null;
  private readonly onArchiveUpdated: ((summary: { reason: string; updatedCount: number }) => void) | null;
  private readonly browseCheckTtlMs: number;
  private readonly itemDelayMs: number;

  private stopped = false;
  private sweeping = false;
  private processingQueue = false;
  private processedUpdates = 0;
  private lastSweepAt: string | null = null;
  private lastUpdatedAt: string | null = null;
  private lastSyncedSymbol: string | null = null;
  private lastError: string | null = null;

  private readonly queue: QueueTask[] = [];
  private readonly queuedKeys = new Set<string>();
  private readonly recentCheckAt = new Map<string, number>();
  private readonly inFlightSymbolSync = new Map<string, Promise<number>>();
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSweepPromise: Promise<number> | null = null;
  private pendingSweepReason: string | null = null;

  constructor(options: Phase5BackgroundWatcherOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.archive = options.archive;
    this.resolver = options.resolver;
    this.store = options.store;
    this.vault = options.vault;
    this.kb = options.kb ?? null;
    this.getCompanyIntel = options.getCompanyIntel;
    this.onArchiveUpdated = options.onArchiveUpdated ?? null;
    this.browseCheckTtlMs = Math.max(0, options.browseCheckTtlMs ?? 60_000);
    this.itemDelayMs = Math.max(1, options.itemDelayMs ?? 50);
  }

  public getStatus(): BackgroundWatcherStatus {
    return {
      mode: 'on_demand_browse',
      started: false,
      hydrating: false,
      hydrated: true,
      sweeping: this.sweeping,
      watcherCount: 0,
      queueLength: this.queue.length,
      processedUpdates: this.processedUpdates,
      lastSweepAt: this.lastSweepAt,
      lastUpdatedAt: this.lastUpdatedAt,
      lastSyncedSymbol: this.lastSyncedSymbol,
      lastError: this.lastError,
    };
  }

  /**
   * Archive files are static/stored data: intentionally no startup scan and no background watcher.
   * Syncing happens on demand when a user browses a specific company or runs an explicit sync.
   */
  public start(): void {
    // Deliberately no-op at startup: archive files are checked lazily while browsing.
  }

  public invalidateSymbolCache(symbol: string): void {
    try {
      const sym = sanitizeSymbolForPath(symbol);
      this.recentCheckAt.delete(sym);
    } catch {
      // ignore
    }
  }

  /**
   * Lazy browse-time check for a single company symbol:
   * - Skips stat checks within browseCheckTtlMs (default 60s)
   * - Compares only this symbol's folder/ledger mtimes against SQLite sync_watermarks
   * - Syncs only if new/modified on disk, never scanning unrelated archive files.
   */
  public async ensureSymbolSyncedOnBrowseAsync(
    rawSymbol: string,
    opts?: { force?: boolean }
  ): Promise<number> {
    if (this.stopped) return 0;
    let sym: string;
    try {
      sym = sanitizeSymbolForPath(rawSymbol);
    } catch {
      return 0;
    }

    const now = Date.now();
    if (!opts?.force) {
      const checkedAt = this.recentCheckAt.get(sym);
      if (checkedAt !== undefined && now - checkedAt < this.browseCheckTtlMs) {
        return 0;
      }
    }

    const existingPromise = this.inFlightSymbolSync.get(sym);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = this.runSingleSymbolBrowseSync(sym, Boolean(opts?.force)).finally(() => {
      this.inFlightSymbolSync.delete(sym);
    });
    this.inFlightSymbolSync.set(sym, promise);
    return promise;
  }

  private async runSingleSymbolBrowseSync(sym: string, force: boolean): Promise<number> {
    let updatedCount = 0;
    try {
      this.archive.init();
      const watermarks = this.archive.getAllWatermarks();

      const ssDir = resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'sharesansar-raw', sym);
      const naDir = resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'nepsealpha-raw', sym);
      const ledgerPath = resolveSafeArchivePath(this.dataDir, 'fundamentals', `${sym}.json`);

      const ssExists = fs.existsSync(ssDir);
      const naExists = fs.existsSync(naDir);
      const ledgerExists = fs.existsSync(ledgerPath);

      const ssMtime = ssExists ? await this.getMaxChildMtimeAsync(ssDir) : 0;
      const naMtime = naExists ? await this.getMaxChildMtimeAsync(naDir) : 0;
      const ledgerMtime = ledgerExists ? (await fsp.stat(ledgerPath)).mtimeMs : 0;

      const prevSs = watermarks.get(`ss:${sym}`);
      const prevNa = watermarks.get(`na:${sym}`);
      const prevLedger = watermarks.get(`ledger:${sym}`);

      let needsCompanySync = false;
      if (ssExists) {
        if (force || (prevSs !== undefined && ssMtime > prevSs + 1)) {
          needsCompanySync = true;
        } else if (prevSs === undefined) {
          if (this.archive.hasIndexedPortalDocs(sym, 'sharesansar')) {
            this.archive.setWatermark(`ss:${sym}`, ssMtime);
          } else {
            needsCompanySync = true;
          }
        }
      }
      if (naExists) {
        if (force || (prevNa !== undefined && naMtime > prevNa + 1)) {
          needsCompanySync = true;
        } else if (prevNa === undefined) {
          if (
            this.archive.hasIndexedPortalDocs(sym, 'nepsealpha') ||
            this.archive.hasIndexedPortalDocs(sym, 'sharesansar')
          ) {
            this.archive.setWatermark(`na:${sym}`, naMtime);
          } else {
            needsCompanySync = true;
          }
        }
      }

      if (needsCompanySync) {
        const intel = this.getCompanyIntel(sym);
        if (intel) {
          const out = this.archive.syncSingleCompanyIntelToArchive(sym, intel);
          updatedCount += out.newsSynced + out.actionsSynced;
        }
        if (ssExists) this.archive.setWatermark(`ss:${sym}`, ssMtime);
        if (naExists) this.archive.setWatermark(`na:${sym}`, naMtime);
      }

      let needsLedgerSync = false;
      if (ledgerExists) {
        if (force || (prevLedger !== undefined && ledgerMtime > prevLedger + 1)) {
          needsLedgerSync = true;
        } else if (prevLedger === undefined) {
          if (this.archive.hasIndexedFinancials(sym)) {
            this.archive.setWatermark(`ledger:${sym}`, ledgerMtime);
          } else {
            needsLedgerSync = true;
          }
        }
      }

      if (needsLedgerSync) {
        this.vault.initIfNeeded();
        const ledger = this.vault.getCompanyLedger(sym);
        if (ledger) {
          updatedCount += this.archive.syncLedgerBatchToArchive([ledger]);
        }
        this.archive.setWatermark(`ledger:${sym}`, ledgerMtime);
      }

      this.recentCheckAt.set(sym, Date.now());
      if (updatedCount > 0) {
        this.processedUpdates += updatedCount;
        this.lastUpdatedAt = new Date().toISOString();
        this.lastSyncedSymbol = sym;
        this.onArchiveUpdated?.({ reason: `browse:${sym}`, updatedCount });
      }
      return updatedCount;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return updatedCount;
    }
  }

  public notifyCompanyUpdated(symbol: string): void {
    try {
      const sym = sanitizeSymbolForPath(symbol);
      this.recentCheckAt.delete(sym);
      this.enqueueTask({ kind: 'company', key: `company:${sym}`, symbol: sym });
    } catch {
      // ignore invalid symbol
    }
  }

  public enqueueTask(task: QueueTask): void {
    if (this.stopped) return;
    if (this.queuedKeys.has(task.key)) return;
    this.queuedKeys.add(task.key);
    this.queue.push(task);
    this.scheduleQueueDrain();
  }

  /**
   * Explicit manual sweep (never called on startup or in background timers).
   */
  public sweepChangedArchivesAsync(reason = 'manual'): Promise<number> {
    if (this.stopped) return Promise.resolve(0);
    if (this.activeSweepPromise) return this.activeSweepPromise;
    this.activeSweepPromise = this.runSweepChangedArchivesAsync(reason).finally(() => {
      this.activeSweepPromise = null;
    });
    return this.activeSweepPromise;
  }

  private async runSweepChangedArchivesAsync(reason: string): Promise<number> {
    if (this.stopped) return 0;
    this.sweeping = true;
    let enqueued = 0;
    const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));

    try {
      this.archive.init();
      if (this.kb) {
        // Only runs when explicitly triggered by manual API
        await this.archive.hydrateExistingRepositoryAsync({
          store: this.store,
          vault: this.vault,
          kb: this.kb,
          getCompanyIntel: this.getCompanyIntel,
          onlyMissingOnStartup: true,
        });
      }
      const watermarks = this.archive.getAllWatermarks();

      const intelDirs: Array<{ dir: string; prefix: 'ss' | 'na' }> = [
        { dir: resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'sharesansar-raw'), prefix: 'ss' },
        { dir: resolveSafeArchivePath(this.dataDir, 'knowledge-archive', 'nepsealpha-raw'), prefix: 'na' },
      ];

      for (const src of intelDirs) {
        if (this.stopped) break;
        if (!fs.existsSync(src.dir)) continue;
        const entries = await fsp.readdir(src.dir, { withFileTypes: true });
        for (let i = 0; i < entries.length; i++) {
          if (this.stopped) break;
          const entry = entries[i];
          if (!entry.isDirectory()) continue;
          try {
            const sym = sanitizeSymbolForPath(entry.name);
            const fullDir = path.join(src.dir, entry.name);
            const newestMtime = await this.getMaxChildMtimeAsync(fullDir);
            const wmKey = `${src.prefix}:${sym}`;
            const prevMtime = watermarks.get(wmKey);
            if (prevMtime === undefined) {
              const portal = src.prefix === 'ss' ? 'sharesansar' : 'nepsealpha';
              const alreadyIndexed =
                this.archive.hasIndexedPortalDocs(sym, portal) ||
                (src.prefix === 'na' && this.archive.hasIndexedPortalDocs(sym, 'sharesansar'));
              if (alreadyIndexed) {
                this.archive.setWatermark(wmKey, newestMtime);
                continue;
              }
            }
            if (prevMtime === undefined || newestMtime > prevMtime + 1) {
              this.enqueueTask({
                kind: 'company',
                key: `company:${sym}`,
                symbol: sym,
                mtimeMs: newestMtime,
              });
              enqueued++;
            }
          } catch {
            // ignore bad symbol folder
          }
          if ((i + 1) % 20 === 0) {
            await yieldTick();
          }
        }
      }

      const fundDir = resolveSafeArchivePath(this.dataDir, 'fundamentals');
      if (!this.stopped && fs.existsSync(fundDir)) {
        const files = await fsp.readdir(fundDir, { withFileTypes: true });
        for (let i = 0; i < files.length; i++) {
          if (this.stopped) break;
          const f = files[i];
          if (!f.isFile() || !f.name.endsWith('.json')) continue;
          try {
            const sym = sanitizeSymbolForPath(f.name.replace(/\.json$/i, ''));
            const st = await fsp.stat(path.join(fundDir, f.name));
            const wmKey = `ledger:${sym}`;
            const prevMtime = watermarks.get(wmKey);
            if (prevMtime === undefined && this.archive.hasIndexedFinancials(sym)) {
              this.archive.setWatermark(wmKey, st.mtimeMs);
              continue;
            }
            if (prevMtime === undefined || st.mtimeMs > prevMtime + 1) {
              this.enqueueTask({
                kind: 'ledger',
                key: `ledger:${sym}`,
                symbol: sym,
                mtimeMs: st.mtimeMs,
              });
              enqueued++;
            }
          } catch {
            // ignore non-symbol JSONs
          }
          if ((i + 1) % 25 === 0) {
            await yieldTick();
          }
        }
      }

      this.lastSweepAt = new Date().toISOString();
      if (enqueued > 0) {
        this.pendingSweepReason = reason;
      }
      return enqueued;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return enqueued;
    } finally {
      this.sweeping = false;
    }
  }

  private async getMaxChildMtimeAsync(dirPath: string): Promise<number> {
    const dirStat = await fsp.stat(dirPath);
    let maxMtime = dirStat.mtimeMs;
    const files = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const f of files) {
      if (!f.isFile()) continue;
      try {
        const st = await fsp.stat(path.join(dirPath, f.name));
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      } catch {
        // ignore transient file vanish
      }
    }
    return maxMtime;
  }

  private scheduleQueueDrain(): void {
    if (this.stopped || this.processingQueue || this.queueTimer || this.queue.length === 0) {
      return;
    }
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null;
      void this.drainQueueAsync();
    }, this.itemDelayMs);
    this.queueTimer.unref?.();
  }

  public async drainQueueAsync(): Promise<number> {
    if (this.stopped || this.processingQueue) return 0;
    this.processingQueue = true;
    let updatedTotal = 0;

    try {
      while (!this.stopped && this.queue.length > 0) {
        const task = this.queue.shift()!;
        this.queuedKeys.delete(task.key);

        try {
          if (task.kind === 'company') {
            updatedTotal += await this.runSingleSymbolBrowseSync(task.symbol, true);
          } else if (task.kind === 'ledger') {
            this.vault.initIfNeeded();
            const ledger = this.vault.getCompanyLedger(task.symbol);
            if (ledger) {
              updatedTotal += this.archive.syncLedgerBatchToArchive([ledger]);
            }
            const ledgerPath = resolveSafeArchivePath(
              this.dataDir,
              'fundamentals',
              `${task.symbol}.json`
            );
            if (fs.existsSync(ledgerPath)) {
              const st = await fsp.stat(ledgerPath);
              this.archive.setWatermark(`ledger:${task.symbol}`, st.mtimeMs);
            }
          } else if (task.kind === 'market') {
            const dates = this.store.getDates();
            const latest = dates[dates.length - 1];
            if (latest) {
              const rows = this.store.getDayPrices(latest, false);
              updatedTotal += this.archive.syncMarketCatalogToArchive(rows);
              this.resolver.refreshCatalog(this.store, this.vault);
            }
            if (task.mtimeMs !== undefined) {
              this.archive.setWatermark('market:csv', task.mtimeMs);
            }
          }
        } catch (err) {
          this.lastError = err instanceof Error ? err.message : String(err);
        }

        if (this.queue.length > 0 && !this.stopped) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, this.itemDelayMs);
            t.unref?.();
          });
        }
      }

      if (updatedTotal > 0) {
        this.processedUpdates += updatedTotal;
        this.lastUpdatedAt = new Date().toISOString();
        this.onArchiveUpdated?.({
          reason: this.pendingSweepReason || 'manual_queue',
          updatedCount: updatedTotal,
        });
      }
      return updatedTotal;
    } finally {
      this.processingQueue = false;
      if (!this.stopped && this.queue.length > 0) {
        this.scheduleQueueDrain();
      }
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.queueTimer) {
      clearTimeout(this.queueTimer);
      this.queueTimer = null;
    }
  }
}
