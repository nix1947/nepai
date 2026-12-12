import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type { CompanyFinancialSnapshot } from '../server/financialScraper.ts';
import {
  buildBrokerMapForSession,
  computeBrokersForSession,
  computeSingleSessionStockSummaries,
} from '../server/floorSheet/floorSheetAnalytics.ts';
import { FloorSheetStore } from '../server/floorSheet/floorSheetStore.ts';
import {
  FundamentalVault,
  ingestShareSansarHistoricalBackfill,
  normalizeCachedAuditRecord,
  normalizeShareSansarSnapshot,
} from '../server/fundamental/fundamentalVault.ts';
import { MarketStore, isValidDateStr } from '../server/marketStore.ts';
import { Phase5ArchiveStore } from '../server/phase5/archiveStore.ts';
import { getAppDb, countTableRows, closeAppDb } from '../server/db/bootstrap.ts';
import { createRepositories } from '../server/db/repositories/index.ts';
import type { StoredCompactIntradayTick, StoredPaperData } from '../server/db/repositories/liveTradingRepository.ts';
import type { ResearchCacheEntryRow } from '../server/db/repositories/cacheSchedulerRepository.ts';
import {
  DEFAULT_BROKER_CLASSIFICATION_CONFIG,
  type BrokerStockPosition,
  type FloorSheetSessionFile,
  type StockFloorSheetSummaryRow,
} from '../src/types/floorSheet.ts';
import type {
  CompanyKnowledgeBaseEntry,
  CorporateActionRecord,
  LockInEventRecord,
  RegulatoryKbNotice,
} from '../src/types/fundamental.ts';
import type {
  MacroResearchResponse,
  SchedulerConfig,
  SchedulerLogEntry,
  StockResearchResponse,
} from '../src/types/market.ts';
import type {
  KnowledgeBaseCompanyMetadata,
  ValuationHistorySnapshot,
} from '../src/types/valuation.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export interface MigrationReport {
  dbPath: string;
  marketDatesImported: number;
  marketRowsImported: number;
  indicatorsComputed: number;
  todayPriceSnapshotsImported: number;
  floorsheetSessionsImported: number;
  floorsheetContractsImported: number;
  floorsheetSummariesComputed: number;
  financialSnapshotsImported: number;
  vaultLedgersImported: number;
  vaultStatementsImported: number;
  regulatoryNoticesImported: number;
  companyIntelImported: number;
  valuationCompaniesImported: number;
  valuationFyRecordsImported: number;
  regulatoryArchiveDocsImported: number;
  phase5CompaniesImported: number;
  phase5SourceDocsImported: number;
  intradayTicksImported: number;
  paperTradingImported: boolean;
  auditsImported: number;
  researchCacheImported: number;
  schedulerLogsImported: number;
  durationMs: number;
}

export function migrateAllToSqlite(options?: {
  projectRoot?: string;
  dataDir?: string;
  verify?: boolean;
}): MigrationReport {
  const started = Date.now();
  const projectRoot = path.resolve(options?.projectRoot || process.cwd());
  const dataDir = path.resolve(
    options?.dataDir || process.env.NEPSE_DATA || path.join(projectRoot, 'data')
  );
  const financialDir = path.resolve(
    process.env.NEPSE_FINANCIAL_DIR || path.join(projectRoot, 'financial')
  );
  const regArchiveDir = path.resolve(projectRoot, 'regulatory-archive');

  const db = getAppDb(dataDir);
  const repos = createRepositories(db);

  // 1. Market CSVs -> daily_prices + daily_market_aggregates + daily_symbol_indicators
  const marketStore = new MarketStore(dataDir);
  const csvDates = fs.existsSync(dataDir)
    ? fs
        .readdirSync(dataDir)
        .filter((f) => f.endsWith('.csv') && isValidDateStr(f.slice(0, -4)))
        .map((f) => f.slice(0, -4))
        .sort()
    : [];

  let marketRowsImported = 0;
  for (const d of csvDates) {
    const csvPath = path.join(dataDir, `${d}.csv`);
    const raw = fs.readFileSync(csvPath, 'utf8');
    const rows = marketStore.parseCsvContent(raw, d);
    if (rows.length > 0) {
      marketRowsImported += repos.market.upsertDayPrices(d, rows, {
        skipIndicatorUpdate: true,
        skipBump: true,
      });
    }
  }
  const indicatorsComputed = repos.market.recomputeAllIndicators();
  if (csvDates.length > 0) {
    db.bumpMetaVersion('market');
  }

  // 1b. today-price/*.json.gz -> today_price_snapshots
  let todayPriceSnapshotsImported = 0;
  const todayPriceDir = path.join(dataDir, 'today-price');
  if (fs.existsSync(todayPriceDir)) {
    const gzFiles = fs.readdirSync(todayPriceDir).filter((f) => f.endsWith('.json.gz')).sort();
    for (const f of gzFiles) {
      try {
        const raw = zlib.gunzipSync(fs.readFileSync(path.join(todayPriceDir, f))).toString('utf8');
        const parsed = JSON.parse(raw);
        if (parsed?.businessDate && Array.isArray(parsed.rows)) {
          repos.market.saveTodayPriceSnapshot({
            businessDate: parsed.businessDate,
            fetchedAt: parsed.fetchedAt || new Date().toISOString(),
            source: parsed.source || 'nepse_official',
            sourceUrl: parsed.sourceUrl ?? null,
            marketStatus: parsed.marketStatus || 'CLOSE',
            totalMarketCapNpr: parsed.totalMarketCapNpr ?? null,
            rowCount: Number(parsed.rowCount ?? parsed.rows.length),
            rows: parsed.rows,
          });
          todayPriceSnapshotsImported++;
        }
      } catch {
        // skip corrupt gz archive
      }
    }
  }

  // 1c. market-cap-latest.json -> app_kv_meta
  const marketCapLatest = readJsonSafe<Record<string, unknown>>(
    path.join(dataDir, 'market-cap-latest.json')
  );
  if (marketCapLatest) {
    db.setMetaValue('market-cap-latest', marketCapLatest);
  }

  // 2. FloorSheet sessions, logs, alerts, market memory + precomputed summaries
  const fsDir = path.join(dataDir, 'floorsheet');
  const fsStore = new FloorSheetStore(dataDir);
  const fsDates = fsStore.getAvailableDates();
  let floorsheetContractsImported = 0;
  let floorsheetSummariesComputed = 0;

  const priorSessionsBySymbol = new Map<string, Array<{ nas: number; bsi: number }>>();
  let prevMetricsBySymbol: Map<string, { top5BuyerPct: number; buyerHHI: number }> | undefined;
  let prevSession: FloorSheetSessionFile | null = null;

  for (const d of fsDates) {
    const sess = fsStore.loadSession(d);
    if (!sess) continue;
    repos.floorSheet.upsertSession(sess, { skipBump: true });
    floorsheetContractsImported += sess.contracts.length;

    // Precompute & store stock and broker summaries in SQLite
    const computedStocks = computeSingleSessionStockSummaries({
      session: sess,
      prevSessionMetricsBySymbol: prevMetricsBySymbol,
      priorSessionsBySymbol,
      store: marketStore,
    });
    const brokerRows = computeBrokersForSession(
      sess,
      prevSession,
      DEFAULT_BROKER_CLASSIFICATION_CONFIG
    );
    const brokerAccMap = buildBrokerMapForSession(sess.contracts);
    const positionsByBroker = new Map<string, BrokerStockPosition[]>();
    for (const [bId, acc] of brokerAccMap.entries()) {
      const positions: BrokerStockPosition[] = [];
      for (const [sym, s] of acc.stocks.entries()) {
        const turn = s.buyValue + s.sellValue;
        const netVal = round2(s.buyValue - s.sellValue);
        positions.push({
          symbol: sym,
          buyQty: s.buyQty,
          buyValue: round2(s.buyValue),
          sellQty: s.sellQty,
          sellValue: round2(s.sellValue),
          netQty: s.buyQty - s.sellQty,
          netValue: netVal,
          txCount: s.txIds.size,
          avgBuyPrice: s.buyQty > 0 ? round2(s.buyValue / s.buyQty) : null,
          avgSellPrice: s.sellQty > 0 ? round2(s.sellValue / s.sellQty) : null,
          netImbalancePct: turn > 0 ? round2((netVal / turn) * 100) : null,
        });
      }
      positions.sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue));
      positionsByBroker.set(bId, positions);
    }

    repos.floorSheet.saveSessionComputedSummaries({
      tradingDate: d,
      stockRows: computedStocks.rows,
      largeContractsBySymbol: computedStocks.largeContractsBySymbol,
      repeatedBrokersBySymbol: computedStocks.repeatedBrokersBySymbol,
      brokerRows,
      positionsByBroker,
    });
    floorsheetSummariesComputed += computedStocks.rows.length;

    const nextPrev = new Map<string, { top5BuyerPct: number; buyerHHI: number }>();
    for (const r of computedStocks.rows) {
      nextPrev.set(r.symbol, {
        top5BuyerPct: r.concentration.top5BuyerPct,
        buyerHHI: r.concentration.buyerHHI,
      });
      const arr = priorSessionsBySymbol.get(r.symbol) ?? [];
      arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
      priorSessionsBySymbol.set(r.symbol, arr);
    }
    prevMetricsBySymbol = nextPrev;
    prevSession = sess;
  }
  if (fsDates.length > 0) {
    db.bumpMetaVersion('floorsheet');
  }

  const fsLogs = readJsonSafe<Array<Record<string, unknown>>>(path.join(fsDir, 'collection-log.json'));
  if (Array.isArray(fsLogs)) {
    db.setMetaValue('floorsheet_collection_logs_full', fsLogs);
    for (const entry of fsLogs) {
      if (entry?.id) {
        repos.floorSheet.appendCollectionLog(entry as unknown as SchedulerLogEntry);
      }
    }
  }
  const alertsHistRaw = readJsonSafe<
    | Array<{ id: string; tradingDate?: string; symbol?: string; detectedAt?: string }>
    | {
        rules?: unknown[];
        history?: Array<{ id: string; tradingDate?: string; symbol?: string; detectedAt?: string }>;
      }
  >(path.join(fsDir, 'alerts-history.json'));
  if (alertsHistRaw) {
    if (Array.isArray(alertsHistRaw)) {
      repos.floorSheet.replaceAlerts(
        'phase1',
        alertsHistRaw.map((a) => ({
          ...a,
          tradingDate: a.tradingDate || '',
          createdAt: a.detectedAt || new Date().toISOString(),
        }))
      );
    } else {
      if (Array.isArray(alertsHistRaw.rules)) {
        db.setMetaValue('floorsheet_phase1_alert_rules', alertsHistRaw.rules);
      }
      if (Array.isArray(alertsHistRaw.history)) {
        repos.floorSheet.replaceAlerts(
          'phase1',
          alertsHistRaw.history.map((a) => ({
            ...a,
            tradingDate: a.tradingDate || '',
            createdAt: a.detectedAt || new Date().toISOString(),
          }))
        );
      }
    }
  }
  const phase2AlertsRaw = readJsonSafe<
    | Array<{ id: string; tradingDate?: string; symbol?: string; createdAt?: string }>
    | {
        version?: number;
        updatedAt?: string;
        alerts?: Array<{ id: string; tradingDate?: string; symbol?: string; createdAt?: string }>;
      }
  >(path.join(fsDir, 'phase2-alerts.json'));
  if (phase2AlertsRaw) {
    const list = Array.isArray(phase2AlertsRaw)
      ? phase2AlertsRaw
      : Array.isArray(phase2AlertsRaw.alerts)
        ? phase2AlertsRaw.alerts
        : [];
    if (!Array.isArray(phase2AlertsRaw) && phase2AlertsRaw.updatedAt) {
      db.setMetaValue('floorsheet_phase2_alerts_meta', {
        version: phase2AlertsRaw.version ?? 1,
        updatedAt: phase2AlertsRaw.updatedAt,
      });
    }
    repos.floorSheet.replaceAlerts(
      'phase2',
      list.map((a) => ({
        ...a,
        tradingDate: a.tradingDate || '',
      }))
    );
  }
  const marketMemory = readJsonSafe<Record<string, unknown>>(path.join(fsDir, 'market-memory.json'));
  if (marketMemory) {
    repos.floorSheet.saveMarketMemory(marketMemory, 'default');
  }

  // 3. Fundamental audits, macro snapshot, research AI cache, scheduler
  let auditsImported = 0;
  const intelAudits = readJsonSafe<Record<string, StockResearchResponse>>(
    path.join(dataDir, '.fundamental-intel.json')
  );
  if (intelAudits && typeof intelAudits === 'object') {
    const list = Object.values(intelAudits).filter((a) => a && typeof a.symbol === 'string');
    repos.cacheScheduler.upsertFundamentalAuditsBatch(list);
    auditsImported = list.length;
  }

  const macroSnap = readJsonSafe<MacroResearchResponse>(
    path.join(dataDir, '.macro-rates-cache.json')
  );
  if (macroSnap) {
    repos.cacheScheduler.saveMacroSnapshot(macroSnap, 'latest');
  }

  let researchCacheImported = 0;
  const rawResCache = readJsonSafe<{
    macro?: Record<string, { expiresAt: number; savedAt: string; searchedDate?: string; data: unknown }>;
    stock?: Record<string, { expiresAt: number; savedAt: string; searchedDate?: string; data: unknown }>;
  }>(path.join(dataDir, '.research-cache.json'));
  if (rawResCache) {
    const batch: ResearchCacheEntryRow[] = [];
    for (const [k, v] of Object.entries(rawResCache.macro || {})) {
      if (v?.data) {
        batch.push({
          cacheKey: k,
          kind: 'macro',
          symbol: null,
          searchedDate: v.searchedDate ?? null,
          expiresAt: Number(v.expiresAt || 0),
          savedAt: v.savedAt || new Date().toISOString(),
          data: v.data,
        });
      }
    }
    for (const [k, v] of Object.entries(rawResCache.stock || {})) {
      if (v?.data) {
        const parts = k.split(':');
        batch.push({
          cacheKey: k,
          kind: 'stock',
          symbol: parts[1] ? parts[1].toUpperCase() : null,
          searchedDate: v.searchedDate ?? null,
          expiresAt: Number(v.expiresAt || 0),
          savedAt: v.savedAt || new Date().toISOString(),
          data: v.data,
        });
      }
    }
    repos.cacheScheduler.upsertResearchCacheBatch(batch);
    researchCacheImported = batch.length;
  }

  let schedulerLogsImported = 0;
  const schedRaw = readJsonSafe<{
    config?: SchedulerConfig;
    history?: SchedulerLogEntry[];
    lastKbCrawlDate?: string | null;
    lastGitHubPushDate?: string | null;
    lastGitHubPushAt?: string | null;
  }>(path.join(dataDir, 'scheduler.json'));
  if (schedRaw?.config) {
    repos.cacheScheduler.saveSchedulerState({
      config: schedRaw.config,
      lastKbCrawlDate: schedRaw.lastKbCrawlDate ?? null,
      lastGitHubPushDate: schedRaw.lastGitHubPushDate ?? null,
      lastGitHubPushAt: schedRaw.lastGitHubPushAt ?? null,
    });
  }
  if (Array.isArray(schedRaw?.history)) {
    const validLogs = schedRaw.history.filter((l) => l && typeof l.id === 'string');
    repos.cacheScheduler.upsertSchedulerLogsBatch(validLogs);
    schedulerLogsImported = validLogs.length;
  }

  // 4. Financial snapshots + Fundamental Vault ledgers + monitor state
  let financialSnapshotsImported = 0;
  const finDir = path.join(dataDir, 'financial');
  if (fs.existsSync(finDir)) {
    const files = fs.readdirSync(finDir).filter((f) => f.endsWith('.json'));
    for (const f of files) {
      const snap = readJsonSafe<CompanyFinancialSnapshot>(path.join(finDir, f));
      if (snap?.symbol && Array.isArray(snap.tabs)) {
        repos.fundamentals.upsertFinancialSnapshot(snap);
        financialSnapshotsImported++;
      }
    }
  }

  const vault = new FundamentalVault(dataDir);
  vault.initIfNeeded();
  const ledgers = vault.getAllLedgers();
  let vaultStatementsImported = 0;
  for (const ledger of ledgers) {
    repos.fundamentals.upsertLedger(ledger);
    vaultStatementsImported += ledger.records.length;
  }

  const vaultDir = path.join(finDir, 'vault');
  const monitorState = readJsonSafe<Record<string, unknown>>(path.join(vaultDir, 'monitor-state.json'));
  if (monitorState) {
    repos.fundamentals.setMonitorState('monitor_state', monitorState);
  }
  const livePolicyIntel = readJsonSafe<Record<string, unknown>>(path.join(vaultDir, 'live-policy-intel.json'));
  if (livePolicyIntel) {
    repos.fundamentals.setMonitorState('live_policy_intel', livePolicyIntel);
  }
  const annualDeepDive = readJsonSafe<Record<string, unknown>>(path.join(vaultDir, 'annual-deep-dive-cache.json'));
  if (annualDeepDive) {
    repos.fundamentals.setMonitorState('annual_deep_dive_cache', annualDeepDive);
  }

  // 5. Regulatory KB
  let regulatoryNoticesImported = 0;
  const regKbRaw = readJsonSafe<{
    notices?: RegulatoryKbNotice[];
    companies?: Record<string, CompanyKnowledgeBaseEntry>;
    corporateActions?: CorporateActionRecord[];
    lockInEvents?: LockInEventRecord[];
    agencyLastFetch?: Record<string, string>;
    lastHarvestAt?: string | null;
    lastDailyCrawlDate?: string | null;
    dailySearchDates?: Record<string, string>;
  }>(path.join(vaultDir, 'regulatory-kb.json'));
  if (regKbRaw) {
    if (Array.isArray(regKbRaw.notices)) {
      repos.fundamentals.upsertRegulatoryNotices(regKbRaw.notices);
      regulatoryNoticesImported = regKbRaw.notices.length;
    }
    if (regKbRaw.companies && typeof regKbRaw.companies === 'object') {
      repos.fundamentals.upsertCompanyKbEntries(Object.values(regKbRaw.companies));
    }
    if (Array.isArray(regKbRaw.corporateActions)) {
      repos.fundamentals.upsertCorporateActions(regKbRaw.corporateActions);
    }
    if (Array.isArray(regKbRaw.lockInEvents)) {
      repos.fundamentals.upsertLockInEvents(regKbRaw.lockInEvents);
    }
    repos.fundamentals.setMonitorState('regulatory_kb_meta', {
      agencyLastFetch: regKbRaw.agencyLastFetch || {},
      lastHarvestAt: regKbRaw.lastHarvestAt ?? null,
      lastDailyCrawlDate: regKbRaw.lastDailyCrawlDate ?? null,
      dailySearchDates: regKbRaw.dailySearchDates || {},
    });
  }

  // 6. Knowledge Archive + Company Intel snapshots
  const kaDir = path.join(dataDir, 'knowledge-archive');
  let companyIntelImported = 0;
  if (fs.existsSync(kaDir)) {
    const kaManifest = readJsonSafe<
      Record<
        string,
        {
          docId: string;
          symbol: string;
          docType: string;
          title: string;
          sourceUrl?: string | null;
          sha256?: string | null;
          archivedAt?: string;
        }
      >
    >(path.join(kaDir, 'manifest.json'));
    if (kaManifest && typeof kaManifest === 'object') {
      const docs = Object.values(kaManifest)
        .filter((d) => d && typeof d.docId === 'string')
        .map((d) => ({
          docId: d.docId,
          symbol: d.symbol || 'MARKET',
          docType: d.docType || 'unknown',
          title: d.title || d.docId,
          sourceUrl: d.sourceUrl ?? null,
          sha256: d.sha256 ?? null,
          archivedAt: d.archivedAt || new Date().toISOString(),
          payload: d as unknown as Record<string, unknown>,
        }));
      repos.fundamentals.upsertKnowledgeArchiveManifest(docs);
    }

    for (const [fn, key] of [
      ['.sitemap-cache.json', 'sitemap_cache'],
      ['.daily-cursor.json', 'daily_cursor'],
      ['company-intel-index.json', 'company_intel_index'],
    ] as const) {
      const obj = readJsonSafe<unknown>(path.join(kaDir, fn));
      if (obj) repos.fundamentals.setArchiveMisc(key, obj);
    }

    const intelMap = new Map<
      string,
      { shareSansar?: unknown; articlesCache?: unknown; nepseAlpha?: unknown; distilled?: unknown }
    >();
    const ssRawDir = path.join(kaDir, 'sharesansar-raw');
    if (fs.existsSync(ssRawDir)) {
      for (const entry of fs.readdirSync(ssRawDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sym = entry.name.toUpperCase();
        const cur = intelMap.get(sym) ?? {};
        const feed = readJsonSafe<unknown>(path.join(ssRawDir, entry.name, 'company-feed.json'));
        const arts = readJsonSafe<unknown>(path.join(ssRawDir, entry.name, 'company-articles.json'));
        const dist = readJsonSafe<unknown>(
          path.join(ssRawDir, entry.name, 'company-news.distilled.json')
        );
        const histQ = readJsonSafe<unknown>(
          path.join(ssRawDir, entry.name, 'historical-quarters.json')
        );
        if (feed) cur.shareSansar = feed;
        if (arts) cur.articlesCache = arts;
        if (dist) cur.distilled = dist;
        if (histQ && Array.isArray((histQ as { records?: unknown[] }).records)) {
          // Ensure historical-quarters JSON also exists cleanly inside fundamental statements
          ingestShareSansarHistoricalBackfill(
            vault,
            histQ as Parameters<typeof ingestShareSansarHistoricalBackfill>[1]
          );
          repos.fundamentals.setArchiveMisc(`historical_quarters:${sym}`, histQ);
        }
        intelMap.set(sym, cur);
      }
    }
    const naRawDir = path.join(kaDir, 'nepsealpha-raw');
    if (fs.existsSync(naRawDir)) {
      for (const entry of fs.readdirSync(naRawDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sym = entry.name.toUpperCase();
        const cur = intelMap.get(sym) ?? {};
        const na = readJsonSafe<unknown>(path.join(naRawDir, entry.name, 'nepsealpha-intel.json'));
        if (na) cur.nepseAlpha = na;
        intelMap.set(sym, cur);
      }
    }
    for (const [sym, patch] of intelMap.entries()) {
      repos.fundamentals.upsertCompanyIntel(sym, patch);
      companyIntelImported++;
    }
  }

  // 7. Valuation KB (`financial/<SYMBOL>/` + `index/` + `staging/` + `archive/manifest.json`)
  let valuationCompaniesImported = 0;
  let valuationFyRecordsImported = 0;
  if (fs.existsSync(financialDir)) {
    const entries = fs.readdirSync(financialDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (['index', 'archive', 'staging'].includes(entry.name)) continue;
      const symDir = path.join(financialDir, entry.name);
      const meta = readJsonSafe<KnowledgeBaseCompanyMetadata>(path.join(symDir, 'metadata.json'));
      if (!meta?.symbol) continue;
      repos.knowledgeValuation.upsertCompanyMetadata(meta);
      valuationCompaniesImported++;

      const valHist = readJsonSafe<ValuationHistorySnapshot[]>(
        path.join(symDir, 'knowledge_base', 'valuation_history.json')
      );
      if (Array.isArray(valHist)) {
        for (const snap of valHist) {
          if (snap?.date && snap?.fiscalYear) {
            repos.knowledgeValuation.upsertValuationSnapshot(
              meta.symbol,
              `${snap.date}:${snap.fiscalYear}`,
              snap
            );
          }
        }
      }

      const subDirs = fs.readdirSync(symDir, { withFileTypes: true });
      for (const sd of subDirs) {
        if (!sd.isDirectory() || !sd.name.startsWith('FY_')) continue;
        const fyDir = path.join(symDir, sd.name);
        const summary = readJsonSafe<{ fiscalYear?: string }>(path.join(fyDir, 'financial_summary.json'));
        const fiscalYear = summary?.fiscalYear || sd.name.slice(3).replace(/_/g, '/');
        const valuation = readJsonSafe<unknown>(path.join(fyDir, 'valuation_inputs.json'));
        const statements = readJsonSafe<unknown>(path.join(fyDir, 'financial_statements.json'));
        const sources = readJsonSafe<unknown>(path.join(fyDir, 'source_references.json'));
        const intelPath = path.join(fyDir, 'annual_report_intelligence.md');
        const markdownNote = fs.existsSync(intelPath) ? fs.readFileSync(intelPath, 'utf8') : null;
        repos.knowledgeValuation.upsertFyRecord({
          symbol: meta.symbol,
          fiscalYear,
          fySlug: sd.name.slice(3),
          summary,
          valuation,
          statements,
          intelligence: null,
          sources,
          markdownNote,
          updatedAt: new Date().toISOString(),
        });
        valuationFyRecordsImported++;
      }

      // Store symbol-level misc KB artifacts (latest_research_verdict, regulatory_profile, cumulative history)
      const latestVerdict = readJsonSafe<unknown>(
        path.join(symDir, 'knowledge_base', 'latest_research_verdict.json')
      );
      if (latestVerdict) {
        repos.knowledgeValuation.setRegistryState(`verdict:${meta.symbol.toUpperCase()}`, latestVerdict);
      }
      const regProf = readJsonSafe<unknown>(
        path.join(symDir, 'REGULATORY', 'regulatory_profile.json')
      );
      if (regProf) {
        repos.knowledgeValuation.setRegistryState(`reg_profile:${meta.symbol.toUpperCase()}`, regProf);
      }
    }

    for (const [rel, key] of [
      ['index/company_registry.json', 'company_registry'],
      ['index/report_registry.json', 'report_registry'],
      ['index/screening_index.json', 'screening_index'],
      ['index/post_fy_monitor_entries.json', 'post_fy_monitor_entries'],
      ['archive/manifest.json', 'archive_manifest'],
      ['staging/execution_status.json', 'execution_status'],
      ['staging/discovery_registry.json', 'discovery_registry'],
      ['staging/failed_jobs.json', 'failed_jobs'],
    ] as const) {
      const obj = readJsonSafe<unknown>(path.join(financialDir, rel));
      if (obj) {
        repos.knowledgeValuation.setRegistryState(key, obj);
      }
    }
  }

  // 8. Phase 4 Regulatory Archive (`regulatory-archive/`)
  let regulatoryArchiveDocsImported = 0;
  if (fs.existsSync(regArchiveDir)) {
    const distilled = readJsonSafe<{
      documents?: Array<{
        docId: string;
        agencyCode: string;
        publishedDateAd?: string | null;
        scores?: { marketImpactScore?: number };
        englishTitle?: string;
        lastUpdatedAt?: string;
      }>;
      opportunities?: unknown[];
      generatedAt?: string;
      registryUpdatedAt?: string | null;
      documentCount?: number;
    }>(path.join(regArchiveDir, 'metadata', 'distilled-intelligence.json'));

    if (distilled?.documents && Array.isArray(distilled.documents)) {
      repos.knowledgeValuation.upsertRegulatoryArchiveDocs(
        distilled.documents.map((d) => ({
          docId: d.docId,
          agencyCode: d.agencyCode || 'UNKNOWN',
          publishedDateAd: d.publishedDateAd ?? null,
          marketImpactScore: d.scores?.marketImpactScore ?? null,
          title: d.englishTitle || d.docId,
          payload: d as unknown as Record<string, unknown>,
          updatedAt: d.lastUpdatedAt || new Date().toISOString(),
        }))
      );
      regulatoryArchiveDocsImported = distilled.documents.length;
      if (Array.isArray(distilled.opportunities)) {
        repos.knowledgeValuation.setRegistryState('regulatory_opportunities_cache', {
          generatedAt: distilled.generatedAt,
          registryUpdatedAt: distilled.registryUpdatedAt,
          documentCount: distilled.documentCount,
          opportunities: distilled.opportunities,
        });
      }
    }

    const runHist = readJsonSafe<Array<{ runId?: string; reportDate?: string; startedAt?: string }>>(
      path.join(regArchiveDir, 'metadata', 'daily-run-history.json')
    );
    if (Array.isArray(runHist)) {
      repos.knowledgeValuation.upsertRegulatoryRunHistory(
        runHist
          .filter((r) => r && r.runId)
          .map((r) => ({
            runId: String(r.runId),
            reportDate: r.reportDate || '',
            startedAt: r.startedAt || '',
            payload: r,
          }))
      );
    }

    const dailyReportsRoot = path.join(regArchiveDir, 'daily-reports');
    if (fs.existsSync(dailyReportsRoot)) {
      const walk = (dir: string, depth: number) => {
        if (depth > 3) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full, depth + 1);
          else if (entry.isFile() && entry.name.endsWith('.json')) {
            const raw = readJsonSafe<{
              report_date?: string;
              generated_at?: string;
              headline?: string;
              markdown_summary?: string;
            }>(full);
            if (raw?.report_date) {
              repos.knowledgeValuation.upsertRegulatoryDailyReport({
                reportDate: raw.report_date,
                generatedAt: raw.generated_at || new Date().toISOString(),
                headline: raw.headline ?? null,
                markdownContent: raw.markdown_summary ?? null,
                payload: raw as unknown as Record<string, unknown>,
              });
            }
          }
        }
      };
      walk(dailyReportsRoot, 0);
    }
  }

  // 9. Live Intraday, Paper Trading, Signal Ledger, Setup Ledger
  let intradayTicksImported = 0;
  let paperTradingImported = false;
  const liveDir = path.join(dataDir, 'live-intraday');
  if (fs.existsSync(liveDir)) {
    const tickFiles = fs
      .readdirSync(liveDir)
      .filter((f) => f.startsWith('ticks-') && f.endsWith('.jsonl'))
      .sort();
    for (const f of tickFiles) {
      const lines = fs
        .readFileSync(path.join(liveDir, f), 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0);
      const batch: StoredCompactIntradayTick[] = [];
      for (const line of lines) {
        try {
          const tick = JSON.parse(line) as StoredCompactIntradayTick;
          if (tick?.timestamp && tick?.tradingDate && tick?.stocks) {
            batch.push(tick);
          }
        } catch {
          // skip corrupt tick line
        }
      }
      repos.liveTrading.appendTicksBatch(batch);
      intradayTicksImported += batch.length;
    }

    for (const [fn, key] of [
      ['last-session.json', 'last-session'],
      ['alerts-state.json', 'alerts-state'],
      ['setup-ledger.json', 'setup-ledger'],
    ] as const) {
      const obj = readJsonSafe<unknown>(path.join(liveDir, fn));
      if (obj) repos.liveTrading.setIntradayKvState(key, obj);
    }

    const paperRaw = readJsonSafe<StoredPaperData>(path.join(liveDir, 'paper-trading.json'));
    if (paperRaw?.riskConfig) {
      repos.liveTrading.savePaperAccount(paperRaw, 'default');
      paperTradingImported = true;
    }

    const sigRaw = readJsonSafe<
      Array<{
        id: string;
        timestamp: string;
        tradingDate: string;
        symbol: string;
        category: string;
        entryPrice: number;
        score: number;
      }>
    >(path.join(liveDir, 'signal-ledger.json'));
    if (Array.isArray(sigRaw)) {
      repos.liveTrading.upsertSignalLedgerBatch(
        sigRaw.filter((s) => s?.id && s?.symbol && s?.tradingDate && s?.category)
      );
    }
  }

  // 10. Phase 5 Unified Archive (import legacy phase5-intel.sqlite if present, else hydrate if empty)
  const phase5Store = new Phase5ArchiveStore(dataDir);
  phase5Store.init();
  const phase5Before = phase5Store.getDashboardCounts();
  if (phase5Before.companiesTracked === 0 && csvDates.length > 0) {
    phase5Store.hydrateFromExistingRepository({
      store: marketStore,
      vault,
      kb: null,
    });
  }
  const phase5After = phase5Store.getDashboardCounts();

  db.checkpointWal();

  const report: MigrationReport = {
    dbPath: db.location,
    marketDatesImported: csvDates.length,
    marketRowsImported,
    indicatorsComputed,
    todayPriceSnapshotsImported,
    floorsheetSessionsImported: fsDates.length,
    floorsheetContractsImported,
    floorsheetSummariesComputed,
    financialSnapshotsImported,
    vaultLedgersImported: ledgers.length,
    vaultStatementsImported,
    regulatoryNoticesImported,
    companyIntelImported,
    valuationCompaniesImported,
    valuationFyRecordsImported,
    regulatoryArchiveDocsImported,
    phase5CompaniesImported: phase5After.companiesTracked,
    phase5SourceDocsImported: phase5After.totalSourceDocuments,
    intradayTicksImported,
    paperTradingImported,
    auditsImported,
    researchCacheImported,
    schedulerLogsImported,
    durationMs: Date.now() - started,
  };

  if (options?.verify) {
    const dbDates = repos.market.getAvailableDates().length;
    const dbFsDates = repos.floorSheet.getAvailableDates().length;
    const dbLedgers = countTableRows(db, 'fundamental_ledgers');
    const dbStatements = countTableRows(db, 'fundamental_statements');
    const dbDailyPrices = countTableRows(db, 'daily_prices');
    const dbContracts = countTableRows(db, 'floorsheet_contracts');

    console.log('[migrateToSqlite] Verification Summary:', {
      dbDailyPrices,
      dbDates,
      csvDates: csvDates.length,
      dbFsDates,
      fsDates: fsDates.length,
      dbContracts,
      dbLedgers,
      dbStatements,
      dbIndicators: countTableRows(db, 'daily_symbol_indicators'),
      dbFsStockSummaries: countTableRows(db, 'floorsheet_stock_summaries'),
      dbFsBrokerSummaries: countTableRows(db, 'floorsheet_broker_summaries'),
      dbIntradayTicks: countTableRows(db, 'intraday_ticks'),
      dbRegDocs: countTableRows(db, 'regulatory_archive_docs'),
      dbValCompanies: countTableRows(db, 'valuation_company_metadata'),
      dbPhase5Companies: countTableRows(db, 'phase5_companies'),
      dbPhase5SourceDocs: countTableRows(db, 'phase5_source_documents'),
      dbPhase5News: countTableRows(db, 'phase5_company_news'),
      dbPhase5Statements: countTableRows(db, 'phase5_financial_statements'),
      dbPhase5CorporateActions: countTableRows(db, 'phase5_corporate_actions'),
    });

    if (csvDates.length > 0 && dbDates < csvDates.length) {
      throw new Error(`Verification failed: CSV dates (${csvDates.length}) > DB dates (${dbDates})`);
    }
    if (fsDates.length > 0 && dbFsDates < fsDates.length) {
      throw new Error(`Verification failed: FloorSheet dates (${fsDates.length}) > DB dates (${dbFsDates})`);
    }
    if (ledgers.length > 0 && dbLedgers < ledgers.length) {
      throw new Error(`Verification failed: Ledgers (${ledgers.length}) > DB (${dbLedgers})`);
    }
  }

  if (options?.dataDir) {
    closeAppDb(dataDir);
  }
  return report;
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('scripts', 'migrateToSqlite.ts'));

if (isMain) {
  const verify = process.argv.includes('--verify');
  const report = migrateAllToSqlite({ verify });
  console.log('[migrateToSqlite] Completed:', JSON.stringify(report, null, 2));
  process.exit(0);
}
