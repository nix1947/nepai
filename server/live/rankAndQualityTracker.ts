import fs from 'fs';
import type {
  LiveDataQualityLogItem,
  LiveDataQualityMetrics,
  LiveStockQuantum,
  SignalAccuracyCategoryStat,
  SignalAccuracyResponse,
  SignalLedgerRecord,
  StockRankInfo,
} from '../../src/types/liveMarket.ts';
import type { MarketStore } from '../marketStore.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { IntradayStore } from './intradayStore.ts';

interface RankSnapshot {
  opportunity: Map<string, number>;
  turnover: Map<string, number>;
  volume: Map<string, number>;
  momentum: Map<string, number>;
}

interface PersistedSignalLedgerItem {
  id: string;
  timestamp: string;
  tradingDate: string;
  symbol: string;
  category: string;
  entryPrice: number;
  score: number;
}

export class RankAndQualityTracker {
  private readonly intradayStore: IntradayStore;
  private baselineDate: string | null = null;
  private baselineRanks: RankSnapshot | null = null;
  private previousRanks: RankSnapshot | null = null;

  private prevLivePrices = new Map<string, { ltp: number; volume: number }>();
  private staleCount = 0;

  private totalPolls = 0;
  private failedPolls = 0;
  private consecutiveFailures = 0;
  private lastSuccessAt: string | null = null;
  private lastFallbackReason: string | null = null;
  private pollLogs: LiveDataQualityLogItem[] = [];

  private ledger: PersistedSignalLedgerItem[] = [];
  private ledgerDedupe = new Set<string>(); // `${tradingDate}:${symbol}:${category}`

  constructor(intradayStore: IntradayStore) {
    this.intradayStore = intradayStore;
    this.loadLedger();
  }

  private loadLedger(): void {
    try {
      if (this.intradayStore.repo.countSignalLedger() > 0) {
        this.ledger = this.intradayStore.repo.loadSignalLedger(300);
        for (const item of this.ledger) {
          this.ledgerDedupe.add(`${item.tradingDate}:${item.symbol}:${item.category}`);
        }
        return;
      }

      const fp = this.intradayStore.safeResolve('signal-ledger.json');
      if (!fs.existsSync(fp)) return;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Array.isArray(parsed)) {
        this.ledger = parsed.slice(0, 300);
        for (const item of this.ledger) {
          this.ledgerDedupe.add(`${item.tradingDate}:${item.symbol}:${item.category}`);
        }
        this.intradayStore.repo.upsertSignalLedgerBatch(this.ledger);
      }
    } catch {
      // ignore corrupted ledger
    }
  }

  private saveLedger(latestItem?: PersistedSignalLedgerItem): void {
    try {
      if (latestItem) {
        this.intradayStore.repo.upsertSignalLedgerItem(latestItem);
      } else {
        this.intradayStore.repo.upsertSignalLedgerBatch(this.ledger.slice(0, 300));
      }
    } catch {
      // ignore SQLite write error
    }
    try {
      const fp = this.intradayStore.safeResolve('signal-ledger.json');
      fs.writeFileSync(fp, JSON.stringify(this.ledger.slice(0, 300), null, 2), 'utf8');
    } catch {
      // ignore backup write error
    }
  }

  public recordPollResult(opts: {
    ok: boolean;
    sourceName: string;
    latencyMs: number;
    stocksCount: number;
    fallbackActive: boolean;
    fallbackReason: string | null;
    error: string | null;
    timestamp: string;
  }): void {
    this.totalPolls += 1;
    if (opts.ok) {
      this.consecutiveFailures = 0;
      this.lastSuccessAt = opts.timestamp;
      this.lastFallbackReason = opts.fallbackActive ? opts.fallbackReason : null;
    } else {
      this.failedPolls += 1;
      this.consecutiveFailures += 1;
    }

    this.pollLogs.unshift({
      timestamp: opts.timestamp,
      sourceName: opts.sourceName,
      latencyMs: opts.latencyMs,
      ok: opts.ok,
      stocksCount: opts.stocksCount,
      error: opts.error,
    });
    if (this.pollLogs.length > 25) {
      this.pollLogs.length = 25;
    }
  }

  public applyRanksAndCaptureQuality(
    tradingDate: string,
    stocks: LiveStockQuantum[],
    meta: {
      sourceName: string;
      sourceLatencyMs: number;
      dataMode: string;
      limitations: string[];
      recordSignals: boolean;
    }
  ): LiveDataQualityMetrics {
    if (this.baselineDate !== tradingDate) {
      this.baselineDate = tradingDate;
      this.baselineRanks = null;
      this.previousRanks = null;
      this.prevLivePrices.clear();
    }

    const buildRankMap = (sorted: LiveStockQuantum[]): Map<string, number> => {
      const m = new Map<string, number>();
      sorted.forEach((s, idx) => m.set(s.symbol, idx + 1));
      return m;
    };

    const byOpp = [...stocks].sort(
      (a, b) => b.compositeOpportunityScore - a.compositeOpportunityScore || b.turnover - a.turnover
    );
    const byTurn = [...stocks].sort((a, b) => b.turnover - a.turnover);
    const byVol = [...stocks].sort((a, b) => b.volume - a.volume);
    const byMom = [...stocks].sort(
      (a, b) => b.priceMomentumScore - a.priceMomentumScore || b.changePct - a.changePct
    );

    const current: RankSnapshot = {
      opportunity: buildRankMap(byOpp),
      turnover: buildRankMap(byTurn),
      volume: buildRankMap(byVol),
      momentum: buildRankMap(byMom),
    };

    // If baselineRanks not yet initialized, attempt to derive opening session ranks from earliest tick
    if (!this.baselineRanks) {
      const ticks = this.intradayStore.loadSessionTicks(tradingDate, 480);
      if (ticks.length >= 2) {
        const earliest = ticks[0];
        const entries = Object.entries(earliest.stocks);
        const turnBase = new Map<string, number>();
        const volBase = new Map<string, number>();
        const momBase = new Map<string, number>();
        [...entries]
          .sort((a, b) => b[1].turnover - a[1].turnover)
          .forEach(([sym], i) => turnBase.set(sym, i + 1));
        [...entries]
          .sort((a, b) => b[1].volume - a[1].volume)
          .forEach(([sym], i) => volBase.set(sym, i + 1));
        [...entries]
          .sort((a, b) => b[1].changePct - a[1].changePct)
          .forEach(([sym], i) => momBase.set(sym, i + 1));
        this.baselineRanks = {
          opportunity: new Map(current.opportunity),
          turnover: turnBase.size > 0 ? turnBase : new Map(current.turnover),
          volume: volBase.size > 0 ? volBase : new Map(current.volume),
          momentum: momBase.size > 0 ? momBase : new Map(current.momentum),
        };
      } else {
        this.baselineRanks = {
          opportunity: new Map(current.opportunity),
          turnover: new Map(current.turnover),
          volume: new Map(current.volume),
          momentum: new Map(current.momentum),
        };
      }
    }

    const ref = this.baselineRanks;
    const prevRef = this.previousRanks ?? ref;

    let stale = 0;
    let missingVwap = 0;
    let missingTx = 0;
    let inconsistent = 0;
    let withVolume = 0;

    for (const s of stocks) {
      const oppRank = current.opportunity.get(s.symbol) ?? stocks.length;
      const turnRank = current.turnover.get(s.symbol) ?? stocks.length;
      const volRank = current.volume.get(s.symbol) ?? stocks.length;
      const momRank = current.momentum.get(s.symbol) ?? stocks.length;

      // Positive delta means climbed (e.g., was #25, now #10 => +15)
      const oppRef = ref.opportunity.get(s.symbol) ?? oppRank;
      const turnRef = ref.turnover.get(s.symbol) ?? turnRank;
      const volRef = ref.volume.get(s.symbol) ?? volRank;
      const momRef = ref.momentum.get(s.symbol) ?? momRank;

      // Blend session delta with latest tick delta if session baseline equals current
      const oppPrev = prevRef.opportunity.get(s.symbol) ?? oppRank;
      const turnPrev = prevRef.turnover.get(s.symbol) ?? turnRank;
      const volPrev = prevRef.volume.get(s.symbol) ?? volRank;
      const momPrev = prevRef.momentum.get(s.symbol) ?? momRank;

      const ranks: StockRankInfo = {
        opportunityRank: oppRank,
        opportunityDelta: oppRef !== oppRank ? oppRef - oppRank : oppPrev - oppRank,
        turnoverRank: turnRank,
        turnoverDelta: turnRef !== turnRank ? turnRef - turnRank : turnPrev - turnRank,
        volumeRank: volRank,
        volumeDelta: volRef !== volRank ? volRef - volRank : volPrev - volRank,
        momentumRank: momRank,
        momentumDelta: momRef !== momRank ? momRef - momRank : momPrev - momRank,
      };
      s.ranks = ranks;

      if (s.volume > 0) withVolume += 1;
      if (s.vwap === null || s.vwap <= 0) missingVwap += 1;
      if (s.transactions === 0 && s.volume > 0) missingTx += 1;
      if (s.ltp <= 0 || s.high < s.low) inconsistent += 1;

      const prevQ = this.prevLivePrices.get(s.symbol);
      if (meta.dataMode === 'LIVE' && prevQ && prevQ.ltp === s.ltp && prevQ.volume === s.volume && s.volume > 0) {
        stale += 1;
      }
      this.prevLivePrices.set(s.symbol, { ltp: s.ltp, volume: s.volume });

      if (meta.recordSignals && s.signals.length > 0 && s.turnover >= 1_500_000) {
        const topSig = s.signals[0];
        if (topSig.score >= 68) {
          const dedupeKey = `${tradingDate}:${s.symbol}:${topSig.category}`;
          if (!this.ledgerDedupe.has(dedupeKey)) {
            this.ledgerDedupe.add(dedupeKey);
            const newItem: PersistedSignalLedgerItem = {
              id: `sig-${Date.now()}-${s.symbol}`,
              timestamp: topSig.firstDetectedAt,
              tradingDate,
              symbol: s.symbol,
              category: topSig.label,
              entryPrice: s.ltp,
              score: topSig.score,
            };
            this.ledger.unshift(newItem);
            if (this.ledger.length > 300) this.ledger.length = 300;
            this.saveLedger(newItem);
          }
        }
      }
    }

    this.previousRanks = current;
    this.staleCount = stale;

    const okPolls = this.pollLogs.filter((p) => p.ok && p.latencyMs > 0);
    const avgLatencyMs =
      okPolls.length > 0
        ? Math.round(okPolls.reduce((a, b) => a + b.latencyMs, 0) / okPolls.length)
        : meta.sourceLatencyMs;

    const fallbackActive =
      meta.sourceName.toLowerCase().includes('fallback') ||
      meta.sourceName.toLowerCase().includes('merged');

    return {
      activeSource: meta.sourceName,
      fallbackActive,
      fallbackReason:
        this.lastFallbackReason ||
        (fallbackActive ? meta.limitations[0] ?? 'Using fallback or merged after-hours feed' : null),
      lastSuccessAt: this.lastSuccessAt,
      pollLatencyMs: meta.sourceLatencyMs,
      avgLatencyMs,
      totalPolls: this.totalPolls,
      failedPolls: this.failedPolls,
      consecutiveFailures: this.consecutiveFailures,
      uptimePct:
        this.totalPolls > 0
          ? Math.round(((this.totalPolls - this.failedPolls) / this.totalPolls) * 1000) / 10
          : 100,
      stocksTotal: stocks.length,
      stocksWithVolume: withVolume,
      missingVwapCount: missingVwap,
      missingTxCount: missingTx,
      staleQuoteCount: this.staleCount,
      inconsistentCount: inconsistent,
      recentPolls: [...this.pollLogs],
    };
  }

  public evaluateSignalAccuracy(
    store: MarketStore,
    liveStocks: LiveStockQuantum[],
    horizonDays = 3
  ): SignalAccuracyResponse {
    const cleanHorizon = [1, 3, 5].includes(horizonDays) ? horizonDays : 3;
    const allDates = store.getDates();

    // 1. Evaluate live recorded ledger entries against current live LTP or MarketStore later dates
    const liveMap = new Map(liveStocks.map((s) => [s.symbol, s]));
    const recentSlice = this.ledger.slice(0, 40);
    const missingHistSyms = Array.from(
      new Set(recentSlice.filter((i) => !liveMap.has(i.symbol)).map((i) => i.symbol))
    );
    const batchHistMap =
      missingHistSyms.length > 0
        ? store.repo.getMultiSymbolHistory(missingHistSyms, undefined, 25)
        : new Map<string, PriceRow[]>();
    const recentLiveLedger: SignalLedgerRecord[] = recentSlice.map((item) => {
      const live = liveMap.get(item.symbol);
      let latestPrice: number | null = live ? live.ltp : null;
      if (latestPrice === null) {
        const hist = batchHistMap.get(item.symbol) || [];
        const later = hist.find((r) => r.date > item.tradingDate);
        if (later) latestPrice = later.close;
      }
      const ret =
        latestPrice !== null && item.entryPrice > 0
          ? Math.round(((latestPrice - item.entryPrice) / item.entryPrice) * 10000) / 100
          : null;
      const isBearish = item.category.toLowerCase().includes('selling') || item.category.toLowerCase().includes('weakening');
      let outcome: SignalLedgerRecord['outcome'] = 'Pending';
      if (ret !== null && Math.abs(ret) >= 0.05) {
        const aligned = isBearish ? ret <= -0.5 : ret >= 0.5;
        const failed = isBearish ? ret >= 1.2 : ret <= -1.2;
        if (aligned) outcome = 'Positive Follow-Through';
        else if (failed) outcome = 'False Positive';
      }
      return {
        id: item.id,
        timestamp: item.timestamp,
        tradingDate: item.tradingDate,
        symbol: item.symbol,
        category: item.category,
        entryPrice: item.entryPrice,
        latestPrice,
        returnSinceSignalPct: ret,
        outcome,
        score: item.score,
      };
    });

    // 2. Causal historical multi-session validation across MarketStore dates
    const evalEndIdx = Math.max(0, allDates.length - cleanHorizon);
    const evalDates = allDates.slice(Math.max(10, evalEndIdx - 25), evalEndIdx);

    const catStats = new Map<
      string,
      { samples: number; wins: number; returnSum: number; falsePositives: number }
    >();
    const addStat = (cat: string, win: boolean, ret: number, fp: boolean) => {
      const cur = catStats.get(cat) || { samples: 0, wins: 0, returnSum: 0, falsePositives: 0 };
      cur.samples += 1;
      if (win) cur.wins += 1;
      if (fp) cur.falsePositives += 1;
      cur.returnSum += ret;
      catStats.set(cat, cur);
    };

    const missed: SignalAccuracyResponse['missedOpportunities'] = [];

    for (const d of evalDates) {
      const dIdx = allDates.indexOf(d);
      if (dIdx < 10 || dIdx + cleanHorizon >= allDates.length) continue;
      const fwdDate = allDates[dIdx + cleanHorizon];
      const lookbackDates = allDates.slice(Math.max(0, dIdx - 20), dIdx);

      const baseRows = store.getDayPrices(d, false);
      const fwdRows = store.getDayPrices(fwdDate, false);
      const fwdMap = new Map(fwdRows.map((r) => [r.symbol, r]));

      // Compute 20D avg volume up to date d-1 (strictly causal)
      const avgVolMap = new Map<string, { sum: number; count: number; high20: number }>();
      for (const ld of lookbackDates) {
        for (const r of store.getDayPrices(ld, false)) {
          const prev = avgVolMap.get(r.symbol) || { sum: 0, count: 0, high20: 0 };
          prev.sum += r.volume;
          prev.count += 1;
          if (r.high > prev.high20) prev.high20 = r.high;
          avgVolMap.set(r.symbol, prev);
        }
      }

      for (const row of baseRows) {
        if (row.turnover < 1_000_000 || row.close <= 0) continue;
        const fwd = fwdMap.get(row.symbol);
        if (!fwd || fwd.close <= 0) continue;

        const avgInfo = avgVolMap.get(row.symbol);
        const avg20Vol = avgInfo && avgInfo.count >= 5 ? avgInfo.sum / avgInfo.count : row.volume;
        const rvol = avg20Vol > 0 ? row.volume / avg20Vol : 1;
        const chg = row.diff_pct ?? 0;
        const range = Math.max(0.01, row.high - row.low);
        const closePos = ((row.close - row.low) / range) * 100;
        const fwdRet = ((fwd.close - row.close) / row.close) * 100;

        let hadSignal = false;

        if (rvol >= 2.0 && chg >= 1.0) {
          hadSignal = true;
          addStat('Strong Volume Breakout', fwdRet > 0, fwdRet, fwdRet <= -1.5);
        }
        if (chg >= 3.0 && closePos >= 70 && rvol >= 1.2) {
          hadSignal = true;
          addStat('Price Breakout Watchlist', fwdRet > 0, fwdRet, fwdRet <= -1.5);
        }
        if (rvol >= 1.6 && Math.abs(chg) <= 1.2 && closePos >= 55) {
          hadSignal = true;
          addStat('Accumulation-Like / Stealth', fwdRet > 0, fwdRet, fwdRet <= -1.5);
        }
        if (chg <= -1.5 && rvol >= 1.5 && closePos <= 35) {
          hadSignal = true;
          // Bearish signal succeeds if price stays weak/falls further
          addStat('Selling Pressure Warning', fwdRet < 0, -fwdRet, fwdRet >= 1.5);
        }
        if (avgInfo && avgInfo.high20 > 0 && row.close >= avgInfo.high20 * 0.99 && rvol >= 1.4) {
          hadSignal = true;
          addStat('20D Resistance Breakout', fwdRet > 0, fwdRet, fwdRet <= -1.5);
        }

        // Missed opportunity: surged >= +5% over horizon without triggering any early signal
        if (!hadSignal && fwdRet >= 5.0 && row.turnover >= 2_500_000) {
          missed.push({
            date: d,
            symbol: row.symbol,
            forwardReturnPct: Math.round(fwdRet * 100) / 100,
            triggerDateClose: row.close,
            rvolAtDate: Math.round(rvol * 100) / 100,
            note: `Gained +${fwdRet.toFixed(1)}% in ${cleanHorizon}D from RVOL ${rvol.toFixed(2)}x (${chg >= 0 ? '+' : ''}${chg.toFixed(1)}% on day)`,
          });
        }
      }
    }

    const byCategory: SignalAccuracyCategoryStat[] = Array.from(catStats.entries())
      .map(([category, st]) => ({
        category,
        sampleCount: st.samples,
        winRatePct: st.samples > 0 ? Math.round((st.wins / st.samples) * 1000) / 10 : 0,
        avgReturnPct: st.samples > 0 ? Math.round((st.returnSum / st.samples) * 100) / 100 : 0,
        falsePositiveCount: st.falsePositives,
        falsePositiveRatePct:
          st.samples > 0 ? Math.round((st.falsePositives / st.samples) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.sampleCount - a.sampleCount);

    const totalSignals = byCategory.reduce((a, b) => a + b.sampleCount, 0);
    const totalWins = Array.from(catStats.values()).reduce((a, b) => a + b.wins, 0);
    const totalRet = Array.from(catStats.values()).reduce((a, b) => a + b.returnSum, 0);
    const totalFP = byCategory.reduce((a, b) => a + b.falsePositiveCount, 0);

    missed.sort((a, b) => b.forwardReturnPct - a.forwardReturnPct);

    return {
      horizonDays: cleanHorizon,
      evaluatedSessions: evalDates.length,
      overallWinRatePct: totalSignals > 0 ? Math.round((totalWins / totalSignals) * 1000) / 10 : 0,
      overallAvgReturnPct: totalSignals > 0 ? Math.round((totalRet / totalSignals) * 100) / 100 : 0,
      totalSignalsEvaluated: totalSignals,
      totalFalsePositives: totalFP,
      missedOpportunitiesCount: missed.length,
      byCategory,
      recentLiveLedger,
      missedOpportunities: missed.slice(0, 12),
    };
  }
}
