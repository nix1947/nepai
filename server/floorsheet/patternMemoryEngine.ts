import fs from 'fs';
import path from 'path';
import type { SignalDataMode } from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type {
  AdvancedTradingRecommendation,
  MarketMemoryDashboardResponse,
  MarketWideIntelligenceResponse,
  MultiSessionStockTracking,
  PatternArchetypePerformance,
  PatternDnaResult,
  PatternForwardHorizonStats,
  PatternHistoricalMatch,
  Phase2AlertRecord,
  Phase2AlertRuleConfig,
  Phase2AlertRuleId,
  Phase2AlertsResponse,
  Phase2RecommendationsResponse,
  RecommendationPlaybook,
  StoredPatternObservation,
} from '../../src/types/phase2.ts';
import { isValidDateStr, type MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { FloorSheetStore } from './floorsheetStore.ts';
import {
  buildBrokerRotationAnalysis,
  buildPhase2StockUniverse,
  loadCompactSessionDay,
} from './phase2Engine.ts';
import { computeAtr14, computeRsi14 } from './radarAndSignals.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mean(vals: number[]): number {
  if (vals.length === 0) return 0;
  return vals.reduce((s, x) => s + x, 0) / vals.length;
}

function median(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : round2((s[mid - 1] + s[mid]) / 2);
}

interface FeatureObs {
  symbol: string;
  date: string;
  entryPrice: number;
  featureSource: 'floorsheet_exact' | 'ohlcv_proxy';
  bnfOrFlowProxy: number;
  volumeRatio: number;
  features: number[]; // normalized ~[-1, +1] / [0, 1] 8-dim vector
}

function buildFeatureVectorFromRow(opts: {
  row: PriceRow;
  historyUpToDate: PriceRow[];
  breadthPct: number;
  exactTrack?: MultiSessionStockTracking;
}): FeatureObs | null {
  const { row, historyUpToDate, breadthPct, exactTrack } = opts;
  if (!row || row.close <= 0 || row.turnover < 500_000) return null;

  const prior = historyUpToDate.slice(0, -1);
  const avgVol20 = prior.length > 0 ? mean(prior.slice(-20).map((p) => p.volume)) : row.volume;
  const volRatio = avgVol20 > 0 ? row.volume / avgVol20 : 1;
  const closes = historyUpToDate.map((p) => p.close).filter((c) => c > 0);
  const rsi = computeRsi14(closes) ?? 50;

  const hi20 =
    prior.length > 0 ? Math.max(...prior.slice(-20).map((p) => p.high || p.close)) : row.high || row.close;
  const lo20 =
    prior.length > 0 ? Math.min(...prior.slice(-20).map((p) => p.low || p.close)) : row.low || row.close;
  const rangePos = hi20 > lo20 ? (row.close - lo20) / (hi20 - lo20) : 0.5;
  const rangeWidthPct = lo20 > 0 ? ((hi20 - lo20) / lo20) * 100 : 8;

  const vwap = row.vwap && row.vwap > 0 ? row.vwap : row.close;
  const vwapDiffPct = ((row.close - vwap) / vwap) * 100;
  const avgTx = row.trans > 0 ? row.turnover / row.trans : 50_000;

  // OHLCV directional flow proxy [-100, 100] anchored purely causally on close vs VWAP + up/down vol ratio
  const upVol5 = historyUpToDate
    .slice(-5)
    .filter((b) => b.diff > 0)
    .reduce((s, b) => s + b.volume, 0);
  const dnVol5 = historyUpToDate
    .slice(-5)
    .filter((b) => b.diff < 0)
    .reduce((s, b) => s + b.volume, 0);
  const udRatio = upVol5 / Math.max(1, dnVol5);
  const flowProxy = clip(
    (udRatio - 1) * 18 + vwapDiffPct * 8 + (row.diff_pct ?? 0) * 3,
    -100,
    100
  );

  let fBnf = flowProxy / 100;
  let fPersistence = clip((udRatio - 0.5) / 2, 0, 1);
  let fParticipation = clip((avgTx - 40_000) / 300_000, 0, 1);
  let fConcDelta = clip(vwapDiffPct / 4, -1, 1) * 0.5;
  let featureSource: 'floorsheet_exact' | 'ohlcv_proxy' = 'ohlcv_proxy';
  let bnfVal = round1(flowProxy);

  if (exactTrack) {
    featureSource = 'floorsheet_exact';
    bnfVal = exactTrack.baseMetrics.bnf;
    fBnf = exactTrack.baseMetrics.bnf / 100;
    fPersistence = exactTrack.phase2Metrics.cai / 100;
    fParticipation = exactTrack.baseMetrics.nas / 100;
    fConcDelta = (exactTrack.phase2Metrics.bri - 50) / 50;
  }

  const features = [
    clip(fBnf, -1, 1),
    clip(fPersistence, 0, 1),
    clip(fParticipation, 0, 1),
    clip(fConcDelta, -1, 1),
    clip(rangePos, 0, 1),
    clip(1 - rangeWidthPct / 30, 0, 1),
    clip(Math.log10(1 + volRatio) / 1.2, 0, 1),
    clip((rsi - 30) / 50, 0, 1),
    clip(breadthPct / 100, 0, 1),
  ];

  return {
    symbol: row.symbol,
    date: row.date,
    entryPrice: row.close,
    featureSource,
    bnfOrFlowProxy: bnfVal,
    volumeRatio: round2(volRatio),
    features,
  };
}

function computeSimilarityPct(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sqSum = 0;
  for (let i = 0; i < len; i++) {
    const diff = a[i] - b[i];
    sqSum += diff * diff;
  }
  const rmse = Math.sqrt(sqSum / len);
  return round1(clip((1 - rmse * 1.15) * 100, 0, 100));
}

function classifyPatternArchetype(opts: {
  track?: MultiSessionStockTracking;
  obs?: FeatureObs;
}): string {
  const { track, obs } = opts;
  if (track) {
    const { cai, cdi, brs, dps, sai, accumDiv, distDiv } = track.phase2Metrics;
    if (dps >= 66 || (distDiv >= 68 && cdi >= 55)) return 'Rising-Price Distribution Divergence';
    if (track.breakout?.stage === 'Breakout Ready' || brs >= 72) return 'Volume-Dryup Confirmed Breakout';
    if (sai >= 65 && track.absorption.classification === 'Genuine Absorption') return 'Passive Supply Absorption';
    if (accumDiv >= 65 && cai >= 55) return 'Stealth Sideways Accumulation';
    if (cai >= 60) return 'Multi-Session Broker Accumulation';
    if (cdi >= 60) return 'Multi-Session Supply Distribution';
  }
  if (obs) {
    if (obs.bnfOrFlowProxy >= 18 && obs.volumeRatio >= 1.25) return 'Positive Flow Expansion';
    if (obs.bnfOrFlowProxy <= -18) return 'Negative Flow Supply Skew';
  }
  return 'Neutral Consolidation Regime';
}

function computeCausalForwardOutcome(opts: {
  marketStore: MarketStore;
  symbol: string;
  signalDate: string;
  asOfDate: string;
  horizon: 1 | 3 | 5 | 10 | 20;
}): {
  retPct: number;
  mfePct: number;
  maePct: number;
  maxDrawdownPct: number;
} | null {
  const { marketStore, symbol, signalDate, asOfDate, horizon } = opts;
  const hist = marketStore.getSymbolHistory(symbol, asOfDate);
  const sigIdx = hist.findIndex((h) => h.date === signalDate);
  if (sigIdx === -1) return null;
  if (sigIdx + horizon >= hist.length) return null;

  const entryBar = hist[sigIdx + 1];
  const entryPrice = entryBar && entryBar.open > 0 ? entryBar.open : hist[sigIdx].close;
  if (!entryPrice || entryPrice <= 0) return null;

  let maxHigh = entryPrice;
  let minLow = entryPrice;
  let peakClose = entryPrice;
  let maxDd = 0;

  for (let k = 1; k <= horizon; k++) {
    const b = hist[sigIdx + k];
    if (!b) break;
    if (b.high > maxHigh) maxHigh = b.high;
    if (b.low > 0 && b.low < minLow) minLow = b.low;
    const c = b.close > 0 ? b.close : entryPrice;
    if (c > peakClose) peakClose = c;
    const dd = peakClose > 0 ? ((peakClose - c) / peakClose) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  const exitBar = hist[sigIdx + horizon];
  const exitPrice = exitBar.close > 0 ? exitBar.close : entryPrice;
  const retPct = round2(((exitPrice - entryPrice) / entryPrice) * 100);
  const mfePct = round2(((maxHigh - entryPrice) / entryPrice) * 100);
  const maePct = round2(((minLow - entryPrice) / entryPrice) * 100);

  return {
    retPct,
    mfePct,
    maePct,
    maxDrawdownPct: round2(maxDd),
  };
}

/**
 * Module 8: Market Pattern DNA
 * Strictly causal historical pattern matching & out-of-sample walk-forward validation.
 */
export function computePatternDna(opts: {
  symbol: string;
  asOfDate?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  tracking?: MultiSessionStockTracking;
}): PatternDnaResult | null {
  const cleanSym = opts.symbol.trim().toUpperCase();
  const priceDates = opts.marketStore.getDates();
  if (priceDates.length === 0) return null;

  const asOfDate =
    opts.asOfDate && opts.asOfDate <= priceDates[priceDates.length - 1]
      ? opts.asOfDate
      : priceDates[priceDates.length - 1];

  const datesUpTo = priceDates.filter((d) => d <= asOfDate);
  const breadthByDate = new Map<string, number>();
  for (const d of datesUpTo) {
    const dayRows = opts.marketStore.getDayPrices(d, true);
    if (dayRows.length === 0) {
      breadthByDate.set(d, 50);
    } else {
      const adv = dayRows.filter((r) => r.diff > 0).length;
      breadthByDate.set(d, (adv / dayRows.length) * 100);
    }
  }

  const targetHist = opts.marketStore.getSymbolHistory(cleanSym, asOfDate, 30);
  const targetRow = targetHist[targetHist.length - 1];
  if (!targetRow) return null;

  const currentObs = buildFeatureVectorFromRow({
    row: targetRow,
    historyUpToDate: targetHist,
    breadthPct: breadthByDate.get(asOfDate) ?? 50,
    exactTrack: opts.tracking,
  });
  if (!currentObs) return null;

  const fsDates = new Set(opts.floorStore.getAvailableDates().filter((d) => d <= asOfDate));
  const fsSessionByDate = new Map<string, ReturnType<typeof loadCompactSessionDay>>();
  for (const fd of fsDates) {
    fsSessionByDate.set(
      fd,
      loadCompactSessionDay({
        date: fd,
        marketStore: opts.marketStore,
        floorStore: opts.floorStore,
        equityOnly: true,
      })
    );
  }

  // Build candidate historical pool strictly chronologically (exclude last 1 session so 1d horizon can resolve)
  const poolDates = datesUpTo.slice(0, -1).slice(-45);
  interface MatchCandidate {
    obs: FeatureObs;
    similarityPct: number;
  }
  const matches: MatchCandidate[] = [];

  for (const d of poolDates) {
    const dayRows = opts.marketStore.getDayPrices(d, true);
    const breadth = breadthByDate.get(d) ?? 50;
    const fsLoaded = fsSessionByDate.get(d);

    for (const r of dayRows) {
      if (r.turnover < 1_500_000) continue;
      // Avoid near-duplicate self-overlap within 3 sessions of target
      if (r.symbol === cleanSym && datesUpTo.indexOf(asOfDate) - datesUpTo.indexOf(d) <= 3) {
        continue;
      }
      const hist = opts.marketStore.getSymbolHistory(r.symbol, d, 25);
      if (hist.length < 5) continue;

      const fsSnap = fsLoaded?.stockMap.get(r.symbol);
      let obs: FeatureObs | null = null;
      if (fsSnap) {
        obs = buildFeatureVectorFromRow({
          row: r,
          historyUpToDate: hist,
          breadthPct: breadth,
        });
        if (obs) {
          obs.featureSource = 'floorsheet_exact';
          obs.bnfOrFlowProxy = fsSnap.summary.metrics.bnf;
          obs.features[0] = clip(fsSnap.summary.metrics.bnf / 100, -1, 1);
          obs.features[2] = clip(fsSnap.summary.metrics.nas / 100, 0, 1);
        }
      } else {
        obs = buildFeatureVectorFromRow({
          row: r,
          historyUpToDate: hist,
          breadthPct: breadth,
        });
      }
      if (!obs) continue;
      const sim = computeSimilarityPct(currentObs.features, obs.features);
      if (sim >= 70) {
        matches.push({ obs, similarityPct: sim });
      }
    }
  }

  matches.sort((a, b) => b.similarityPct - a.similarityPct);
  const topPool = matches.slice(0, 60);

  const horizonList: Array<1 | 3 | 5 | 10 | 20> = [1, 3, 5, 10, 20];
  const horizons: PatternForwardHorizonStats[] = horizonList.map((h) => {
    const rets: number[] = [];
    const mfes: number[] = [];
    const maes: number[] = [];
    const dds: number[] = [];
    let exactCnt = 0;
    let proxyCnt = 0;

    for (const m of topPool) {
      const out = computeCausalForwardOutcome({
        marketStore: opts.marketStore,
        symbol: m.obs.symbol,
        signalDate: m.obs.date,
        asOfDate,
        horizon: h,
      });
      if (!out) continue;
      rets.push(out.retPct);
      mfes.push(out.mfePct);
      maes.push(out.maePct);
      dds.push(out.maxDrawdownPct);
      if (m.obs.featureSource === 'floorsheet_exact') exactCnt++;
      else proxyCnt++;
    }

    const n = rets.length;
    return {
      horizonSessions: h,
      sampleCount: n,
      exactFloorsheetSamples: exactCnt,
      proxySamples: proxyCnt,
      medianReturnPct: median(rets),
      meanReturnPct: n > 0 ? round2(mean(rets)) : null,
      positiveFreqPct: n > 0 ? round1((rets.filter((x) => x > 0).length / n) * 100) : null,
      maxFavorableExcursionPct: n > 0 ? round2(Math.max(...mfes)) : null,
      maxAdverseExcursionPct: n > 0 ? round2(Math.min(...maes)) : null,
      historicalDrawdownPct: n > 0 ? round2(Math.max(...dds)) : null,
    };
  });

  // Chronological out-of-sample split on 5D resolved matches
  const chronological5d = topPool
    .map((m) => ({
      date: m.obs.date,
      out5: computeCausalForwardOutcome({
        marketStore: opts.marketStore,
        symbol: m.obs.symbol,
        signalDate: m.obs.date,
        asOfDate,
        horizon: 5,
      }),
    }))
    .filter((x): x is { date: string; out5: NonNullable<typeof x.out5> } => x.out5 !== null)
    .sort((a, b) => a.date.localeCompare(b.date));

  const splitIdx = Math.floor(chronological5d.length * 0.65);
  const trainSlice = chronological5d.slice(0, splitIdx);
  const valSlice = chronological5d.slice(splitIdx);

  const exactMatchesCount = topPool.filter((m) => m.obs.featureSource === 'floorsheet_exact').length;
  const proxyMatchesCount = topPool.length - exactMatchesCount;
  const avgSim = topPool.length > 0 ? round1(mean(topPool.map((m) => m.similarityPct))) : 0;

  const topMatches: PatternHistoricalMatch[] = topPool.slice(0, 12).map((m) => {
    const out5 = computeCausalForwardOutcome({
      marketStore: opts.marketStore,
      symbol: m.obs.symbol,
      signalDate: m.obs.date,
      asOfDate,
      horizon: 5,
    });
    const out10 = computeCausalForwardOutcome({
      marketStore: opts.marketStore,
      symbol: m.obs.symbol,
      signalDate: m.obs.date,
      asOfDate,
      horizon: 10,
    });
    return {
      symbol: m.obs.symbol,
      date: m.obs.date,
      similarityPct: m.similarityPct,
      featureSource: m.obs.featureSource,
      entryPrice: m.obs.entryPrice,
      return5dPct: out5?.retPct ?? null,
      return10dPct: out10?.retPct ?? null,
      bnfOrFlowProxy: m.obs.bnfOrFlowProxy,
      volumeRatio: m.obs.volumeRatio,
    };
  });

  const confidenceLabel: PatternDnaResult['confidenceLabel'] =
    topPool.length >= 20 && exactMatchesCount >= 5
      ? 'High Sample'
      : topPool.length >= 8
        ? 'Moderate Sample'
        : 'Low Sample / Early Stage';

  return {
    symbol: cleanSym,
    asOfDate,
    archetypeLabel: classifyPatternArchetype({ track: opts.tracking, obs: currentObs }),
    currentFeatureSource: currentObs.featureSource,
    avgSimilarityPct: avgSim,
    totalComparableMatches: topPool.length,
    exactFloorsheetMatches: exactMatchesCount,
    proxyMatches: proxyMatchesCount,
    confidenceLabel,
    limitationsNote:
      exactMatchesCount < 5
        ? `Only ${exactMatchesCount} exact historical floor-sheet match(es) available prior to ${asOfDate}; supplemented chronologically with ${proxyMatchesCount} causal OHLCV+VWAP flow-proxy observations.`
        : `Evaluated across ${exactMatchesCount} exact historical floor-sheet matches plus ${proxyMatchesCount} OHLCV+VWAP context matches.`,
    nonGuaranteeDisclaimer:
      'Historical pattern similarity describes past outcomes under earlier NEPSE liquidity regimes only and NEVER guarantees future return probability.',
    outOfSampleValidation: {
      trainEndDate: trainSlice[trainSlice.length - 1]?.date ?? null,
      validationStartDate: valSlice[0]?.date ?? null,
      trainSamples: trainSlice.length,
      validationSamples: valSlice.length,
      trainPositive5dPct:
        trainSlice.length > 0
          ? round1((trainSlice.filter((x) => x.out5.retPct > 0).length / trainSlice.length) * 100)
          : null,
      validationPositive5dPct:
        valSlice.length > 0
          ? round1((valSlice.filter((x) => x.out5.retPct > 0).length / valSlice.length) * 100)
          : null,
      validationMedian5dPct: median(valSlice.map((x) => x.out5.retPct)),
    },
    horizons,
    topMatches,
  };
}

/**
 * Module 9: Advanced Multi-Horizon Playbook Recommendations (Intraday / Early / Breakout / Swing / Positional / Distribution)
 */
export function computeAdvancedRecommendations(opts: {
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly?: boolean;
}): Phase2RecommendationsResponse | null {
  const universe = buildPhase2StockUniverse({
    date: opts.date,
    marketStore: opts.marketStore,
    floorStore: opts.floorStore,
    equityOnly: opts.equityOnly,
  });
  if (!universe) return null;

  const targetDate = universe.date;
  const fsDay = opts.floorStore.loadDay(targetDate);
  const marketStatus = fsDay?.metadata.marketStatusAtFetch ?? 'CLOSE';
  const asOfTimestamp = fsDay?.metadata.collectedAt ?? new Date().toISOString();
  const dataMode: SignalDataMode =
    marketStatus?.toUpperCase() === 'OPEN' ? 'LIVE_INTRADAY' : 'EOD_DERIVED';
  const dataFreshnessNote =
    dataMode === 'LIVE_INTRADAY'
      ? `LIVE INTRADAY snapshot captured while NEPSE session was OPEN (${asOfTimestamp}).`
      : `Post-market EOD & complete floor sheet snapshot for ${targetDate} (collected ${asOfTimestamp}). Not live intraday ticks.`;

  const recommendations: AdvancedTradingRecommendation[] = [];

  for (const st of universe.allStocks) {
    if (st.totalValue < universe.config.minTurnoverNpr) continue;
    const hist = opts.marketStore.getSymbolHistory(st.symbol, targetDate, 120);
    if (hist.length === 0) continue;

    const lastBar = hist[hist.length - 1];
    const closePrice = st.closePrice ?? lastBar.close;
    if (!closePrice || closePrice <= 0) continue;

    const closes = hist.map((h) => h.close);
    const rsi14 = computeRsi14(closes);
    const atr14 = computeAtr14(hist) ?? round2(closePrice * 0.025);
    const sma20 = closes.length >= 20 ? round2(mean(closes.slice(-20))) : null;
    const sma50 = closes.length >= 50 ? round2(mean(closes.slice(-50))) : null;
    const ma120 = lastBar.d120 ?? null;
    const vwap = lastBar.vwap ?? closePrice;
    const vwapDiffPct = vwap > 0 ? round2(((closePrice - vwap) / vwap) * 100) : null;
    const prior20 = hist.filter((h) => h.date < targetDate).slice(-20);
    const avgVol20 = prior20.length > 0 ? mean(prior20.map((h) => h.volume)) : lastBar.volume;
    const volumeRatio20d = avgVol20 > 0 ? round2(lastBar.volume / avgVol20) : null;
    const supportLevel =
      prior20.length >= 5 ? round2(Math.min(...prior20.map((h) => h.low || h.close))) : round2(closePrice * 0.95);
    const resistanceLevel =
      prior20.length >= 5 ? round2(Math.max(...prior20.map((h) => h.high || h.close))) : round2(closePrice * 1.06);

    const { cai, cdi, brs, dps, oqs, sai, bcs, accumDiv, distDiv } = st.phase2Metrics;

    // Classify Playbook + Signal
    let playbook: RecommendationPlaybook = 'Swing';
    let signal: AdvancedTradingRecommendation['signal'] = 'HOLD';

    if (dps >= 62 || cdi >= 64 || (st.dumpAlert && st.dumpAlert.severity !== 'medium')) {
      playbook = 'Distribution / Exit Warning';
      signal = 'SELL';
    } else if (st.breakout?.stage === 'Breakout Ready' && st.baseMetrics.bnf >= 8) {
      playbook = 'Confirmed Breakout';
      signal = 'BUY';
    } else if (
      (st.breakout?.stage === 'Early Base' || accumDiv >= 64 || sai >= 66) &&
      cai >= 54 &&
      dps < 48
    ) {
      playbook = 'Early Accumulation';
      signal = cai >= 65 && st.baseMetrics.bnf >= 14 ? 'BUY' : 'WATCH';
    } else if (
      (dataMode === 'LIVE_INTRADAY' || (vwapDiffPct !== null && vwapDiffPct >= 0.4 && (volumeRatio20d ?? 1) >= 1.4)) &&
      st.baseMetrics.bnf >= 10 &&
      dps < 45
    ) {
      playbook = 'Intraday';
      signal = oqs >= 60 ? 'BUY' : 'WATCH';
    } else if (
      bcs >= 62 &&
      cai >= 58 &&
      (ma120 === null || closePrice > ma120) &&
      dps < 46
    ) {
      playbook = 'Positional';
      signal = oqs >= 62 && st.baseMetrics.bnf >= 8 ? 'BUY' : 'WATCH';
    } else if (oqs >= 58 && st.baseMetrics.bnf >= 6 && dps < 48) {
      playbook = 'Swing';
      signal = sma20 !== null && closePrice > sma20 && oqs >= 64 ? 'BUY' : 'WATCH';
    }

    const entryLow = round2(Math.max(supportLevel, closePrice - 0.55 * atr14));
    const entryHigh = round2(closePrice + 0.25 * atr14);
    let stopLoss: number;
    let target1: number;
    let target2: number;
    let target3: number;

    if (signal === 'SELL') {
      stopLoss = round2(Math.min(resistanceLevel * 1.015, closePrice + 1.5 * atr14));
      target1 = round2(Math.max(10, closePrice - 1.8 * atr14));
      target2 = round2(Math.max(10, closePrice - 3.0 * atr14));
      target3 = round2(Math.max(10, closePrice - 4.4 * atr14));
    } else {
      const candidateStop = Math.max(supportLevel * 0.985, closePrice - 1.6 * atr14);
      stopLoss = round2(Math.min(closePrice * 0.96, candidateStop));
      const riskPerShare = Math.max(closePrice - stopLoss, atr14 * 0.8);
      target1 = round2(closePrice + 1.6 * riskPerShare);
      target2 = round2(Math.max(resistanceLevel * 1.02, closePrice + 2.8 * riskPerShare));
      target3 = round2(closePrice + 4.2 * riskPerShare);
    }

    const riskDenom = Math.abs(closePrice - stopLoss);
    const rewardNum = Math.abs(target1 - closePrice);
    const riskRewardRatio = riskDenom > 0 ? round2(rewardNum / riskDenom) : 1.5;

    const rawScore = signal === 'SELL' ? dps : oqs;
    const confidenceScore = round1(clip(36 + rawScore * 0.56, 35, 93));
    const confidenceCalibrationNote =
      confidenceScore >= 75
        ? 'High multi-metric alignment (calibrated upper tier; not guaranteed).'
        : confidenceScore >= 58
          ? 'Moderate alignment; wait for session open liquidity or VWAP hold.'
          : 'Early/exploratory conviction; smaller sizing recommended until follow-through.';

    const brokerFlowEvidence = [
      `CAI ${cai.toFixed(0)} · CDI ${cdi.toFixed(0)} · BNF ${st.baseMetrics.bnf >= 0 ? '+' : ''}${st.baseMetrics.bnf.toFixed(1)} · SAI ${sai.toFixed(0)} · BCS ${bcs.toFixed(0)}`,
      `Consecutive streaks: +${st.consecutiveAccumSessions} accum / -${st.consecutiveDistSessions} dist sessions`,
    ];
    if (st.windows[5]?.topRepeatBuyers[0]) {
      const topB = st.windows[5].topRepeatBuyers[0];
      brokerFlowEvidence.push(
        `Top repeat buyer #${topB.brokerId} net positive in ${topB.sessionsNetPositive}/${st.windows[5].sessionsAvailable} sessions (+Rs ${(topB.cumulativeNetValue / 1e5).toFixed(1)}L)`
      );
    }

    const priceVolumeEvidence = [
      `Close Rs ${closePrice.toFixed(1)} (${(st.diffPct ?? 0) >= 0 ? '+' : ''}${(st.diffPct ?? 0).toFixed(2)}%)`,
      ...(vwapDiffPct !== null ? [`Session VWAP Rs ${vwap.toFixed(1)} (${vwapDiffPct >= 0 ? '+' : ''}${vwapDiffPct.toFixed(2)}%)`] : []),
      ...(rsi14 !== null ? [`RSI(14) ${rsi14.toFixed(1)}`] : []),
      ...(volumeRatio20d !== null ? [`Volume ${volumeRatio20d.toFixed(2)}x 20d average`] : []),
    ];

    const contradictoryEvidence: string[] = [];
    if (signal !== 'SELL' && st.baseMetrics.drs >= 55) {
      contradictoryEvidence.push(`Distribution Risk Score elevated at ${st.baseMetrics.drs.toFixed(0)}/100`);
    }
    if (signal === 'BUY' && st.baseMetrics.bci >= 65) {
      contradictoryEvidence.push(`High concentration (BCI ${st.baseMetrics.bci.toFixed(0)}) raises single-desk reversal risk`);
    }
    if (signal === 'BUY' && rsi14 !== null && rsi14 > 70) {
      contradictoryEvidence.push(`Extended RSI (${rsi14.toFixed(1)}) invites short-term pullback`);
    }
    if (playbook === 'Early Accumulation') {
      contradictoryEvidence.push('Price has not yet confirmed resistance breakout; higher early-entry risk.');
    }
    if (st.marketCapTier === 'Micro') {
      contradictoryEvidence.push('Micro-cap (< Rs 250 Cr) float amplifies intraday spread & slippage.');
    }
    if (contradictoryEvidence.length === 0) {
      contradictoryEvidence.push('Verify opening bid depth & volume follow-through before execution.');
    }

    const invalidationConditions =
      signal === 'SELL'
        ? [
            `Daily close above Rs ${stopLoss.toFixed(1)}`,
            'BNF turns > +12 with genuine absorption (SAI >= 65)',
          ]
        : [
            `Daily close below stop Rs ${stopLoss.toFixed(1)} or support Rs ${supportLevel.toFixed(1)}`,
            'DPS crosses 65 or prior repeat buyers flip to net sellers',
          ];

    recommendations.push({
      symbol: st.symbol,
      securityName: st.securityName,
      sector: st.sector,
      date: targetDate,
      dataMode,
      asOfTimestamp,
      dataFreshnessNote,
      signal,
      playbook,
      confidenceScore,
      confidenceCalibrationNote,
      closePrice: round2(closePrice),
      changePct: st.diffPct,
      marketCapCr: st.marketCapCr,
      marketCapTier: st.marketCapTier,
      turnoverPctOfMcap: null,
      entryZone: { low: entryLow, high: entryHigh },
      stopLoss,
      target1,
      target2,
      target3,
      riskRewardRatio,
      indicators: {
        rsi14,
        sma20,
        sma50,
        ma120,
        vwap: round2(vwap),
        vwapDiffPct,
        volumeRatio20d,
        supportLevel,
        resistanceLevel,
      },
      floorMetrics: st.baseMetrics,
      supportingMetrics: [...brokerFlowEvidence, ...priceVolumeEvidence],
      brokerActivityExplanation: brokerFlowEvidence.join(' | '),
      brokerFlowEvidence,
      priceVolumeEvidence,
      concentrationRiskNote: `BCI ${st.baseMetrics.bci.toFixed(0)}/100 · BRS ${brs.toFixed(0)}/100`,
      reasonsAgainstTrade: contradictoryEvidence,
      contradictoryEvidence,
      invalidationConditions,
      phase2Metrics: st.phase2Metrics,
      patternDnaSummary: {
        archetypeLabel: classifyPatternArchetype({ track: st }),
        sampleCount: st.sessionsAnalyzed,
        median5dReturnPct: null,
        positive5dFreqPct: null,
      },
    });
  }

  const sigOrder: Record<AdvancedTradingRecommendation['signal'], number> = {
    BUY: 4,
    WATCH: 3,
    SELL: 2,
    HOLD: 1,
  };
  recommendations.sort((a, b) => {
    if (sigOrder[a.signal] !== sigOrder[b.signal]) return sigOrder[b.signal] - sigOrder[a.signal];
    return b.confidenceScore - a.confidenceScore;
  });

  const byPlaybook: Record<RecommendationPlaybook, number> = {
    Intraday: 0,
    'Early Accumulation': 0,
    'Confirmed Breakout': 0,
    Swing: 0,
    Positional: 0,
    'Distribution / Exit Warning': 0,
  };
  for (const r of recommendations) byPlaybook[r.playbook]++;

  return {
    date: targetDate,
    availableDates: universe.availableDates,
    dataMode,
    asOfTimestamp,
    dataFreshnessNote,
    summary: {
      totalEvaluated: recommendations.length,
      buyCount: recommendations.filter((r) => r.signal === 'BUY').length,
      sellCount: recommendations.filter((r) => r.signal === 'SELL').length,
      watchCount: recommendations.filter((r) => r.signal === 'WATCH').length,
      holdCount: recommendations.filter((r) => r.signal === 'HOLD').length,
      byPlaybook,
    },
    recommendations,
  };
}

/**
 * Module 10: Market-Wide Intelligence
 */
export function buildMarketWideIntelligence(opts: {
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly?: boolean;
}): MarketWideIntelligenceResponse | null {
  const universe = buildPhase2StockUniverse(opts);
  if (!universe) return null;

  const targetDate = universe.date;
  const priceRows = opts.marketStore.getDayPrices(targetDate, opts.equityOnly !== false);
  const adv = priceRows.filter((r) => r.diff > 0).length;
  const dec = priceRows.filter((r) => r.diff < 0).length;
  const unch = priceRows.length - adv - dec;

  const dayEntry = loadCompactSessionDay({
    date: targetDate,
    marketStore: opts.marketStore,
    floorStore: opts.floorStore,
    equityOnly: opts.equityOnly !== false,
  });

  let aboveVwapCount = 0;
  let aboveSma20Count = 0;
  for (const st of universe.allStocks) {
    const h = opts.marketStore.getSymbolHistory(st.symbol, targetDate, 20);
    const bar = h[h.length - 1];
    if (bar && bar.vwap && bar.close > bar.vwap) aboveVwapCount++;
    if (bar && h.length >= 20) {
      const sma20 = mean(h.map((x) => x.close));
      if (bar.close > sma20) aboveSma20Count++;
    }
  }

  const accumulatingStocks = [...universe.allStocks]
    .filter((s) => s.phase2Metrics.cai >= 55 && s.baseMetrics.bnf >= 6)
    .sort((a, b) => b.phase2Metrics.cai - a.phase2Metrics.cai);
  const distributingStocks = [...universe.allStocks]
    .filter((s) => s.phase2Metrics.cdi >= 55 && s.baseMetrics.bnf <= -6)
    .sort((a, b) => b.phase2Metrics.cdi - a.phase2Metrics.cdi);

  const sectorMap = new Map<
    string,
    {
      list: MultiSessionStockTracking[];
      turnCr: number;
      netAccumNpr: number;
    }
  >();

  for (const st of universe.allStocks) {
    const sec = st.sector || getNepseSector(st.symbol, st.securityName);
    const rec = sectorMap.get(sec) ?? { list: [], turnCr: 0, netAccumNpr: 0 };
    rec.list.push(st);
    rec.turnCr += st.totalValue / 1e7;
    const summary = dayEntry?.stockMap.get(st.symbol)?.summary;
    rec.netAccumNpr += summary?.netBrokerAccumulationValue ?? 0;
    sectorMap.set(sec, rec);
  }

  const sectorFlows = Array.from(sectorMap.entries())
    .map(([sector, rec]) => {
      const avgCai = round1(mean(rec.list.map((s) => s.phase2Metrics.cai)));
      const avgCdi = round1(mean(rec.list.map((s) => s.phase2Metrics.cdi)));
      const avgBri = round1(mean(rec.list.map((s) => s.phase2Metrics.bri)));
      const leader = [...rec.list].sort((a, b) => b.phase2Metrics.oqs - a.phase2Metrics.oqs)[0];
      const rotationPhase: 'Net Inflow Skew' | 'Balanced Rotation' | 'Net Supply Skew' =
        avgCai >= avgCdi + 8
          ? 'Net Inflow Skew'
          : avgCdi >= avgCai + 8
            ? 'Net Supply Skew'
            : 'Balanced Rotation';
      return {
        sector,
        stockCount: rec.list.length,
        totalTurnoverCr: round2(rec.turnCr),
        netBrokerAccumCr: round2(rec.netAccumNpr / 1e7),
        avgCai,
        avgCdi,
        avgBri,
        leaderSymbol: leader?.symbol ?? null,
        rotationPhase,
      };
    })
    .sort((a, b) => b.totalTurnoverCr - a.totalTurnoverCr);

  const emergingLeadership = [...universe.allStocks]
    .filter((s) => s.phase2Metrics.brs >= 56 && s.phase2Metrics.aa >= 52 && s.phase2Metrics.dps < 50)
    .sort((a, b) => b.phase2Metrics.oqs - a.phase2Metrics.oqs)
    .slice(0, 15);

  const weakeningLeadership = [...universe.allStocks]
    .filter((s) => s.phase2Metrics.dps >= 54 || s.phase2Metrics.distDiv >= 62)
    .sort((a, b) => b.phase2Metrics.dps - a.phase2Metrics.dps)
    .slice(0, 15);

  const avgBuyerTop5 = dayEntry
    ? round1(mean(dayEntry.stocks.map((s) => s.concentration.buyerTop5Pct)))
    : 0;
  const avgSellerTop5 = dayEntry
    ? round1(mean(dayEntry.stocks.map((s) => s.concentration.sellerTop5Pct)))
    : 0;

  const topInflowSector = [...sectorFlows].sort((a, b) => b.avgCai - a.avgCai)[0];
  const topSupplySector = [...sectorFlows].sort((a, b) => b.avgCdi - a.avgCdi)[0];

  return {
    date: targetDate,
    availableDates: universe.availableDates,
    sessionsTracked: Math.min(20, universe.floorsheetDates.filter((d) => d <= targetDate).length),
    breadth: {
      totalStocks: priceRows.length || universe.allStocks.length,
      advancers: adv,
      decliners: dec,
      unchanged: unch,
      accumulatingStocksCount: accumulatingStocks.length,
      distributingStocksCount: distributingStocks.length,
      aboveVwapCount,
      aboveSma20Count,
      marketBuyerTop5AvgPct: avgBuyerTop5,
      marketSellerTop5AvgPct: avgSellerTop5,
    },
    sectorFlows,
    accumulatingStocks: accumulatingStocks.slice(0, 20),
    distributingStocks: distributingStocks.slice(0, 20),
    emergingLeadership,
    weakeningLeadership,
    rotationSummaryNote: `${topInflowSector?.sector ?? 'Leading sectors'} shows the highest observable net buyer persistence (CAI ${topInflowSector?.avgCai.toFixed(0) ?? '-'}), while ${topSupplySector?.sector ?? 'lagging sectors'} exhibits elevated net selling skew (CDI ${topSupplySector?.avgCdi.toFixed(0) ?? '-'}).`,
    observableEvidenceDisclaimer:
      'All sector and cross-security rotation indicators reflect observable executed floor-sheet transactions between NEPSE broker houses, not verified beneficial owner capital transfers.',
  };
}

/**
 * Module 11: Configurable Deduplicated Alerts Store
 */
export const DEFAULT_ALERT_RULES: Phase2AlertRuleConfig[] = [
  {
    ruleId: 'three_session_accum',
    label: '3+ Consecutive Accumulation Sessions',
    enabled: true,
    minThreshold: 3,
    description: 'Triggers when positive broker net flow streak reaches >= N trading sessions.',
  },
  {
    ruleId: 'five_session_dist',
    label: '5+ Consecutive Distribution Sessions',
    enabled: true,
    minThreshold: 5,
    description: 'Triggers on sustained negative broker net flow streaks >= N trading sessions.',
  },
  {
    ruleId: 'sudden_broker_rotation',
    label: 'Sudden Broker Cohort Rotation',
    enabled: true,
    minThreshold: 65,
    description: 'Triggers when Broker Rotation Index (BRI) exceeds threshold.',
  },
  {
    ruleId: 'unusual_buying_concentration',
    label: 'Unusual Buying Concentration',
    enabled: true,
    minThreshold: 62,
    description: 'High buyer HHI / Top-5 buyer concentration with positive net flow.',
  },
  {
    ruleId: 'sudden_selling_concentration',
    label: 'Sudden Selling Concentration',
    enabled: true,
    minThreshold: 62,
    description: 'Sharp seller Top-5 concentration surge with negative BNF.',
  },
  {
    ruleId: 'early_breakout_readiness',
    label: 'Early Breakout Readiness',
    enabled: true,
    minThreshold: 64,
    description: 'Breakout Readiness Score (BRS) >= threshold near overhead resistance.',
  },
  {
    ruleId: 'supply_absorption',
    label: 'Passive Supply Absorption',
    enabled: true,
    minThreshold: 64,
    description: 'Genuine Absorption detected with SAI >= threshold.',
  },
  {
    ruleId: 'seller_exhaustion',
    label: 'Seller Exhaustion Detected',
    enabled: true,
    minThreshold: 65,
    description: 'Seller Exhaustion Index (SEI) >= threshold with declining seller participation.',
  },
  {
    ruleId: 'price_flow_divergence',
    label: 'Price & Broker-Flow Divergence',
    enabled: true,
    minThreshold: 65,
    description: 'Strong Accumulation Divergence or Distribution Divergence.',
  },
  {
    ruleId: 'failed_breakout',
    label: 'Failed Breakout Warning',
    enabled: true,
    minThreshold: 58,
    description: 'Price fades below session VWAP near highs while broker flow turns negative.',
  },
  {
    ruleId: 'distribution_after_accumulation',
    label: 'Distribution After Accumulation',
    enabled: true,
    minThreshold: 60,
    description: 'Prior accumulation buyers flip into net sellers.',
  },
];

interface AlertsDiskState {
  rules: Phase2AlertRuleConfig[];
  history: Phase2AlertRecord[];
}

export class Phase2AlertStore {
  public readonly filePath: string;
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'floorsheet');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
    this.filePath = path.resolve(this.baseDir, 'alerts-history.json');
    if (!this.filePath.startsWith(this.baseDir + path.sep)) {
      throw new Error('Unsafe alerts store path rejected');
    }
  }

  private readState(): AlertsDiskState {
    if (!fs.existsSync(this.filePath)) {
      return { rules: DEFAULT_ALERT_RULES.map((r) => ({ ...r })), history: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<AlertsDiskState>;
      const ruleMap = new Map(DEFAULT_ALERT_RULES.map((r) => [r.ruleId, { ...r }]));
      for (const saved of parsed.rules ?? []) {
        if (ruleMap.has(saved.ruleId)) {
          ruleMap.set(saved.ruleId, { ...ruleMap.get(saved.ruleId)!, ...saved });
        }
      }
      return {
        rules: Array.from(ruleMap.values()),
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    } catch {
      return { rules: DEFAULT_ALERT_RULES.map((r) => ({ ...r })), history: [] };
    }
  }

  private writeState(state: AlertsDiskState): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  public getRules(): Phase2AlertRuleConfig[] {
    return this.readState().rules;
  }

  public updateRules(updates: Array<Partial<Phase2AlertRuleConfig> & { ruleId: Phase2AlertRuleId }>): Phase2AlertRuleConfig[] {
    const state = this.readState();
    const byId = new Map(state.rules.map((r) => [r.ruleId, r]));
    for (const u of updates) {
      const curr = byId.get(u.ruleId);
      if (!curr) continue;
      if (typeof u.enabled === 'boolean') curr.enabled = u.enabled;
      if (typeof u.minThreshold === 'number' && Number.isFinite(u.minThreshold)) {
        curr.minThreshold = u.minThreshold;
      }
    }
    state.rules = Array.from(byId.values());
    this.writeState(state);
    return state.rules;
  }

  public acknowledgeAlert(id: string): boolean {
    const state = this.readState();
    const hit = state.history.find((h) => h.id === id);
    if (!hit) return false;
    hit.acknowledged = true;
    this.writeState(state);
    return true;
  }

  public evaluateAndPersist(opts: {
    date?: string;
    marketStore: MarketStore;
    floorStore: FloorSheetStore;
    equityOnly?: boolean;
  }): Phase2AlertsResponse | null {
    const universe = buildPhase2StockUniverse(opts);
    if (!universe) return null;

    const state = this.readState();
    const ruleMap = new Map(state.rules.map((r) => [r.ruleId, r]));
    const targetDate = universe.date;
    const nowIso = new Date().toISOString();
    const dayEntry = loadCompactSessionDay({
      date: targetDate,
      marketStore: opts.marketStore,
      floorStore: opts.floorStore,
      equityOnly: opts.equityOnly !== false,
    });

    const candidates: Phase2AlertRecord[] = [];
    const emit = (
      st: MultiSessionStockTracking,
      ruleId: Phase2AlertRuleId,
      severity: Phase2AlertRecord['severity'],
      score: number,
      message: string,
      evidence: string[]
    ) => {
      const cfg = ruleMap.get(ruleId);
      if (!cfg || !cfg.enabled) return;
      candidates.push({
        id: `${targetDate}::${st.symbol}::${ruleId}`,
        date: targetDate,
        createdAt: nowIso,
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        ruleId,
        ruleLabel: cfg.label,
        severity,
        score: round1(score),
        message,
        evidence,
        acknowledged: false,
      });
    };

    for (const st of universe.allStocks) {
      if (st.totalValue < universe.config.minTurnoverNpr) continue;
      const summary = dayEntry?.stockMap.get(st.symbol)?.summary;
      const pm = st.phase2Metrics;

      const r3 = ruleMap.get('three_session_accum');
      if (r3?.enabled && st.consecutiveAccumSessions >= r3.minThreshold) {
        emit(
          st,
          'three_session_accum',
          'high',
          pm.cai,
          `${st.symbol} recorded ${st.consecutiveAccumSessions} consecutive net-accumulation trading sessions (CAI ${pm.cai.toFixed(0)}).`,
          [`BNF +${st.baseMetrics.bnf.toFixed(1)}`, `CAI ${pm.cai.toFixed(0)}/100`]
        );
      }

      const r5 = ruleMap.get('five_session_dist');
      if (r5?.enabled && st.consecutiveDistSessions >= r5.minThreshold) {
        emit(
          st,
          'five_session_dist',
          'critical',
          pm.cdi,
          `${st.symbol} logged ${st.consecutiveDistSessions} consecutive net-distribution sessions (CDI ${pm.cdi.toFixed(0)}).`,
          [`BNF ${st.baseMetrics.bnf.toFixed(1)}`, `CDI ${pm.cdi.toFixed(0)}/100`]
        );
      }

      const rRot = ruleMap.get('sudden_broker_rotation');
      if (rRot?.enabled && pm.bri >= rRot.minThreshold) {
        emit(
          st,
          'sudden_broker_rotation',
          'medium',
          pm.bri,
          `${st.symbol} experienced rapid broker cohort turnover (BRI ${pm.bri.toFixed(0)}/100).`,
          [`BRI ${pm.bri.toFixed(0)}/100`, `Top-5 Buyer Delta ${summary?.concentration.buyerTop5DeltaPct?.toFixed(1) ?? '0'}%`]
        );
      }

      const rBuyConc = ruleMap.get('unusual_buying_concentration');
      if (
        rBuyConc?.enabled &&
        summary &&
        summary.concentration.buyerTop5Pct >= rBuyConc.minThreshold &&
        st.baseMetrics.bnf >= 10
      ) {
        emit(
          st,
          'unusual_buying_concentration',
          'high',
          summary.concentration.buyerTop5Pct,
          `Top-5 buying brokers took ${summary.concentration.buyerTop5Pct.toFixed(1)}% of ${st.symbol} turnover on positive flow.`,
          [`Buyer Top-5 ${summary.concentration.buyerTop5Pct.toFixed(1)}%`, `Buyer HHI ${summary.concentration.buyerHHI.toFixed(0)}`]
        );
      }

      const rSellConc = ruleMap.get('sudden_selling_concentration');
      if (
        rSellConc?.enabled &&
        summary &&
        summary.concentration.sellerTop5Pct >= rSellConc.minThreshold &&
        st.baseMetrics.bnf <= -10
      ) {
        emit(
          st,
          'sudden_selling_concentration',
          'high',
          summary.concentration.sellerTop5Pct,
          `Top-5 selling brokers supplied ${summary.concentration.sellerTop5Pct.toFixed(1)}% of ${st.symbol} turnover.`,
          [`Seller Top-5 ${summary.concentration.sellerTop5Pct.toFixed(1)}%`, `DRS ${st.baseMetrics.drs.toFixed(0)}`]
        );
      }

      const rBrk = ruleMap.get('early_breakout_readiness');
      if (rBrk?.enabled && st.breakout && pm.brs >= rBrk.minThreshold) {
        emit(
          st,
          'early_breakout_readiness',
          'high',
          pm.brs,
          `${st.symbol} (${st.breakout.stage}) reached Breakout Readiness ${pm.brs.toFixed(0)}/100.`,
          st.breakout.confirmingMetrics.slice(0, 2)
        );
      }

      const rSai = ruleMap.get('supply_absorption');
      if (
        rSai?.enabled &&
        st.absorption.classification === 'Genuine Absorption' &&
        pm.sai >= rSai.minThreshold
      ) {
        emit(
          st,
          'supply_absorption',
          'high',
          pm.sai,
          `${st.symbol} absorbed elevated selling with SAI ${pm.sai.toFixed(0)}/100.`,
          [st.absorption.rationale]
        );
      }

      const rSei = ruleMap.get('seller_exhaustion');
      if (rSei?.enabled && pm.sei >= rSei.minThreshold) {
        emit(
          st,
          'seller_exhaustion',
          'medium',
          pm.sei,
          `${st.symbol} shows declining seller participation (SEI ${pm.sei.toFixed(0)}/100).`,
          [`SEI ${pm.sei.toFixed(0)}/100`, `Seller Trend ${st.absorption.sellerParticipationTrendPct ?? 0}%`]
        );
      }

      const rDiv = ruleMap.get('price_flow_divergence');
      if (rDiv?.enabled && (pm.accumDiv >= rDiv.minThreshold || pm.distDiv >= rDiv.minThreshold)) {
        const isBullDiv = pm.accumDiv >= pm.distDiv;
        emit(
          st,
          'price_flow_divergence',
          isBullDiv ? 'medium' : 'high',
          isBullDiv ? pm.accumDiv : pm.distDiv,
          isBullDiv
            ? `${st.symbol} shows bullish Accumulation Divergence (${pm.accumDiv.toFixed(0)}/100) despite muted price.`
            : `${st.symbol} shows bearish Distribution Divergence (${pm.distDiv.toFixed(0)}/100) despite rising price.`,
          [`BNF ${st.baseMetrics.bnf.toFixed(1)}`, `Chg ${st.diffPct ?? 0}%`]
        );
      }

      const rFail = ruleMap.get('failed_breakout');
      const priceRow = opts.marketStore.getDayPrices(targetDate, false).find((r) => r.symbol === st.symbol);
      const isFailedBreakout =
        priceRow &&
        priceRow.high > priceRow.close * 1.02 &&
        priceRow.vwap &&
        priceRow.close < priceRow.vwap &&
        st.baseMetrics.bnf <= -8;
      if (rFail?.enabled && isFailedBreakout && pm.dps >= rFail.minThreshold) {
        emit(
          st,
          'failed_breakout',
          'high',
          pm.dps,
          `${st.symbol} rejected intraday high (Rs ${priceRow.high.toFixed(1)}) below VWAP with negative BNF ${st.baseMetrics.bnf.toFixed(1)}.`,
          [`DPS ${pm.dps.toFixed(0)}`, `Close below VWAP`]
        );
      }

      const rFlip = ruleMap.get('distribution_after_accumulation');
      if (
        rFlip?.enabled &&
        st.dumpAlert &&
        st.dumpAlert.flippedBuyerToSellerBrokers.length > 0 &&
        pm.dps >= rFlip.minThreshold
      ) {
        emit(
          st,
          'distribution_after_accumulation',
          'critical',
          pm.dps,
          `${st.symbol} prior accumulators flipped into net sellers (${st.dumpAlert.flippedBuyerToSellerBrokers.map((b) => `#${b}`).join(', ')}).`,
          st.dumpAlert.triggers.slice(0, 2)
        );
      }
    }

    // Deduplicate against stored history by deterministic key `${date}::${symbol}::${ruleId}`
    const existingById = new Map(state.history.map((h) => [h.id, h]));
    for (const c of candidates) {
      const prior = existingById.get(c.id);
      if (prior) {
        existingById.set(c.id, {
          ...c,
          createdAt: prior.createdAt,
          acknowledged: prior.acknowledged,
        });
      } else {
        existingById.set(c.id, c);
      }
    }

    const merged = Array.from(existingById.values())
      .sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return b.score - a.score;
      })
      .slice(0, 500);

    state.history = merged;
    this.writeState(state);

    const todayAlerts = merged.filter((m) => m.date === targetDate);
    return {
      date: targetDate,
      rules: state.rules,
      todayAlerts,
      history: merged,
      unacknowledgedCount: todayAlerts.filter((a) => !a.acknowledged).length,
    };
  }
}

/**
 * Module 12: Surprise Feature — Market Memory Store
 * Saves validated feature patterns every session, evaluates subsequent historical outcomes,
 * ranks reliability trends, and surfaces failed signals / false positives.
 */
interface MarketMemoryDiskState {
  lastUpdatedAt: string;
  observations: StoredPatternObservation[];
}

export class MarketMemoryStore {
  public readonly filePath: string;
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'floorsheet');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
    this.filePath = path.resolve(this.baseDir, 'market-memory.json');
    if (!this.filePath.startsWith(this.baseDir + path.sep)) {
      throw new Error('Unsafe market-memory path rejected');
    }
  }

  private readState(): MarketMemoryDiskState {
    if (!fs.existsSync(this.filePath)) {
      return { lastUpdatedAt: new Date(0).toISOString(), observations: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<MarketMemoryDiskState>;
      return {
        lastUpdatedAt: parsed.lastUpdatedAt ?? new Date().toISOString(),
        observations: Array.isArray(parsed.observations) ? parsed.observations : [],
      };
    } catch {
      return { lastUpdatedAt: new Date().toISOString(), observations: [] };
    }
  }

  private writeState(state: MarketMemoryDiskState): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  public syncDaily(opts: {
    date?: string;
    marketStore: MarketStore;
    floorStore: FloorSheetStore;
    equityOnly?: boolean;
  }): MarketMemoryDashboardResponse | null {
    const priceDates = opts.marketStore.getDates();
    const fsDates = opts.floorStore.getAvailableDates();
    const targetDate =
      opts.date && isValidDateStr(opts.date)
        ? opts.date
        : fsDates[fsDates.length - 1] ?? priceDates[priceDates.length - 1];
    if (!targetDate) return null;

    const state = this.readState();
    const byId = new Map<string, StoredPatternObservation>(
      state.observations.map((o) => [o.id, o])
    );

    // 1. Seed / record latest validated floor-sheet observations for available dates up to targetDate
    const targetFsDates = fsDates.filter((d) => d <= targetDate).slice(-20);
    for (const d of targetFsDates) {
      const universe = buildPhase2StockUniverse({
        date: d,
        marketStore: opts.marketStore,
        floorStore: opts.floorStore,
        equityOnly: opts.equityOnly,
      });
      if (!universe) continue;

      const dayRows = opts.marketStore.getDayPrices(d, true);
      const breadth =
        dayRows.length > 0 ? (dayRows.filter((r) => r.diff > 0).length / dayRows.length) * 100 : 50;

      const sorted = [...universe.allStocks]
        .filter((s) => s.totalValue >= universe.config.minTurnoverNpr && (s.closePrice ?? 0) > 0)
        .sort((a, b) => Math.max(b.phase2Metrics.oqs, b.phase2Metrics.dps) - Math.max(a.phase2Metrics.oqs, a.phase2Metrics.dps))
        .slice(0, 45);

      for (const st of sorted) {
        const id = `${d}::${st.symbol}`;
        if (byId.has(id)) continue;
        const hist = opts.marketStore.getSymbolHistory(st.symbol, d, 25);
        const row = hist[hist.length - 1];
        const vec = row
          ? buildFeatureVectorFromRow({
              row,
              historyUpToDate: hist,
              breadthPct: breadth,
              exactTrack: st,
            })
          : null;
        const signalIssued: StoredPatternObservation['signalIssued'] =
          st.phase2Metrics.dps >= 62
            ? 'SELL'
            : st.phase2Metrics.oqs >= 64 && st.baseMetrics.bnf >= 8
              ? 'BUY'
              : st.phase2Metrics.oqs >= 55
                ? 'WATCH'
                : 'HOLD';

        byId.set(id, {
          id,
          date: d,
          symbol: st.symbol,
          sector: st.sector,
          archetype: classifyPatternArchetype({ track: st }),
          featureSource: 'floorsheet_exact',
          entryPrice: round2(st.closePrice ?? 0),
          oqs: st.phase2Metrics.oqs,
          cai: st.phase2Metrics.cai,
          cdi: st.phase2Metrics.cdi,
          brs: st.phase2Metrics.brs,
          dps: st.phase2Metrics.dps,
          bnf: st.baseMetrics.bnf,
          signalIssued,
          features: vec?.features ?? [],
          outcomes: {},
          falsePositiveFlag: false,
          failureReason: null,
          resolvedAtDate: null,
        });
      }
    }

    // Also record chronological historical OHLCV+VWAP proxy snapshots across prior sessions if sparse (< 120 records)
    if (byId.size < 120 && priceDates.length >= 10) {
      const priorDates = priceDates.filter((d) => d < targetDate).slice(-25, -5);
      for (const d of priorDates) {
        const dayRows = opts.marketStore
          .getDayPrices(d, true)
          .filter((r) => r.turnover >= 2_500_000 && r.close > 0)
          .sort((a, b) => b.turnover - a.turnover)
          .slice(0, 12);
        const adv = dayRows.filter((r) => r.diff > 0).length;
        const breadth = dayRows.length > 0 ? (adv / dayRows.length) * 100 : 50;

        for (const r of dayRows) {
          const id = `${d}::${r.symbol}`;
          if (byId.has(id)) continue;
          const hist = opts.marketStore.getSymbolHistory(r.symbol, d, 25);
          if (hist.length < 5) continue;
          const obs = buildFeatureVectorFromRow({ row: r, historyUpToDate: hist, breadthPct: breadth });
          if (!obs) continue;
          const signalIssued: StoredPatternObservation['signalIssued'] =
            obs.bnfOrFlowProxy >= 18 ? 'BUY' : obs.bnfOrFlowProxy <= -18 ? 'SELL' : 'WATCH';
          byId.set(id, {
            id,
            date: d,
            symbol: r.symbol,
            sector: getNepseSector(r.symbol, r.name),
            archetype: classifyPatternArchetype({ obs }),
            featureSource: 'ohlcv_proxy',
            entryPrice: r.close,
            oqs: round1(clip(50 + obs.bnfOrFlowProxy * 0.5, 10, 95)),
            cai: round1(clip(50 + obs.bnfOrFlowProxy * 0.6, 5, 95)),
            cdi: round1(clip(50 - obs.bnfOrFlowProxy * 0.6, 5, 95)),
            brs: round1(clip(48 + obs.volumeRatio * 14, 15, 90)),
            dps: round1(clip(50 - obs.bnfOrFlowProxy * 0.5, 5, 95)),
            bnf: obs.bnfOrFlowProxy,
            signalIssued,
            features: obs.features,
            outcomes: {},
            falsePositiveFlag: false,
            failureReason: null,
            resolvedAtDate: null,
          });
        }
      }
    }

    // 2. Measure subsequent forward outcomes strictly up to targetDate & track false positives
    const horizons: Array<1 | 3 | 5 | 10 | 20> = [1, 3, 5, 10, 20];
    for (const obs of byId.values()) {
      for (const h of horizons) {
        if (obs.outcomes[h] !== undefined && obs.outcomes[h] !== null) continue;
        const out = computeCausalForwardOutcome({
          marketStore: opts.marketStore,
          symbol: obs.symbol,
          signalDate: obs.date,
          asOfDate: targetDate,
          horizon: h,
        });
        if (out) {
          obs.outcomes[h] = out.retPct;
          obs.resolvedAtDate = targetDate;
        }
      }

      const r5 = obs.outcomes[5] ?? obs.outcomes[3] ?? null;
      if (r5 !== null) {
        if ((obs.signalIssued === 'BUY' || obs.signalIssued === 'WATCH') && r5 <= -2.0) {
          obs.falsePositiveFlag = true;
          obs.failureReason = `${obs.signalIssued} pattern (${obs.archetype}) dropped ${r5.toFixed(2)}% over next sessions without follow-through.`;
        } else if (obs.signalIssued === 'SELL' && r5 >= 3.0) {
          obs.falsePositiveFlag = true;
          obs.failureReason = `Distribution warning on ${obs.symbol} rallied +${r5.toFixed(2)}% instead (supply absorbed).`;
        } else {
          obs.falsePositiveFlag = false;
          obs.failureReason = null;
        }
      }
    }

    const allObs = Array.from(byId.values())
      .sort((a, b) => b.date.localeCompare(a.date) || b.oqs - a.oqs)
      .slice(0, 1500);

    const updatedIso = new Date().toISOString();
    this.writeState({ lastUpdatedAt: updatedIso, observations: allObs });

    // 3. Aggregate Pattern Archetype Rankings & Reliability Trends
    const byArch = new Map<string, StoredPatternObservation[]>();
    for (const o of allObs) {
      const list = byArch.get(o.archetype) ?? [];
      list.push(o);
      byArch.set(o.archetype, list);
    }

    const rankings: PatternArchetypePerformance[] = [];
    for (const [archetype, list] of byArch.entries()) {
      const sortedChrono = [...list].sort((a, b) => a.date.localeCompare(b.date));
      const resolved5 = sortedChrono.filter(
        (x) => x.outcomes[5] !== undefined && x.outcomes[5] !== null
      );
      const resolved10 = sortedChrono.filter(
        (x) => x.outcomes[10] !== undefined && x.outcomes[10] !== null
      );
      const isBearishArch = archetype.includes('Distribution') || archetype.includes('Negative');
      const isWin = (o: StoredPatternObservation, h: 5 | 10): boolean => {
        const ret = o.outcomes[h] ?? 0;
        return isBearishArch ? ret < 0 : ret > 0;
      };

      const winRate5dPct =
        resolved5.length > 0
          ? round1((resolved5.filter((x) => isWin(x, 5)).length / resolved5.length) * 100)
          : null;
      const winRate10dPct =
        resolved10.length > 0
          ? round1((resolved10.filter((x) => isWin(x, 10)).length / resolved10.length) * 100)
          : null;
      const rets5 = resolved5.map((x) => x.outcomes[5]!);
      const rets10 = resolved10.map((x) => x.outcomes[10]!);

      const fpCount = resolved5.filter((x) => x.falsePositiveFlag).length;
      const falsePositiveRatePct =
        resolved5.length > 0 ? round1((fpCount / resolved5.length) * 100) : null;

      let recentWinRatePct: number | null = null;
      let priorWinRatePct: number | null = null;
      let reliabilityTrend: PatternArchetypePerformance['reliabilityTrend'] = 'Insufficient History';
      if (resolved5.length >= 4) {
        const half = Math.floor(resolved5.length / 2);
        const priorPart = resolved5.slice(0, half);
        const recentPart = resolved5.slice(half);
        priorWinRatePct = round1(
          (priorPart.filter((x) => isWin(x, 5)).length / priorPart.length) * 100
        );
        recentWinRatePct = round1(
          (recentPart.filter((x) => isWin(x, 5)).length / recentPart.length) * 100
        );
        if (recentWinRatePct >= priorWinRatePct + 6) reliabilityTrend = 'Strengthening';
        else if (recentWinRatePct <= priorWinRatePct - 6) reliabilityTrend = 'Weakening';
        else reliabilityTrend = 'Stable';
      }

      rankings.push({
        archetype,
        totalObservations: list.length,
        resolved5dCount: resolved5.length,
        winRate5dPct,
        medianReturn5dPct: median(rets5),
        avgReturn5dPct: rets5.length > 0 ? round2(mean(rets5)) : null,
        winRate10dPct,
        medianReturn10dPct: median(rets10),
        falsePositiveRatePct,
        recentWinRatePct,
        priorWinRatePct,
        reliabilityTrend,
        rank: 0,
      });
    }

    rankings.sort((a, b) => (b.winRate5dPct ?? -1) - (a.winRate5dPct ?? -1) || b.totalObservations - a.totalObservations);
    rankings.forEach((r, idx) => {
      r.rank = idx + 1;
    });

    const resolvedAll = allObs.filter((o) => o.outcomes[5] !== undefined && o.outcomes[5] !== null);
    const overallWinRate5dPct =
      resolvedAll.length > 0
        ? round1(
            (resolvedAll.filter((o) => (o.signalIssued === 'SELL' ? (o.outcomes[5] ?? 0) < 0 : (o.outcomes[5] ?? 0) > 0)).length /
              resolvedAll.length) *
              100
          )
        : null;
    const overallFalsePositivePct =
      resolvedAll.length > 0
        ? round1((resolvedAll.filter((o) => o.falsePositiveFlag).length / resolvedAll.length) * 100)
        : null;

    return {
      date: targetDate,
      lastUpdatedAt: updatedIso,
      totalStoredObservations: allObs.length,
      resolvedObservationsCount: resolvedAll.length,
      exactFloorsheetObservations: allObs.filter((o) => o.featureSource === 'floorsheet_exact').length,
      proxyObservations: allObs.filter((o) => o.featureSource === 'ohlcv_proxy').length,
      overallWinRate5dPct,
      overallFalsePositivePct,
      archetypeRankings: rankings,
      strongestRecentMatches: allObs.slice(0, 25),
      failedSignalsReport: allObs.filter((o) => o.falsePositiveFlag).slice(0, 25),
      nonGuaranteeDisclaimer:
        'Market Memory tracks empirical forward outcomes of past NEPSE setups chronologically without look-ahead bias. Past reliability is descriptive only and never guarantees future signal outcomes.',
    };
  }
}
