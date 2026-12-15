import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { dispatchGitHubWorkflow, getGitHubAccount, pushProjectToGitHub } from './server/githubSync.ts';
import { closeAllAppDbs, getAppDb } from './server/db/bootstrap.ts';
import { isValidDateStr, MarketStore } from './server/marketStore.ts';
import {
  auditCohortStocks,
  generateMacroResearch,
  generateStockResearch,
} from './server/researchAi.ts';
import {
  getCompositeDoNotBuyStocks,
  getFundamentallyRiskyStocks,
  getMarketOpportunityVsRisk,
  computeTechnicalRiskRows,
  loadMacroSnapshot,
} from './server/riskEngine.ts';
import {
  getHighConvictionFeed,
  invalidateQuantFeedCache,
  runQuantAnalysis,
  runQuantBacktest,
} from './server/quantEngine.ts';
import { analyzeSymbolFromStore, scanAnalyzerMarket } from './server/analyzer/index.ts';
import { runAnalyzerBacktest } from './server/analyzer/backtest.ts';
import {
  getSavedFinancialCsvPath,
  getSavedFinancials,
  isValidSymbol,
  listSavedFinancials,
  scrapeBatchFinancials,
  scrapeCompanyFinancials,
  scrapeHistoricalQuartersFromShareSansar,
} from './server/financialScraper.ts';
import { DailyScheduler, type DailyKbRunResult } from './server/scheduler.ts';
import {
  buildSpreadsheetExport,
  FundamentalVault,
  ingestShareSansarHistoricalBackfill,
  normalizeShareSansarSnapshot,
} from './server/fundamental/fundamentalVault.ts';
import {
  buildCompanyValuationDossier,
  getValuationUniverseSummary,
  runAnnualReportDeepDive,
} from './server/fundamental/annualValuationEngine.ts';
import {
  buildAnnualReportIntelligence,
  distillAnnualReportWithAi,
  getAnnualReportUniverse,
  ingestAndDistillAnnualReport,
} from './server/fundamental/annualReportIntelEngine.ts';
import { FundamentalMonitorService } from './server/fundamental/fundamentalCollector.ts';
import { evaluateHiddenGems } from './server/fundamental/hiddenGemsEngine.ts';
import { buildExplorerOverview } from './server/fundamental/explorerEngine.ts';
import { evaluateScreenerUniverse } from './server/fundamental/investorScoringEngine.ts';
import { computeMasterScreener } from './server/fundamental/masterScreenerEngine.ts';
import {
  getActiveNepalFiscalQuarter,
  getNepalFiscalYearCalendarContext,
  getUpcomingNepalFiscalQuarter,
} from './server/fundamental/nepalCalendar.ts';
import {
  ALL_AGENCIES,
  getNepalDateStr,
  RegulatoryKnowledgeBase,
} from './server/fundamental/regulatoryKnowledgeBase.ts';
import { CompanyIntelService } from './server/fundamental/companyIntelService.ts';
import {
  fetchLivePresentFutureIntel,
  getCachedLivePolicyIntel,
  getKnowledgeArchiveStatus,
  scrapeAndArchiveShareSansar,
} from './server/fundamental/knowledgeArchiveService.ts';
import { runDailyCompanyIntelCrawl } from './server/fundamental/shareSansarCompanyFeed.ts';
import { computeSectorRotation } from './server/fundamental/sectorRotationEngine.ts';
import { computeSignalScorecard } from './server/fundamental/signalScorecardEngine.ts';
import { buildStrategicOutlookHeatmap } from './server/fundamental/strategicOutlookEngine.ts';
import type {
  CatalystCalendarResponse,
  CatalystDeadlineItem,
  CatalystValuationTrigger,
  ConsensusTag,
  HiddenGemArchetype,
  QuarterCode,
  RankingCategory,
  RegulatoryAgency,
  ScreenedCompanyRow,
} from './src/types/fundamental.ts';
import type { ScannerKind } from './src/types/market.ts';
import type { QuantEngineConfig } from './src/types/quant.ts';
import type {
  AnalyzerConfig,
  AnalyzerStrategyFilter,
  AnalyzerTimeframe,
} from './src/types/analyzer.ts';
import type {
  AlertMetricType,
  AlertSeverity,
  BaselineHorizon,
} from './src/types/liveMarket.ts';
import { LiveMarketEngine } from './server/live/liveMarketEngine.ts';
import {
  askLiveAiMarketAnalyst,
  generateLiveDailyMarketReport,
} from './server/live/liveAiAnalyst.ts';
import { buildLiveChartWorkbench } from './server/live/chartWorkbench.ts';
import { buildTradeDeskRecommendations } from './server/tradeDesk/tradeDeskEngine.ts';
import { buildTradeDeskIntelligence } from './server/tradeDesk/liveRecommendationsEngine.ts';
import { buildPortfolioRiskAndBenchmarkReport } from './server/tradeDesk/portfolioRiskEngine.ts';
import { buildNDayFloorsheetUniverse } from './server/floorSheet/nDayFloorsheetEngine.ts';
import { buildCompanyRiskNewsReport } from './server/tradeDesk/companyRiskNewsService.ts';
import { TradeDeskIntelRepository } from './server/db/repositories/tradeDeskIntelRepository.ts';
import { MultiPortfolioPaperManager } from './server/live/multiPortfolioManager.ts';
import {
  compareAdvancedStrategies,
  runAdvancedWalkForwardBacktest,
} from './server/live/advancedBacktester.ts';
import {
  evaluateCardBacktestVerdict,
  getCachedStrategyBacktestSummary,
  runSymbolBacktestCheck,
} from './server/tradeDesk/cardBacktestEngine.ts';
import type {
  AdvancedBacktestStrategyId,
  LiveRecommendationItem,
  PaperPortfolioProfileId,
  RecommendationTabId,
} from './src/types/tradeDeskIntel.ts';
import { DEFAULT_CUSTOM_POSITIONAL_ALGO, type DeployGoalMode } from './src/types/tradeDesk.ts';
import {
  apiGzipMiddleware,
  SerializedResponseCache,
  sendSerializedEntry,
  serializeResponseEntry,
  type SerializedResponseEntry,
} from './server/http/fastJsonCache.ts';
import { KnowledgeBaseManager } from './server/valuation/knowledgeBase.ts';
import { RegulatoryIntelligenceHub } from './server/valuation/regulatoryHub.ts';
import {
  buildValuationWorkspace,
  getGemScreeningResponse,
  ingestAndAnalyzeReport,
  PostFyResearchMonitor,
  runInitialCompanyResearch,
} from './server/valuation/reportPipeline.ts';
import type {
  ReportDocumentType,
  ReportSourceCategory,
  ValuationAssumptionsConfig,
} from './src/types/valuation.ts';
import {
  FloorSheetStore,
  parseFloorSheetUploadPayload,
} from './server/floorSheet/floorSheetStore.ts';
import { FloorSheetScraper } from './server/floorSheet/floorSheetScraper.ts';
import { syncFloorSheetArchiveFirst } from './server/floorSheet/floorSheetSyncService.ts';
import {
  buildBrokerListResponse,
  buildBrokerProfileResponse,
  buildFloorSheetDashboard,
  buildStockFloorSheetDetail,
  getFloorSheetMetricFormulas,
} from './server/floorSheet/floorSheetAnalytics.ts';
import { buildTradingIntelligence } from './server/floorSheet/tradingIntelligence.ts';
import { buildEarlyAccumulationRadar } from './server/floorSheet/earlyAccumulationRadar.ts';
import { runCausalFloorSheetBacktest } from './server/floorSheet/floorSheetBacktest.ts';
import type {
  BrokerClassificationConfig,
  FloorSheetBacktestHorizon,
  TradingSignalVerdict,
} from './src/types/floorSheet.ts';
import {
  buildPhase2StockUniverse,
  getPhase2MetricFormulas,
  sanitizePhase2Config,
} from './server/floorSheet/phase2ConfigAndMetrics.ts';
import {
  buildBrokerFingerprints,
  buildMarketWidePhase2Intelligence,
} from './server/floorSheet/phase2BrokerAndMarket.ts';
import {
  attachPatternDnaSummaries,
  evaluatePatternDnaForStock,
  MarketMemoryEngine,
} from './server/floorSheet/phase2PatternDnaAndMemory.ts';
import {
  buildPhase2Recommendations,
  Phase2AlertsEngine,
} from './server/floorSheet/phase2SignalsAndAlerts.ts';
import type {
  Phase2DetectionConfig,
  Phase2RadarResponse,
  Phase2SignalCategory,
  RadarCategoryTag,
} from './src/types/phase2.ts';
import { RegulatoryIntelligenceService } from './server/regulatory/regulatoryIntelligenceService.ts';
import type {
  RegulatorSourceId,
  RegulatoryScreenerFilterKey,
  RegulatoryScreenerSortKey,
} from './src/types/regulatory.ts';
import { Phase5ArchiveStore } from './server/phase5/archiveStore.ts';
import { Phase5BackgroundArchiveWatcher } from './server/phase5/backgroundWatcher.ts';
import { Phase5EntityResolver } from './server/phase5/entityResolver.ts';
import { Phase5MultiSourceHarvester } from './server/phase5/multiSourceHarvester.ts';
import { extractAndPersistCompanyKnowledgeFacts } from './server/phase5/knowledgeExtractor.ts';
import {
  buildPhase5CompanyBundle,
  buildUniverseRadarHighlights,
} from './server/phase5/metricsEngine.ts';
import { buildKnowledgeFusionAlphaSetups } from './server/phase5/knowledgeFusionSetups.ts';
import type { Phase5SourcePortal } from './src/types/phase5.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = process.env.NEPSE_DATA
  ? path.resolve(process.env.NEPSE_DATA)
  : path.resolve(__dirname, 'data');

const VALID_ANALYZER_TF = new Set<AnalyzerTimeframe>(['1D', '1W', '1M']);
const VALID_ANALYZER_STRATEGIES = new Set<AnalyzerStrategyFilter>([
  'All',
  'ICT',
  'SMC',
  'Price Action',
  'Wyckoff',
]);

function parseAnalyzerConfigQuery(q: express.Request['query']): Partial<AnalyzerConfig> {
  const out: Partial<AnalyzerConfig> = {};
  const num = (key: string) => {
    const raw = q[key];
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const sl = num('swingLeft');
  const sr = num('swingRight');
  const fvg = num('fvgMinAtr');
  const disp = num('displacementBodyAtr');
  const eq = num('eqTolerancePct');
  const minRr = num('minRR');
  const sb = num('stopAtrBuffer');
  if (sl !== undefined) out.swingLeft = sl;
  if (sr !== undefined) out.swingRight = sr;
  if (fvg !== undefined) out.fvgMinAtr = fvg;
  if (disp !== undefined) out.displacementBodyAtr = disp;
  if (eq !== undefined) out.eqTolerancePct = eq;
  if (minRr !== undefined) out.minRR = minRr;
  if (sb !== undefined) out.stopAtrBuffer = sb;
  return out;
}

const VALID_SCANNERS = new Set<ScannerKind>([
  'potential',
  'support',
  'selloff',
  'highbreak',
  'breakdown',
  'accumulation',
  'near52',
  'rs',
]);

function resolveListenPort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const eqFlag = process.argv.find((a) => a.startsWith('--port='));
  if (eqFlag) {
    const cliPort = Number(eqFlag.split('=')[1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.NGINX_PORT &&
    process.env.PORT === process.env.NGINX_PORT
  ) {
    return Number(process.env.DEFAULT_APP_PORT) || 3000;
  }
  return Number(process.env.PORT) || 3000;
}

async function startServer() {
  const app = express();
  const PORT = resolveListenPort();
  const httpServer = http.createServer(app);

  app.use(express.json({ limit: '25mb' }));
  app.use(apiGzipMiddleware());

  let serverReady = false;
  let activeViteMiddleware: express.RequestHandler | null = null;
  let healthWatcherRef: Phase5BackgroundArchiveWatcher | null = null;

  app.get('/api/health', (_req, res) => {
    const bgStatus = healthWatcherRef?.getStatus() ?? {
      hydrated: false,
      watching: false,
      watcherCount: 0,
    };
    res.json({
      ok: true,
      status: 'healthy',
      port: PORT,
      initializing: !serverReady,
      phase5Hydrated: bgStatus.hydrated,
      backgroundArchive: bgStatus,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, status: 'healthy', initializing: !serverReady });
  });

  const viteReadyPromise: Promise<express.RequestHandler | null> =
    process.env.NODE_ENV !== 'production'
      ? (async () => {
          const { createServer: createViteServer } = await import('vite');
          const vite = await createViteServer({
            server: {
              middlewareMode: true,
              allowedHosts: true,
              hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
              watch:
                process.env.DISABLE_HMR === 'true'
                  ? null
                  : {
                      ignored: [
                        '**/data/**',
                        '**/regulatory-archive/**',
                        '**/financial/**',
                        '**/docs/**',
                        '**/scripts/**',
                        '**/tests/**',
                        '**/dist/**',
                        '**/.git/**',
                      ],
                    },
            },
            appType: 'spa',
          });
          activeViteMiddleware = vite.middlewares;
          // Pre-warm HTML & primary entry bundle in background so first preview paint is near-instant
          setTimeout(() => {
            void vite.transformRequest('/index.html').catch(() => {});
            void vite.transformRequest('/src/main.tsx').catch(() => {});
          }, 0).unref();
          return vite.middlewares;
        })().catch((err) => {
          console.error('Vite middleware initialization failed:', err);
          throw err;
        })
      : Promise.resolve(null);

  let resolveServerReady!: () => void;
  let rejectServerReady!: (err: unknown) => void;
  const serverReadyPromise = new Promise<void>((resolve, reject) => {
    resolveServerReady = resolve;
    rejectServerReady = reject;
  });

  app.use('/api', async (_req, _res, next) => {
    if (!serverReady) {
      await serverReadyPromise;
    }
    next();
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      const staticMw = express.static(distDir);
      app.use((req, res, next) => {
        if (req.path.startsWith('/api')) {
          next();
          return;
        }
        staticMw(req, res, next);
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`NEPSE Turnover & Scanner Workbench running on http://localhost:${PORT}`);
  });

  // Yield ticks so httpServer.listen, /api/health, /healthz, and static / respond while stores initialize
  const yieldStartup = () => new Promise<void>((resolve) => setImmediate(resolve));
  await yieldStartup();

  try {
  const store = new MarketStore(DATA_DIR);
  await yieldStartup();
  const scheduler = new DailyScheduler(store);
  const fundamentalVault = new FundamentalVault(DATA_DIR);
  await yieldStartup();
  const fundamentalMonitor = new FundamentalMonitorService(store, fundamentalVault);
  const regulatoryKb = new RegulatoryKnowledgeBase(DATA_DIR);
  const kbManager = new KnowledgeBaseManager(__dirname);
  const regulatoryHub = new RegulatoryIntelligenceHub(kbManager);
  const postFyMonitor = new PostFyResearchMonitor(kbManager);
  const companyIntel = new CompanyIntelService(DATA_DIR);
  const liveEngine = new LiveMarketEngine(store);
  const floorSheetStore = new FloorSheetStore(DATA_DIR);
  await yieldStartup();
  const floorSheetScraper = new FloorSheetScraper();
  const marketMemoryEngine = new MarketMemoryEngine(floorSheetStore);
  const phase2AlertsEngine = new Phase2AlertsEngine(floorSheetStore);
  const regulatoryIntelligence = new RegulatoryIntelligenceService(__dirname);
  await yieldStartup();
  const phase5Archive = new Phase5ArchiveStore(DATA_DIR);
  phase5Archive.init();
  const phase5Resolver = new Phase5EntityResolver(phase5Archive);
  const phase5Harvester = new Phase5MultiSourceHarvester(phase5Archive, phase5Resolver);

  let alphaSetupsCache: { key: string; expiresAt: number; payload: ReturnType<typeof buildKnowledgeFusionAlphaSetups> } | null = null;
  let metaCache: { latestDate: string | null; totalDays: number; payload: { dates: string[]; daily: ReturnType<MarketStore['getDailyAggregates']>; totalDays: number }; serialized: SerializedResponseEntry } | null = null;
  const homepagePulseCache = new Map<string, { expiresAt: number; payload: NonNullable<ReturnType<MarketStore['getHomepageCommand']>>; serialized: SerializedResponseEntry }>();
  const masterScreenerCache = new Map<string, { expiresAt: number; payload: ReturnType<typeof computeMasterScreener>; serialized: SerializedResponseEntry }>();
  const tradeDeskResponseCache = new SerializedResponseCache(24);
  const intelResponseCache = new SerializedResponseCache(16);
  const appDb = getAppDb(DATA_DIR);
  const tradeDeskIntelRepo = new TradeDeskIntelRepository(appDb);
  const multiPortfolioManager = new MultiPortfolioPaperManager(appDb, liveEngine);
  let schedulerStatusCache: { serialized: SerializedResponseEntry } | null = null;

  const invalidatePrimaryReadCaches = () => {
    metaCache = null;
    homepagePulseCache.clear();
    masterScreenerCache.clear();
    alphaSetupsCache = null;
    tradeDeskResponseCache.clear();
    intelResponseCache.clear();
    schedulerStatusCache = null;
  };

  // On-demand browse-time archive sync (never scans or watches archive files on startup or in background)
  const backgroundArchiveWatcher = new Phase5BackgroundArchiveWatcher({
    dataDir: DATA_DIR,
    archive: phase5Archive,
    resolver: phase5Resolver,
    store,
    vault: fundamentalVault,
    kb: regulatoryKb,
    getCompanyIntel: (sym) => companyIntel.getArchivedCompanyIntel(sym),
    onArchiveUpdated: () => {
      alphaSetupsCache = null;
      masterScreenerCache.clear();
      tradeDeskResponseCache.clear();
    },
    browseCheckTtlMs: 60_000,
    itemDelayMs: 50,
  });
  healthWatcherRef = backgroundArchiveWatcher;

  scheduler.setTwiceDailyIntelHandler(async (slot) => {
    const trigger = slot === '08:00' ? 'scheduled_0800' : 'scheduled_1500';
    const run = await phase5Harvester.runHarvest({
      store,
      vault: fundamentalVault,
      kb: regulatoryKb,
      companyIntel,
      options: {
        mode: 'incremental',
        trigger,
        maxCompanies: 12,
        maxPagesPerSection: 2,
      },
    });
    const changed = run.documentsArchived > 0 || run.documentsUpdated > 0;
    const cfg = scheduler.getStatus().config;
    if (changed && cfg.pushToGitHub) {
      await scheduler.triggerAutoGitHubPush(
        'kb',
        `chore(phase5): ${slot} NPT incremental company archive (+${run.documentsArchived} new, ${run.documentsUpdated} updated)`
      );
    }
    return {
      summary: `Discovered ${run.documentsDiscovered}, archived ${run.documentsArchived}, updated ${run.documentsUpdated}, failures ${run.failuresCount}.`,
      changed,
    };
  });

  scheduler.setOnEodSavedHandler(() => {
    invalidateQuantFeedCache();
    invalidatePrimaryReadCaches();
    liveEngine.refreshHistoricalBaselines();
  });

  function parseBrokerConfigQuery(q: express.Request['query']): Partial<BrokerClassificationConfig> {
    const out: Partial<BrokerClassificationConfig> = {};
    const num = (key: string) => {
      const raw = q[key];
      if (typeof raw !== 'string' || !raw.trim()) return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    };
    const a = num('minNetValueStrongAccum');
    const b = num('minNetRatioStrongAccum');
    const c = num('minNetValueModerateAccum');
    const d = num('minNetRatioModerateAccum');
    const e = num('minNetValueModerateDist');
    const f = num('minNetRatioModerateDist');
    const g = num('minNetValueStrongDist');
    const h = num('minNetRatioStrongDist');
    const i = num('minTotalTurnoverForClassification');
    if (a !== undefined) out.minNetValueStrongAccum = a;
    if (b !== undefined) out.minNetRatioStrongAccum = b;
    if (c !== undefined) out.minNetValueModerateAccum = c;
    if (d !== undefined) out.minNetRatioModerateAccum = d;
    if (e !== undefined) out.minNetValueModerateDist = e;
    if (f !== undefined) out.minNetRatioModerateDist = f;
    if (g !== undefined) out.minNetValueStrongDist = g;
    if (h !== undefined) out.minNetRatioStrongDist = h;
    if (i !== undefined) out.minTotalTurnoverForClassification = i;
    return out;
  }

  function parsePhase2ConfigQuery(q: Record<string, unknown>): Partial<Phase2DetectionConfig> {
    const out: Partial<Phase2DetectionConfig> = {};
    const keys: Array<keyof Phase2DetectionConfig> = [
      'accumMinNas',
      'accumMinBsi',
      'distMinDrs',
      'distMaxBsi',
      'sidewaysMaxAbsReturnPct',
      'risingMinReturnPct',
      'minTurnoverNpr',
      'unusualBuyConcPct',
      'unusualSellConcPct',
      'alertMinConsecAccum',
      'alertMinConsecDist',
      'alertMinBreakoutReadiness',
      'alertMinAbsorptionIndex',
      'alertMinExhaustionIndex',
      'alertMinBrokerRotationIndex',
    ];
    for (const k of keys) {
      const raw = q[k];
      if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        const n = Number(raw);
        if (Number.isFinite(n)) {
          out[k] = n;
        }
      }
    }
    return out;
  }

  async function runDailyKbPipeline(opts: {
    agencies?: RegulatoryAgency[];
    enrichLimit?: number;
    annualDistillLimit?: number;
    intelLimit?: number;
    includeQuarterly?: boolean;
    equityOnly?: boolean;
    symbols?: string[];
    force?: boolean;
    trigger: 'scheduled' | 'manual';
  }): Promise<DailyKbRunResult & {
    geminiConfigured: boolean;
    agencies: RegulatoryAgency[];
    directResults: Record<string, number>;
    summary: ReturnType<RegulatoryKnowledgeBase['getSummary']>;
    companyIntelSummary?: ReturnType<CompanyIntelService['getArchivedSummary']>;
    githubPushed?: boolean;
    githubPushMessage?: string;
  }> {
    const todayNpt = getNepalDateStr();
    const agencies =
      opts.agencies && opts.agencies.length > 0 ? opts.agencies : ALL_AGENCIES;
    const enrichLimit = opts.enrichLimit ?? 6;
    const annualDistillLimit = opts.annualDistillLimit ?? 2;
    const intelLimit = opts.intelLimit ?? 6;
    const includeQuarterly = opts.includeQuarterly !== false;
    const equityOnly = opts.equityOnly !== false;
    const explicitSymbols = opts.symbols ?? [];
    const force = Boolean(opts.force);
    const geminiConfigured = regulatoryKb.isGeminiConfigured();

    if (!force && regulatoryKb.getLastDailyCrawlDate() === todayNpt) {
      return {
        skipped: true,
        date: todayNpt,
        geminiConfigured,
        agencies,
        addedNotices: 0,
        companiesUpdated: 0,
        enrichedSymbols: [],
        annualDistilledSymbols: [],
        quarterlyRefreshed: [],
        companyIntelSymbols: [],
        directResults: {},
        warnings: [
          `Knowledge Base already crawled today (${todayNpt} NPT) — skipped duplicate daily crawl.`,
        ],
        summary: regulatoryKb.getSummary(),
        companyIntelSummary: companyIntel.getArchivedSummary(),
      };
    }

    // 1. Direct agency portal fetch + Gemini Search Grounding across NRB, NIA, SEBON, CDSC, ICRA, CARE, NEPSE
    const harvest = await regulatoryKb.harvestAgencies(agencies, store);
    const warnings = [...harvest.warnings];

    // 2. Optionally check/pull due missing quarterly reports (up to 4 leaders)
    const quarterlyRefreshed: string[] = [];
    if (includeQuarterly) {
      const activeQ = getActiveNepalFiscalQuarter(new Date(), 15);
      if (activeQ.isDueNow) {
        const dates = store.getDates();
        const latest = dates[dates.length - 1];
        const ranked = latest
          ? store
              .getDayPrices(latest, equityOnly)
              .sort((a, b) => b.turnover - a.turnover)
              .map((r) => r.symbol.toUpperCase())
          : fundamentalVault.getAllLedgers().map((l) => l.symbol);
        const missingQ = ranked
          .filter((sym) => !fundamentalVault.hasQuarterData(sym, activeQ.fiscalYear, activeQ.quarter))
          .slice(0, 4);
        for (const sym of missingQ) {
          try {
            const qRes = await fundamentalMonitor.refreshSymbol(sym, 'manual-batch', false, {
              force: false,
              fiscalYear: activeQ.fiscalYear,
              quarter: activeQ.quarter,
            });
            if (!qRes.skipped && qRes.periodsAdded > 0) {
              quarterlyRefreshed.push(sym);
            }
          } catch (qErr) {
            warnings.push(
              `Quarterly refresh skipped for ${sym}: ${qErr instanceof Error ? qErr.message : 'failed'}`
            );
          }
        }
        if (quarterlyRefreshed.length > 0) {
          fundamentalVault.writeConsolidatedQuarterlyCsv();
        }
      }
    }

    // 3. Gemini Search Grounded Company KB Enrichment & Annual Report Distillation
    const enrichedSymbols: string[] = [];
    const annualDistilledSymbols: string[] = [];

    if (geminiConfigured && (enrichLimit > 0 || annualDistillLimit > 0)) {
      const gemsResp = evaluateHiddenGems(store, fundamentalVault, regulatoryKb, {
        equityOnly,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
      });
      const rankedPool =
        explicitSymbols.length > 0
          ? explicitSymbols
          : [
              ...gemsResp.gems.filter((g) => !g.kbEntry).map((g) => g.symbol),
              ...gemsResp.gems.map((g) => g.symbol),
            ];
      const uniquePool = Array.from(new Set(rankedPool));

      if (enrichLimit > 0 && uniquePool.length > 0) {
        const toEnrich = uniquePool.slice(0, Math.min(6, enrichLimit));
        try {
          const enrichOut = await regulatoryKb.enrichCompanies(toEnrich, store, fundamentalVault);
          for (const entry of enrichOut.updated) {
            enrichedSymbols.push(entry.symbol);
            regulatoryKb.markDailySymbolSearched(entry.symbol, todayNpt);
          }
          warnings.push(...enrichOut.warnings);
        } catch (enrichErr) {
          warnings.push(
            `Company KB enrichment skipped: ${enrichErr instanceof Error ? enrichErr.message : 'failed'}`
          );
        }
      }

      if (annualDistillLimit > 0) {
        const annualUniverse = getAnnualReportUniverse(store, fundamentalVault, regulatoryKb, {
          equityOnly,
        });
        const annualPool =
          explicitSymbols.length > 0
            ? explicitSymbols
            : [
                ...annualUniverse.candidates
                  .filter((c) => c.aiDistilledFyCount === 0)
                  .map((c) => c.symbol),
                ...annualUniverse.candidates.map((c) => c.symbol),
              ];
        for (const sym of Array.from(new Set(annualPool)).slice(0, annualDistillLimit)) {
          try {
            const distilled = await distillAnnualReportWithAi(
              store,
              fundamentalVault,
              regulatoryKb,
              sym,
              undefined,
              false
            );
            if (!distilled.cached) annualDistilledSymbols.push(sym);
          } catch (distErr) {
            warnings.push(
              `Annual distillation skipped for ${sym}: ${distErr instanceof Error ? distErr.message : 'failed'}`
            );
          }
        }
      }
    }

    // 4. NepseAlpha (CF bypass) + ShareSansar deep company scrape, archive & deterministic/Gemini distillation
    const companyIntelSymbols: string[] = [];
    let companyIntelSummary = companyIntel.getArchivedSummary();
    if (intelLimit > 0) {
      try {
        const intelOut = await companyIntel.crawlDailyBatch({
          store,
          vault: fundamentalVault,
          kb: regulatoryKb,
          limit: intelLimit,
          symbols: explicitSymbols.length > 0 ? explicitSymbols : undefined,
          equityOnly,
          force,
        });
        companyIntelSymbols.push(...intelOut.processedSymbols);
        companyIntelSummary = intelOut.summary;
        warnings.push(...intelOut.warnings);
      } catch (intelErr) {
        warnings.push(
          `Company intelligence crawl skipped: ${intelErr instanceof Error ? intelErr.message : 'failed'}`
        );
      }
    }

    regulatoryKb.setLastDailyCrawlDate(todayNpt);
    scheduler.markKbCrawledOnDate(todayNpt);

    let githubPushed = false;
    let githubPushMessage: string | undefined;
    if (opts.trigger === 'manual') {
      const pushRes = await scheduler.triggerAutoGitHubPush(
        'kb',
        `chore(kb): crawl regulatory, company intel, annual & quarterly knowledge base (${todayNpt})`
      );
      githubPushed = pushRes.committed;
      githubPushMessage = pushRes.message;
    }

    return {
      skipped: false,
      date: todayNpt,
      geminiConfigured,
      agencies,
      addedNotices: harvest.addedNotices,
      companiesUpdated: harvest.companiesUpdated + enrichedSymbols.length + companyIntelSymbols.length,
      enrichedSymbols,
      annualDistilledSymbols,
      quarterlyRefreshed,
      companyIntelSymbols,
      directResults: harvest.directResults,
      warnings: Array.from(new Set(warnings)),
      summary: regulatoryKb.getSummary(),
      companyIntelSummary,
      githubPushed,
      githubPushMessage,
    };
  }

  scheduler.setDailyKbHandler(async ({ force, trigger }) =>
    runDailyKbPipeline({
      agencies: ALL_AGENCIES,
      enrichLimit: 6,
      annualDistillLimit: 2,
      intelLimit: 6,
      includeQuarterly: true,
      equityOnly: true,
      force,
      trigger,
    })
  );
  scheduler.setDailyFloorSheetHandler(async ({ businessDate, force, trigger }) => {
    const out = await syncFloorSheetArchiveFirst({
      floorSheetStore,
      marketStore: store,
      floorSheetScraper,
      marketMemoryEngine,
      phase2AlertsEngine,
      businessDate,
      force: Boolean(force),
      gzipArchive: true,
      trigger,
      skipEodPull: true,
    });
    if (!out.synced) {
      return {
        status: 'no_data',
        tradingDate: businessDate ?? null,
        contractsCount: 0,
        message: out.reason || 'Floor sheet not published yet',
      };
    }
    return {
      status: out.skippedDuplicate ? 'skipped' : 'saved',
      tradingDate: out.tradingDate ?? businessDate ?? null,
      contractsCount: out.contractsCount ?? 0,
      fromArchive: out.fromArchive,
      message: out.skippedDuplicate
        ? `FloorSheet ${out.tradingDate}: served from archive (${out.contractsCount} contracts)`
        : `FloorSheet ${out.tradingDate}: permanently archived ${out.contractsCount} contracts`,
    };
  });
  scheduler.setTodaySearchedCounter(() => regulatoryKb.getDailySearchCountForDate());
  fundamentalMonitor.setOnDataUpdated(async (msg) => {
    await scheduler.triggerAutoGitHubPush('kb', `chore(financials): ${msg}`);
  });

  function parseBenchmarkFdRate(): number {
    const macro = loadMacroSnapshot(store);
    const raw = macro?.fixedIncomeBenchmarks?.bankFdIndividualRate || '';
    const m = raw.match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 1 && n < 20) return n;
    }
    return 6.5;
  }

  function getCachedMetaEntry() {
    const dates = store.getDates();
    const latestDate = dates[dates.length - 1] ?? null;
    if (metaCache && metaCache.latestDate === latestDate && metaCache.totalDays === dates.length) {
      return metaCache;
    }
    const daily = store.getDailyAggregates();
    const payload = {
      dates,
      daily,
      totalDays: dates.length,
    };
    metaCache = {
      latestDate,
      totalDays: dates.length,
      payload,
      serialized: serializeResponseEntry(payload, 86_400_000),
    };
    return metaCache;
  }

  function getCachedHomepagePulseEntry(day: string, nDays: number, equityOnly: boolean) {
    const cacheKey = `${day}|${nDays}|${equityOnly}`;
    const now = Date.now();
    const hit = homepagePulseCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return hit;
    }
    const payload = store.getHomepageCommand(day, nDays, equityOnly);
    if (!payload) return null;
    if (homepagePulseCache.size >= 24) {
      homepagePulseCache.clear();
    }
    const entry = {
      expiresAt: now + 300_000,
      payload,
      serialized: serializeResponseEntry(payload, 300_000),
    };
    homepagePulseCache.set(cacheKey, entry);
    return entry;
  }

  function getCachedMasterScreenerEntry(equityOnly: boolean, annualWeightPct: number) {
    const latestDate = store.getDates().at(-1) ?? 'none';
    const fdRate = parseBenchmarkFdRate();
    const cacheKey = `${latestDate}|${equityOnly}|${annualWeightPct}|${fdRate}`;
    const now = Date.now();
    const hit = masterScreenerCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return hit;
    }
    fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
    const regProfileMap = regulatoryIntelligence.getCompanyProfileMap(
      store,
      fundamentalVault,
      regulatoryKb
    );
    const payload = computeMasterScreener(store, fundamentalVault, regulatoryKb, {
      equityOnly,
      benchmarkFdRatePct: fdRate,
      annualWeightPct,
      monitorStatusMap: fundamentalMonitor.getStatusMap(),
      regProfileMap,
    });
    if (masterScreenerCache.size >= 12) {
      masterScreenerCache.clear();
    }
    const entry = {
      expiresAt: now + 300_000,
      payload,
      serialized: serializeResponseEntry(payload, 300_000),
    };
    masterScreenerCache.set(cacheKey, entry);
    return entry;
  }

  function getCachedMasterScreener(equityOnly: boolean, annualWeightPct: number) {
    return getCachedMasterScreenerEntry(equityOnly, annualWeightPct).payload;
  }

  // ---------------------------------------------------------------- Market Data Routes
  app.get('/api/meta', (req, res) => {
    sendSerializedEntry(req, res, getCachedMetaEntry().serialized);
  });

  app.get('/api/day/:date', (req, res) => {
    const { date } = req.params;
    if (!isValidDateStr(date)) {
      res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
      return;
    }
    const equityOnly = req.query.equityOnly === 'true';
    const rows = store.getDayPrices(date, equityOnly);
    res.json({ date, rows });
  });

  app.get('/api/market-pulse', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    if (!day) {
      res.status(404).json({ error: 'No trading day loaded' });
      return;
    }
    const start =
      typeof req.query.start === 'string' && isValidDateStr(req.query.start)
        ? req.query.start
        : undefined;
    const end =
      typeof req.query.end === 'string' && isValidDateStr(req.query.end)
        ? req.query.end
        : undefined;
    const nDays = req.query.nDays ? Math.max(2, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(store.getMarketPulse(day, equityOnly, { start, end, nDays }));
  });

  app.get('/api/homepage-pulse', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    if (!day) {
      res.status(404).json({ error: 'No trading day loaded' });
      return;
    }
    const nDays = req.query.nDays ? Math.max(5, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    const entry = getCachedHomepagePulseEntry(day, nDays, equityOnly);
    if (!entry) {
      res.status(404).json({ error: 'No trading data available for homepage command' });
      return;
    }
    sendSerializedEntry(req, res, entry.serialized);
  });

  app.get('/api/top-turnover-analytics', (req, res) => {
    const start = String(req.query.start || '');
    const end = String(req.query.end || '');
    if (!isValidDateStr(start) || !isValidDateStr(end)) {
      res.status(400).json({ error: 'Invalid start or end date' });
      return;
    }
    const equityOnly = req.query.equityOnly !== 'false';
    const n = req.query.n ? Math.max(1, Math.min(200, Number(req.query.n))) : 20;
    const nDays = req.query.nDays ? Math.max(2, Math.min(250, Number(req.query.nDays))) : 20;
    res.json(store.getTopTurnoverAnalytics(start, end, nDays, n, equityOnly));
  });

  app.get('/api/opportunity-radar', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    if (!day) {
      res.status(404).json({ error: 'No trading day loaded' });
      return;
    }
    const nDays = req.query.nDays ? Math.max(5, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(store.getOpportunityRadar(day, nDays, equityOnly));
  });

  app.get('/api/compare', (req, res) => {
    const rawSyms = String(req.query.symbols || '');
    const symbols = rawSyms
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (symbols.length === 0) {
      res.status(400).json({ error: 'Provide comma-separated symbols' });
      return;
    }
    const nDays = req.query.nDays ? Math.max(2, Math.min(250, Number(req.query.nDays))) : 20;
    const end =
      typeof req.query.end === 'string' && isValidDateStr(req.query.end)
        ? req.query.end
        : undefined;
    res.json(store.compareStocks(symbols, nDays, end));
  });

  app.get('/api/symbols', (req, res) => {
    const dates = store.getDates();
    const day = typeof req.query.day === 'string' && isValidDateStr(req.query.day)
      ? req.query.day
      : dates[dates.length - 1];
    if (!day) {
      res.json({ symbols: [] });
      return;
    }
    const equityOnly = req.query.equityOnly === 'true';
    res.json({ symbols: store.getSymbols(day, equityOnly) });
  });

  app.get('/api/symbol/:symbol', (req, res) => {
    const symbol = (req.params.symbol || '').trim().toUpperCase();
    if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol)) {
      res.status(400).json({ error: 'Invalid symbol' });
      return;
    }
    const end = typeof req.query.end === 'string' && isValidDateStr(req.query.end)
      ? req.query.end
      : undefined;
    const days = req.query.days ? Math.max(1, Math.min(20_000, Number(req.query.days))) : undefined;
    const history = store.getSymbolHistory(symbol, end, days);
    res.json({ symbol, history });
  });

  app.get('/api/range-summary', (req, res) => {
    const start = String(req.query.start || '');
    const end = String(req.query.end || '');
    if (!isValidDateStr(start) || !isValidDateStr(end)) {
      res.status(400).json({ error: 'Invalid start or end date' });
      return;
    }
    const equityOnly = req.query.equityOnly === 'true';
    const n = req.query.n ? Math.max(1, Math.min(200, Number(req.query.n))) : 50;
    const summary = store.rangeSummary(start, end, equityOnly);
    const marketTotalTurnover = summary.reduce((acc, r) => acc + r.turnover, 0);
    const rows = summary.slice(0, n).map((r) => ({
      ...r,
      market_share_pct:
        marketTotalTurnover > 0 ? Math.round((r.turnover / marketTotalTurnover) * 10000) / 100 : 0,
    }));
    res.json({ rows, total: summary.length, marketTotalTurnover });
  });

  app.get('/api/weekly-turnover', (req, res) => {
    const start = String(req.query.start || '');
    const end = String(req.query.end || '');
    if (!isValidDateStr(start) || !isValidDateStr(end)) {
      res.status(400).json({ error: 'Invalid start or end date' });
      return;
    }
    const equityOnly = req.query.equityOnly === 'true';
    const n = req.query.n ? Math.max(1, Math.min(50, Number(req.query.n))) : 15;
    res.json(store.weeklyTopTurnover(start, end, n, equityOnly));
  });

  app.get('/api/turnover-direction', (req, res) => {
    const start = String(req.query.start || '');
    const end = String(req.query.end || '');
    if (!isValidDateStr(start) || !isValidDateStr(end)) {
      res.status(400).json({ error: 'Invalid start or end date' });
      return;
    }
    const topPct = req.query.topPct ? Math.max(1, Math.min(100, Number(req.query.topPct))) : 10;
    const consistent = req.query.consistent === 'true';
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(store.turnoverDirection(start, end, topPct, consistent, equityOnly));
  });

  app.post('/api/scanner', (req, res) => {
    const { kind, end, minAvgTurnover, equityOnly, params } = req.body ?? {};
    if (!VALID_SCANNERS.has(kind)) {
      res.status(400).json({ error: 'Invalid scanner kind' });
      return;
    }
    const endStr = typeof end === 'string' && isValidDateStr(end) ? end : undefined;
    const minTurn = typeof minAvgTurnover === 'number' && Number.isFinite(minAvgTurnover)
      ? Math.max(0, minAvgTurnover)
      : 1_000_000;
    const eqOnly = equityOnly !== false;
    const cleanParams: Record<string, number | boolean> = {};
    if (params && typeof params === 'object') {
      for (const [k, v] of Object.entries(params)) {
        if (typeof v === 'number' && Number.isFinite(v)) cleanParams[k] = v;
        else if (typeof v === 'boolean') cleanParams[k] = v;
      }
    }
    const rows = store.runScanner(kind, {
      end: endStr,
      minAvgTurnover: minTurn,
      equityOnly: eqOnly,
      params: cleanParams,
    });
    res.json({ rows });
  });

  app.get('/api/prices/paginated', (req, res) => {
    try {
      const dates = store.getDates();
      const tradingDate =
        typeof req.query.date === 'string' && isValidDateStr(req.query.date)
          ? req.query.date
          : dates[dates.length - 1];
      if (!tradingDate) {
        res.status(404).json({ error: 'No trading day loaded' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'turnover';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      const offset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
      const result = store.repo.queryDailyPricesPaginated({
        tradingDate,
        equityOnly,
        search,
        sortBy,
        sortDir,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      });
      res.json({ tradingDate, ...result });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query paginated prices',
      });
    }
  });

  // ---------------------------------------------------------------- Quantitative Statistical Advantage Engine Routes
  app.post('/api/quant/analyze', (req, res) => {
    try {
      const dates = store.getDates();
      if (dates.length === 0) {
        res.status(404).json({ error: 'No trading data loaded' });
        return;
      }
      const rawAsOf = typeof req.body?.asOf === 'string' ? req.body.asOf : undefined;
      if (rawAsOf && !isValidDateStr(rawAsOf)) {
        res.status(400).json({ error: 'Invalid asOf date format (expected YYYY-MM-DD)' });
        return;
      }
      const equityOnly = req.body?.equityOnly !== false;
      const config =
        req.body?.config && typeof req.body.config === 'object'
          ? (req.body.config as Partial<QuantEngineConfig>)
          : undefined;
      const result = runQuantAnalysis(store, { asOf: rawAsOf, equityOnly, config });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Quantitative analysis engine failed',
      });
    }
  });

  app.post('/api/quant/backtest', (req, res) => {
    try {
      const dates = store.getDates();
      if (dates.length === 0) {
        res.status(404).json({ error: 'No trading data loaded' });
        return;
      }
      const rawAsOf = typeof req.body?.asOf === 'string' ? req.body.asOf : undefined;
      if (rawAsOf && !isValidDateStr(rawAsOf)) {
        res.status(400).json({ error: 'Invalid asOf date format (expected YYYY-MM-DD)' });
        return;
      }
      const asOfDate = rawAsOf && dates.includes(rawAsOf) ? rawAsOf : dates[dates.length - 1];
      const equityOnly = req.body?.equityOnly !== false;
      const config =
        req.body?.config && typeof req.body.config === 'object'
          ? (req.body.config as Partial<QuantEngineConfig>)
          : undefined;
      const { backtest } = runQuantBacktest(store, asOfDate, equityOnly, config);
      res.json(backtest);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Quantitative backtest failed',
      });
    }
  });

  app.get('/api/quant/high-conviction', (req, res) => {
    try {
      const dates = store.getDates();
      if (dates.length === 0) {
        res.status(404).json({ error: 'No trading data loaded' });
        return;
      }
      const rawAsOf = typeof req.query.asOf === 'string' ? req.query.asOf : undefined;
      if (rawAsOf && !isValidDateStr(rawAsOf)) {
        res.status(400).json({ error: 'Invalid asOf date format (expected YYYY-MM-DD)' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const feed = getHighConvictionFeed(store, rawAsOf, equityOnly);
      res.json(feed);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute high-conviction buy feed',
      });
    }
  });

  app.post('/api/quant/refresh-catalysts', async (req, res) => {
    try {
      const rawSymbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols.map((s: unknown) => String(s || '').trim().toUpperCase()).filter(Boolean)
        : [];
      if (rawSymbols.length === 0) {
        res.status(400).json({ error: 'Provide at least one stock symbol to refresh catalysts' });
        return;
      }
      const nDays = req.body?.nDays ? Math.max(5, Math.min(250, Number(req.body.nDays))) : 20;
      const data = await auditCohortStocks(store, rawSymbols.slice(0, 5), nDays);
      invalidateQuantFeedCache();
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to refresh stock catalysts',
      });
    }
  });

  // ---------------------------------------------------------------- Auto Analyzer Routes
  app.get('/api/analyzer/scan', (req, res) => {
    try {
      const tfRaw = typeof req.query.tf === 'string' && req.query.tf ? req.query.tf : '1D';
      if (!VALID_ANALYZER_TF.has(tfRaw as AnalyzerTimeframe)) {
        res.status(400).json({ error: 'Invalid timeframe (expected 1D, 1W, or 1M)' });
        return;
      }
      const stratRaw =
        typeof req.query.strategy === 'string' && req.query.strategy ? req.query.strategy : 'All';
      if (!VALID_ANALYZER_STRATEGIES.has(stratRaw as AnalyzerStrategyFilter)) {
        res.status(400).json({ error: 'Invalid strategy filter' });
        return;
      }
      const asOfRaw = typeof req.query.asOf === 'string' && req.query.asOf ? req.query.asOf : undefined;
      if (asOfRaw && !isValidDateStr(asOfRaw)) {
        res.status(400).json({ error: 'Invalid asOf date format (expected YYYY-MM-DD)' });
        return;
      }
      const gradeRaw = typeof req.query.minGrade === 'string' ? req.query.minGrade.toUpperCase() : 'B';
      if (!['A', 'B', 'C'].includes(gradeRaw)) {
        res.status(400).json({ error: 'Invalid minGrade (expected A, B, or C)' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const config = parseAnalyzerConfigQuery(req.query);
      const payload = scanAnalyzerMarket(store, {
        tf: tfRaw as AnalyzerTimeframe,
        strategy: stratRaw as AnalyzerStrategyFilter,
        asOf: asOfRaw,
        minGrade: gradeRaw as 'A' | 'B' | 'C',
        equityOnly,
        config,
      });
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Auto Analyzer scan failed',
      });
    }
  });

  app.get('/api/analyzer/backtest', (req, res) => {
    try {
      const symRaw =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim().toUpperCase()
          : undefined;
      if (symRaw && !/^[A-Z0-9._-]{1,20}$/.test(symRaw)) {
        res.status(400).json({ error: 'Invalid symbol parameter' });
        return;
      }
      const tfRaw = typeof req.query.tf === 'string' && req.query.tf ? req.query.tf : '1D';
      if (!VALID_ANALYZER_TF.has(tfRaw as AnalyzerTimeframe)) {
        res.status(400).json({ error: 'Invalid timeframe (expected 1D, 1W, or 1M)' });
        return;
      }
      const stratRaw =
        typeof req.query.strategy === 'string' && req.query.strategy ? req.query.strategy : 'All';
      if (!VALID_ANALYZER_STRATEGIES.has(stratRaw as AnalyzerStrategyFilter)) {
        res.status(400).json({ error: 'Invalid strategy filter' });
        return;
      }
      const holdoutRatio =
        req.query.holdoutRatio !== undefined ? Number(req.query.holdoutRatio) : 0.35;
      if (!Number.isFinite(holdoutRatio) || holdoutRatio < 0.1 || holdoutRatio > 0.7) {
        res.status(400).json({ error: 'holdoutRatio must be between 0.1 and 0.7' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const config = parseAnalyzerConfigQuery(req.query);
      const summary = runAnalyzerBacktest(store, {
        symbol: symRaw,
        tf: tfRaw as AnalyzerTimeframe,
        strategy: stratRaw as AnalyzerStrategyFilter,
        holdoutRatio,
        equityOnly,
        config,
      });
      res.json(summary);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Auto Analyzer backtest failed',
      });
    }
  });

  app.get('/api/analyzer/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!/^[A-Z0-9._-]{1,20}$/.test(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const tfRaw = typeof req.query.tf === 'string' && req.query.tf ? req.query.tf : '1D';
      if (!VALID_ANALYZER_TF.has(tfRaw as AnalyzerTimeframe)) {
        res.status(400).json({ error: 'Invalid timeframe (expected 1D, 1W, or 1M)' });
        return;
      }
      const stratRaw =
        typeof req.query.strategy === 'string' && req.query.strategy ? req.query.strategy : 'All';
      if (!VALID_ANALYZER_STRATEGIES.has(stratRaw as AnalyzerStrategyFilter)) {
        res.status(400).json({ error: 'Invalid strategy filter' });
        return;
      }
      const asOfRaw = typeof req.query.asOf === 'string' && req.query.asOf ? req.query.asOf : undefined;
      if (asOfRaw && !isValidDateStr(asOfRaw)) {
        res.status(400).json({ error: 'Invalid asOf date format (expected YYYY-MM-DD)' });
        return;
      }
      const config = parseAnalyzerConfigQuery(req.query);
      const analysis = analyzeSymbolFromStore(store, {
        symbol,
        tf: tfRaw as AnalyzerTimeframe,
        strategy: stratRaw as AnalyzerStrategyFilter,
        asOf: asOfRaw,
        config,
      });
      if (!analysis) {
        res.status(404).json({ error: `No historical sessions found for ${symbol}` });
        return;
      }
      res.json(analysis);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Auto Analyzer failed',
      });
    }
  });

  // ---------------------------------------------------------------- Stock Explorer 360 & Intelligence Routes
  app.get('/api/explorer/:symbol', async (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      await backgroundArchiveWatcher.ensureSymbolSyncedOnBrowseAsync(symbol);
      const equityOnly = req.query.equityOnly !== 'false';
      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      const regData = regulatoryIntelligence.getCompanyProfile(symbol, store, fundamentalVault, regulatoryKb);
      const overview = buildExplorerOverview({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        companyIntel: companyIntel.getArchivedCompanyIntel(symbol),
        symbol,
        equityOnly,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        regProfile: regData.profile,
        regulatoryDocuments: regData.documents,
      });
      const phase5 = buildPhase5CompanyBundle({
        symbol,
        companyName: overview.companyName,
        sector: overview.sector,
        sectorGroup: overview.sectorGroup,
        marketPriceDate: overview.fundamental?.summary.market.date || store.getDates().slice(-1)[0] || null,
        benchmarkFdRatePct: overview.benchmarkFdRatePct,
        store,
        archive: phase5Archive,
        fundamental: overview.fundamental,
        sectorBenchmark: overview.sectorBenchmark,
        technical: overview.technical,
        kbEntry: overview.kbEntry,
        companyIntel: overview.companyIntel ?? null,
        regProfile: regData.profile,
        lockInEvents: overview.lockInEvents,
      });
      res.json({ ...overview, phase5 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Explorer 360 overview',
      });
    }
  });

  app.get('/api/intelligence/catalysts', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const now = new Date();
      const todayIso = getNepalDateStr(now);
      const fiscalContext = getNepalFiscalYearCalendarContext(now);
      const activeQ = getActiveNepalFiscalQuarter(now, 15);
      const upcomingQ = getUpcomingNepalFiscalQuarter(now, 15);

      const daysUntil = (isoDate: string): number => {
        const t = Date.parse(`${isoDate}T00:00:00Z`);
        const base = Date.parse(`${todayIso}T00:00:00Z`);
        if (Number.isNaN(t) || Number.isNaN(base)) return 0;
        return Math.round((t - base) / 86_400_000);
      };

      const kbData = regulatoryKb.queryKnowledgeBase();
      const fiscalDeadlines: CatalystDeadlineItem[] = [
        {
          id: 'poush-end-agm',
          title: `FY ${fiscalContext.latestCompletedFy} Annual Report & Poush-End AGM Cutoff`,
          date: fiscalContext.poushEndApproxDate,
          daysRemaining: daysUntil(fiscalContext.poushEndApproxDate),
          category: 'Fiscal Deadline',
          description: fiscalContext.ruleSummary,
        },
        {
          id: 'active-quarter-window',
          title: `${activeQ.quarter} FY ${activeQ.fiscalYear} Unaudited Statement Window`,
          date: activeQ.checkStartDate,
          daysRemaining: daysUntil(activeQ.checkStartDate),
          category: 'Reporting Window',
          description: `Quarter ended ~${activeQ.quarterEndApprox}; reporting compliance checkpoint opens ${activeQ.checkStartDate}.`,
        },
        {
          id: 'upcoming-quarter-window',
          title: `Upcoming ${upcomingQ.quarter} FY ${upcomingQ.fiscalYear} Reporting Window`,
          date: upcomingQ.checkStartDate,
          daysRemaining: daysUntil(upcomingQ.checkStartDate),
          category: 'Reporting Window',
          description: `Quarter ends ~${upcomingQ.quarterEndApprox}; automated collector pulls +15d post close (${upcomingQ.checkStartDate}).`,
        },
      ];

      for (const l of kbData.lockInEvents.slice(0, 12)) {
        if ((l.daysRemaining ?? 999) >= -7 && (l.daysRemaining ?? 999) <= 180) {
          fiscalDeadlines.push({
            id: `lock-${l.id}`,
            title: `${l.symbol} ${l.shareholderCategory} Lock-In Expiry`,
            date: l.unlockDate,
            daysRemaining: l.daysRemaining ?? daysUntil(l.unlockDate),
            category: 'Lock-In',
            description: l.headline,
          });
        }
      }

      for (const a of kbData.corporateActions.slice(0, 15)) {
        const targetDate = a.bookClosureDate || a.agmDate || a.exDate;
        if (!targetDate) continue;
        const dRem = daysUntil(targetDate);
        if (dRem >= -7 && dRem <= 120) {
          fiscalDeadlines.push({
            id: `ca-${a.id}`,
            title: `${a.symbol} ${a.actionType} (${a.bonusPct ? `${a.bonusPct}% Bonus` : a.cashPct ? `${a.cashPct}% Cash` : a.headline.slice(0, 32)})`,
            date: targetDate,
            daysRemaining: dRem,
            category: a.actionType === 'AGM' ? 'AGM' : 'Book Closure',
            description: a.headline,
          });
        }
      }

      fiscalDeadlines.sort((a, b) => a.daysRemaining - b.daysRemaining);

      const evaluated = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        kbMap: regulatoryKb.getAllCompanyEntries(),
      });

      const valuationTriggers: CatalystValuationTrigger[] = [];
      for (const row of evaluated.rows) {
        if (!row.hasFundamentalData) continue;
        const mos = row.keyMetrics.marginOfSafetyPct;
        const epsQ4 = row.keyMetrics.epsVsQ4Avg3yPct;
        const opQ4 = row.keyMetrics.operatingProfitVsQ4Avg3yPct;
        const hasCaution = row.keyMetrics.earningsQuality.hasNonOperatingCaution;
        const dir = row.comingQuarterOutlook.direction;

        if ((mos !== null && mos >= 15) && row.scores.fundamentalQualityScore >= 55) {
          valuationTriggers.push({
            symbol: row.symbol,
            companyName: row.companyName,
            sector: row.sector,
            ltp: row.market.ltp,
            compositeFairValue: row.keyMetrics.intrinsicValue,
            marginOfSafetyPct: mos,
            epsVsQ4Avg3yPct: epsQ4,
            operatingProfitVsQ4Avg3yPct: opQ4,
            comingQuarterDirection: dir,
            triggerType: 'Deep Buy Zone',
            headline: `Trades at +${mos.toFixed(1)}% Margin of Safety below fair value (Rs ${row.keyMetrics.intrinsicValue?.toFixed(0) ?? '—'}) with Quality ${row.scores.fundamentalQualityScore.toFixed(0)}/100.`,
          });
        } else if (
          (hasCaution ? (opQ4 ?? -999) >= 12 : (epsQ4 ?? -999) >= 12) &&
          row.scores.overallScore >= 56
        ) {
          const metricVal = hasCaution ? opQ4! : epsQ4!;
          valuationTriggers.push({
            symbol: row.symbol,
            companyName: row.companyName,
            sector: row.sector,
            ltp: row.market.ltp,
            compositeFairValue: row.keyMetrics.intrinsicValue,
            marginOfSafetyPct: mos,
            epsVsQ4Avg3yPct: epsQ4,
            operatingProfitVsQ4Avg3yPct: opQ4,
            comingQuarterDirection: dir,
            triggerType: '3Y Q4 Beat Leader',
            headline: `${hasCaution ? 'Operating Profit' : 'Annualized EPS'} beats 3Y Q4 baseline by +${metricVal.toFixed(1)}% (${dir}).`,
          });
        } else if (dir === 'Blow Up' || dir === 'Moderate Upside') {
          valuationTriggers.push({
            symbol: row.symbol,
            companyName: row.companyName,
            sector: row.sector,
            ltp: row.market.ltp,
            compositeFairValue: row.keyMetrics.intrinsicValue,
            marginOfSafetyPct: mos,
            epsVsQ4Avg3yPct: epsQ4,
            operatingProfitVsQ4Avg3yPct: opQ4,
            comingQuarterDirection: dir,
            triggerType: 'Earnings Inflection',
            headline: row.comingQuarterOutlook.reasons[0] || `Coming quarter outlook signals ${dir}.`,
          });
        }
      }

      const payload: CatalystCalendarResponse = {
        generatedAt: new Date().toISOString(),
        asOfDate: todayIso,
        fiscalContext,
        kbSummary: kbData.summary,
        geminiConfigured: regulatoryKb.isGeminiConfigured(),
        hasGitHubToken: Boolean(process.env.GITHUB_TOKEN?.trim()),
        lockInEvents: kbData.lockInEvents,
        corporateActions: kbData.corporateActions,
        fiscalDeadlines: fiscalDeadlines.slice(0, 30),
        valuationTriggers: valuationTriggers.slice(0, 24),
        recentNotices: kbData.notices.slice(0, 25),
      };
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build catalysts & lock-in calendar',
      });
    }
  });

  app.get('/api/intelligence/sector-rotation', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      res.json(
        computeSectorRotation(store, fundamentalVault, {
          equityOnly,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute sector rotation',
      });
    }
  });

  app.get('/api/intelligence/signal-scorecard', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      res.json(computeSignalScorecard(store, fundamentalVault, regulatoryKb, { equityOnly }));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute signal scorecard',
      });
    }
  });

  // ---------------------------------------------------------------- Corporate Quarterly Financials (data/financial/)
  app.get('/api/financials', (_req, res) => {
    try {
      res.json({
        folder: 'data/financial',
        items: listSavedFinancials(DATA_DIR),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list saved financials',
      });
    }
  });

  app.post('/api/financials/scrape-batch', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      let symbols: string[] = Array.isArray(req.body?.symbols)
        ? req.body.symbols.map((s: unknown) => String(s || '').trim().toUpperCase()).filter(isValidSymbol)
        : [];

      if (symbols.length === 0) {
        const allDates = store.getDates();
        const latestDay = allDates[allDates.length - 1];
        if (latestDay) {
          symbols = store
            .getDayPrices(latestDay, true)
            .sort((a, b) => b.turnover - a.turnover)
            .slice(0, 10)
            .map((r) => r.symbol);
        }
      }

      if (symbols.length === 0) {
        res.status(400).json({ error: 'No valid symbols available to fetch' });
        return;
      }

      const activeQ = getActiveNepalFiscalQuarter(new Date(), 15);
      const skipped: string[] = [];
      const toScrape = force
        ? symbols
        : symbols.filter((sym) => {
            if (fundamentalVault.hasQuarterData(sym, activeQ.fiscalYear, activeQ.quarter)) {
              skipped.push(sym);
              return false;
            }
            return true;
          });

      const result =
        toScrape.length > 0
          ? await scrapeBatchFinancials(DATA_DIR, toScrape)
          : { total: 0, succeeded: [], failed: [] };

      for (const sym of result.succeeded) {
        const snap = getSavedFinancials(DATA_DIR, sym);
        if (snap) {
          for (const rec of normalizeShareSansarSnapshot(snap)) {
            fundamentalVault.upsertStatementRecord(rec, [
              {
                title: `${sym} Financial Reports`,
                uri: snap.sourceUrl,
                category: 'NEPSE Portal',
              },
            ]);
          }
        }
      }
      if (result.succeeded.length > 0) {
        fundamentalVault.writeConsolidatedQuarterlyCsv();
        void scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(financials): update quarterly financials for ${result.succeeded.slice(0, 5).join(', ')}`
        );
      }
      fundamentalMonitor.syncEntriesFromMarketAndVault(true);

      res.json({
        ...result,
        skipped,
        items: listSavedFinancials(DATA_DIR),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch financials fetch failed',
      });
    }
  });

  app.get('/api/screener/vault-csv', (_req, res) => {
    try {
      const csvPath = fundamentalVault.writeConsolidatedQuarterlyCsv();
      res.download(csvPath, 'nepse_quarterly_metrics.csv');
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build consolidated vault CSV',
      });
    }
  });

  app.get('/api/financials/:symbol', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    if (req.query.format === 'csv') {
      const csvPath = getSavedFinancialCsvPath(DATA_DIR, symbol);
      if (!csvPath) {
        res.status(404).json({ error: `No saved CSV financials found for ${symbol}` });
        return;
      }
      res.download(csvPath, `${symbol}_quarterly_financials.csv`);
      return;
    }
    const saved = getSavedFinancials(DATA_DIR, symbol);
    if (!saved) {
      res.status(404).json({ error: `No saved financials for ${symbol} yet` });
      return;
    }
    res.json(saved);
  });

  app.post('/api/financials/:symbol/scrape', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const force = Boolean(req.body?.force);
      const activeQ = getActiveNepalFiscalQuarter(new Date(), 15);
      if (!force && fundamentalVault.hasQuarterData(symbol, activeQ.fiscalYear, activeQ.quarter)) {
        const existing = getSavedFinancials(DATA_DIR, symbol);
        if (existing) {
          res.json({ ...existing, skipped: true });
          return;
        }
      }

      const snapshot = await scrapeCompanyFinancials(DATA_DIR, symbol);
      for (const rec of normalizeShareSansarSnapshot(snapshot)) {
        fundamentalVault.upsertStatementRecord(rec, [
          {
            title: `${symbol} Financial Reports`,
            uri: snapshot.sourceUrl,
            category: 'NEPSE Portal',
          },
        ]);
      }
      fundamentalVault.writeConsolidatedQuarterlyCsv();
      fundamentalMonitor.syncEntriesFromMarketAndVault(true);
      invalidatePrimaryReadCaches();
      void scheduler.triggerAutoGitHubPush(
        'kb',
        `chore(financials): update quarterly statement ledger for ${symbol}`
      );
      res.json(snapshot);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `Failed to fetch financials for ${symbol}`,
      });
    }
  });

  // ---------------------------------------------------------------- Fundamental Intelligence & Multi-Investor Screener Routes
  app.get('/api/screener/overview', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const fiscalYear =
        typeof req.query.fiscalYear === 'string' && req.query.fiscalYear.trim()
          ? req.query.fiscalYear.trim()
          : undefined;
      const quarter =
        typeof req.query.quarter === 'string' &&
        ['Q1', 'Q2', 'Q3', 'Q4', 'Annual'].includes(req.query.quarter.trim())
          ? (req.query.quarter.trim() as QuarterCode)
          : undefined;

      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      const statusMap = fundamentalMonitor.getStatusMap();
      const regProfileMap = regulatoryIntelligence.getCompanyProfileMap(
        store,
        fundamentalVault,
        regulatoryKb
      );
      const evaluated = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly,
        fiscalYear,
        quarter,
        monitorStatusMap: statusMap,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        annualWeightPct,
        kbMap: regulatoryKb.getAllCompanyEntries(),
        regProfileMap,
      });

      const activeQ = getActiveNepalFiscalQuarter(
        new Date(),
        fundamentalMonitor.getStatus(equityOnly).config.delayDaysAfterQuarterEnd
      );

      const rankingCounts: Record<RankingCategory, number> = {
        overall_top: 0,
        fundamentally_strong: 0,
        high_growth: 0,
        undervalued: 0,
        defensive_value: 0,
        high_turnover_fundamental: 0,
        positive_momentum_fundamental: 0,
        quality_compounders: 0,
      };
      const consensusCounts: Record<ConsensusTag, number> = {
        buffett_munger: 0,
        graham_marks: 0,
        lynch_fisher: 0,
        greenblatt_graham: 0,
        buffett_pabrai: 0,
        marks_templeton: 0,
      };

      const sectorSet = new Set<string>();
      for (const row of evaluated.rows) {
        sectorSet.add(row.sector);
        for (const rTag of row.rankingQualifiers) {
          rankingCounts[rTag]++;
        }
        for (const cMatch of row.consensusMatches) {
          if (cMatch.qualified) consensusCounts[cMatch.id]++;
        }
      }

      const fySet = new Set<string>();
      for (const ledger of fundamentalVault.getAllLedgers()) {
        for (const rec of ledger.records) fySet.add(rec.fiscalYear);
      }

      // Apply optional filters
      let rows = evaluated.rows;
      const sectorFilter =
        typeof req.query.sector === 'string' && req.query.sector !== 'All'
          ? req.query.sector.trim()
          : null;
      const rankingFilter =
        typeof req.query.ranking === 'string' && req.query.ranking !== 'all'
          ? (req.query.ranking.trim() as RankingCategory)
          : null;
      const consensusFilter =
        typeof req.query.consensus === 'string' && req.query.consensus !== 'all'
          ? (req.query.consensus.trim() as ConsensusTag)
          : null;
      const statusFilter =
        typeof req.query.status === 'string' && req.query.status !== 'all'
          ? req.query.status.trim()
          : null;
      const onlyEvaluated = req.query.onlyEvaluated === 'true';
      const searchQ =
        typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const minQuality = req.query.minQuality ? Number(req.query.minQuality) : null;
      const minMos = req.query.minMos ? Number(req.query.minMos) : null;
      const minPe = req.query.minPe ? Number(req.query.minPe) : null;
      const maxPe = req.query.maxPe ? Number(req.query.maxPe) : null;
      const maxPb = req.query.maxPb ? Number(req.query.maxPb) : null;
      const maxPeg = req.query.maxPeg ? Number(req.query.maxPeg) : null;
      const minEps = req.query.minEps ? Number(req.query.minEps) : null;
      const minRoe = req.query.minRoe ? Number(req.query.minRoe) : null;
      const maxDe = req.query.maxDe ? Number(req.query.maxDe) : null;
      const maxNpl = req.query.maxNpl ? Number(req.query.maxNpl) : null;
      const minEpsYoy = req.query.minEpsYoy ? Number(req.query.minEpsYoy) : null;
      const minEpsQoq = req.query.minEpsQoq ? Number(req.query.minEpsQoq) : null;
      const minProfitYoy = req.query.minProfitYoy ? Number(req.query.minProfitYoy) : null;
      const improvingQoq = req.query.improvingQoq === 'true';
      const outlookFilter =
        typeof req.query.outlook === 'string' && req.query.outlook !== 'all'
          ? req.query.outlook.trim()
          : null;

      if (onlyEvaluated) rows = rows.filter((r) => r.hasFundamentalData);
      if (outlookFilter === 'blow_up') {
        rows = rows.filter(
          (r) =>
            r.comingQuarterOutlook.direction === 'Blow Up' ||
            r.comingQuarterOutlook.direction === 'Moderate Upside'
        );
      } else if (outlookFilter === 'blow_down') {
        rows = rows.filter(
          (r) =>
            r.comingQuarterOutlook.direction === 'Blow Down' ||
            r.comingQuarterOutlook.direction === 'Downside Risk'
        );
      }
      if (sectorFilter) {
        rows = rows.filter(
          (r) => r.sector === sectorFilter || r.sectorGroup === sectorFilter
        );
      }
      if (rankingFilter) {
        rows = rows.filter((r) => r.rankingQualifiers.includes(rankingFilter));
      }
      if (consensusFilter) {
        rows = rows.filter((r) =>
          r.consensusMatches.some((c) => c.id === consensusFilter && c.qualified)
        );
      }
      if (statusFilter) {
        rows = rows.filter((r) => r.reportingStatus === statusFilter);
      }
      if (searchQ) {
        rows = rows.filter(
          (r) =>
            r.symbol.toLowerCase().includes(searchQ) ||
            r.companyName.toLowerCase().includes(searchQ) ||
            r.sector.toLowerCase().includes(searchQ)
        );
      }
      if (minQuality !== null && Number.isFinite(minQuality)) {
        rows = rows.filter((r) => r.scores.fundamentalQualityScore >= minQuality);
      }
      if (minMos !== null && Number.isFinite(minMos)) {
        rows = rows.filter((r) => (r.keyMetrics.marginOfSafetyPct ?? -999) >= minMos);
      }
      if (minPe !== null && Number.isFinite(minPe)) {
        rows = rows.filter((r) => r.keyMetrics.pe !== null && r.keyMetrics.pe >= minPe);
      }
      if (maxPe !== null && Number.isFinite(maxPe)) {
        rows = rows.filter(
          (r) => r.keyMetrics.pe !== null && r.keyMetrics.pe > 0 && r.keyMetrics.pe <= maxPe
        );
      }
      if (maxPb !== null && Number.isFinite(maxPb)) {
        rows = rows.filter(
          (r) => r.keyMetrics.pb !== null && r.keyMetrics.pb > 0 && r.keyMetrics.pb <= maxPb
        );
      }
      if (maxPeg !== null && Number.isFinite(maxPeg)) {
        rows = rows.filter(
          (r) => r.keyMetrics.peg !== null && r.keyMetrics.peg > 0 && r.keyMetrics.peg <= maxPeg
        );
      }
      if (minEps !== null && Number.isFinite(minEps)) {
        rows = rows.filter((r) => r.keyMetrics.eps !== null && r.keyMetrics.eps >= minEps);
      }
      if (minRoe !== null && Number.isFinite(minRoe)) {
        rows = rows.filter((r) => r.keyMetrics.roePct !== null && r.keyMetrics.roePct >= minRoe);
      }
      if (maxDe !== null && Number.isFinite(maxDe)) {
        rows = rows.filter(
          (r) => r.keyMetrics.debtToEquity === null || r.keyMetrics.debtToEquity <= maxDe
        );
      }
      if (maxNpl !== null && Number.isFinite(maxNpl)) {
        rows = rows.filter(
          (r) => r.keyMetrics.nplPct === null || r.keyMetrics.nplPct <= maxNpl
        );
      }
      if (minEpsYoy !== null && Number.isFinite(minEpsYoy)) {
        rows = rows.filter(
          (r) => r.keyMetrics.epsYoyPct !== null && r.keyMetrics.epsYoyPct >= minEpsYoy
        );
      }
      if (minEpsQoq !== null && Number.isFinite(minEpsQoq)) {
        rows = rows.filter(
          (r) => r.keyMetrics.epsQoqPct !== null && r.keyMetrics.epsQoqPct >= minEpsQoq
        );
      }
      if (minProfitYoy !== null && Number.isFinite(minProfitYoy)) {
        rows = rows.filter(
          (r) => r.keyMetrics.netProfitYoyPct !== null && r.keyMetrics.netProfitYoyPct >= minProfitYoy
        );
      }
      if (improvingQoq) {
        rows = rows.filter(
          (r) => r.keyMetrics.epsQoqPct !== null && r.keyMetrics.epsQoqPct > 0
        );
      }

      const regFilter =
        typeof req.query.regFilter === 'string'
          ? (req.query.regFilter.trim() as RegulatoryScreenerFilterKey)
          : 'all';
      if (regFilter && regFilter !== 'all') {
        const regOverview =
          regFilter === 'recent_30d' ||
          regFilter === 'nrb_affected' ||
          regFilter === 'nia_affected' ||
          regFilter === 'sebon_affected' ||
          regFilter === 'cdsc_affected'
            ? regulatoryIntelligence.getOverview(store, fundamentalVault, regulatoryKb)
            : null;
        const regDocById = regOverview
          ? new Map(regOverview.documents.map((d) => [d.docId, d]))
          : null;
        const cutoff30d = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

        rows = rows.filter((r) => {
          const rp = r.regulatoryProfile;
          if (!rp) return false;
          switch (regFilter) {
            case 'high_reg_risk':
              return rp.regulatoryFundamentalRiskScore >= 55;
            case 'high_reg_opportunity':
              return rp.regulatoryOpportunityScore >= 52;
            case 'recent_30d':
              return rp.linkedDocumentIds.some((id) => {
                const doc = regDocById?.get(id);
                return Boolean(doc?.publishedDateAd && doc.publishedDateAd >= cutoff30d);
              });
            case 'pending_changes':
              return rp.pendingRegulatoryChangeCount > 0;
            case 'compliance_deadline':
              return Boolean(rp.upcomingComplianceDeadline);
            case 'nrb_affected':
              return rp.linkedDocumentIds.some((id) => regDocById?.get(id)?.sourceId === 'nrb');
            case 'nia_affected':
              return rp.linkedDocumentIds.some((id) => regDocById?.get(id)?.sourceId === 'nia');
            case 'sebon_affected':
              return rp.linkedDocumentIds.some((id) => regDocById?.get(id)?.sourceId === 'sebon');
            case 'cdsc_affected':
              return rp.linkedDocumentIds.some((id) => regDocById?.get(id)?.sourceId === 'cdsc');
            case 'beneficiary':
              return (
                rp.regulatoryOpportunityScore >= 50 &&
                rp.regulatoryEarningsImpactScore > 0
              );
            case 'risk_exposed':
              return (
                rp.regulatoryFundamentalRiskScore >= 50 &&
                rp.regulatoryEarningsImpactScore < 0
              );
            case 'active_alerts':
              return rp.activeRegulatoryAlertCount > 0;
            default:
              return true;
          }
        });
      }

      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'overallScore';
      rows = [...rows].sort((a, b) => {
        if (a.hasFundamentalData !== b.hasFundamentalData) {
          return a.hasFundamentalData ? -1 : 1;
        }
        const getVal = (r: ScreenedCompanyRow): number => {
          switch (sortBy as string | RegulatoryScreenerSortKey) {
            case 'quality':
              return r.scores.fundamentalQualityScore;
            case 'value':
              return r.scores.valuationAttractivenessScore;
            case 'growth':
              return r.scores.growthScore;
            case 'risk':
              return r.scores.riskManagementScore;
            case 'compounding':
              return r.scores.longTermCompoundingScore;
            case 'mos':
              return r.keyMetrics.marginOfSafetyPct ?? -999;
            case 'roe':
              return r.keyMetrics.roePct ?? -999;
            case 'pe':
              return r.keyMetrics.pe !== null && r.keyMetrics.pe > 0 ? -r.keyMetrics.pe : -999;
            case 'eps':
              return r.keyMetrics.eps ?? -999;
            case 'peg':
              return r.keyMetrics.peg !== null && r.keyMetrics.peg > 0 ? -r.keyMetrics.peg : -999;
            case 'epsYoy':
              return r.keyMetrics.epsYoyPct ?? -999;
            case 'epsQoq':
              return r.keyMetrics.epsQoqPct ?? -999;
            case 'profitYoy':
              return r.keyMetrics.netProfitYoyPct ?? -999;
            case 'cagr3y':
              return r.keyMetrics.epsCagr3yPct ?? -999;
            case 'turnover':
              return r.market.turnover ?? -1;
            case 'consensus':
              return r.passedInvestorCount;
            case 'blowUp':
              return r.hasFundamentalData ? r.comingQuarterOutlook.score : -999;
            case 'blowDown':
              return r.hasFundamentalData ? -r.comingQuarterOutlook.score : -999;
            case 'regRiskDesc':
              return r.regulatoryProfile?.regulatoryFundamentalRiskScore ?? -1;
            case 'regOpportunityDesc':
              return r.regulatoryProfile?.regulatoryOpportunityScore ?? -1;
            case 'regEarningsImpactDesc':
              return r.regulatoryProfile?.regulatoryEarningsImpactScore ?? -999;
            case 'regComplianceRiskDesc':
              return r.regulatoryProfile?.complianceRiskScore ?? -1;
            case 'regPolicySupportDesc':
              return r.regulatoryProfile?.sectorPolicySupportScore ?? -1;
            default:
              return r.scores.overallScore;
          }
        };
        return getVal(b) - getVal(a);
      });

      const withFun = evaluated.rows.filter((r) => r.hasFundamentalData);
      res.json({
        generatedAt: new Date().toISOString(),
        marketDate: evaluated.marketDate,
        annualWeightPct: evaluated.annualWeightPct,
        activeFiscalQuarter: activeQ,
        universeStats: {
          totalSymbols: evaluated.rows.length,
          withFundamentals: withFun.length,
          withAnnualReports: withFun.filter((r) => r.reportWeighting.hasAnnualReport).length,
          publishedActiveQuarter: evaluated.rows.filter((r) => r.reportingStatus === 'Published').length,
          pendingActiveQuarter: evaluated.rows.filter((r) => r.reportingStatus === 'Pending').length,
          retryingCount: evaluated.rows.filter((r) => r.reportingStatus === 'Retrying').length,
          failedCount: evaluated.rows.filter((r) => r.reportingStatus === 'Failed').length,
          incompleteCount: withFun.filter((r) =>
            r.latestPeriod.dataQualityFlags.includes('incomplete')
          ).length,
          outdatedCount: withFun.filter((r) =>
            r.latestPeriod.dataQualityFlags.includes('outdated')
          ).length,
        },
        sectors: Array.from(sectorSet).sort(),
        fiscalYears: Array.from(fySet).sort().reverse(),
        rankingCounts,
        consensusCounts,
        rows,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Fundamental screener evaluation failed',
      });
    }
  });

  app.get('/api/screener/company/:symbol', async (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      await backgroundArchiveWatcher.ensureSymbolSyncedOnBrowseAsync(symbol);
      const equityOnly = req.query.equityOnly !== 'false';
      const fiscalYear =
        typeof req.query.fiscalYear === 'string' && req.query.fiscalYear.trim()
          ? req.query.fiscalYear.trim()
          : undefined;
      const quarter =
        typeof req.query.quarter === 'string' &&
        ['Q1', 'Q2', 'Q3', 'Q4', 'Annual'].includes(req.query.quarter.trim())
          ? (req.query.quarter.trim() as QuarterCode)
          : undefined;

      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      const regProfileMap = regulatoryIntelligence.getCompanyProfileMap(
        store,
        fundamentalVault,
        regulatoryKb
      );
      const evaluated = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly,
        fiscalYear,
        quarter,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        annualWeightPct,
        kbMap: regulatoryKb.getAllCompanyEntries(),
        regProfileMap,
      });

      const detail = evaluated.bySymbol.get(symbol);
      if (!detail) {
        const pendingRow = evaluated.rows.find((r) => r.symbol === symbol);
        if (pendingRow) {
          res.status(404).json({
            error: `No financial statements collected yet for ${symbol}. Click Refresh to collect.`,
            pendingSummary: pendingRow,
          });
          return;
        }
        res.status(404).json({ error: `Company ${symbol} not found in universe` });
        return;
      }
      const overview = buildExplorerOverview({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        companyIntel: companyIntel.getArchivedCompanyIntel(symbol),
        symbol,
        equityOnly,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        regProfile: regProfileMap.get(symbol) ?? null,
      });
      const phase5 = buildPhase5CompanyBundle({
        symbol,
        companyName: detail.summary.companyName,
        sector: detail.summary.sector,
        sectorGroup: detail.summary.sectorGroup,
        marketPriceDate: detail.summary.market.date || store.getDates().slice(-1)[0] || null,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        store,
        archive: phase5Archive,
        fundamental: detail,
        sectorBenchmark: overview.sectorBenchmark,
        technical: overview.technical,
        kbEntry: overview.kbEntry,
        companyIntel: overview.companyIntel ?? null,
        regProfile: regProfileMap.get(symbol) ?? null,
        lockInEvents: overview.lockInEvents,
      });
      res.json({ ...detail, phase5 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect company fundamentals',
      });
    }
  });

  app.get('/api/screener/export', (req, res) => {
    try {
      const format = req.query.format === 'excel' ? 'excel' : 'csv';
      const equityOnly = req.query.equityOnly !== 'false';
      const symbolParam =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim().toUpperCase()
          : null;

      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      const evaluated = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        annualWeightPct,
        kbMap: regulatoryKb.getAllCompanyEntries(),
      });

      if (symbolParam) {
        const detail = evaluated.bySymbol.get(symbolParam);
        if (!detail) {
          res.status(404).json({ error: `No fundamental ledger available to export for ${symbolParam}` });
          return;
        }
        const exported = buildSpreadsheetExport(format, [
          {
            name: `${symbolParam} History`,
            headers: [
              'Symbol',
              'Fiscal Year',
              'Quarter',
              'Publication Date',
              'Collection Date',
              'Source',
              'Validation',
              'EPS (NPR)',
              'Net Profit (Cr)',
              'Revenue (Cr)',
              'Net Margin %',
              'ROE %',
              'ROA %',
              'ROIC %',
              'BVPS (NPR)',
              'Net Worth (Cr)',
              'Assets (Cr)',
              'Liabilities (Cr)',
              'Reserves (Cr)',
              'Debt/Equity',
              'NPL %',
              'CAR %',
              'OCF (Cr)',
              'FCF (Cr)',
            ],
            rows: detail.statements.map((st) => [
              st.symbol,
              st.fiscalYear,
              st.quarter,
              st.publicationDate ?? 'Unavailable',
              st.collectionDate.slice(0, 10),
              st.dataSource,
              st.validationStatus,
              st.metrics.eps.value,
              st.metrics.netProfit.value !== null ? Number((st.metrics.netProfit.value / 1e7).toFixed(2)) : null,
              st.metrics.revenue.value !== null ? Number((st.metrics.revenue.value / 1e7).toFixed(2)) : null,
              st.metrics.netProfitMarginPct.value,
              st.metrics.roePct.value,
              st.metrics.roaPct.value,
              st.metrics.roicPct.value,
              st.metrics.bvps.value,
              st.metrics.netWorth.value !== null ? Number((st.metrics.netWorth.value / 1e7).toFixed(2)) : null,
              st.metrics.totalAssets.value !== null ? Number((st.metrics.totalAssets.value / 1e7).toFixed(2)) : null,
              st.metrics.totalLiabilities.value !== null ? Number((st.metrics.totalLiabilities.value / 1e7).toFixed(2)) : null,
              st.metrics.reserves.value !== null ? Number((st.metrics.reserves.value / 1e7).toFixed(2)) : null,
              st.metrics.debtToEquity.value,
              st.metrics.nplPct.value,
              st.metrics.carPct.value,
              st.metrics.operatingCashFlow.value !== null ? Number((st.metrics.operatingCashFlow.value / 1e7).toFixed(2)) : null,
              st.metrics.freeCashFlow.value !== null ? Number((st.metrics.freeCashFlow.value / 1e7).toFixed(2)) : null,
            ]),
          },
          {
            name: 'Investor Models',
            headers: ['Investor', 'Score', 'Qualified', 'Coverage %', 'Philosophy', 'Summary'],
            rows: Object.values(detail.investorDetails).map((inv) => [
              inv.investorName,
              inv.score,
              inv.qualified ? 'YES' : 'NO',
              inv.dataCoveragePct,
              inv.philosophy,
              inv.summary,
            ]),
          },
        ]);

        res.setHeader('Content-Type', exported.contentType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${symbolParam}_fundamentals.${exported.extension}"`
        );
        res.send(exported.body);
        return;
      }

      const targetRows = evaluated.rows.filter((r) => r.hasFundamentalData);
      const exported = buildSpreadsheetExport(format, [
        {
          name: 'NEPSE Screener',
          headers: [
            'Symbol',
            'Company',
            'Sector',
            'Period',
            'Source',
            'Validation',
            'Verdict',
            'Overall Score',
            'Quality Score',
            'Value Score',
            'Growth Score',
            'Risk Score',
            'LTP',
            'Intrinsic Value',
            'Margin of Safety %',
            'P/E',
            'P/B',
            'PEG',
            'EPS',
            'Prev Period',
            'Prev EPS',
            'EPS QoQ %',
            'EPS YoY %',
            '3Y EPS CAGR %',
            'Net Profit YoY %',
            'Revenue YoY %',
            'ROE %',
            'ROE Δ pp',
            'ROA %',
            'ROIC %',
            'Net Margin %',
            'NPL %',
            'D/E',
            'Buffett',
            'Munger',
            'Graham',
            'Lynch',
            'Marks',
            'Fisher',
            'Greenblatt',
            'Templeton',
            'Pabrai',
            'Passed Investors',
            'Consensus Matches',
            'Next Qtr Target',
            'Next Qtr Direction',
            'Next Qtr Score',
            'Next Qtr Reasons',
            'Next Qtr References',
          ],
          rows: targetRows.map((r) => [
            r.symbol,
            r.companyName,
            r.sector,
            r.latestPeriod.periodLabel,
            r.latestPeriod.dataSource,
            r.latestPeriod.validationStatus,
            r.recommendation.verdict,
            r.scores.overallScore,
            r.scores.fundamentalQualityScore,
            r.scores.valuationAttractivenessScore,
            r.scores.growthScore,
            r.scores.riskManagementScore,
            r.market.ltp,
            r.keyMetrics.intrinsicValue,
            r.keyMetrics.marginOfSafetyPct,
            r.keyMetrics.pe,
            r.keyMetrics.pb,
            r.keyMetrics.peg,
            r.keyMetrics.eps,
            r.keyMetrics.prevPeriodLabel,
            r.keyMetrics.prevEps,
            r.keyMetrics.epsQoqPct,
            r.keyMetrics.epsYoyPct,
            r.keyMetrics.epsCagr3yPct,
            r.keyMetrics.netProfitYoyPct,
            r.keyMetrics.revenueYoyPct,
            r.keyMetrics.roePct,
            r.keyMetrics.roeQoqDeltaPct,
            r.keyMetrics.roaPct,
            r.keyMetrics.roicPct,
            r.keyMetrics.netMarginPct,
            r.keyMetrics.nplPct,
            r.keyMetrics.debtToEquity,
            r.investorScores.buffett,
            r.investorScores.munger,
            r.investorScores.graham,
            r.investorScores.lynch,
            r.investorScores.marks,
            r.investorScores.fisher,
            r.investorScores.greenblatt,
            r.investorScores.templeton,
            r.investorScores.pabrai,
            r.passedInvestorCount,
            r.consensusMatches.filter((c) => c.qualified).map((c) => c.label).join('; '),
            r.comingQuarterOutlook.comingQuarterLabel,
            r.comingQuarterOutlook.direction,
            r.comingQuarterOutlook.score,
            r.comingQuarterOutlook.reasons.join(' | '),
            r.comingQuarterOutlook.references
              .map((ref) => (ref.url ? `${ref.label} (${ref.url})` : ref.label))
              .join(' | '),
          ]),
        },
      ]);

      res.setHeader('Content-Type', exported.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="nepse_fundamental_screener.${exported.extension}"`
      );
      res.send(exported.body);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Export failed',
      });
    }
  });

  app.get('/api/screener/monitor', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      res.json(fundamentalMonitor.getStatus(equityOnly));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch fundamental monitor status',
      });
    }
  });

  app.put('/api/screener/monitor/config', (req, res) => {
    try {
      const config = fundamentalMonitor.updateConfig(req.body ?? {});
      res.json({ config });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid monitor configuration',
      });
    }
  });

  app.post('/api/screener/refresh/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const crossValidate = req.body?.crossValidate !== undefined ? Boolean(req.body.crossValidate) : undefined;
      const force = Boolean(req.body?.force);
      const result = await fundamentalMonitor.refreshSymbol(symbol, 'manual-single', crossValidate, {
        force,
      });
      invalidatePrimaryReadCaches();
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `Failed to refresh fundamentals for ${symbol}`,
      });
    }
  });

  app.post('/api/screener/refresh-batch', (req, res) => {
    try {
      const modeRaw = String(req.body?.mode || 'pending');
      const mode = (['pending', 'top25', 'top50', 'all', 'due'].includes(modeRaw)
        ? modeRaw
        : 'pending') as 'pending' | 'top25' | 'top50' | 'all' | 'due';
      const force = Boolean(req.body?.force);
      const customSymbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols.map((s: unknown) => String(s || ''))
        : undefined;
      const batch = fundamentalMonitor.startBatchRefresh(mode, force, customSymbols);
      invalidatePrimaryReadCaches();
      res.json(batch);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start batch fundamental refresh',
      });
    }
  });

  // ---------------------------------------------------------------- Master Multi-Factor Screener Route
  app.get('/api/master-screener', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      sendSerializedEntry(req, res, getCachedMasterScreenerEntry(equityOnly, annualWeightPct).serialized);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute master screener',
      });
    }
  });

  app.get('/api/fundamentals/statements/paginated', (req, res) => {
    try {
      const symbol =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim().toUpperCase()
          : undefined;
      if (symbol && !isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const fiscalYear =
        typeof req.query.fiscalYear === 'string' && req.query.fiscalYear.trim()
          ? req.query.fiscalYear.trim()
          : undefined;
      const quarter =
        typeof req.query.quarter === 'string' && req.query.quarter.trim()
          ? req.query.quarter.trim()
          : undefined;
      const page = req.query.page !== undefined ? Number(req.query.page) : 1;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      res.json(
        fundamentalVault.queryStatementsPaginated({
          symbol,
          fiscalYear,
          quarter,
          page: Number.isFinite(page) ? page : 1,
          limit: Number.isFinite(limit) ? limit : 50,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query paginated statements',
      });
    }
  });

  // ---------------------------------------------------------------- Pricing & Annual Report Valuation Lab Routes
  app.get('/api/valuation/universe', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      res.json(
        getValuationUniverseSummary(store, fundamentalVault, regulatoryKb, {
          equityOnly,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
          annualWeightPct,
          monitorStatusMap: fundamentalMonitor.getStatusMap(),
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build valuation universe',
      });
    }
  });

  app.get('/api/valuation/company/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const annualWeightRaw =
        typeof req.query.annualWeightPct === 'string' && req.query.annualWeightPct.trim()
          ? Number(req.query.annualWeightPct)
          : 70;
      const annualWeightPct = Number.isFinite(annualWeightRaw)
        ? Math.max(0, Math.min(100, Math.round(annualWeightRaw)))
        : 70;

      const dossier = buildCompanyValuationDossier(store, fundamentalVault, regulatoryKb, symbol, {
        equityOnly,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        annualWeightPct,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
      });
      if (!dossier) {
        res.status(404).json({
          error: `No fundamental statement ledger loaded yet for ${symbol}. Refresh statements first.`,
        });
        return;
      }
      res.json(dossier);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute company valuation dossier',
      });
    }
  });

  app.post('/api/valuation/annual-deep-dive', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Valid symbol required' });
      return;
    }
    try {
      const force = Boolean(req.body?.force);
      const out = await runAnnualReportDeepDive(
        store,
        fundamentalVault,
        regulatoryKb,
        symbol,
        force,
        parseBenchmarkFdRate()
      );
      res.json(out);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Annual report deep-dive failed for ${symbol}`,
      });
    }
  });

  // ---------------------------------------------------------------- Multi-Agency Regulatory Hub, FY Knowledge Base & Valuation Lab Routes
  app.get('/api/valuation/screener', (_req, res) => {
    try {
      res.json(getGemScreeningResponse(store, fundamentalVault, kbManager, parseBenchmarkFdRate()));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load valuation gem screener',
      });
    }
  });

  app.get('/api/valuation/knowledge-base/index', (_req, res) => {
    try {
      let companies = kbManager.getCompanyRegistry();
      if (companies.length === 0) {
        kbManager.rebuildIndexes(store, fundamentalVault, {
          seedTopN: 25,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
        });
        companies = kbManager.getCompanyRegistry();
      }
      res.json({
        companies,
        reports: kbManager.getReportRegistry(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load financial knowledge base index',
      });
    }
  });

  app.post('/api/valuation/knowledge-base/rebuild', (req, res) => {
    try {
      const seedTopN =
        req.body?.seedTopN !== undefined ? Math.max(0, Math.min(300, Number(req.body.seedTopN))) : 30;
      const summary = kbManager.rebuildIndexes(store, fundamentalVault, {
        seedTopN,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json({
        ...summary,
        companies: kbManager.getCompanyRegistry(),
        reports: kbManager.getReportRegistry(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to rebuild financial knowledge base indexes',
      });
    }
  });

  app.get('/api/valuation/regulatory/index', (_req, res) => {
    try {
      res.json({
        generatedAt: new Date().toISOString(),
        entries: regulatoryHub.getRegulatoryIndex(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to read regulatory ratings index',
      });
    }
  });

  app.get('/api/valuation/regulatory/:symbol', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      fundamentalVault.initIfNeeded();
      const universe = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly: true,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      const detail = universe.bySymbol.get(symbol);
      if (!detail) {
        res.status(404).json({ error: `No fundamental record found for ${symbol}` });
        return;
      }
      const profile = regulatoryHub.getOrSeedSyncProfile(detail);
      res.json(profile);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to load regulatory profile for ${symbol}`,
      });
    }
  });

  app.post('/api/valuation/regulatory/fetch/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      fundamentalVault.initIfNeeded();
      const universe = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly: true,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      const detail = universe.bySymbol.get(symbol);
      if (!detail) {
        res.status(404).json({ error: `No fundamental record found for ${symbol}` });
        return;
      }
      const profile = await regulatoryHub.fetchCompanyRegulatoryProfile({
        detail,
        forceRefresh: Boolean(req.body?.forceRefresh),
        useGemini: req.body?.useGemini !== false,
      });
      kbManager.rebuildIndexes(store, fundamentalVault, {
        seedTopN: 0,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(profile);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to harvest regulatory data for ${symbol}`,
      });
    }
  });

  app.post('/api/valuation/regulatory/scan-sector', async (req, res) => {
    try {
      fundamentalVault.initIfNeeded();
      const universe = evaluateScreenerUniverse(store, fundamentalVault, {
        equityOnly: true,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      const sectorFilter = typeof req.body?.sectorGroup === 'string' ? req.body.sectorGroup.trim() : '';
      const limit = req.body?.limit !== undefined ? Math.max(1, Math.min(20, Number(req.body.limit))) : 6;
      const requestedSymbols = Array.isArray(req.body?.symbols)
        ? (req.body.symbols as unknown[]).map((s) => String(s || '').trim().toUpperCase()).filter(isValidSymbol)
        : [];
      const targets = requestedSymbols.length > 0
        ? requestedSymbols
            .map((sym) => universe.bySymbol.get(sym))
            .filter((d): d is NonNullable<typeof d> => Boolean(d))
            .slice(0, limit)
        : Array.from(universe.bySymbol.values())
            .filter((d) => !sectorFilter || sectorFilter === 'All' || d.summary.sectorGroup === sectorFilter)
            .slice(0, limit);
      const profiles = await regulatoryHub.batchHarvestCohort({
        details: targets,
        forceRefresh: Boolean(req.body?.forceRefresh),
        useGemini: req.body?.useGemini !== false,
      });
      kbManager.rebuildIndexes(store, fundamentalVault, {
        seedTopN: 0,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json({
        scannedCount: profiles.length,
        profiles,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch regulatory harvest failed',
      });
    }
  });

  app.get('/api/valuation/monitor', (_req, res) => {
    try {
      res.json(postFyMonitor.getStatus(store, fundamentalVault));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect post-FY monitor status',
      });
    }
  });

  app.post('/api/valuation/monitor/run', async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols)
        ? (req.body.symbols as unknown[]).map((s) => String(s || '').trim().toUpperCase()).filter(isValidSymbol)
        : undefined;
      const result = await postFyMonitor.runCycle({
        store,
        vault: fundamentalVault,
        symbols,
        runGeminiForDue: Boolean(req.body?.runGeminiForDue),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Post-FY monitor cycle failed',
      });
    }
  });

  app.get('/api/valuation/workspace/:symbol', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const workspace = buildValuationWorkspace({
        symbol,
        store,
        vault: fundamentalVault,
        kb: kbManager,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(workspace);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : `Failed to build valuation workspace for ${symbol}`,
      });
    }
  });

  app.post('/api/valuation/company/:symbol/calculate', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const overrides = (req.body?.assumptions ?? req.body ?? {}) as Partial<ValuationAssumptionsConfig>;
      const workspace = buildValuationWorkspace({
        symbol,
        store,
        vault: fundamentalVault,
        kb: kbManager,
        assumptionsOverride: overrides,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(workspace);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : `Failed to recalculate valuation for ${symbol}`,
      });
    }
  });

  app.get('/api/valuation/company/:symbol/file', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    const relPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!relPath) {
      res.status(400).json({ error: 'Missing file path parameter' });
      return;
    }
    try {
      res.json(kbManager.readCompanyFile(symbol, relPath));
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'File not found or path denied',
      });
    }
  });

  app.post('/api/valuation/company/:symbol/research', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const workspace = await runInitialCompanyResearch({
        symbol,
        store,
        vault: fundamentalVault,
        kb: kbManager,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(workspace);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `Gemini research failed for ${symbol}`,
      });
    }
  });

  app.post('/api/valuation/company/:symbol/analyze-report', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const body = req.body ?? {};
      const documentType = String(body.documentType || 'Annual Report') as ReportDocumentType;
      const sourceCategory = String(body.sourceCategory || 'Official Company Website') as ReportSourceCategory;
      const fiscalYear = String(body.fiscalYear || getActiveNepalFiscalQuarter().fiscalYear);
      const result = await ingestAndAnalyzeReport({
        symbol,
        fiscalYear,
        documentType,
        sourceCategory,
        sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : null,
        publicationDate: typeof body.publicationDate === 'string' ? body.publicationDate : null,
        agmDate: typeof body.agmDate === 'string' ? body.agmDate : null,
        fileName: typeof body.fileName === 'string' ? body.fileName : null,
        fileBase64Pdf: typeof body.fileBase64Pdf === 'string' ? body.fileBase64Pdf : null,
        rawText: typeof body.rawText === 'string' ? body.rawText : null,
        force: Boolean(body.force),
        store,
        vault: fundamentalVault,
        kb: kbManager,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : `Report analysis failed for ${symbol}`,
      });
    }
  });

  const execFileAsync = promisify(execFile);

  app.get('/api/valuation/automation/status', (_req, res) => {
    try {
      res.json(kbManager.getPipelineExecutionStatus());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load automation pipeline status',
      });
    }
  });

  app.post('/api/valuation/automation/alerts/:alertId/acknowledge', (req, res) => {
    const alertId = String(req.params.alertId || '').trim();
    if (!alertId || alertId.length > 100 || !/^[A-Za-z0-9:._-]+$/.test(alertId)) {
      res.status(400).json({ error: 'Invalid alert ID' });
      return;
    }
    try {
      res.json(kbManager.acknowledgeAlert(alertId));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to acknowledge alert',
      });
    }
  });

  app.put('/api/valuation/automation/notifications', (req, res) => {
    try {
      const body = req.body ?? {};
      res.json(
        kbManager.updateNotificationSettings({
          notifyCriticalRisks:
            typeof body.notifyCriticalRisks === 'boolean' ? body.notifyCriticalRisks : undefined,
          notifyMajorDiscoveries:
            typeof body.notifyMajorDiscoveries === 'boolean' ? body.notifyMajorDiscoveries : undefined,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update notification settings',
      });
    }
  });

  app.post('/api/valuation/automation/run-gather', async (req, res) => {
    try {
      const body = req.body ?? {};
      const scopeRaw = String(body.scope || 'all');
      const scope = ['all', 'company', 'new_only'].includes(scopeRaw) ? scopeRaw : 'all';
      const symbolRaw = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      if (symbolRaw && !isValidSymbol(symbolRaw)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const scriptPath = path.resolve(__dirname, 'scripts', 'gather_financial_knowledge.py');
      const args = [scriptPath, '--scope', scope];
      if (symbolRaw) args.push('--symbol', symbolRaw);
      if (body.fetchWeb) args.push('--fetch-web');
      if (body.useGemini && (process.env.GEMINI_API_KEY || '').trim()) {
        args.push('--use-gemini', '--gemini-limit', '5');
      }
      await execFileAsync('python3', args, {
        cwd: __dirname,
        timeout: 90_000,
        env: {
          ...process.env,
          TZ: 'Asia/Kathmandu',
          NEPSE_DATA: DATA_DIR,
          NEPSE_FINANCIAL_DIR: kbManager.rootDir,
        },
      });
      res.json(kbManager.getPipelineExecutionStatus());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Weekly gathering run failed',
      });
    }
  });

  app.post('/api/valuation/automation/run-distill', async (req, res) => {
    try {
      const body = req.body ?? {};
      const scopeRaw = String(body.scope || 'only_new');
      const scope = ['all', 'company', 'only_new', 'full_historical'].includes(scopeRaw)
        ? scopeRaw
        : 'only_new';
      const symbolRaw = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
      if (symbolRaw && !isValidSymbol(symbolRaw)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const fyRaw = typeof body.fiscalYear === 'string' ? body.fiscalYear.trim() : '';
      if (fyRaw && !/^[0-9]{4}\/[0-9]{2}$/.test(fyRaw)) {
        res.status(400).json({ error: 'Invalid fiscalYear format (expected YYYY/YY)' });
        return;
      }
      const scriptPath = path.resolve(__dirname, 'scripts', 'distill_financial_knowledge.py');
      const args = [scriptPath, '--scope', scope];
      if (symbolRaw) args.push('--symbol', symbolRaw);
      if (fyRaw) args.push('--fy', fyRaw);
      if (body.retryFailed !== false) args.push('--retry-failed');
      if (body.useGemini && (process.env.GEMINI_API_KEY || '').trim()) {
        args.push('--use-gemini');
      }
      await execFileAsync('python3', args, {
        cwd: __dirname,
        timeout: 120_000,
        env: {
          ...process.env,
          TZ: 'Asia/Kathmandu',
          NEPSE_DATA: DATA_DIR,
          NEPSE_FINANCIAL_DIR: kbManager.rootDir,
        },
      });
      kbManager.rebuildIndexes(store, fundamentalVault, {
        seedTopN: 30,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      res.json(kbManager.getPipelineExecutionStatus());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Daily distillation run failed',
      });
    }
  });

  // ---------------------------------------------------------------- Annual Report Analysis & Stock Intelligence Routes
  app.get('/api/annual-reports/universe', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      res.json(getAnnualReportUniverse(store, fundamentalVault, regulatoryKb, { equityOnly }));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build annual report universe',
      });
    }
  });

  app.get('/api/annual-reports/strategic-outlook', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      res.json(
        buildStrategicOutlookHeatmap(store, fundamentalVault, regulatoryKb, {
          equityOnly,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
        })
      );
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to build Strategic Outlook Heat Map',
      });
    }
  });

  app.get('/api/annual-reports/company/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const equityOnly = req.query.equityOnly !== 'false';
      const intel = buildAnnualReportIntelligence(store, fundamentalVault, regulatoryKb, symbol, {
        equityOnly,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
      });
      if (!intel) {
        res.status(404).json({
          error: `No annual or quarterly financial ledger found in the knowledge base for ${symbol}.`,
        });
        return;
      }
      res.json(intel);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to analyze company annual reports',
      });
    }
  });

  app.post('/api/annual-reports/distill', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Valid ticker symbol required' });
      return;
    }
    const fiscalYear =
      typeof req.body?.fiscalYear === 'string' && req.body.fiscalYear.trim()
        ? req.body.fiscalYear.trim()
        : undefined;
    const force = Boolean(req.body?.force);
    try {
      const result = await distillAnnualReportWithAi(
        store,
        fundamentalVault,
        regulatoryKb,
        symbol,
        fiscalYear,
        force
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Annual report distillation failed for ${symbol}`,
      });
    }
  });

  app.post('/api/annual-reports/ingest', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Valid symbol required' });
      return;
    }
    try {
      const result = await ingestAndDistillAnnualReport(store, fundamentalVault, regulatoryKb, {
        symbol,
        fiscalYear: typeof req.body?.fiscalYear === 'string' ? req.body.fiscalYear.trim() : undefined,
        reportUrl:
          typeof req.body?.reportUrl === 'string' && req.body.reportUrl.trim()
            ? req.body.reportUrl.trim()
            : typeof req.body?.sourceUrl === 'string' && req.body.sourceUrl.trim()
              ? req.body.sourceUrl.trim()
              : undefined,
        fileName: typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : undefined,
        mimeType: typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : undefined,
        fileBase64: typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64.trim() : undefined,
        rawText: typeof req.body?.rawText === 'string' ? req.body.rawText : undefined,
      });
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : `Annual report upload/link distillation failed for ${symbol}`;
      const status =
        /unsupported|invalid|provide|exceeds|private|localhost|http/i.test(message) ? 400 : 500;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/annual-reports/backfill-quarters', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Valid ticker symbol required' });
      return;
    }
    const maxNewsArticles = Math.max(
      1,
      Math.min(25, Number.isFinite(Number(req.body?.maxNewsArticles)) ? Number(req.body.maxNewsArticles) : 10)
    );
    try {
      const backfill = await scrapeHistoricalQuartersFromShareSansar(DATA_DIR, symbol, {
        maxNewsArticles,
      });
      const ingestRes = ingestShareSansarHistoricalBackfill(fundamentalVault, backfill);
      res.json({
        symbol,
        upsertedPeriods: ingestRes.upsertedPeriods,
        fiscalYearsInLedger: ingestRes.fiscalYearsInLedger,
        newsTablesParsed: backfill.newsTablesParsed,
        announcementNoticesParsed: backfill.announcementNotices.length,
        recordsInLedger: ingestRes.recordsInLedger,
        errors: backfill.errors,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Historical quarter backfill failed for ${symbol}`,
      });
    }
  });

  // ---------------------------------------------------------------- Knowledge Archive & Live Policy Intel Routes
  app.get('/api/knowledge-archive/status', (req, res) => {
    const symRaw = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    if (symRaw && !isValidSymbol(symRaw)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      res.json(getKnowledgeArchiveStatus(DATA_DIR, symRaw || undefined));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load knowledge archive status',
      });
    }
  });

  app.get('/api/knowledge-archive/live-intel', (req, res) => {
    const symRaw = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    if (symRaw && !isValidSymbol(symRaw)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      res.json(getCachedLivePolicyIntel(DATA_DIR, symRaw || undefined));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load live policy intel cache',
      });
    }
  });

  app.post('/api/knowledge-archive/live-intel', async (req, res) => {
    const symRaw = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
    if (symRaw && !isValidSymbol(symRaw)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const out = await fetchLivePresentFutureIntel(store, fundamentalVault, DATA_DIR, {
        symbol: symRaw || undefined,
        force: Boolean(req.body?.force),
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch live present/future policy intel',
      });
    }
  });

  app.post('/api/knowledge-archive/scrape-sharesansar', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Valid ticker symbol required' });
      return;
    }
    try {
      const out = await scrapeAndArchiveShareSansar(store, fundamentalVault, regulatoryKb, {
        symbol,
        downloadPdfs: req.body?.downloadPdfs !== false,
        distillWithAi: req.body?.distillWithAi !== false,
        backfillQuarters: req.body?.backfillQuarters !== false,
        maxPdfs: Number.isFinite(Number(req.body?.maxPdfs)) ? Number(req.body.maxPdfs) : 4,
        dataDir: DATA_DIR,
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to archive ShareSansar data for ${symbol}`,
      });
    }
  });

  app.post('/api/knowledge-archive/scrape-company-news', async (req, res) => {
    const symRaw = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
    if (symRaw && !isValidSymbol(symRaw)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    const symbolsList = Array.isArray(req.body?.symbols)
      ? req.body.symbols
          .map((s: unknown) => String(s || '').trim().toUpperCase())
          .filter(isValidSymbol)
      : undefined;
    try {
      const out = await runDailyCompanyIntelCrawl(store, fundamentalVault, regulatoryKb, {
        symbol: symRaw || undefined,
        symbols: symbolsList && symbolsList.length > 0 ? symbolsList : undefined,
        batchSize: Number.isFinite(Number(req.body?.batchSize)) ? Number(req.body.batchSize) : undefined,
        distillWithAi: req.body?.distillWithAi !== false,
        fetchArticles: req.body?.fetchArticles !== false,
        maxArticlesToFetch: Number.isFinite(Number(req.body?.maxArticlesToFetch))
          ? Number(req.body.maxArticlesToFetch)
          : undefined,
        includeNepseAlpha: req.body?.includeNepseAlpha !== false,
        nepseAlphaHtml: typeof req.body?.nepseAlphaHtml === 'string' ? req.body.nepseAlphaHtml : undefined,
        force: Boolean(req.body?.force),
        dataDir: DATA_DIR,
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to crawl ShareSansar & NepseAlpha company feed',
      });
    }
  });

  // ---------------------------------------------------------------- Hidden Gems & Regulatory Knowledge Base Routes
  app.get('/api/screener/hidden-gems', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const archetypeRaw =
        typeof req.query.archetype === 'string' && req.query.archetype.trim()
          ? req.query.archetype.trim()
          : 'all';
      const numOpt = (key: string): number | null => {
        const raw = req.query[key];
        if (typeof raw !== 'string' || !raw.trim()) return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
      };

      const annualWeightRaw = numOpt('annualWeightPct');
      const annualWeightPct =
        annualWeightRaw !== null ? Math.max(0, Math.min(100, Math.round(annualWeightRaw))) : 70;

      fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
      const result = evaluateHiddenGems(store, fundamentalVault, regulatoryKb, {
        equityOnly,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        annualWeightPct,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        archetype: archetypeRaw as HiddenGemArchetype | 'all',
        sector: typeof req.query.sector === 'string' ? req.query.sector : 'All',
        search: typeof req.query.search === 'string' ? req.query.search : '',
        minScore: numOpt('minScore'),
        minMos: numOpt('minMos'),
        maxPe: numOpt('maxPe'),
        maxPb: numOpt('maxPb'),
        minRoe: numOpt('minRoe'),
        maxNpl: numOpt('maxNpl'),
        beatsFdOnly: req.query.beatsFdOnly === 'true',
        onlyWithKb: req.query.onlyWithKb === 'true',
        investmentGradeOnly: req.query.investmentGradeOnly === 'true',
        excludeAlertsAndLockIn: req.query.excludeAlertsAndLockIn === 'true',
        requireAnnualReport: req.query.requireAnnualReport === 'true',
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate hidden gems',
      });
    }
  });

  app.get('/api/screener/knowledge-base', (req, res) => {
    try {
      const agencyRaw =
        typeof req.query.agency === 'string' ? req.query.agency.trim().toUpperCase() : 'ALL';
      const agency =
        agencyRaw === 'ALL' || ALL_AGENCIES.includes(agencyRaw as RegulatoryAgency)
          ? (agencyRaw as RegulatoryAgency | 'ALL')
          : 'ALL';
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
      res.json(regulatoryKb.queryKnowledgeBase({ agency, symbol, q }));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query regulatory knowledge base',
      });
    }
  });

  app.post('/api/screener/knowledge-base/harvest', async (req, res) => {
    try {
      const rawAgencies = Array.isArray(req.body?.agencies)
        ? req.body.agencies
            .map((a: unknown) => String(a || '').trim().toUpperCase())
            .filter((a: string): a is RegulatoryAgency => ALL_AGENCIES.includes(a as RegulatoryAgency))
        : ALL_AGENCIES;
      const out = await regulatoryKb.harvestAgencies(
        rawAgencies.length > 0 ? rawAgencies : ALL_AGENCIES,
        store
      );
      const todayNpt = getNepalDateStr();
      const cfg = scheduler.getStatus().config;
      let githubPushed = false;
      let githubPushMessage: string | undefined;
      if (
        cfg.pushToGitHub &&
        out.addedNotices + out.corporateActionsAdded + out.lockInEventsAdded > 0
      ) {
        const pushRes = await scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(kb): harvest notices, corporate actions & lock-ins (${todayNpt})`
        );
        githubPushed = pushRes.committed;
        githubPushMessage = pushRes.message;
      }
      res.json({
        ...out,
        githubPushed,
        githubPushMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to harvest regulatory knowledge base',
      });
    }
  });

  app.post('/api/screener/knowledge-base/enrich', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      const todayNpt = getNepalDateStr();
      let symbols: string[] = Array.isArray(req.body?.symbols)
        ? req.body.symbols
            .map((s: unknown) => String(s || '').trim().toUpperCase())
            .filter(isValidSymbol)
        : [];

      if (symbols.length === 0) {
        const equityOnly = req.body?.equityOnly !== false;
        const gemsResp = evaluateHiddenGems(store, fundamentalVault, regulatoryKb, {
          equityOnly,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
          monitorStatusMap: fundamentalMonitor.getStatusMap(),
        });
        const withoutKb = gemsResp.gems
          .filter((g) => !g.kbEntry && (force || !regulatoryKb.hasDailySearchForDate(g.symbol, todayNpt)))
          .slice(0, 5);
        const notSearchedToday = gemsResp.gems
          .filter((g) => force || !regulatoryKb.hasDailySearchForDate(g.symbol, todayNpt))
          .slice(0, 5);
        symbols = (
          withoutKb.length > 0
            ? withoutKb
            : notSearchedToday.length > 0
              ? notSearchedToday
              : gemsResp.gems.slice(0, 5)
        ).map((g) => g.symbol);
      }

      if (symbols.length === 0) {
        res.status(400).json({ error: 'No eligible symbols found to enrich' });
        return;
      }

      const skippedSymbols = force
        ? []
        : symbols.filter((sym) => regulatoryKb.hasDailySearchForDate(sym, todayNpt));
      const targetSymbols = force
        ? symbols
        : symbols.filter((sym) => !regulatoryKb.hasDailySearchForDate(sym, todayNpt));

      if (targetSymbols.length === 0) {
        const existingEntries = skippedSymbols
          .map((sym) => regulatoryKb.getCompanyEntry(sym))
          .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
        res.json({
          updated: existingEntries,
          skippedToday: true,
          skippedSymbols,
          warnings: [
            `Already searched/enriched today (${todayNpt} NPT) for ${skippedSymbols.join(', ')}; skipped repeat crawl.`,
          ],
          summary: regulatoryKb.getSummary(),
        });
        return;
      }

      const out = await regulatoryKb.enrichCompanies(targetSymbols, store, fundamentalVault);
      for (const entry of out.updated) {
        regulatoryKb.markDailySymbolSearched(entry.symbol, todayNpt);
      }
      const cfg = scheduler.getStatus().config;
      let githubPushed = false;
      let githubPushMessage: string | undefined;
      if (out.updated.length > 0 && cfg.autoPushOnSearchUpdate && cfg.pushToGitHub) {
        const pushRes = await scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(kb): enrich ${out.updated.map((e) => e.symbol).join(', ')} (${todayNpt})`
        );
        githubPushed = pushRes.committed;
        githubPushMessage = pushRes.message;
      }
      res.json({
        ...out,
        skippedToday: false,
        skippedSymbols,
        githubPushed,
        githubPushMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to enrich companies from regulatory KB',
      });
    }
  });

  app.post('/api/knowledge-base/crawl-all', async (req, res) => {
    try {
      const rawAgencies = Array.isArray(req.body?.agencies)
        ? req.body.agencies
            .map((a: unknown) => String(a || '').trim().toUpperCase())
            .filter((a: string): a is RegulatoryAgency => ALL_AGENCIES.includes(a as RegulatoryAgency))
        : ALL_AGENCIES;
      const agencies = rawAgencies.length > 0 ? rawAgencies : ALL_AGENCIES;

      const enrichLimit = Math.max(
        0,
        Math.min(12, Number.isFinite(Number(req.body?.enrichLimit)) ? Number(req.body.enrichLimit) : 6)
      );
      const annualDistillLimit = Math.max(
        0,
        Math.min(
          6,
          Number.isFinite(Number(req.body?.annualDistillLimit))
            ? Number(req.body.annualDistillLimit)
            : 2
        )
      );
      const intelLimit = Math.max(
        0,
        Math.min(
          25,
          Number.isFinite(Number(req.body?.intelLimit)) ? Number(req.body.intelLimit) : 6
        )
      );
      const includeQuarterly = req.body?.includeQuarterly !== false;
      const equityOnly = req.body?.equityOnly !== false;
      const force = Boolean(req.body?.force);

      const explicitSymbols: string[] = Array.isArray(req.body?.symbols)
        ? req.body.symbols
            .map((s: unknown) => String(s || '').trim().toUpperCase())
            .filter(isValidSymbol)
        : [];

      const out = await runDailyKbPipeline({
        agencies,
        enrichLimit,
        annualDistillLimit,
        intelLimit,
        includeQuarterly,
        equityOnly,
        symbols: explicitSymbols,
        force,
        trigger: 'manual',
      });

      res.json(out);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to crawl regulatory, annual, and quarterly knowledge base',
      });
    }
  });

  // ---------------------------------------------------------------- Company Intelligence Archive (NepseAlpha + ShareSansar)
  app.get('/api/company-intel', (_req, res) => {
    try {
      res.json(companyIntel.getArchivedSummary());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load company intelligence summary',
      });
    }
  });

  app.get('/api/company-intel/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      await backgroundArchiveWatcher.ensureSymbolSyncedOnBrowseAsync(symbol);
      res.json(companyIntel.getArchivedCompanyIntel(symbol));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to load archived intel for ${symbol}`,
      });
    }
  });

  app.post('/api/company-intel/crawl-daily', async (req, res) => {
    try {
      const limit = Math.max(
        1,
        Math.min(25, Number.isFinite(Number(req.body?.limit)) ? Number(req.body.limit) : 8)
      );
      const equityOnly = req.body?.equityOnly !== false;
      const force = Boolean(req.body?.force);
      const symbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols.map((s: unknown) => String(s || '').trim().toUpperCase()).filter(isValidSymbol)
        : undefined;
      const out = await companyIntel.crawlDailyBatch({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        limit,
        symbols: symbols && symbols.length > 0 ? symbols : undefined,
        equityOnly,
        force,
      });
      const cfg = scheduler.getStatus().config;
      let githubPushed = false;
      let githubPushMessage: string | undefined;
      if (out.processedSymbols.length > 0 && cfg.pushToGitHub) {
        const pushRes = await scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(intel): archive & distill NepseAlpha + ShareSansar for ${out.processedSymbols.slice(0, 5).join(', ')}`
        );
        githubPushed = pushRes.committed;
        githubPushMessage = pushRes.message;
      }
      res.json({
        ...out,
        githubPushed,
        githubPushMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Daily company intelligence crawl failed',
      });
    }
  });

  app.post('/api/company-intel/:symbol/scrape', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const force = Boolean(req.body?.force);
      const includeQuarterlyFinancials = req.body?.includeQuarterlyFinancials !== false;
      const out = await companyIntel.scrapeArchiveAndDistillSymbol({
        symbol,
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        force,
        includeQuarterlyFinancials,
      });
      const todayNpt = getNepalDateStr();
      regulatoryKb.markDailySymbolSearched(symbol, todayNpt);
      await backgroundArchiveWatcher.ensureSymbolSyncedOnBrowseAsync(symbol, { force: true });
      const cfg = scheduler.getStatus().config;
      let githubPushed = false;
      let githubPushMessage: string | undefined;
      if (cfg.autoPushOnSearchUpdate && cfg.pushToGitHub) {
        const pushRes = await scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(intel): archive & distill ${symbol} NepseAlpha + ShareSansar (${todayNpt})`
        );
        githubPushed = pushRes.committed;
        githubPushMessage = pushRes.message;
      }
      res.json({
        ...out,
        githubPushed,
        githubPushMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Company intel scrape failed for ${symbol}`,
      });
    }
  });

  // ---------------------------------------------------------------- Gemini Search Grounded Research
  app.post('/api/research/macro', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      const data = await generateMacroResearch(store, force);
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch Nepal & global macro research',
      });
    }
  });

  app.post('/api/research/stock', async (req, res) => {
    const started = Date.now();
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    try {
      const force = Boolean(req.body?.force);
      const nDays = req.body?.nDays ? Math.max(5, Math.min(250, Number(req.body.nDays))) : 20;
      if (!symbol) {
        res.status(400).json({ error: 'Symbol is required' });
        return;
      }

      const todayNpt = getNepalDateStr();
      const cfg = scheduler.getStatus().config;
      const alreadySearchedInKbToday = regulatoryKb.hasDailySearchForDate(symbol, todayNpt);

      const data = await generateStockResearch(store, symbol, force, nDays);

      // Once-a-day skip: already researched & indexed in KB today -> skip repeat crawl & GitHub push
      if (!force && data.skippedToday && alreadySearchedInKbToday) {
        res.json({
          ...data,
          skippedToday: true,
          searchedDate: todayNpt,
          kbUpdated: false,
          githubPushed: false,
        });
        return;
      }

      // First search today (or forced refresh): sync findings into Knowledge Base
      regulatoryKb.recordStockSearchToKb({
        store,
        vault: fundamentalVault,
        research: data,
        dateStr: todayNpt,
      });

      if (cfg.autoCrawlOnSearch && regulatoryKb.isGeminiConfigured()) {
        const existingKb = regulatoryKb.getCompanyEntry(symbol);
        const needsRatingEnrich =
          force ||
          !existingKb ||
          !existingKb.creditRating.ratingGrade ||
          existingKb.updatedAt.slice(0, 10) !== todayNpt;
        if (needsRatingEnrich) {
          try {
            await regulatoryKb.enrichCompanies([symbol], store, fundamentalVault);
            regulatoryKb.recordStockSearchToKb({
              store,
              vault: fundamentalVault,
              research: data,
              dateStr: todayNpt,
            });
          } catch {
            // Do not fail stock research response if secondary KB enrichment hits quota/network limits
          }
        }
      }

      regulatoryKb.markDailySymbolSearched(symbol, todayNpt);
      scheduler.recordExternalLog({
        trigger: 'search',
        status: 'success',
        tradingDate: todayNpt,
        rowsSaved: 1,
        durationMs: Date.now() - started,
        message: `Searched ${symbol} & updated Knowledge Base (${todayNpt}).`,
      });

      let githubPushed = false;
      let githubPushMessage: string | undefined;
      if (cfg.autoPushOnSearchUpdate && cfg.pushToGitHub) {
        const pushRes = await scheduler.triggerAutoGitHubPush(
          'search',
          `chore(kb): update ${symbol} stock research & knowledge base (${todayNpt})`
        );
        githubPushed = pushRes.committed;
        githubPushMessage = pushRes.message;
      }

      res.json({
        ...data,
        searchedDate: todayNpt,
        kbUpdated: true,
        githubPushed,
        githubPushMessage,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch stock risks and opportunities',
      });
    }
  });

  // ---------------------------------------------------------------- Risk & Opportunity Intelligence Routes
  app.get('/api/risk/technical', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    const nDays = req.query.nDays ? Math.max(5, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(computeTechnicalRiskRows(store, day, nDays, equityOnly));
  });

  app.get('/api/risk/fundamental', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(getFundamentallyRiskyStocks(store, day, equityOnly));
  });

  app.get('/api/risk/do-not-buy', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    const nDays = req.query.nDays ? Math.max(5, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(getCompositeDoNotBuyStocks(store, day, nDays, equityOnly));
  });

  app.get('/api/risk/opportunity-vs-risk', (req, res) => {
    const dates = store.getDates();
    const day =
      typeof req.query.day === 'string' && isValidDateStr(req.query.day)
        ? req.query.day
        : dates[dates.length - 1];
    const nDays = req.query.nDays ? Math.max(5, Math.min(250, Number(req.query.nDays))) : 20;
    const equityOnly = req.query.equityOnly !== 'false';
    res.json(getMarketOpportunityVsRisk(store, day, nDays, equityOnly));
  });

  app.post('/api/risk/audit-batch', async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols.map((s: unknown) => String(s || ''))
        : [];
      const nDays = req.body?.nDays ? Math.max(5, Math.min(250, Number(req.body.nDays))) : 20;
      if (symbols.length === 0) {
        res.status(400).json({ error: 'Provide at least one stock symbol to audit' });
        return;
      }
      const data = await auditCohortStocks(store, symbols, nDays);
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch fundamental audit failed',
      });
    }
  });

  // ---------------------------------------------------------------- ShareSansar & Scheduler Routes
  app.get('/api/scheduler/status', (req, res) => {
    const cached = schedulerStatusCache;
    if (cached && cached.serialized.expiresAt > Date.now()) {
      sendSerializedEntry(req, res, cached.serialized);
      return;
    }
    const payload = {
      ...scheduler.getStatus(),
      backfill: scheduler.getBackfillStatus(),
    };
    const serialized = serializeResponseEntry(payload, 5_000);
    schedulerStatusCache = { serialized };
    sendSerializedEntry(req, res, serialized);
  });

  app.put('/api/scheduler/config', (req, res) => {
    try {
      const config = scheduler.updateConfig(req.body ?? {});
      schedulerStatusCache = null;
      res.json({
        config,
        nextRunIso: scheduler.computeNextRunIso(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid scheduler configuration' });
    }
  });

  app.post('/api/scraper/latest', async (_req, res) => {
    const entry = await scheduler.pullLatest('manual', false);
    invalidateQuantFeedCache();
    invalidatePrimaryReadCaches();
    res.json({
      entry,
      status: scheduler.getStatus(),
    });
  });

  app.post('/api/eod/nepse-sync', async (req, res) => {
    try {
      const rawDate = typeof req.body?.date === 'string' ? req.body.date.trim() : undefined;
      if (rawDate && !isValidDateStr(rawDate)) {
        res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
        return;
      }
      const force = req.body?.force !== false;
      const entry = await scheduler.pullOfficialNepseEod({
        date: rawDate || undefined,
        force,
        trigger: 'manual',
      });
      invalidateQuantFeedCache();
      invalidatePrimaryReadCaches();
      res.json({
        entry,
        status: scheduler.getStatus(),
        dates: store.getDates(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Official NEPSE EOD sync failed',
      });
    }
  });

  app.get('/api/github/account', async (_req, res) => {
    try {
      const info = await getGitHubAccount();
      res.json(info);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect GitHub account' });
    }
  });

  app.post('/api/github/push-project', async (req, res) => {
    const started = Date.now();
    try {
      const { repo, branch, isPrivate, force, commitMessage } = req.body ?? {};
      const forcePush = Boolean(force);
      phase5Archive.checkpointWal();
      const result = await pushProjectToGitHub(__dirname, {
        repo: String(repo || ''),
        branch: typeof branch === 'string' && branch.trim() ? branch.trim() : 'main',
        isPrivate: Boolean(isPrivate),
        force: forcePush,
        commitMessage:
          typeof commitMessage === 'string' && commitMessage.trim()
            ? commitMessage.trim()
            : undefined,
      });
      const currentMode = scheduler.getStatus().config.sourceMode;
      scheduler.updateConfig({
        githubRepo: result.repoFullName,
        githubBranch: result.branch,
        githubDataPath: 'data',
        sourceMode: currentMode === 'sharesansar' ? 'sharesansar' : 'both',
        pushToGitHub: Boolean(process.env.GITHUB_TOKEN?.trim()),
      });
      scheduler.recordExternalLog({
        trigger: 'github',
        status: 'success',
        tradingDate: null,
        rowsSaved: result.filesUploaded,
        durationMs: Date.now() - started,
        message: `${forcePush ? 'Force pushed' : 'Pushed'} ${result.filesUploaded} project file(s) to ${result.repoFullName}@${result.branch}.`,
      });
      res.json({ result, status: scheduler.getStatus() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Push failed';
      scheduler.recordExternalLog({
        trigger: 'github',
        status: 'error',
        tradingDate: null,
        rowsSaved: 0,
        durationMs: Date.now() - started,
        message: `Project push failed: ${msg}`,
      });
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/github/sync', async (req, res) => {
    const force = Boolean(req.body?.force);
    const entry = await scheduler.syncGitHubNow(force);
    invalidateQuantFeedCache();
    res.json({
      entry,
      status: scheduler.getStatus(),
    });
  });

  app.post('/api/github/push-data', async (req, res) => {
    try {
      const msg =
        typeof req.body?.commitMessage === 'string' && req.body.commitMessage.trim()
          ? req.body.commitMessage.trim()
          : undefined;
      const result = await scheduler.pushDataToGitHubNow('manual', msg);
      res.json({
        result,
        status: scheduler.getStatus(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to push data directory to GitHub',
      });
    }
  });

  app.post('/api/github/workflow-dispatch', async (req, res) => {
    try {
      const { repo, workflowFile, branch } = req.body ?? {};
      const status = scheduler.getStatus();
      const targetRepo = String(repo || status.config.githubRepo || '').trim();
      const targetBranch = String(branch || status.config.githubBranch || 'main').trim();
      const file = String(workflowFile || 'daily-nepse-eod-floorsheet.yml').trim();
      const result = await dispatchGitHubWorkflow(targetRepo, file, targetBranch);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Workflow dispatch failed' });
    }
  });

  app.post('/api/scraper/backfill', (req, res) => {
    try {
      const { from, to, force } = req.body ?? {};
      const bf = scheduler.startBackfill(String(from || ''), String(to || ''), Boolean(force));
      res.json(bf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid backfill request' });
    }
  });

  app.get('/api/scraper/backfill/status', (_req, res) => {
    res.json(scheduler.getBackfillStatus());
  });

  app.post('/api/data/upload', (req, res) => {
    const { files } = req.body ?? {};
    if (!Array.isArray(files) || files.length === 0 || files.length > 90) {
      res.status(400).json({ error: 'Provide between 1 and 90 CSV files' });
      return;
    }

    let totalRows = 0;
    let savedFiles = 0;
    const errors: string[] = [];

    for (const file of files) {
      const filename = String(file?.name || '').trim();
      const content = String(file?.content || '');
      const dateStr = filename.replace(/\.csv$/i, '');
      if (!isValidDateStr(dateStr)) {
        errors.push(`${filename}: filename must be YYYY-MM-DD.csv`);
        continue;
      }
      const rows = store.parseCsvContent(content, dateStr);
      if (rows.length === 0) {
        errors.push(`${filename}: no valid price rows parsed`);
        continue;
      }
      totalRows += store.saveDayRows(dateStr, rows);
      savedFiles++;
    }

    if (savedFiles > 0) {
      invalidateQuantFeedCache();
      invalidatePrimaryReadCaches();
      scheduler.recordExternalLog({
        trigger: 'upload',
        status: errors.length > 0 ? 'error' : 'success',
        tradingDate: `${savedFiles} file(s)`,
        rowsSaved: totalRows,
        durationMs: 0,
        message: `Imported ${totalRows} rows across ${savedFiles} CSV file(s).${errors.length ? ` Errors: ${errors.join('; ')}` : ''}`,
      });
    }

    res.json({ savedFiles, totalRows, errors });
  });

  app.delete('/api/data/:date', (req, res) => {
    const { date } = req.params;
    if (!isValidDateStr(date)) {
      res.status(400).json({ error: 'Invalid date format' });
      return;
    }
    const deleted = store.deleteDate(date);
    invalidateQuantFeedCache();
    invalidatePrimaryReadCaches();
    res.json({ deleted, dates: store.getDates() });
  });

  // ---------------------------------------------------------------- NEPSE Quantum Live Market Intelligence Routes
  app.get('/api/live/snapshot', async (req, res) => {
    try {
      const baseline = typeof req.query.baseline === 'string' ? req.query.baseline : undefined;
      if (baseline && ['1d', '5d', '20d'].includes(baseline)) {
        liveEngine.setConfig({ baselineHorizon: baseline as BaselineHorizon });
      }
      const force = req.query.force === 'true';
      const snapshot = await liveEngine.getSnapshot(force);
      if (!snapshot) {
        res.status(503).json({ error: 'Live market engine has not collected any session data yet.' });
        return;
      }
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to retrieve live market snapshot',
      });
    }
  });

  app.get('/api/live/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    liveEngine.addSubscriber();

    const sendEvent = (event: string, data: unknown) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // client disconnected
      }
    };

    const initial = await liveEngine.getSnapshot(false).catch(() => null);
    if (initial) {
      sendEvent('snapshot', { snapshot: initial, newAlerts: [] });
    }

    const onSnapshot = (payload: unknown) => {
      sendEvent('snapshot', payload);
    };
    liveEngine.on('snapshot', onSnapshot);

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        // ignore
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      liveEngine.off('snapshot', onSnapshot);
      liveEngine.removeSubscriber();
    });
  });

  app.post('/api/live/poll', async (_req, res) => {
    try {
      const snapshot = await liveEngine.pollOnce();
      if (!snapshot) {
        res.status(503).json({ error: 'Live poll produced no market data' });
        return;
      }
      res.json(snapshot);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Live NEPSE poll failed',
      });
    }
  });

  app.post('/api/live/config', (req, res) => {
    try {
      const pollIntervalMs =
        req.body?.pollIntervalMs !== undefined ? Number(req.body.pollIntervalMs) : undefined;
      const baselineHorizon =
        typeof req.body?.baselineHorizon === 'string' &&
        ['1d', '5d', '20d'].includes(req.body.baselineHorizon)
          ? (req.body.baselineHorizon as BaselineHorizon)
          : undefined;
      const cfg = liveEngine.setConfig({ pollIntervalMs, baselineHorizon });
      res.json({
        config: cfg,
        snapshot: liveEngine.getCachedSnapshot(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid live market configuration',
      });
    }
  });

  app.get('/api/live/stock/:symbol', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      res.json(liveEngine.getStockDeepDive(symbol));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to load live deep dive for ${symbol}`,
      });
    }
  });

  app.get('/api/live/chart-workbench/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    const tfRaw = typeof req.query.tf === 'string' && req.query.tf ? req.query.tf : '1D';
    if (!VALID_ANALYZER_TF.has(tfRaw as AnalyzerTimeframe)) {
      res.status(400).json({ error: 'Invalid timeframe (expected 1D, 1W, or 1M)' });
      return;
    }
    const stratRaw =
      typeof req.query.strategy === 'string' && req.query.strategy ? req.query.strategy : 'All';
    if (!VALID_ANALYZER_STRATEGIES.has(stratRaw as AnalyzerStrategyFilter)) {
      res.status(400).json({ error: 'Invalid strategy filter' });
      return;
    }
    try {
      if (!liveEngine.getCachedSnapshot()) {
        await liveEngine.getSnapshot(false).catch(() => null);
      }
      const mergeLive = req.query.mergeLive !== 'false';
      const equityOnly = req.query.equityOnly !== 'false';
      const config = parseAnalyzerConfigQuery(req.query);
      const workbench = buildLiveChartWorkbench({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        companyIntel,
        liveEngine,
        fundamentalMonitor,
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        symbol,
        tf: tfRaw as AnalyzerTimeframe,
        strategy: stratRaw as AnalyzerStrategyFilter,
        mergeLive,
        equityOnly,
        config,
      });
      if (!workbench) {
        res.status(404).json({ error: `No historical sessions or live quote found for ${symbol}` });
        return;
      }
      res.json(workbench);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to build live chart workbench for ${symbol}`,
      });
    }
  });

  app.post('/api/live/alerts/rules', (req, res) => {
    try {
      const validMetrics = new Set<AlertMetricType>([
        'rvol',
        'rto',
        'change_pct',
        'ltp_above',
        'ltp_below',
        'turnover',
        'volume',
        'anomaly_score',
        'opportunity_score',
      ]);
      const validSeverities = new Set<AlertSeverity>(['Critical', 'High', 'Medium', 'Info']);
      const metric = String(req.body?.metric || '') as AlertMetricType;
      if (!validMetrics.has(metric)) {
        res.status(400).json({ error: 'Invalid alert metric type' });
        return;
      }
      const severity = validSeverities.has(req.body?.severity)
        ? (req.body.severity as AlertSeverity)
        : 'High';
      const rule = liveEngine.alertEngine.addRule({
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        symbol: String(req.body?.symbol || 'MARKET'),
        metric,
        threshold: Number(req.body?.threshold),
        severity,
        cooldownMinutes:
          req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : 15,
      });
      res.json({ rule, rules: liveEngine.alertEngine.getRules() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create alert rule',
      });
    }
  });

  app.patch('/api/live/alerts/rules/:id', (req, res) => {
    const updated = liveEngine.alertEngine.toggleRule(
      String(req.params.id || ''),
      Boolean(req.body?.enabled)
    );
    if (!updated) {
      res.status(404).json({ error: 'Alert rule not found' });
      return;
    }
    res.json({ rule: updated, rules: liveEngine.alertEngine.getRules() });
  });

  app.delete('/api/live/alerts/rules/:id', (req, res) => {
    const removed = liveEngine.alertEngine.deleteRule(String(req.params.id || ''));
    if (!removed) {
      res.status(404).json({ error: 'Alert rule not found' });
      return;
    }
    res.json({ deleted: true, rules: liveEngine.alertEngine.getRules() });
  });

  app.post('/api/live/alerts/ack', (_req, res) => {
    liveEngine.alertEngine.acknowledgeAll();
    res.json({ alerts: liveEngine.alertEngine.getEvents(60) });
  });

  app.post('/api/live/ai-analyst', async (req, res) => {
    try {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      const focusSymbol =
        typeof req.body?.focusSymbol === 'string' ? req.body.focusSymbol.trim().toUpperCase() : undefined;
      if (!question) {
        res.status(400).json({ error: 'Provide a market analysis question' });
        return;
      }
      const snapshot = await liveEngine.getSnapshot(false);
      if (!snapshot) {
        res.status(503).json({ error: 'No live market snapshot loaded yet to analyze' });
        return;
      }
      const setupsResp = liveEngine.getTradeSetups();
      const paperState = liveEngine.getPaperTradingState();
      const reply = await askLiveAiMarketAnalyst(snapshot, question, {
        setups: setupsResp.setups,
        setupAccuracy: setupsResp.setupAccuracy,
        paperState,
        focusSymbol,
      });
      res.json(reply);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Market Analyst failed';
      const status =
        msg.includes('GEMINI_API_KEY') || msg.includes('503') || msg.includes('high demand')
          ? 503
          : msg.includes('429')
            ? 429
            : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/live/ai-daily-report', async (_req, res) => {
    try {
      const snapshot = await liveEngine.getSnapshot(false);
      if (!snapshot) {
        res.status(503).json({ error: 'No live market snapshot loaded yet for daily report' });
        return;
      }
      const setupsResp = liveEngine.getTradeSetups();
      const paperState = liveEngine.getPaperTradingState();
      const report = await generateLiveDailyMarketReport(snapshot, {
        setups: setupsResp.setups,
        setupAccuracy: setupsResp.setupAccuracy,
        paperState,
      });
      tradeDeskIntelRepo.saveDailyAiBrief(report);
      res.json(report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Daily Market Report failed';
      const status =
        msg.includes('GEMINI_API_KEY') || msg.includes('503') || msg.includes('high demand')
          ? 503
          : msg.includes('429')
            ? 429
            : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/live/ai-daily-report/latest', (_req, res) => {
    try {
      const latest = tradeDeskIntelRepo.getLatestDailyAiBrief();
      res.json({ report: latest });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load latest AI daily brief',
      });
    }
  });

  app.get('/api/live/setups', async (_req, res) => {
    try {
      if (!liveEngine.getCachedSnapshot()) {
        await liveEngine.getSnapshot(false).catch(() => null);
      }
      res.json(liveEngine.getTradeSetups());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate live trade setups',
      });
    }
  });

  app.get('/api/live/depth/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const depth = await liveEngine.getStockOrderBookDepth(symbol);
      res.json(depth);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to inspect market depth for ${symbol}`,
      });
    }
  });

  app.post('/api/live/backtest', (req, res) => {
    try {
      const mode = req.body?.mode === 'compare' ? 'compare' : 'single';
      if (mode === 'compare') {
        res.json(liveEngine.compareStrategies(req.body || {}));
        return;
      }
      res.json(liveEngine.runStrategyBacktest(req.body || {}));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Historical strategy backtest failed',
      });
    }
  });

  app.get('/api/live/paper', (_req, res) => {
    try {
      res.json(liveEngine.getPaperTradingState());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load paper trading portfolio',
      });
    }
  });

  app.post('/api/live/paper/config', (req, res) => {
    try {
      const liveStocks = liveEngine.getCachedSnapshot()?.stocks ?? [];
      const state = liveEngine.paperStore.updateConfig(req.body || {}, liveStocks);
      tradeDeskResponseCache.clear();
      res.json(state);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid paper trading risk config',
      });
    }
  });

  app.post('/api/live/paper/size', (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const result = liveEngine.computePositionSize({
        symbol,
        entryPrice: req.body?.entryPrice !== undefined ? Number(req.body.entryPrice) : undefined,
        stopLoss: req.body?.stopLoss !== undefined ? Number(req.body.stopLoss) : undefined,
        targetPrice: req.body?.targetPrice !== undefined ? Number(req.body.targetPrice) : undefined,
        customBudgetNpr:
          req.body?.customBudgetNpr !== undefined ? Number(req.body.customBudgetNpr) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to calculate position size',
      });
    }
  });

  app.post('/api/live/paper/buy', (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const snap = liveEngine.getCachedSnapshot();
      const result = liveEngine.paperStore.executeBuy(
        {
          symbol,
          companyName: typeof req.body?.companyName === 'string' ? req.body.companyName : undefined,
          sector: typeof req.body?.sector === 'string' ? req.body.sector : undefined,
          shares: Number(req.body?.shares),
          entryPrice: Number(req.body?.entryPrice),
          stopLoss: Number(req.body?.stopLoss),
          invalidationLevel:
            req.body?.invalidationLevel !== undefined
              ? Number(req.body.invalidationLevel)
              : undefined,
          targets: Array.isArray(req.body?.targets)
            ? req.body.targets.map((n: unknown) => Number(n))
            : undefined,
          setupType: req.body?.setupType,
          confirmationTier: req.body?.confirmationTier,
          methodId: req.body?.methodId,
          methodLabel:
            typeof req.body?.methodLabel === 'string' ? req.body.methodLabel : undefined,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
          tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
          tradingDate: snap?.summary.tradingDate,
        },
        snap?.stocks ?? []
      );
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to execute paper order',
      });
    }
  });

  app.post('/api/live/paper/batch-buy', async (req, res) => {
    try {
      const orders = Array.isArray(req.body?.orders) ? req.body.orders : [];
      if (orders.length === 0) {
        res.status(400).json({ error: 'Provide at least one order inside orders array.' });
        return;
      }
      const snap = liveEngine.getCachedSnapshot() ?? (await liveEngine.getSnapshot(false).catch(() => null));
      const normalizedOrders = orders
        .slice(0, 20)
        .map((o: Record<string, unknown>) => ({
          symbol: String(o?.symbol || '').trim().toUpperCase(),
          companyName: typeof o?.companyName === 'string' ? o.companyName : undefined,
          sector: typeof o?.sector === 'string' ? o.sector : undefined,
          shares: Number(o?.shares),
          entryPrice: Number(o?.entryPrice),
          stopLoss: Number(o?.stopLoss),
          invalidationLevel:
            o?.invalidationLevel !== undefined ? Number(o.invalidationLevel) : undefined,
          targets: Array.isArray(o?.targets) ? o.targets.map((n) => Number(n)) : undefined,
          setupType: (typeof o?.setupType === 'string' ? o.setupType : 'Manual') as never,
          confirmationTier: (typeof o?.confirmationTier === 'string'
            ? o.confirmationTier
            : 'Manual') as never,
          methodId: typeof o?.methodId === 'string' ? (o.methodId as never) : undefined,
          methodLabel: typeof o?.methodLabel === 'string' ? o.methodLabel : undefined,
          notes: typeof o?.notes === 'string' ? o.notes : undefined,
          tags: Array.isArray(o?.tags) ? o.tags.map(String) : undefined,
          tradingDate: snap?.summary.tradingDate,
        }))
        .filter((o: { symbol: string }) => isValidSymbol(o.symbol));

      if (normalizedOrders.length === 0) {
        res.status(400).json({ error: 'No valid ticker orders supplied.' });
        return;
      }

      const result = liveEngine.paperStore.executeBatchBuy(normalizedOrders, snap?.stocks ?? []);
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to execute batch paper buy',
      });
    }
  });

  app.post('/api/live/paper/evaluate', async (req, res) => {
    try {
      const refreshLive = Boolean(req.body?.refreshLive);
      const forceCheck = req.body?.forceCheck !== false;
      const snap =
        (refreshLive ? await liveEngine.getSnapshot(true).catch(() => null) : null) ??
        liveEngine.getCachedSnapshot() ??
        (await liveEngine.getSnapshot(false).catch(() => null));
      const closedPositions = liveEngine.paperStore.evaluateAgainstLive(
        snap?.stocks ?? [],
        forceCheck
      );
      res.json({
        evaluated: true,
        triggeredCount: closedPositions.length,
        closedPositions,
        state: liveEngine.getPaperTradingState(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate live paper positions',
      });
    }
  });

  const handleTradeDeskRecommendations = async (
    rawParams: Record<string, unknown>,
    req: express.Request,
    res: express.Response
  ) => {
    try {
      const lookbackDaysRaw = Number(rawParams.lookbackDays ?? 20);
      const lookbackDays = Number.isFinite(lookbackDaysRaw)
        ? Math.max(1, Math.min(120, Math.round(lookbackDaysRaw)))
        : 20;
      const budgetRaw = Number(rawParams.deployBudgetNpr ?? 200_000);
      const deployBudgetNpr = Number.isFinite(budgetRaw)
        ? Math.max(10_000, Math.round(budgetRaw))
        : 200_000;
      const goalRaw = String(rawParams.deployGoal ?? 'balanced');
      const deployGoal: DeployGoalMode = (
        ['balanced', 'breakout_momentum', 'undervalued', 'blowup_qtr', 'fd_yield'].includes(
          goalRaw
        )
          ? goalRaw
          : 'balanced'
      ) as DeployGoalMode;
      const maxSingleRaw = Number(rawParams.maxSingleStockPct ?? 25);
      const maxSingleStockPct = Number.isFinite(maxSingleRaw)
        ? Math.max(10, Math.min(50, maxSingleRaw))
        : 25;
      const minTurnRaw = Number(rawParams.minAvgTurnCr ?? 0.35);
      const minAvgTurnCr = Number.isFinite(minTurnRaw) ? Math.max(0, minTurnRaw) : 0.35;
      const roundLot10 = rawParams.roundLot10 !== false && rawParams.roundLot10 !== 'false';
      const refreshLive = rawParams.refreshLive === true || rawParams.refreshLive === 'true';

      const rawHeld = Array.isArray(rawParams.heldHoldings) ? rawParams.heldHoldings : [];
      const heldHoldings = rawHeld
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
        .map((h) => ({
          symbol: String(h.symbol || '').trim().toUpperCase(),
          shares: Number(h.shares || 0),
          buyPrice: Number(h.buyPrice || 0),
          stopLoss: h.stopLoss !== null && h.stopLoss !== undefined ? Number(h.stopLoss) : null,
          targetPrice: h.targetPrice !== null && h.targetPrice !== undefined ? Number(h.targetPrice) : null,
        }))
        .filter((h) => Boolean(h.symbol) && h.shares > 0);

      const liveSnapshot =
        (refreshLive ? await liveEngine.getSnapshot(true).catch(() => null) : null) ??
        liveEngine.getCachedSnapshot() ??
        (await liveEngine.getSnapshot(false).catch(() => null));
      const masterScreener = getCachedMasterScreener(true, 70);
      const paperPositions = liveEngine.getPaperTradingState().openPositions.map((p) => ({
        id: p.id,
        symbol: p.symbol,
        shares: p.shares,
        entryPrice: p.entryPrice,
        stopLoss: p.stopLoss,
        targets: p.targets,
      }));

      const rawAlgo =
        rawParams.positionalAlgoConfig && typeof rawParams.positionalAlgoConfig === 'object'
          ? (rawParams.positionalAlgoConfig as Record<string, unknown>)
          : null;
      const positionalAlgoConfig = rawAlgo
        ? {
            presetId:
              typeof rawAlgo.presetId === 'string'
                ? (rawAlgo.presetId as Parameters<
                    typeof buildTradeDeskRecommendations
                  >[0]['positionalAlgoConfig'] extends infer T
                    ? T extends { presetId?: infer P }
                      ? P
                      : never
                    : never)
                : undefined,
            minRvol:
              rawAlgo.minRvol !== undefined ? Number(rawAlgo.minRvol) : undefined,
            maxConsolidationRangePct:
              rawAlgo.maxConsolidationRangePct !== undefined
                ? Number(rawAlgo.maxConsolidationRangePct)
                : undefined,
            nDayMoveMinPct:
              rawAlgo.nDayMoveMinPct !== undefined
                ? Number(rawAlgo.nDayMoveMinPct)
                : undefined,
            nDayMoveMaxPct:
              rawAlgo.nDayMoveMaxPct !== undefined
                ? Number(rawAlgo.nDayMoveMaxPct)
                : undefined,
            minNetRr:
              rawAlgo.minNetRr !== undefined ? Number(rawAlgo.minNetRr) : undefined,
            requireAboveEma20:
              typeof rawAlgo.requireAboveEma20 === 'boolean'
                ? rawAlgo.requireAboveEma20
                : undefined,
            requireEmaAligned:
              typeof rawAlgo.requireEmaAligned === 'boolean'
                ? rawAlgo.requireEmaAligned
                : undefined,
            requireLeadingOrNeutralSector:
              typeof rawAlgo.requireLeadingOrNeutralSector === 'boolean'
                ? rawAlgo.requireLeadingOrNeutralSector
                : undefined,
            requireFloorSheetAccum:
              typeof rawAlgo.requireFloorSheetAccum === 'boolean'
                ? rawAlgo.requireFloorSheetAccum
                : undefined,
            avoidOverboughtRsi72:
              typeof rawAlgo.avoidOverboughtRsi72 === 'boolean'
                ? rawAlgo.avoidOverboughtRsi72
                : undefined,
            stopStyle:
              typeof rawAlgo.stopStyle === 'string'
                ? (rawAlgo.stopStyle as 'support_swing' | 'tight_atr' | 'trailing_ema')
                : undefined,
            targetRrMultiplier:
              rawAlgo.targetRrMultiplier !== undefined
                ? Number(rawAlgo.targetRrMultiplier)
                : undefined,
            weights:
              rawAlgo.weights && typeof rawAlgo.weights === 'object'
                ? {
                    trendStructure: Number(
                      (rawAlgo.weights as Record<string, unknown>).trendStructure ?? 24
                    ),
                    volumeBreakout: Number(
                      (rawAlgo.weights as Record<string, unknown>).volumeBreakout ?? 22
                    ),
                    smartMoneyFlow: Number(
                      (rawAlgo.weights as Record<string, unknown>).smartMoneyFlow ?? 20
                    ),
                    sectorTailwind: Number(
                      (rawAlgo.weights as Record<string, unknown>).sectorTailwind ?? 14
                    ),
                    priceActionPullback: Number(
                      (rawAlgo.weights as Record<string, unknown>).priceActionPullback ?? 12
                    ),
                    fundamentalSafety: Number(
                      (rawAlgo.weights as Record<string, unknown>).fundamentalSafety ?? 8
                    ),
                  }
                : undefined,
          }
        : undefined;

      const fsDates = floorSheetStore.getAvailableDates();
      const cacheKey = JSON.stringify([
        liveSnapshot?.summary.tradingDate ?? masterScreener.marketDate ?? '',
        liveSnapshot?.summary.observedAt ?? '',
        masterScreener.generatedAt ?? '',
        fsDates.length,
        fsDates[fsDates.length - 1] ?? '',
        floorSheetStore.cacheVersion,
        lookbackDays,
        deployBudgetNpr,
        deployGoal,
        maxSingleStockPct,
        minAvgTurnCr,
        roundLot10,
        heldHoldings,
        paperPositions,
        positionalAlgoConfig ?? null,
      ]);

      if (!refreshLive) {
        const hit = tradeDeskResponseCache.get(cacheKey);
        if (hit) {
          sendSerializedEntry(req, res, hit);
          return;
        }
      }

      const payload = buildTradeDeskRecommendations({
        marketStore: store,
        liveSnapshot,
        masterScreener,
        floorSheetStore,
        phase5Archive,
        fundamentalVault,
        regulatoryKb,
        heldHoldings,
        paperPositions,
        lookbackDays,
        deployBudgetNpr,
        deployGoal,
        maxSingleStockPct,
        minAvgTurnCr,
        roundLot10,
        positionalAlgoConfig,
      });
      const entry = tradeDeskResponseCache.set(cacheKey, payload, 300_000);
      sendSerializedEntry(req, res, entry);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Trade Desk recommendations',
      });
    }
  };

  app.get('/api/trade-desk/recommendations', (req, res) => {
    void handleTradeDeskRecommendations(req.query as Record<string, unknown>, req, res);
  });

  app.post('/api/trade-desk/recommendations', (req, res) => {
    void handleTradeDeskRecommendations((req.body || {}) as Record<string, unknown>, req, res);
  });

  app.post('/api/trade-desk/backtest-check', (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const symbol = String(body.symbol || '').trim().toUpperCase();
      if (!symbol) {
        res.status(400).json({ error: 'symbol is required' });
        return;
      }
      const validStrategies = new Set<AdvancedBacktestStrategyId>([
        'orb_high_close',
        'breakout_20d_rvol',
        'vwap_ema_pullback',
        'stealth_accum',
        'oversold_support_bounce',
        'consolidated_coil_breakout',
        'floorsheet_accum_breakout',
        'nepse_alpha_outperformer',
        'support_consol_2_3_breakout',
        'accum_explosive_breakout',
        'downtrend_reversal_confirmed',
        'triple_lock_win_max',
      ]);
      const rawStrat = String(body.strategyId || 'consolidated_coil_breakout') as AdvancedBacktestStrategyId;
      const strategyId: AdvancedBacktestStrategyId = validStrategies.has(rawStrat)
        ? rawStrat
        : 'consolidated_coil_breakout';
      const lookbackSessions = Math.max(25, Math.min(360, Math.round(Number(body.lookbackSessions) || 180)));
      const holdingDays = Math.max(2, Math.min(30, Math.round(Number(body.holdingDays) || 10)));
      const stopLossPct = Math.max(1.5, Math.min(18, Number(body.stopLossPct) || 4.5));
      const takeProfitPct = Math.max(2.0, Math.min(40, Number(body.takeProfitPct) || 9.5));

      const symbolBacktest = runSymbolBacktestCheck({
        marketStore: store,
        floorSheetStore,
        symbol,
        strategyId,
        lookbackSessions,
        holdingDays,
        stopLossPct,
        takeProfitPct,
      });
      const strategyBacktest = getCachedStrategyBacktestSummary({
        marketStore: store,
        floorSheetStore,
        strategyId,
        mappedFromLabel: String(body.mappedFromLabel || strategyId),
        lookbackSessions: Math.min(240, lookbackSessions),
        holdingDays: Math.min(20, holdingDays),
        stopLossPct: Math.min(15, stopLossPct),
        takeProfitPct: Math.min(35, takeProfitPct),
      });
      const { verdict, verdictNote } = evaluateCardBacktestVerdict({
        symbol,
        strategyBacktest,
        symbolBacktest,
      });
      res.json({ verdict, verdictNote, symbolBacktest, strategyBacktest });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run card backtest check',
      });
    }
  });

  // ---------------------------------------------------------------- Upgraded Trade Desk Intelligence, N-Day Floorsheet, Multi-Portfolio & Risk Routes
  const VALID_PORTFOLIO_IDS = new Set<PaperPortfolioProfileId>([
    'auto_signal',
    'manual_approval',
    'breakout_strategy',
    'floorsheet_accum',
    'momentum_strategy',
    'fundamental_growth',
    'experimental',
    'default',
  ]);

  const parsePortfolioId = (raw: unknown): PaperPortfolioProfileId => {
    const clean = String(raw || 'default').trim() as PaperPortfolioProfileId;
    return VALID_PORTFOLIO_IDS.has(clean) ? clean : 'default';
  };

  const handleTradeDeskIntelligence = async (
    rawParams: Record<string, unknown>,
    req: express.Request,
    res: express.Response
  ) => {
    try {
      const floorsheetWindowDaysRaw = Number(
        rawParams.floorsheetWindowDays ?? rawParams.windowDays ?? 20
      );
      const floorsheetWindowDays = Number.isFinite(floorsheetWindowDaysRaw)
        ? Math.max(5, Math.min(90, Math.round(floorsheetWindowDaysRaw)))
        : 20;
      const budgetRaw = Number(rawParams.budgetNpr ?? rawParams.deployBudgetNpr ?? 200_000);
      const budgetNpr = Number.isFinite(budgetRaw)
        ? Math.max(25_000, Math.round(budgetRaw))
        : 200_000;
      const refreshLive = rawParams.refreshLive === true || rawParams.refreshLive === 'true';

      const liveSnapshot =
        (refreshLive ? await liveEngine.getSnapshot(true).catch(() => null) : null) ??
        liveEngine.getCachedSnapshot() ??
        (await liveEngine.getSnapshot(false).catch(() => null));
      const masterScreener = getCachedMasterScreener(true, 70);
      const fsDates = floorSheetStore.getAvailableDates();

      const cacheKey = JSON.stringify([
        liveSnapshot?.summary.tradingDate ?? masterScreener.marketDate ?? '',
        liveSnapshot?.summary.observedAt ?? '',
        masterScreener.generatedAt ?? '',
        fsDates.length,
        fsDates[fsDates.length - 1] ?? '',
        floorSheetStore.cacheVersion,
        floorsheetWindowDays,
        budgetNpr,
      ]);

      if (!refreshLive) {
        const hit = intelResponseCache.get(cacheKey);
        if (hit) {
          sendSerializedEntry(req, res, hit);
          return;
        }
      }

      const payload = buildTradeDeskIntelligence({
        marketStore: store,
        floorSheetStore,
        liveSnapshot,
        masterScreener,
        intelRepo: tradeDeskIntelRepo,
        floorsheetWindowDays,
        budgetNpr,
      });

      const entry = intelResponseCache.set(cacheKey, payload, 180_000);
      sendSerializedEntry(req, res, entry);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Trade Desk intelligence',
      });
    }
  };

  app.get('/api/trade-desk/intelligence', (req, res) => {
    void handleTradeDeskIntelligence(req.query as Record<string, unknown>, req, res);
  });

  app.post('/api/trade-desk/intelligence', (req, res) => {
    void handleTradeDeskIntelligence((req.body || {}) as Record<string, unknown>, req, res);
  });

  app.get('/api/trade-desk/floorsheet-nday', (req, res) => {
    try {
      const windowRaw = Number(req.query.windowDays ?? 20);
      const windowDays = Number.isFinite(windowRaw)
        ? Math.max(1, Math.min(90, Math.round(windowRaw)))
        : 20;
      const endDate =
        typeof req.query.endDate === 'string' && isValidDateStr(req.query.endDate.trim())
          ? req.query.endDate.trim()
          : undefined;
      const masterScreener = getCachedMasterScreener(true, 70);
      const result = buildNDayFloorsheetUniverse({
        floorSheetStore,
        marketStore: store,
        masterScreener,
        windowDays,
        endDate,
      });
      res.json(result.response);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build N-day floorsheet intelligence',
      });
    }
  });

  app.get('/api/trade-desk/company-risk-news/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._-]{1,20}$/.test(symbol)) {
        res.status(400).json({ error: 'Valid NEPSE ticker symbol is required.' });
        return;
      }
      const windowRaw = Number(req.query.windowDays ?? 20);
      const windowDays = Number.isFinite(windowRaw)
        ? Math.max(1, Math.min(90, Math.round(windowRaw)))
        : 20;
      const masterScreener = getCachedMasterScreener(true, 70);
      const report = buildCompanyRiskNewsReport({
        symbol,
        marketStore: store,
        floorSheetStore,
        masterScreener,
        windowDays,
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load company risk and news analysis',
      });
    }
  });

  app.get('/api/paper-portfolios', (req, res) => {
    try {
      const activeAccountId = parsePortfolioId(req.query.activeAccountId);
      const liveStocks = liveEngine.getCachedSnapshot()?.stocks ?? [];
      res.json(multiPortfolioManager.getDashboard(activeAccountId, liveStocks));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load multi-portfolio paper accounts',
      });
    }
  });

  app.get('/api/paper-portfolios/:id', (req, res) => {
    try {
      const accountId = parsePortfolioId(req.params.id);
      const liveStocks = liveEngine.getCachedSnapshot()?.stocks ?? [];
      res.json({
        accountId,
        state: multiPortfolioManager.getAccountState(accountId, liveStocks),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load paper account state',
      });
    }
  });

  app.post('/api/paper-portfolios/:id/config', (req, res) => {
    try {
      const accountId = parsePortfolioId(req.params.id);
      const liveStocks = liveEngine.getCachedSnapshot()?.stocks ?? [];
      const result = multiPortfolioManager.updateAccountConfig(
        accountId,
        (req.body || {}) as Record<string, unknown>,
        liveStocks
      );
      intelResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update paper account config',
      });
    }
  });

  app.post('/api/paper-portfolios/:id/buy', async (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const accountId = parsePortfolioId(req.params.id);
      const snap =
        liveEngine.getCachedSnapshot() ?? (await liveEngine.getSnapshot(false).catch(() => null));
      const result = multiPortfolioManager.executeBuy(
        accountId,
        {
          symbol,
          companyName: typeof req.body?.companyName === 'string' ? req.body.companyName : undefined,
          sector: typeof req.body?.sector === 'string' ? req.body.sector : undefined,
          shares: Number(req.body?.shares),
          entryPrice: Number(req.body?.entryPrice),
          stopLoss: Number(req.body?.stopLoss),
          targets: Array.isArray(req.body?.targets)
            ? req.body.targets.map((n: unknown) => Number(n))
            : undefined,
          methodId: typeof req.body?.methodId === 'string' ? req.body.methodId : undefined,
          methodLabel:
            typeof req.body?.methodLabel === 'string' ? req.body.methodLabel : undefined,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
          tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
          tradingDate: snap?.summary.tradingDate,
        },
        snap?.stocks ?? []
      );
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to execute paper order',
      });
    }
  });

  app.post('/api/paper-portfolios/:id/close/:posId', (req, res) => {
    try {
      const accountId = parsePortfolioId(req.params.id);
      const posId = String(req.params.posId || '').trim();
      const liveStocks = liveEngine.getCachedSnapshot()?.stocks ?? [];
      const result = multiPortfolioManager.closePosition(
        accountId,
        posId,
        {
          exitPrice: req.body?.exitPrice !== undefined ? Number(req.body.exitPrice) : undefined,
          exitReason: req.body?.exitReason,
          lessonNotes:
            typeof req.body?.lessonNotes === 'string' ? req.body.lessonNotes : undefined,
        },
        liveStocks
      );
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to close paper position',
      });
    }
  });

  app.post('/api/paper-portfolios/queue/stage', (req, res) => {
    try {
      const accountId = parsePortfolioId(req.body?.accountId ?? 'manual_approval');
      const rec = req.body?.recommendation as LiveRecommendationItem | undefined;
      if (!rec || !rec.symbol || !isValidSymbol(rec.symbol)) {
        res.status(400).json({ error: 'Valid recommendation object with symbol is required.' });
        return;
      }
      const tabId = (typeof req.body?.tabId === 'string'
        ? req.body.tabId
        : rec.primaryTab || 'top_picks') as RecommendationTabId;
      const queued = multiPortfolioManager.stageRecommendation({
        accountId,
        rec,
        tabId,
      });
      res.json({ queued });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to stage recommendation to approval queue',
      });
    }
  });

  app.post('/api/paper-portfolios/queue/:queueId/approve', async (req, res) => {
    try {
      const queueId = String(req.params.queueId || '').trim();
      const decisionNote =
        typeof req.body?.decisionNote === 'string' ? req.body.decisionNote : undefined;
      const snap =
        liveEngine.getCachedSnapshot() ?? (await liveEngine.getSnapshot(false).catch(() => null));
      const result = multiPortfolioManager.approveQueueItem(
        queueId,
        decisionNote,
        snap?.stocks ?? []
      );
      intelResponseCache.clear();
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to approve queued setup',
      });
    }
  });

  app.post('/api/paper-portfolios/queue/:queueId/reject', (req, res) => {
    try {
      const queueId = String(req.params.queueId || '').trim();
      const decisionNote =
        typeof req.body?.decisionNote === 'string' ? req.body.decisionNote : undefined;
      const item = multiPortfolioManager.rejectQueueItem(queueId, decisionNote);
      intelResponseCache.clear();
      res.json({ item });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to reject queued setup',
      });
    }
  });

  app.post('/api/paper-portfolios/auto-execute', async (req, res) => {
    try {
      const snap =
        liveEngine.getCachedSnapshot() ?? (await liveEngine.getSnapshot(false).catch(() => null));
      const masterScreener = getCachedMasterScreener(true, 70);
      const intel = buildTradeDeskIntelligence({
        marketStore: store,
        floorSheetStore,
        liveSnapshot: snap,
        masterScreener,
        intelRepo: tradeDeskIntelRepo,
        floorsheetWindowDays: 20,
        budgetNpr: 200_000,
      });
      const result = multiPortfolioManager.autoExecuteTopSignals({
        recommendations: intel.allRanked,
        liveStocks: snap?.stocks ?? [],
        maxNewTrades: Number(req.body?.maxNewTrades ?? 3),
        tradingDate: intel.tradingDate,
      });
      intelResponseCache.clear();
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Auto-execution sweep failed',
      });
    }
  });

  app.post('/api/backtest/advanced', (req, res) => {
    try {
      const mode = req.body?.mode === 'compare' ? 'compare' : 'single';
      if (mode === 'compare') {
        res.json(compareAdvancedStrategies(store, req.body || {}, floorSheetStore));
        return;
      }
      res.json(runAdvancedWalkForwardBacktest(store, req.body || {}, floorSheetStore));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Advanced walk-forward backtest failed',
      });
    }
  });

  app.post('/api/portfolio/risk-benchmark', async (req, res) => {
    try {
      const portfolioType =
        req.body?.portfolioType === 'paper_portfolio' ? 'paper_portfolio' : 'real_holdings';
      const snap =
        liveEngine.getCachedSnapshot() ?? (await liveEngine.getSnapshot(false).catch(() => null));
      const liveStocks = snap?.stocks ?? [];

      const paperState =
        portfolioType === 'paper_portfolio'
          ? multiPortfolioManager.getAccountState(parsePortfolioId(req.body?.accountId), liveStocks)
          : liveEngine.getPaperTradingState();

      const holdings =
        portfolioType === 'paper_portfolio'
          ? paperState.openPositions.map((p) => ({
              symbol: p.symbol,
              companyName: p.companyName,
              sector: p.sector,
              shares: p.shares,
              buyPrice: p.entryPrice,
              stopLoss: p.stopLoss,
              targetPrice: p.targets[0] ?? null,
            }))
          : (Array.isArray(req.body?.holdings) ? req.body.holdings : []).map(
              (h: Record<string, unknown>) => ({
                symbol: String(h?.symbol || '').trim().toUpperCase(),
                companyName: typeof h?.companyName === 'string' ? h.companyName : undefined,
                sector: typeof h?.sector === 'string' ? h.sector : undefined,
                shares: Number(h?.shares || 0),
                buyPrice: Number(h?.buyPrice || 0),
                stopLoss: h?.stopLoss !== undefined ? Number(h.stopLoss) : null,
                targetPrice: h?.targetPrice !== undefined ? Number(h.targetPrice) : null,
              })
            );

      const defaultPaperSymbols = liveEngine.getPaperTradingState().openPositions.map((p) => p.symbol);
      const report = buildPortfolioRiskAndBenchmarkReport({
        portfolioType,
        accountLabel:
          portfolioType === 'paper_portfolio'
            ? `Paper Account (${parsePortfolioId(req.body?.accountId)})`
            : 'MeroShare / TMS Real Holdings',
        holdings,
        liquidCashNpr:
          portfolioType === 'paper_portfolio'
            ? paperState.cashBalanceNpr
            : Number(req.body?.liquidCashNpr ?? 0),
        marketStore: store,
        liveSnapshot: snap,
        openPaperSymbols: defaultPaperSymbols,
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate portfolio risk benchmark',
      });
    }
  });

  app.post('/api/live/paper/close/:id', (req, res) => {
    try {
      const snap = liveEngine.getCachedSnapshot();
      const result = liveEngine.paperStore.closePosition(
        String(req.params.id || ''),
        {
          exitPrice: req.body?.exitPrice !== undefined ? Number(req.body.exitPrice) : undefined,
          exitReason: req.body?.exitReason,
          lessonNotes:
            typeof req.body?.lessonNotes === 'string' ? req.body.lessonNotes : undefined,
          tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
        },
        snap?.stocks ?? []
      );
      tradeDeskResponseCache.clear();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to close paper position',
      });
    }
  });

  app.patch('/api/live/paper/journal/:id', (req, res) => {
    try {
      const snap = liveEngine.getCachedSnapshot();
      const state = liveEngine.paperStore.updateJournal(
        String(req.params.id || ''),
        {
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
          lessonNotes:
            typeof req.body?.lessonNotes === 'string' ? req.body.lessonNotes : undefined,
          tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
        },
        snap?.stocks ?? []
      );
      res.json(state);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Trade journal entry not found',
      });
    }
  });

  app.patch('/api/live/paper/position/:id', (req, res) => {
    try {
      const snap = liveEngine.getCachedSnapshot();
      const state = liveEngine.paperStore.updatePositionRisk(
        String(req.params.id || ''),
        {
          stopLoss: req.body?.stopLoss !== undefined ? Number(req.body.stopLoss) : undefined,
          targets: Array.isArray(req.body?.targets) ? req.body.targets.map(Number) : undefined,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
        },
        snap?.stocks ?? []
      );
      res.json(state);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Open paper position not found',
      });
    }
  });

  app.get('/api/live/replay', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
        res.status(400).json({ error: 'Invalid replay date format (expected YYYY-MM-DD)' });
        return;
      }
      res.json(liveEngine.getReplaySession(dateParam));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load market replay session',
      });
    }
  });

  app.get('/api/live/signal-accuracy', (req, res) => {
    try {
      const h = Number(req.query.horizon || 3);
      const horizonDays = [1, 3, 5].includes(h) ? h : 3;
      res.json(liveEngine.getSignalAccuracy(horizonDays));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate signal accuracy',
      });
    }
  });

  app.get('/api/live/compare', (req, res) => {
    try {
      const raw = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      const syms = raw
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => isValidSymbol(s))
        .slice(0, 5);
      res.json(liveEngine.getCompareSeries(syms));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build 5-stock live comparison series',
      });
    }
  });

  // ---------------------------------------------------------------- Floor Sheet & Broker Intelligence
  app.get('/api/floorsheet/dates', (_req, res) => {
    try {
      res.json({
        dates: floorSheetStore.getAvailableDates(),
        summaries: floorSheetStore.getIndexSummaries(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list archived floor sheet dates',
      });
    }
  });

  app.get('/api/floorsheet/formulas', (_req, res) => {
    res.json({ formulas: getFloorSheetMetricFormulas() });
  });

  app.get('/api/floorsheet/dashboard', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const rawDays = req.query.days !== undefined ? Number(req.query.days) : undefined;
      const daysParam =
        rawDays !== undefined && Number.isFinite(rawDays) && rawDays >= 1
          ? Math.min(250, Math.round(rawDays))
          : undefined;
      const brokerConfig = parseBrokerConfigQuery(req.query);
      res.json(
        buildFloorSheetDashboard({
          floorSheetStore,
          marketStore: store,
          date: dateParam,
          days: daysParam,
          brokerConfig,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute Floor Sheet Dashboard',
      });
    }
  });

  app.get('/api/floorsheet/brokers', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const brokerConfig = parseBrokerConfigQuery(req.query);
      res.json(
        buildBrokerListResponse({
          floorSheetStore,
          marketStore: store,
          date: dateParam,
          brokerConfig,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Broker Intelligence rankings',
      });
    }
  });

  app.get('/api/floorsheet/broker/:brokerId', (req, res) => {
    try {
      const brokerId = String(req.params.brokerId || '').trim();
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(brokerId)) {
        res.status(400).json({ error: 'Invalid broker ID' });
        return;
      }
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const brokerConfig = parseBrokerConfigQuery(req.query);
      const profile = buildBrokerProfileResponse({
        floorSheetStore,
        marketStore: store,
        brokerId,
        date: dateParam,
        brokerConfig,
      });
      if (!profile) {
        res.status(404).json({ error: `Broker #${brokerId} not found in selected floor sheet session` });
        return;
      }
      res.json(profile);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build broker profile',
      });
    }
  });

  app.get('/api/floorsheet/stock/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const detail = buildStockFloorSheetDetail({
        floorSheetStore,
        marketStore: store,
        symbol,
        date: dateParam,
      });
      if (!detail) {
        res.status(404).json({ error: `No floor sheet transactions found for ${symbol} in archived session` });
        return;
      }
      res.json(detail);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build stock floor sheet detail',
      });
    }
  });

  app.get('/api/floorsheet/intelligence', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const signalFilter = typeof req.query.signal === 'string' ? req.query.signal.trim().toUpperCase() : '';
      const regProfileMap = regulatoryIntelligence.getCompanyProfileMap(
        store,
        fundamentalVault,
        regulatoryKb
      );
      const intel = buildTradingIntelligence({
        floorSheetStore,
        marketStore: store,
        liveEngine,
        date: dateParam,
        regProfileMap,
      });
      if (signalFilter && ['BUY', 'SELL', 'HOLD', 'WATCHLIST'].includes(signalFilter)) {
        res.json({
          ...intel,
          signals: intel.signals.filter((s) => s.signal === (signalFilter as TradingSignalVerdict)),
        });
        return;
      }
      res.json(intel);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Trading Intelligence signals',
      });
    }
  });

  app.get('/api/floorsheet/early-radar', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      res.json(
        buildEarlyAccumulationRadar({
          floorSheetStore,
          marketStore: store,
          date: dateParam,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate Broker Footprint Radar',
      });
    }
  });

  app.get('/api/floorsheet/backtest', (req, res) => {
    try {
      const rawH = Number(req.query.horizon || 5);
      const horizonDays: FloorSheetBacktestHorizon =
        rawH === 1 || rawH === 3 || rawH === 5 || rawH === 10 ? rawH : 5;
      const brokerConfig = parseBrokerConfigQuery(req.query);
      res.json(
        runCausalFloorSheetBacktest({
          floorSheetStore,
          marketStore: store,
          horizonDays,
          brokerConfig,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to execute causal floor sheet backtest',
      });
    }
  });

  app.post('/api/floorsheet/sync', async (req, res) => {
    try {
      const businessDate =
        typeof req.body?.businessDate === 'string' && req.body.businessDate.trim()
          ? req.body.businessDate.trim()
          : undefined;
      if (businessDate && !isValidDateStr(businessDate)) {
        res.status(400).json({ error: 'Invalid businessDate format (expected YYYY-MM-DD)' });
        return;
      }
      const force = Boolean(req.body?.force);

      const result = await syncFloorSheetArchiveFirst({
        floorSheetStore,
        marketStore: store,
        floorSheetScraper,
        marketMemoryEngine,
        phase2AlertsEngine,
        pullEodFn: (opts) => scheduler.pullOfficialNepseEod(opts),
        recordLogFn: (entry) => scheduler.recordExternalLog(entry),
        triggerGitHubPushFn: (trigger, msg) => scheduler.triggerAutoGitHubPush(trigger, msg),
        businessDate,
        force,
        gzipArchive: true,
        trigger: 'manual',
      });

      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Floor sheet sync failed',
      });
    }
  });

  app.post('/api/floorsheet/import', (req, res) => {
    try {
      const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
      const tradingDate =
        typeof req.body?.tradingDate === 'string' && req.body.tradingDate.trim()
          ? req.body.tradingDate.trim()
          : undefined;
      if (tradingDate && !isValidDateStr(tradingDate)) {
        res.status(400).json({ error: 'Invalid tradingDate format (expected YYYY-MM-DD)' });
        return;
      }
      if (!payload.trim()) {
        res.status(400).json({ error: 'Provide a non-empty NEPSE floor sheet CSV or JSON payload.' });
        return;
      }
      const session = parseFloorSheetUploadPayload(payload, tradingDate ?? getNepalDateStr());
      if (session.contracts.length === 0) {
        res.status(400).json({
          error: `No valid floor sheet contracts parsed (${session.validation.rejectedRowCount} row(s) rejected).`,
          validation: session.validation,
        });
        return;
      }
      const saveOut = floorSheetStore.saveSession(session, {
        rawPayload: payload.length <= 2_000_000 ? payload : { length: payload.length, note: 'Imported payload > 2MB' },
        skipIfCompleteWithSameOrMore: false,
      });
      try {
        marketMemoryEngine.syncAndEvaluate(store, saveOut.tradingDate);
        phase2AlertsEngine.evaluateAndStoreAlerts({
          marketStore: store,
          date: saveOut.tradingDate,
        });
      } catch {
        // non-fatal Phase 2 post-import indexing
      }
      res.json({
        imported: true,
        tradingDate: saveOut.tradingDate,
        contractsCount: saveOut.contractsCount,
        validation: session.validation,
        availableDates: floorSheetStore.getAvailableDates(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid floor sheet import payload',
      });
    }
  });

  app.get('/api/floorsheet/contracts', (req, res) => {
    try {
      const dates = floorSheetStore.getAvailableDates();
      const tradingDate =
        typeof req.query.date === 'string' && isValidDateStr(req.query.date)
          ? req.query.date
          : dates[dates.length - 1];
      if (!tradingDate) {
        res.status(404).json({ error: 'No floor sheet trading date archived' });
        return;
      }
      const symbol =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim().toUpperCase()
          : undefined;
      if (symbol && !isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const brokerId =
        typeof req.query.brokerId === 'string' && req.query.brokerId.trim()
          ? req.query.brokerId.trim()
          : undefined;
      const minAmount =
        req.query.minAmount !== undefined && Number.isFinite(Number(req.query.minAmount))
          ? Number(req.query.minAmount)
          : undefined;
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'amount';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      const offset = req.query.offset !== undefined ? Number(req.query.offset) : 0;

      const result = floorSheetStore.queryContractsPaginated({
        tradingDate,
        symbol,
        brokerId,
        minAmount,
        sortBy,
        sortDir,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      });
      res.json({ tradingDate, ...result });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query floor sheet contracts',
      });
    }
  });

  // ---------------------------------------------------------------- Phase 2 Trade Discovery & Predictive Intelligence Routes
  app.get('/api/phase2/formulas', (_req, res) => {
    res.json({ formulas: getPhase2MetricFormulas() });
  });

  app.get('/api/phase2/radar', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const configOverrides = parsePhase2ConfigQuery(req.query as Record<string, unknown>);
      const config = sanitizePhase2Config(configOverrides);
      const universe = buildPhase2StockUniverse({
        floorSheetStore,
        marketStore: store,
        date: dateParam,
        configOverrides: config,
      });

      const emptyCats: Record<RadarCategoryTag, number> = {
        'Top Accumulation': 0,
        'Top Distribution Risk': 0,
        'Continuous Buying': 0,
        'Continuous Selling': 0,
        'Broker Rotation': 0,
        'Early Breakout': 0,
        'Supply Absorption': 0,
        'Seller Exhaustion': 0,
        'Unusual Activity': 0,
        'Pattern Match': 0,
      };

      if (!universe) {
        const emptyResp: Phase2RadarResponse = {
          generatedAt: new Date().toISOString(),
          tradingDate: null,
          availableDates: floorSheetStore.getAvailableDates(),
          validation: null,
          config,
          sessionsAnalyzed: 0,
          categoryCounts: emptyCats,
          stocks: [],
          dataAvailabilityNote:
            'No floor sheet snapshots archived yet. Sync official NEPSE floor sheets or import CSV/JSON to unlock Phase 2 Trade Opportunity Radar.',
        };
        res.json(emptyResp);
        return;
      }

      attachPatternDnaSummaries({
        floorSheetStore,
        marketStore: store,
        stocks: universe.stocks,
        tradingDate: universe.tradingDate,
      });

      for (const s of universe.stocks) {
        for (const tag of s.matchedCategories) {
          emptyCats[tag]++;
        }
      }

      const latestSess = universe.sessions[universe.sessions.length - 1];
      const payload: Phase2RadarResponse = {
        generatedAt: new Date().toISOString(),
        tradingDate: universe.tradingDate,
        availableDates: universe.availableDates,
        validation: latestSess?.session.validation ?? null,
        config: universe.config,
        sessionsAnalyzed: universe.sessionsAnalyzed,
        categoryCounts: emptyCats,
        stocks: universe.stocks,
        dataAvailabilityNote:
          universe.sessionsAnalyzed < 3
            ? `Currently analyzing ${universe.sessionsAnalyzed} archived session(s). Multi-session streaks (2..20d) and Pattern DNA matches deepen automatically as daily floor sheets accumulate.`
            : null,
      };
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Phase 2 Opportunity Radar',
      });
    }
  });

  app.get('/api/phase2/stock/:symbol', (req, res) => {
    try {
      const symbol = String(req.params.symbol || '').trim().toUpperCase();
      if (!isValidSymbol(symbol)) {
        res.status(400).json({ error: 'Invalid ticker symbol' });
        return;
      }
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const configOverrides = parsePhase2ConfigQuery(req.query as Record<string, unknown>);
      const universe = buildPhase2StockUniverse({
        floorSheetStore,
        marketStore: store,
        date: dateParam,
        configOverrides,
      });
      if (!universe) {
        res.status(404).json({ error: 'No archived floor sheet sessions found' });
        return;
      }
      const stock = universe.stockBySymbol.get(symbol);
      if (!stock) {
        res.status(404).json({ error: `No floor sheet activity found for ${symbol} on ${universe.tradingDate}` });
        return;
      }

      const patternDna = evaluatePatternDnaForStock({
        floorSheetStore,
        marketStore: store,
        symbol,
        targetDate: universe.tradingDate,
      });
      const recs = buildPhase2Recommendations({
        floorSheetStore,
        marketStore: store,
        liveEngine,
        date: universe.tradingDate,
        configOverrides,
      }).recommendations.filter((r) => r.symbol === symbol);

      res.json({
        tradingDate: universe.tradingDate,
        availableDates: universe.availableDates,
        sessionsAnalyzed: universe.sessionsAnalyzed,
        stock,
        patternDna,
        recommendations: recs,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Phase 2 stock analysis',
      });
    }
  });

  app.get('/api/phase2/brokers', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const brokerConfig = parseBrokerConfigQuery(req.query);
      res.json(
        buildBrokerFingerprints({
          floorSheetStore,
          marketStore: store,
          targetDate: dateParam,
          brokerConfig,
          maxSessions: 20,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build broker fingerprints',
      });
    }
  });

  app.get('/api/phase2/broker/:brokerId', (req, res) => {
    try {
      const brokerId = String(req.params.brokerId || '').trim();
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(brokerId)) {
        res.status(400).json({ error: 'Invalid broker ID' });
        return;
      }
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const brokerConfig = parseBrokerConfigQuery(req.query);
      const out = buildBrokerFingerprints({
        floorSheetStore,
        marketStore: store,
        targetDate: dateParam,
        brokerId,
        brokerConfig,
        maxSessions: 20,
      });
      if (out.profiles.length === 0) {
        res.status(404).json({ error: `No historical fingerprint found for Broker #${brokerId}` });
        return;
      }
      res.json({
        tradingDate: out.tradingDate,
        availableDates: out.availableDates,
        sessionsAnalyzed: out.sessionsAnalyzed,
        profile: out.profiles[0],
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build broker fingerprint',
      });
    }
  });

  app.get('/api/phase2/recommendations', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const validCats = new Set<Phase2SignalCategory>([
        'Intraday',
        'Early Accumulation',
        'Confirmed Breakout',
        'Swing',
        'Positional',
        'Distribution / Exit Warning',
      ]);
      const catRaw = typeof req.query.category === 'string' ? req.query.category.trim() : '';
      const category = validCats.has(catRaw as Phase2SignalCategory)
        ? (catRaw as Phase2SignalCategory)
        : undefined;
      const sigRaw = typeof req.query.signal === 'string' ? req.query.signal.trim().toUpperCase() : '';
      const configOverrides = parsePhase2ConfigQuery(req.query as Record<string, unknown>);

      const resp = buildPhase2Recommendations({
        floorSheetStore,
        marketStore: store,
        liveEngine,
        date: dateParam,
        category,
        configOverrides,
      });
      if (sigRaw && ['BUY', 'SELL', 'HOLD', 'WATCH'].includes(sigRaw)) {
        res.json({
          ...resp,
          recommendations: resp.recommendations.filter((r) => r.signal === sigRaw),
        });
        return;
      }
      res.json(resp);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Phase 2 recommendations',
      });
    }
  });

  app.get('/api/phase2/market-wide', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const configOverrides = parsePhase2ConfigQuery(req.query as Record<string, unknown>);
      res.json(
        buildMarketWidePhase2Intelligence({
          floorSheetStore,
          marketStore: store,
          targetDate: dateParam,
          configOverrides,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build market-wide intelligence',
      });
    }
  });

  app.get('/api/phase2/alerts', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      const configOverrides = parsePhase2ConfigQuery(req.query as Record<string, unknown>);
      res.json(
        phase2AlertsEngine.evaluateAndStoreAlerts({
          marketStore: store,
          date: dateParam,
          configOverrides,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load Phase 2 alerts',
      });
    }
  });

  app.post('/api/phase2/alerts/evaluate', (req, res) => {
    try {
      const dateParam =
        typeof req.body?.date === 'string' && req.body.date.trim()
          ? req.body.date.trim()
          : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
        return;
      }
      const configOverrides = parsePhase2ConfigQuery(
        (req.body?.config && typeof req.body.config === 'object' ? req.body.config : req.body ?? {}) as Record<string, unknown>
      );
      res.json(
        phase2AlertsEngine.evaluateAndStoreAlerts({
          marketStore: store,
          date: dateParam,
          configOverrides,
        })
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate Phase 2 alerts',
      });
    }
  });

  app.get('/api/phase2/market-memory', (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date parameter (expected YYYY-MM-DD)' });
        return;
      }
      res.json(marketMemoryEngine.syncAndEvaluate(store, dateParam));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load Market Memory engine',
      });
    }
  });

  app.post('/api/phase2/market-memory/update', (req, res) => {
    try {
      const dateParam =
        typeof req.body?.date === 'string' && req.body.date.trim()
          ? req.body.date.trim()
          : undefined;
      if (dateParam && !isValidDateStr(dateParam)) {
        res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
        return;
      }
      res.json(marketMemoryEngine.syncAndEvaluate(store, dateParam));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update Market Memory archive',
      });
    }
  });

  // ---------------------------------------------------------------- Phase 4: Nepal Regulatory Intelligence & Daily Archive Routes
  app.get('/api/regulatory/overview', (_req, res) => {
    try {
      res.json(regulatoryIntelligence.getOverview(store, fundamentalVault, regulatoryKb));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Phase 4 Regulatory Overview',
      });
    }
  });

  app.get('/api/regulatory/documents', (req, res) => {
    try {
      const minRiskRaw = typeof req.query.minRisk === 'string' && req.query.minRisk.trim() ? Number(req.query.minRisk) : undefined;
      const minOppRaw = typeof req.query.minOpportunity === 'string' && req.query.minOpportunity.trim() ? Number(req.query.minOpportunity) : undefined;
      const docs = regulatoryIntelligence.queryDocuments(
        store,
        fundamentalVault,
        {
          source: typeof req.query.source === 'string' ? req.query.source.trim() : undefined,
          category: typeof req.query.category === 'string' ? req.query.category.trim() : undefined,
          sectorGroup: typeof req.query.sectorGroup === 'string' ? req.query.sectorGroup.trim() : undefined,
          symbol: typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : undefined,
          q: typeof req.query.q === 'string' ? req.query.q : undefined,
          minRisk: Number.isFinite(minRiskRaw) ? minRiskRaw : undefined,
          minOpportunity: Number.isFinite(minOppRaw) ? minOppRaw : undefined,
          onlyAmended: req.query.onlyAmended === 'true',
          dateFrom: typeof req.query.dateFrom === 'string' && isValidDateStr(req.query.dateFrom.trim()) ? req.query.dateFrom.trim() : undefined,
          dateTo: typeof req.query.dateTo === 'string' && isValidDateStr(req.query.dateTo.trim()) ? req.query.dateTo.trim() : undefined,
        },
        regulatoryKb
      );
      res.json({ total: docs.length, documents: docs });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to query regulatory documents',
      });
    }
  });

  app.get('/api/regulatory/documents/:id', (req, res) => {
    const docId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(docId)) {
      res.status(400).json({ error: 'Invalid regulatory document ID' });
      return;
    }
    try {
      const doc = regulatoryIntelligence.getDocumentById(docId, store, fundamentalVault, regulatoryKb);
      if (!doc) {
        res.status(404).json({ error: `Regulatory document ${docId} not found` });
        return;
      }
      res.json(doc);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch regulatory document',
      });
    }
  });

  app.post('/api/regulatory/sync', async (req, res) => {
    try {
      const allowedSources = new Set<RegulatorSourceId>(['cdsc', 'nrb', 'nia', 'sebon']);
      const requestedSources = Array.isArray(req.body?.sources)
        ? (req.body.sources as unknown[])
            .map((s) => String(s || '').trim().toLowerCase() as RegulatorSourceId)
            .filter((s) => allowedSources.has(s))
        : undefined;
      const maxDocsRaw = req.body?.maxDocs !== undefined ? Number(req.body.maxDocs) : undefined;
      const maxDocs = Number.isFinite(maxDocsRaw) ? maxDocsRaw : undefined;
      const result = await regulatoryIntelligence.runLiveCollectionAndSync({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        sources: requestedSources && requestedSources.length > 0 ? requestedSources : undefined,
        maxDocs,
      });
      const newCount = Number(result.collectorSummary?.new_count ?? 0);
      const updatedCount = Number(result.collectorSummary?.updated_count ?? 0);
      if (newCount > 0 || updatedCount > 0) {
        invalidatePrimaryReadCaches();
        void scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(regulatory): archive +${newCount} new, ${updatedCount} updated regulatory notice(s) (${getNepalDateStr()})`
        );
      }
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to run live regulatory collection',
      });
    }
  });

  app.post('/api/regulatory/distill/:id', async (req, res) => {
    const docId = String(req.params.id || '').trim();
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(docId)) {
      res.status(400).json({ error: 'Invalid regulatory document ID' });
      return;
    }
    try {
      const doc = await regulatoryIntelligence.distillDocumentAi(
        docId,
        store,
        fundamentalVault,
        regulatoryKb
      );
      if (!doc) {
        res.status(404).json({ error: `Regulatory document ${docId} not found` });
        return;
      }
      res.json(doc);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to distill regulatory document with AI',
      });
    }
  });

  app.get('/api/regulatory/opportunities', (_req, res) => {
    try {
      const overview = regulatoryIntelligence.getOverview(store, fundamentalVault, regulatoryKb);
      res.json({
        generatedAt: overview.generatedAt,
        total: overview.opportunities.length,
        opportunities: overview.opportunities,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute Event-to-Opportunity Finder',
      });
    }
  });

  app.get('/api/regulatory/event-history', (_req, res) => {
    try {
      const history = regulatoryIntelligence.getEventImpactHistory(store, fundamentalVault, regulatoryKb);
      res.json({
        generatedAt: new Date().toISOString(),
        total: history.length,
        eventImpacts: history,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute causal regulatory event impacts',
      });
    }
  });

  app.get('/api/regulatory/deadlines', (_req, res) => {
    try {
      const deadlines = regulatoryIntelligence.getDeadlines(store, fundamentalVault, regulatoryKb);
      res.json({
        generatedAt: new Date().toISOString(),
        total: deadlines.length,
        deadlines,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch regulatory compliance deadlines',
      });
    }
  });

  app.get('/api/regulatory/daily-reports', (_req, res) => {
    try {
      res.json({
        generatedAt: new Date().toISOString(),
        dailyReports: regulatoryIntelligence.getDailyReports(30),
        runHistory: regulatoryIntelligence.getRunHistory(30),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to read regulatory daily archive reports',
      });
    }
  });

  app.get('/api/regulatory/company/:symbol', (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const result = regulatoryIntelligence.getCompanyProfile(
        symbol,
        store,
        fundamentalVault,
        regulatoryKb
      );
      res.json({
        symbol,
        ...result,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to load regulatory profile for ${symbol}`,
      });
    }
  });

  // ---------------------------------------------------------------- Phase 5 Historical Company Intelligence & Archive Routes
  app.get('/api/phase5/dashboard', (_req, res) => {
    try {
      const totals = phase5Archive.getDashboardCounts();
      const sourceHealth = phase5Archive.getSourceHealth();
      const recentRuns = phase5Archive.getRecentRuns(20);
      const unmatchedQueue = phase5Archive.getUnmatchedQueue('pending', 100);
      const companiesCoverage = phase5Archive.getAllCompanies();
      const radarHighlights = buildUniverseRadarHighlights({
        archive: phase5Archive,
        vault: fundamentalVault,
        limit: 25,
      });
      res.json({
        generatedAt: new Date().toISOString(),
        archiveRootDir: phase5Archive.archiveRootDir,
        sqliteDbPath: phase5Archive.sqliteDbPath,
        totals,
        sourceHealth,
        recentRuns,
        unmatchedQueue,
        companiesCoverage,
        radarHighlights,
        backgroundSync: backgroundArchiveWatcher.getStatus(),
        monitoringSchedule: {
          morningTimeNpt: '08:00 AM',
          afternoonTimeNpt: '03:00 PM',
          timezone: 'Asia/Kathmandu',
          nextRunsDescription: 'Twice daily automated incremental monitoring (08:00 AM & 03:00 PM NPT)',
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load Phase 5 Archive Dashboard',
      });
    }
  });

  app.post('/api/phase5/background-sync', (_req, res) => {
    void backgroundArchiveWatcher.sweepChangedArchivesAsync('manual_api').then((queued) => {
      if (queued > 0) {
        void backgroundArchiveWatcher.drainQueueAsync();
      }
    });
    res.status(202).json({
      accepted: true,
      status: backgroundArchiveWatcher.getStatus(),
    });
  });

  app.get('/api/phase5/radar', (req, res) => {
    try {
      const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim() : '';
      const urgencyFilter = typeof req.query.urgency === 'string' ? req.query.urgency.trim() : '';
      let items = buildUniverseRadarHighlights({
        archive: phase5Archive,
        vault: fundamentalVault,
        limit: 80,
      });
      if (categoryFilter) {
        items = items.filter((i) => i.category === categoryFilter);
      }
      if (urgencyFilter) {
        items = items.filter((i) => i.urgency === urgencyFilter);
      }
      res.json({
        generatedAt: new Date().toISOString(),
        total: items.length,
        items,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute Phase 5 Change Radar',
      });
    }
  });

  app.get('/api/phase5/alpha-setups', (req, res) => {
    try {
      const equityOnly = req.query.equityOnly !== 'false';
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 40;
      const limit = Number.isFinite(limitRaw) ? Math.max(8, Math.min(80, Math.round(limitRaw))) : 40;
      const archetype = typeof req.query.archetype === 'string' ? req.query.archetype.trim() : '';

      const counts = phase5Archive.getDashboardCounts();
      const dates = store.getDates();
      const latestMarket = dates[dates.length - 1] || 'none';
      const fsDates = floorSheetStore.getAvailableDates();
      const latestFs = fsDates[fsDates.length - 1] || 'none';
      const cacheKey = `${equityOnly}:${limit}:${latestMarket}:${latestFs}:${counts.totalSourceDocuments}:${counts.totalNewsItems}`;

      let baseResult: ReturnType<typeof buildKnowledgeFusionAlphaSetups>;
      if (alphaSetupsCache && alphaSetupsCache.key === cacheKey && alphaSetupsCache.expiresAt > Date.now()) {
        baseResult = alphaSetupsCache.payload;
      } else {
        fundamentalMonitor.syncEntriesFromMarketAndVault(equityOnly);
        const regProfileMap = regulatoryIntelligence.getCompanyProfileMap(
          store,
          fundamentalVault,
          regulatoryKb
        );
        const evaluated = evaluateScreenerUniverse(store, fundamentalVault, {
          equityOnly,
          benchmarkFdRatePct: parseBenchmarkFdRate(),
          annualWeightPct: 70,
          monitorStatusMap: fundamentalMonitor.getStatusMap(),
          regProfileMap,
        });
        const lockInEvents = regulatoryKb.queryKnowledgeBase().lockInEvents;
        baseResult = buildKnowledgeFusionAlphaSetups({
          store,
          archive: phase5Archive,
          floorSheetStore,
          screenedRows: evaluated.rows,
          marketDate: evaluated.marketDate,
          lockInEvents,
          limit,
        });
        alphaSetupsCache = {
          key: cacheKey,
          expiresAt: Date.now() + 60_000,
          payload: baseResult,
        };
      }

      const result = archetype
        ? {
            ...baseResult,
            setups: baseResult.setups.filter((s) => s.archetype === archetype),
          }
        : baseResult;
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute Knowledge-Fusion Alpha Setups',
      });
    }
  });

  app.get('/api/phase5/company/:symbol', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      await backgroundArchiveWatcher.ensureSymbolSyncedOnBrowseAsync(symbol);
      const regData = regulatoryIntelligence.getCompanyProfile(
        symbol,
        store,
        fundamentalVault,
        regulatoryKb
      );
      const overview = buildExplorerOverview({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        companyIntel: companyIntel.getArchivedCompanyIntel(symbol),
        symbol,
        equityOnly: false,
        monitorStatusMap: fundamentalMonitor.getStatusMap(),
        benchmarkFdRatePct: parseBenchmarkFdRate(),
        regProfile: regData.profile,
        regulatoryDocuments: regData.documents,
      });
      const bundle = buildPhase5CompanyBundle({
        symbol,
        companyName: overview.companyName,
        sector: overview.sector,
        sectorGroup: overview.sectorGroup,
        marketPriceDate: overview.fundamental?.summary.market.date || store.getDates().slice(-1)[0] || null,
        benchmarkFdRatePct: overview.benchmarkFdRatePct,
        store,
        archive: phase5Archive,
        fundamental: overview.fundamental,
        sectorBenchmark: overview.sectorBenchmark,
        technical: overview.technical,
        kbEntry: overview.kbEntry,
        companyIntel: overview.companyIntel ?? null,
        regProfile: regData.profile,
        lockInEvents: overview.lockInEvents,
      });
      res.json(bundle);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : `Failed to load Phase 5 intelligence for ${symbol}`,
      });
    }
  });

  app.get('/api/phase5/document/:docId/versions', (req, res) => {
    const docId = String(req.params.docId || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(docId)) {
      res.status(400).json({ error: 'Invalid document ID' });
      return;
    }
    try {
      const doc = phase5Archive.getSourceDocumentById(docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }
      res.json({
        document: doc,
        versions: phase5Archive.getDocumentVersions(docId),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load document version history',
      });
    }
  });

  app.post('/api/phase5/harvest', async (req, res) => {
    try {
      const modeRaw = String(req.body?.mode || 'incremental').trim();
      const mode = (['backfill', 'incremental', 'targeted', 'retry_failed'].includes(modeRaw)
        ? modeRaw
        : 'incremental') as 'backfill' | 'incremental' | 'targeted' | 'retry_failed';
      const sourcesRaw = Array.isArray(req.body?.sources)
        ? req.body.sources
            .map((s: unknown) => String(s || '').trim().toLowerCase())
            .filter((s: string): s is Phase5SourcePortal =>
              ['sharesansar', 'merolagani', 'nepsealpha'].includes(s)
            )
        : undefined;
      const symbols = Array.isArray(req.body?.symbols)
        ? req.body.symbols
            .map((s: unknown) => String(s || '').trim().toUpperCase())
            .filter(isValidSymbol)
        : undefined;
      const maxCompanies = Math.max(
        1,
        Math.min(120, Number.isFinite(Number(req.body?.maxCompanies)) ? Number(req.body.maxCompanies) : mode === 'backfill' ? 20 : 8)
      );
      const maxPagesPerSection = Math.max(
        1,
        Math.min(50, Number.isFinite(Number(req.body?.maxPagesPerSection)) ? Number(req.body.maxPagesPerSection) : mode === 'backfill' ? 5 : 2)
      );

      const harvestOptions = {
        mode,
        trigger: 'manual' as const,
        sources: sourcesRaw && sourcesRaw.length > 0 ? sourcesRaw : undefined,
        symbols: symbols && symbols.length > 0 ? symbols : undefined,
        maxCompanies,
        maxPagesPerSection,
        force: Boolean(req.body?.force),
      };

      if (req.body?.async === true) {
        if (phase5Harvester.isRunning()) {
          res.status(409).json({ error: 'A Phase 5 collection run is already active.' });
          return;
        }
        void phase5Harvester
          .runHarvest({
            store,
            vault: fundamentalVault,
            kb: regulatoryKb,
            companyIntel,
            options: harvestOptions,
          })
          .then((run) => {
            const cfg = scheduler.getStatus().config;
            if ((run.documentsArchived > 0 || run.documentsUpdated > 0) && cfg.pushToGitHub) {
              void scheduler.triggerAutoGitHubPush(
                'kb',
                `chore(phase5): manual ${mode} archive sync (+${run.documentsArchived} new, ${run.documentsUpdated} updated)`
              );
            }
          })
          .catch((err) => {
            console.warn('Async Phase 5 harvest failed:', err instanceof Error ? err.message : err);
          });

        res.status(202).json({
          started: true,
          status: 'running',
          mode,
          sources: harvestOptions.sources ?? ['sharesansar', 'merolagani', 'nepsealpha'],
          symbolsCount: harvestOptions.symbols?.length ?? maxCompanies,
        });
        return;
      }

      const run = await phase5Harvester.runHarvest({
        store,
        vault: fundamentalVault,
        kb: regulatoryKb,
        companyIntel,
        options: harvestOptions,
      });

      const cfg = scheduler.getStatus().config;
      if ((run.documentsArchived > 0 || run.documentsUpdated > 0) && cfg.pushToGitHub) {
        void scheduler.triggerAutoGitHubPush(
          'kb',
          `chore(phase5): manual ${mode} archive sync (+${run.documentsArchived} new, ${run.documentsUpdated} updated)`
        );
      }

      res.json({
        run,
        totals: phase5Archive.getDashboardCounts(),
        sourceHealth: phase5Archive.getSourceHealth(),
      });
    } catch (err) {
      res.status(err instanceof Error && err.message.includes('already active') ? 409 : 500).json({
        error: err instanceof Error ? err.message : 'Phase 5 archive harvest failed',
      });
    }
  });

  app.post('/api/phase5/company/:symbol/extract-knowledge', async (req, res) => {
    const symbol = String(req.params.symbol || '').trim().toUpperCase();
    if (!isValidSymbol(symbol)) {
      res.status(400).json({ error: 'Invalid ticker symbol' });
      return;
    }
    try {
      const cov = phase5Archive.getCompanyCoverage(symbol);
      const out = await extractAndPersistCompanyKnowledgeFacts({
        archive: phase5Archive,
        symbol,
        companyName: cov?.companyName || symbol,
        useAi: req.body?.useAi !== false,
      });
      res.json({
        symbol,
        ...out,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to extract knowledge facts',
      });
    }
  });

  app.post('/api/phase5/unmatched/:queueId/resolve', (req, res) => {
    const queueId = String(req.params.queueId || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(queueId)) {
      res.status(400).json({ error: 'Invalid queue ID' });
      return;
    }
    const action = req.body?.action === 'ignored' ? 'ignored' : 'resolved';
    const rawSym = req.body?.symbol ? String(req.body.symbol).trim().toUpperCase() : null;
    if (action === 'resolved' && (!rawSym || !isValidSymbol(rawSym))) {
      res.status(400).json({ error: 'Valid NEPSE ticker symbol is required when resolving' });
      return;
    }
    try {
      const updated = phase5Archive.resolveUnmatchedItem(
        queueId,
        rawSym,
        action,
        req.body?.saveAlias !== false
      );
      if (!updated) {
        res.status(404).json({ error: 'Queue entry not found' });
        return;
      }
      phase5Resolver.refreshCatalog(store, fundamentalVault);
      res.json({
        resolved: updated,
        totals: phase5Archive.getDashboardCounts(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to resolve unmatched queue entry',
      });
    }
  });

  // ---------------------------------------------------------------- Vite / Static Serving
  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      if (activeViteMiddleware) {
        activeViteMiddleware(req, res, next);
        return;
      }
      viteReadyPromise
        .then((mw) => {
          if (mw) mw(req, res, next);
          else next();
        })
        .catch(next);
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const distIndex = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(distIndex)) {
        res.sendFile(distIndex);
      } else {
        res.status(503).send('Frontend bundle not found. Run "npm run build" first.');
      }
    });
  }

  let shuttingDown = false;
  const shutdownWatcher = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    backgroundArchiveWatcher.stop();
    const forceExitTimer = setTimeout(() => {
      closeAllAppDbs();
      process.exit(0);
    }, 3000);
    forceExitTimer.unref();
    httpServer.close(() => {
      clearTimeout(forceExitTimer);
      closeAllAppDbs();
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdownWatcher);
  process.once('SIGTERM', shutdownWatcher);

  serverReady = true;
  resolveServerReady();

  // Pre-warm initial homepage & Trade Desk caches asynchronously using yields so early HTTP hits never stall
  const yieldTick = () => new Promise<void>((r) => setImmediate(r));
  setTimeout(async () => {
    try {
      const latestDay = store.getDates().at(-1);
      if (!latestDay) return;
      getCachedMetaEntry();
      await yieldTick();
      getCachedHomepagePulseEntry(latestDay, 14, true);
      getCachedHomepagePulseEntry(latestDay, 20, true);
      await yieldTick();
      const masterScreener = getCachedMasterScreener(true, 70);
      await yieldTick();

      const liveSnapshot = liveEngine.getCachedSnapshot();
      const paperPositions = liveEngine.getPaperTradingState().openPositions.map((p) => ({
        id: p.id,
        symbol: p.symbol,
        shares: p.shares,
        entryPrice: p.entryPrice,
        stopLoss: p.stopLoss,
        targets: p.targets,
      }));
      const fsDates = floorSheetStore.getAvailableDates();
      const defaultPayload = buildTradeDeskRecommendations({
        marketStore: store,
        liveSnapshot,
        masterScreener,
        floorSheetStore,
        phase5Archive,
        fundamentalVault,
        regulatoryKb,
        heldHoldings: [],
        paperPositions,
        lookbackDays: 20,
        deployBudgetNpr: 200_000,
        deployGoal: 'balanced',
        maxSingleStockPct: 25,
        minAvgTurnCr: 0.35,
        roundLot10: true,
        positionalAlgoConfig: DEFAULT_CUSTOM_POSITIONAL_ALGO,
      });
      const baseWarmParts = [
        liveSnapshot?.summary.tradingDate ?? masterScreener.marketDate ?? '',
        liveSnapshot?.summary.observedAt ?? '',
        masterScreener.generatedAt ?? '',
        fsDates.length,
        fsDates[fsDates.length - 1] ?? '',
        floorSheetStore.cacheVersion,
        20,
        200_000,
        'balanced',
        25,
        0.35,
        true,
        [],
        paperPositions,
      ];
      tradeDeskResponseCache.set(
        JSON.stringify([...baseWarmParts, DEFAULT_CUSTOM_POSITIONAL_ALGO]),
        defaultPayload,
        300_000
      );
      tradeDeskResponseCache.set(
        JSON.stringify([...baseWarmParts, null]),
        defaultPayload,
        300_000
      );
    } catch {
      // Non-fatal prewarm
    }
  }, 10).unref();
  } catch (err) {
    rejectServerReady(err);
    throw err;
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
