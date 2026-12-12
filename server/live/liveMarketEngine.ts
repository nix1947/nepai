import { EventEmitter } from 'events';
import type {
  BaselineHorizon,
  LiveAlertEvent,
  LiveCompareSeriesResponse,
  LiveReplaySessionResponse,
  LiveSetupsResponse,
  LiveStockDeepDive,
  LiveStockRaw,
  LiveTerminalSnapshot,
  LiveTradeSetupCard,
  OrderBookDepthSnapshot,
  PaperTradingState,
  PositionSizingResult,
  RiskManagementConfig,
  SetupAccuracySummary,
  SignalAccuracyResponse,
  StrategyBacktestRequest,
  StrategyBacktestResult,
  StrategyComparisonResponse,
} from '../../src/types/liveMarket.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import { LiveAlertEngine } from './alertEngine.ts';
import { IntradayStore, type CompactIntradayTick } from './intradayStore.ts';
import { computeIntelligentPositionSizing } from './nepseCostModel.ts';
import { NepseLiveClient, type RawLiveMarketFetchResult } from './nepseLiveClient.ts';
import { PaperTradingStore } from './paperTradingStore.ts';
import { evaluateQuantumStocks, type IntradayDeltaRef } from './quantumAnalytics.ts';
import { RankAndQualityTracker } from './rankAndQualityTracker.ts';
import {
  compareAllHistoricalStrategies,
  runHistoricalStrategyBacktest,
} from './strategyBacktester.ts';
import { TradeDecisionEngine } from './tradeDecisionEngine.ts';

export class LiveMarketEngine extends EventEmitter {
  public readonly store: MarketStore;
  public readonly intradayStore: IntradayStore;
  public readonly client: NepseLiveClient;
  public readonly alertEngine: LiveAlertEngine;
  public readonly tracker: RankAndQualityTracker;
  public readonly decisionEngine: TradeDecisionEngine;
  public readonly paperStore: PaperTradingStore;

  private pollIntervalMs = 1500;
  private baselineHorizon: BaselineHorizon = '20d';
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSubscribers = 0;
  private isPolling = false;
  private stopped = false;

  private lastRaw: RawLiveMarketFetchResult | null = null;
  private lastSnapshot: LiveTerminalSnapshot | null = null;
  private lastError: string | null = null;
  private lastTickSavedAt = 0;

  private prevAnomalyScores = new Map<string, number>();
  private firstDetectedMap = new Map<string, string>();

  private cachedSetups: LiveTradeSetupCard[] = [];

  constructor(store: MarketStore) {
    super();
    this.store = store;
    this.intradayStore = new IntradayStore(store.dataDir);
    this.client = new NepseLiveClient();
    this.alertEngine = new LiveAlertEngine(this.intradayStore);
    this.tracker = new RankAndQualityTracker(this.intradayStore);
    this.decisionEngine = new TradeDecisionEngine(this.store, this.intradayStore);
    this.paperStore = new PaperTradingStore(this.intradayStore);

    // Bootstrap last saved session or MarketStore EOD immediately so UI never starts blank
    this.bootstrapInitialSnapshot();
  }

  private bootstrapInitialSnapshot(): void {
    const saved = this.intradayStore.loadLastSession();
    if (saved) {
      this.lastRaw = {
        ...saved,
        dataMode: saved.marketStatus === 'OPEN' ? 'CACHED' : 'MARKET_CLOSED',
        latencyMs: 0,
        limitations: [
          'Loaded from preserved last trading session cache until live refresh completes.',
        ],
      };
      this.recomputeSnapshot(false);
      return;
    }

    const dates = this.store.getDates();
    const latest = dates[dates.length - 1];
    if (!latest) return;
    const rows = this.store.getDayPrices(latest, false);
    if (rows.length === 0) return;

    const stocks: LiveStockRaw[] = rows.map((r) => ({
      symbol: r.symbol,
      companyName: r.name || r.symbol,
      sector: getNepseSector(r.symbol, r.name),
      ltp: r.ltp || r.close,
      open: r.open,
      high: r.high,
      low: r.low,
      prevClose: r.prev_close,
      absChange: r.diff,
      changePct: r.diff_pct ?? 0,
      volume: r.volume,
      turnover: r.turnover,
      transactions: r.trans,
      lastTradedVolume: null,
      vwap: r.vwap,
      lastUpdatedTime: `${latest} 15:00:00`,
    }));

    this.lastRaw = {
      tradingDate: latest,
      observedAt: new Date().toISOString(),
      nepseAsOf: `${latest}T15:00:00`,
      marketStatus: 'CLOSE',
      dataMode: 'HISTORICAL_EOD',
      sourceName: `Loaded EOD Archive (${latest})`,
      latencyMs: 0,
      nepseIndex: null,
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [],
      sectorSummary: [],
      marketSummary: {
        totalTurnover: stocks.reduce((a, b) => a + b.turnover, 0),
        totalVolume: stocks.reduce((a, b) => a + b.volume, 0),
        totalTransactions: stocks.reduce((a, b) => a + b.transactions, 0),
        totalScripsTraded: stocks.length,
      },
      stocks,
      limitations: [
        `Displaying latest archived EOD session (${latest}) prior to first live NEPSE poll.`,
      ],
    };
    this.recomputeSnapshot(false);
  }

  public addSubscriber(): void {
    this.activeSubscribers += 1;
    if (this.activeSubscribers === 1) {
      this.scheduleNextPoll(150);
    }
  }

  public removeSubscriber(): void {
    this.activeSubscribers = Math.max(0, this.activeSubscribers - 1);
    if (this.activeSubscribers === 0 && this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public setConfig(opts: {
    pollIntervalMs?: number;
    baselineHorizon?: BaselineHorizon;
  }): { pollIntervalMs: number; baselineHorizon: BaselineHorizon } {
    if (typeof opts.pollIntervalMs === 'number' && Number.isFinite(opts.pollIntervalMs)) {
      this.pollIntervalMs = Math.max(1000, Math.min(30_000, Math.round(opts.pollIntervalMs)));
    }
    if (opts.baselineHorizon && ['1d', '5d', '20d'].includes(opts.baselineHorizon)) {
      this.baselineHorizon = opts.baselineHorizon;
    }
    this.recomputeSnapshot(false);
    return {
      pollIntervalMs: this.pollIntervalMs,
      baselineHorizon: this.baselineHorizon,
    };
  }

  public async getSnapshot(forceRefresh = false): Promise<LiveTerminalSnapshot | null> {
    if (forceRefresh || !this.lastRaw || !this.lastSnapshot) {
      await this.pollOnce().catch(() => null);
      return this.lastSnapshot;
    }
    if (Date.now() - Date.parse(this.lastRaw.observedAt) > 15_000) {
      void this.pollOnce().catch(() => null);
    }
    return this.lastSnapshot;
  }

  public getCachedSnapshot(): LiveTerminalSnapshot | null {
    return this.lastSnapshot;
  }

  public refreshHistoricalBaselines(): void {
    const dates = this.store.getDates();
    const latest = dates[dates.length - 1];
    if (!this.lastRaw || (latest && this.lastRaw.dataMode === 'HISTORICAL_EOD' && latest !== this.lastRaw.tradingDate)) {
      this.bootstrapInitialSnapshot();
    } else {
      this.recomputeSnapshot(false);
    }
    if (this.lastSnapshot) {
      this.emit('snapshot', { snapshot: this.lastSnapshot, newAlerts: [] });
    }
  }

  public async pollOnce(): Promise<LiveTerminalSnapshot | null> {
    if (this.isPolling || this.stopped) return this.lastSnapshot;
    this.isPolling = true;
    const pollStarted = Date.now();
    try {
      const fresh = await this.client.fetchLiveMarket();
      this.lastRaw = fresh;
      this.lastError = null;

      const fallbackActive =
        fresh.sourceName.toLowerCase().includes('fallback') ||
        fresh.sourceName.toLowerCase().includes('merged');
      this.tracker.recordPollResult({
        ok: true,
        sourceName: fresh.sourceName,
        latencyMs: fresh.latencyMs,
        stocksCount: fresh.stocks.length,
        fallbackActive,
        fallbackReason: fallbackActive ? fresh.limitations[0] ?? null : null,
        error: null,
        timestamp: fresh.observedAt,
      });

      this.intradayStore.saveLastSession({
        tradingDate: fresh.tradingDate,
        observedAt: fresh.observedAt,
        nepseAsOf: fresh.nepseAsOf,
        marketStatus: fresh.marketStatus,
        sourceName: fresh.sourceName,
        nepseIndex: fresh.nepseIndex,
        sensitiveIndex: fresh.sensitiveIndex,
        floatIndex: fresh.floatIndex,
        sensitiveFloatIndex: fresh.sensitiveFloatIndex,
        subIndices: fresh.subIndices,
        sectorSummary: fresh.sectorSummary,
        marketSummary: fresh.marketSummary,
        stocks: fresh.stocks,
      });

      this.persistCompactTickIfDue(fresh);
      const alerts = this.recomputeSnapshot(true);
      if (this.lastSnapshot) {
        this.emit('snapshot', { snapshot: this.lastSnapshot, newAlerts: alerts });
      }
      return this.lastSnapshot;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Live NEPSE poll failed';
      this.tracker.recordPollResult({
        ok: false,
        sourceName: 'NEPSE / Fallback Sources',
        latencyMs: Date.now() - pollStarted,
        stocksCount: 0,
        fallbackActive: true,
        fallbackReason: this.lastError,
        error: this.lastError,
        timestamp: new Date().toISOString(),
      });

      if (this.lastSnapshot) {
        const refreshed = this.recomputeSnapshot(false);
        void refreshed;
        this.lastSnapshot = {
          ...this.lastSnapshot,
          summary: {
            ...this.lastSnapshot.summary,
            dataMode:
              this.lastSnapshot.summary.marketStatus === 'CLOSE' ? 'MARKET_CLOSED' : 'CACHED',
            lastError: this.lastError,
          },
        };
      }
      return this.lastSnapshot;
    } finally {
      this.isPolling = false;
    }
  }

  private persistCompactTickIfDue(raw: RawLiveMarketFetchResult): void {
    const now = Date.now();
    // Record disk ticks at most every 15s during live OPEN session, or once per closed session
    const minInterval = raw.marketStatus === 'OPEN' ? 15_000 : 300_000;
    const existing = this.intradayStore.loadSessionTicks(raw.tradingDate, 1);
    if (existing.length > 0 && now - this.lastTickSavedAt < minInterval) {
      return;
    }
    this.lastTickSavedAt = now;

    const compactStocks: CompactIntradayTick['stocks'] = {};
    let adv = 0;
    let dec = 0;
    let unc = 0;
    for (const s of raw.stocks) {
      if (s.changePct > 0.01) adv += 1;
      else if (s.changePct < -0.01) dec += 1;
      else unc += 1;
      compactStocks[s.symbol] = {
        ltp: s.ltp,
        high: s.high,
        low: s.low,
        volume: s.volume,
        turnover: s.turnover,
        trans: s.transactions,
        changePct: s.changePct,
      };
    }

    const totalTurnover =
      raw.marketSummary.totalTurnover ?? raw.stocks.reduce((a, b) => a + b.turnover, 0);
    const totalVolume =
      raw.marketSummary.totalVolume ?? raw.stocks.reduce((a, b) => a + b.volume, 0);
    const totalTransactions =
      raw.marketSummary.totalTransactions ?? raw.stocks.reduce((a, b) => a + b.transactions, 0);

    this.intradayStore.appendTick({
      timestamp: raw.observedAt,
      tradingDate: raw.tradingDate,
      nepseIndex: raw.nepseIndex?.currentValue ?? null,
      totalTurnover,
      totalVolume,
      totalTransactions,
      advancers: adv,
      decliners: dec,
      unchanged: unc,
      stocks: compactStocks,
    });
  }

  private recomputeSnapshot(evaluateAlerts: boolean): LiveAlertEvent[] {
    if (!this.lastRaw) return [];
    const ticks = this.intradayStore.loadSessionTicks(this.lastRaw.tradingDate, 360);
    const pulses = this.intradayStore.buildPulsesFromTicks(ticks);

    const deltaRef: IntradayDeltaRef = {
      previousAnomalyScores: this.prevAnomalyScores,
      firstDetectedMap: this.firstDetectedMap,
    };

    const evaluated = evaluateQuantumStocks({
      raw: this.lastRaw,
      store: this.store,
      intradayStore: this.intradayStore,
      baselineHorizon: this.baselineHorizon,
      deltaRef,
      pollIntervalMs: this.pollIntervalMs,
      lastError: this.lastError,
      pulses,
    });

    const nextPrev = new Map<string, number>();
    for (const s of evaluated.stocks) {
      nextPrev.set(s.symbol, s.anomalyScore);
    }
    this.prevAnomalyScores = nextPrev;

    const dataQuality = this.tracker.applyRanksAndCaptureQuality(
      evaluated.summary.tradingDate,
      evaluated.stocks,
      {
        sourceName: evaluated.summary.sourceName,
        sourceLatencyMs: evaluated.summary.sourceLatencyMs,
        dataMode: evaluated.summary.dataMode,
        limitations: evaluated.summary.unavailableLimitations,
        recordSignals: evaluateAlerts,
      }
    );

    const newAlerts = evaluateAlerts
      ? this.alertEngine.evaluate(evaluated.summary, evaluated.stocks)
      : [];

    this.lastSnapshot = {
      summary: evaluated.summary,
      stocks: evaluated.stocks,
      categoryCounts: evaluated.categoryCounts,
      sectorRotations: evaluated.sectorRotations,
      dataQuality,
      pulses,
      alerts: this.alertEngine.getEvents(60),
      rules: this.alertEngine.getRules(),
    };

    // Update setup opportunities, continuous setup accuracy, and optional paper SL/TP triggers
    this.cachedSetups = this.decisionEngine.evaluateSetups(
      this.lastSnapshot,
      this.paperStore.getRiskConfig(),
      evaluateAlerts
    );
    if (evaluateAlerts) {
      this.paperStore.evaluateAgainstLive(evaluated.stocks);
    }

    return newAlerts;
  }

  private scheduleNextPoll(delayOverrideMs?: number): void {
    if (this.stopped || this.activeSubscribers === 0) return;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    const isMarketOpen = this.lastRaw?.marketStatus === 'OPEN';
    const nextDelay =
      delayOverrideMs ?? (isMarketOpen ? this.pollIntervalMs : Math.max(60_000, this.pollIntervalMs));

    this.pollTimer = setTimeout(async () => {
      await this.pollOnce();
      this.scheduleNextPoll();
    }, nextDelay);
  }

  public getStockDeepDive(symbol: string): LiveStockDeepDive {
    const clean = symbol.trim().toUpperCase();
    const snap = this.lastSnapshot;
    const stock = snap?.stocks.find((s) => s.symbol === clean) ?? null;
    const tradingDate = snap?.summary.tradingDate || new Date().toISOString().slice(0, 10);
    const intradaySeries = this.intradayStore.getStockIntradaySeries(clean, tradingDate);
    const dailyHistory = this.store.getSymbolHistory(clean, undefined, 90);
    const prevRows = dailyHistory.filter((r) => r.date < tradingDate);
    const prevRow = prevRows.length > 0 ? prevRows[prevRows.length - 1] : null;
    const last5 = prevRows.slice(-5);
    const last20 = prevRows.slice(-20);

    const avg = (arr: number[]) =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

    const avg5Vol = avg(last5.map((r) => r.volume));
    const avg5Turn = avg(last5.map((r) => r.turnover));
    const avg5Chg = avg(last5.map((r) => r.diff_pct ?? 0));
    const avg20Vol = avg(last20.map((r) => r.volume));
    const avg20Turn = avg(last20.map((r) => r.turnover));
    const avg20Chg = avg(last20.map((r) => r.diff_pct ?? 0));

    const activityClassification: LiveStockDeepDive['historicalComparison']['activityClassification'] =
      !stock
        ? 'Normal'
        : stock.rvol >= 2.2 || stock.rto >= 2.2 || stock.anomalyScore >= 72
          ? 'Statistically Unusual'
          : stock.rvol >= 1.4 || stock.rto >= 1.4
            ? 'Elevated'
            : stock.rvol < 0.65
              ? 'Subdued'
              : 'Normal';

    const baselineExplanation = stock
      ? `${clean} is trading at ${stock.rvol.toFixed(2)}x relative volume and ${stock.rto.toFixed(
          2
        )}x relative turnover (${snap?.summary.baselineWindowLabel}).`
      : `No active quote available for ${clean} in the current snapshot.`;

    return {
      symbol: clean,
      observedAt: snap?.summary.observedAt ?? new Date().toISOString(),
      dataMode: snap?.summary.dataMode ?? 'HISTORICAL_EOD',
      stock,
      intradaySeries,
      historicalComparison: {
        prevDay: {
          date: prevRow?.date ?? null,
          close: prevRow?.close ?? null,
          volume: prevRow?.volume ?? null,
          turnover: prevRow?.turnover ?? null,
          changePct: prevRow?.diff_pct ?? null,
        },
        avg5d: {
          sessions: last5.length,
          avgVolume: avg5Vol !== null ? Math.round(avg5Vol) : null,
          avgTurnover: avg5Turn !== null ? Math.round(avg5Turn) : null,
          avgChangePct: avg5Chg !== null ? Number(avg5Chg.toFixed(2)) : null,
        },
        avg20d: {
          sessions: last20.length,
          avgVolume: avg20Vol !== null ? Math.round(avg20Vol) : null,
          avgTurnover: avg20Turn !== null ? Math.round(avg20Turn) : null,
          avgChangePct: avg20Chg !== null ? Number(avg20Chg.toFixed(2)) : null,
        },
        activityClassification,
        baselineExplanation,
      },
      dailyBars: dailyHistory.slice(-60).map((r) => ({
        date: r.date,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: r.volume,
        turnover: r.turnover,
        diff_pct: r.diff_pct,
      })),
    };
  }

  public getReplaySession(date?: string): LiveReplaySessionResponse {
    return this.intradayStore.getReplaySession(date);
  }

  public getSignalAccuracy(horizonDays = 3): SignalAccuracyResponse {
    return this.tracker.evaluateSignalAccuracy(
      this.store,
      this.lastSnapshot?.stocks ?? [],
      horizonDays
    );
  }

  public getCompareSeries(symbols: string[]): LiveCompareSeriesResponse {
    const tradingDate =
      this.lastSnapshot?.summary.tradingDate || new Date().toISOString().slice(0, 10);
    const cleanSymbols = Array.from(
      new Set(
        symbols
          .map((s) => s.trim().toUpperCase())
          .filter((s) => /^[A-Z0-9._-]{1,20}$/.test(s))
      )
    ).slice(0, 5);

    const series = cleanSymbols.map((symbol) => {
      const intraday = this.intradayStore.getStockIntradaySeries(symbol, tradingDate);
      const bars = this.store.getSymbolHistory(symbol, undefined, 25).slice(-20);
      const baseClose = bars.length > 0 && bars[0].close > 0 ? bars[0].close : 1;
      const daily20 = bars.map((b) => ({
        date: b.date,
        close: b.close,
        volume: b.volume,
        turnover: b.turnover,
        relPerfPct: Math.round(((b.close - baseClose) / baseClose) * 10000) / 100,
      }));
      return { symbol, intraday, daily20 };
    });

    return {
      tradingDate,
      symbols: cleanSymbols,
      series,
    };
  }

  public getTradeSetups(): LiveSetupsResponse {
    const snap = this.lastSnapshot;
    const riskConfig = this.paperStore.getRiskConfig();
    if (snap && this.cachedSetups.length === 0) {
      this.cachedSetups = this.decisionEngine.evaluateSetups(snap, riskConfig, false);
    }
    const setups = this.cachedSetups;
    return {
      observedAt: snap?.summary.observedAt ?? new Date().toISOString(),
      tradingDate: snap?.summary.tradingDate ?? new Date().toISOString().slice(0, 10),
      dataMode: snap?.summary.dataMode ?? 'HISTORICAL_EOD',
      setups,
      counts: {
        total: setups.length,
        confirmed: setups.filter((c) => c.confirmationTier === 'Confirmed').length,
        earlyWarning: setups.filter((c) => c.confirmationTier === 'Early Warning').length,
        speculative: setups.filter((c) => c.confirmationTier === 'Speculative').length,
        exitWarnings: setups.filter((c) => c.direction === 'Exit / Take-Profit Warning').length,
      },
      setupAccuracy: this.decisionEngine.getSetupAccuracySummary(snap ?? undefined),
      riskConfig,
    };
  }

  public getSetupAccuracySummary(): SetupAccuracySummary {
    return this.decisionEngine.getSetupAccuracySummary(this.lastSnapshot ?? undefined);
  }

  public async getStockOrderBookDepth(symbol: string): Promise<OrderBookDepthSnapshot> {
    const clean = symbol.trim().toUpperCase();
    const quote = this.lastSnapshot?.stocks.find((s) => s.symbol === clean);
    return this.client.fetchOfficialMarketDepth(clean, quote?.securityId);
  }

  public getPaperTradingState(): PaperTradingState {
    return this.paperStore.getState(this.lastSnapshot?.stocks ?? []);
  }

  public computePositionSize(input: {
    symbol: string;
    entryPrice?: number;
    stopLoss?: number;
    targetPrice?: number;
    customBudgetNpr?: number;
    configOverride?: Partial<RiskManagementConfig>;
  }): PositionSizingResult {
    const clean = input.symbol.trim().toUpperCase();
    const quote = this.lastSnapshot?.stocks.find((s) => s.symbol === clean);
    const setup = this.cachedSetups.find((s) => s.symbol === clean);
    const paper = this.getPaperTradingState();
    const config: RiskManagementConfig = {
      ...paper.riskConfig,
      ...(input.configOverride || {}),
    };
    const entryPrice = input.entryPrice ?? setup?.entryZone.ideal ?? quote?.ltp ?? 0;
    const stopLoss = input.stopLoss ?? setup?.stopLoss ?? entryPrice * 0.96;
    const targetPrice = input.targetPrice ?? setup?.targets[0] ?? entryPrice * 1.07;
    const sector = quote?.sector ?? setup?.sector ?? 'Others';

    const currentStockExposureNpr = paper.openPositions
      .filter((p) => p.symbol === clean)
      .reduce((a, p) => a + p.totalBuyCostNpr, 0);
    const currentSectorExposureNpr = paper.openPositions
      .filter((p) => p.sector === sector)
      .reduce((a, p) => a + p.totalBuyCostNpr, 0);
    const currentTotalExposureNpr = paper.openPositions.reduce(
      (a, p) => a + p.totalBuyCostNpr,
      0
    );

    return computeIntelligentPositionSizing({
      symbol: clean,
      sector,
      entryPrice,
      stopLoss,
      targetPrice,
      turnoverNpr: quote?.turnover ?? 0,
      prevClose: quote?.prevClose ?? entryPrice,
      config,
      cashAvailableNpr: paper.cashBalanceNpr,
      currentTotalExposureNpr,
      currentStockExposureNpr,
      currentSectorExposureNpr,
      dailyRealizedLossPct: paper.metrics.dailyRealizedLossPct,
      customBudgetNpr: input.customBudgetNpr,
    });
  }

  public runStrategyBacktest(req: Partial<StrategyBacktestRequest>): StrategyBacktestResult {
    return runHistoricalStrategyBacktest(this.store, req);
  }

  public compareStrategies(req: Partial<StrategyBacktestRequest>): StrategyComparisonResponse {
    return compareAllHistoricalStrategies(this.store, req);
  }

  public stop(): void {
    this.stopped = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.removeAllListeners();
  }
}
