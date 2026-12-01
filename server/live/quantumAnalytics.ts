import type {
  BaselineHorizon,
  BreakoutWarningInfo,
  DirectionalPressureLabel,
  IntradayPatternMatch,
  LiveMarketCommandSummary,
  LivePulsePoint,
  LiveSectorActivity,
  LiveSectorRotation,
  LiveStockQuantum,
  OpportunityCategoryId,
  OpportunityScoreBreakdown,
  StockOpportunitySignal,
  VolumeDivergenceType,
} from '../../src/types/liveMarket.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { IntradayStore } from './intradayStore.ts';
import type { RawLiveMarketFetchResult } from './nepseLiveClient.ts';

function clip(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function formatCrShort(v: number): string {
  return `Rs ${(v / 1e7).toFixed(2)} Cr`;
}

function stdDev(arr: number[]): number | null {
  if (arr.length < 3) return null;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((acc, x) => acc + (x - mean) ** 2, 0) / arr.length;
  return Math.sqrt(variance);
}

interface CachedHistStock {
  prevRow: PriceRow | null;
  avg5dVolume: number | null;
  avg5dTurnover: number | null;
  avg20dVolume: number | null;
  avg20dTurnover: number | null;
  high20d: number | null;
  high60d: number | null;
  hist20dVolatilityPct: number | null;
  avg20dRangePct: number | null;
  max20dVolume: number | null;
  orbFollowRateText: string;
  samples20: number;
}

interface HistoricalBaselineCache {
  key: string;
  byStock: Map<string, CachedHistStock>;
  sector5dShare: Map<string, number>;
  sector20dShare: Map<string, number>;
}

const baselineCache = new WeakMap<MarketStore, HistoricalBaselineCache>();

function getHistoricalBaseline(store: MarketStore, tradingDate: string): HistoricalBaselineCache {
  const allDates = store.getDates().filter((d) => d < tradingDate);
  const prevDate = allDates.length > 0 ? allDates[allDates.length - 1] : '';
  const cacheKey = `${tradingDate}:${prevDate}:${allDates.length}`;
  const cached = baselineCache.get(store);
  if (cached && cached.key === cacheKey) return cached;

  const last5Dates = allDates.slice(-5);
  const last20Dates = allDates.slice(-20);
  const last60Dates = allDates.slice(-60);

  const prevDayMap = new Map<string, PriceRow>();
  if (prevDate) {
    for (const r of store.getDayPrices(prevDate, false)) {
      prevDayMap.set(r.symbol, r);
    }
  }

  const h5Map = new Map<string, { volSum: number; turnSum: number; count: number }>();
  const sec5Turn = new Map<string, number>();
  let total5Turn = 0;

  for (const d of last5Dates) {
    for (const r of store.getDayPrices(d, false)) {
      if (r.volume > 0 || r.turnover > 0) {
        const cur = h5Map.get(r.symbol) || { volSum: 0, turnSum: 0, count: 0 };
        cur.volSum += r.volume;
        cur.turnSum += r.turnover;
        cur.count += 1;
        h5Map.set(r.symbol, cur);

        const sec = getNepseSector(r.symbol, r.name);
        sec5Turn.set(sec, (sec5Turn.get(sec) || 0) + r.turnover);
        total5Turn += r.turnover;
      }
    }
  }

  const h20Map = new Map<
    string,
    {
      volSum: number;
      turnSum: number;
      count: number;
      high20: number;
      maxVol: number;
      rets: number[];
      ranges: number[];
      gapUpHoldCount: number;
      gapUpTotal: number;
    }
  >();
  const sec20Turn = new Map<string, number>();
  let total20Turn = 0;

  for (const d of last20Dates) {
    for (const r of store.getDayPrices(d, false)) {
      if (r.volume > 0 || r.turnover > 0) {
        const cur = h20Map.get(r.symbol) || {
          volSum: 0,
          turnSum: 0,
          count: 0,
          high20: 0,
          maxVol: 0,
          rets: [],
          ranges: [],
          gapUpHoldCount: 0,
          gapUpTotal: 0,
        };
        cur.volSum += r.volume;
        cur.turnSum += r.turnover;
        cur.count += 1;
        if (r.high > cur.high20) cur.high20 = r.high;
        if (r.volume > cur.maxVol) cur.maxVol = r.volume;
        if (r.diff_pct !== null && Number.isFinite(r.diff_pct)) {
          cur.rets.push(r.diff_pct);
        }
        const denom = r.prev_close > 0 ? r.prev_close : r.close;
        if (denom > 0 && r.high >= r.low) {
          cur.ranges.push(((r.high - r.low) / denom) * 100);
        }
        if (r.prev_close > 0 && r.open > r.prev_close * 1.005) {
          cur.gapUpTotal += 1;
          if (r.close >= r.open) cur.gapUpHoldCount += 1;
        }
        h20Map.set(r.symbol, cur);

        const sec = getNepseSector(r.symbol, r.name);
        sec20Turn.set(sec, (sec20Turn.get(sec) || 0) + r.turnover);
        total20Turn += r.turnover;
      }
    }
  }

  const h60HighMap = new Map<string, number>();
  for (const d of last60Dates) {
    for (const r of store.getDayPrices(d, false)) {
      const prev = h60HighMap.get(r.symbol) || 0;
      if (r.high > prev) h60HighMap.set(r.symbol, r.high);
    }
  }

  const sector5dShare = new Map<string, number>();
  if (total5Turn > 0) {
    for (const [sec, v] of sec5Turn.entries()) {
      sector5dShare.set(sec, round1((v / total5Turn) * 100));
    }
  }
  const sector20dShare = new Map<string, number>();
  if (total20Turn > 0) {
    for (const [sec, v] of sec20Turn.entries()) {
      sector20dShare.set(sec, round1((v / total20Turn) * 100));
    }
  }

  const byStock = new Map<string, CachedHistStock>();
  const allSyms = new Set<string>([
    ...prevDayMap.keys(),
    ...h5Map.keys(),
    ...h20Map.keys(),
    ...h60HighMap.keys(),
  ]);

  for (const sym of allSyms) {
    const h5 = h5Map.get(sym);
    const h20 = h20Map.get(sym);
    const avgRange =
      h20 && h20.ranges.length > 0
        ? round2(h20.ranges.reduce((a, b) => a + b, 0) / h20.ranges.length)
        : null;
    const volStd = h20 ? stdDev(h20.rets) : null;
    const gapNote =
      h20 && h20.gapUpTotal >= 2
        ? `Held strong close on ${h20.gapUpHoldCount}/${h20.gapUpTotal} recent gap-ups in 20D`
        : `${h20?.count ?? 0} historical sessions analyzed`;

    byStock.set(sym, {
      prevRow: prevDayMap.get(sym) ?? null,
      avg5dVolume: h5 && h5.count > 0 ? Math.round(h5.volSum / h5.count) : null,
      avg5dTurnover: h5 && h5.count > 0 ? round2(h5.turnSum / h5.count) : null,
      avg20dVolume: h20 && h20.count > 0 ? Math.round(h20.volSum / h20.count) : null,
      avg20dTurnover: h20 && h20.count > 0 ? round2(h20.turnSum / h20.count) : null,
      high20d: h20 && h20.high20 > 0 ? round2(h20.high20) : null,
      high60d: h60HighMap.get(sym) ? round2(h60HighMap.get(sym)!) : null,
      hist20dVolatilityPct: volStd !== null ? round2(volStd) : null,
      avg20dRangePct: avgRange,
      max20dVolume: h20 && h20.maxVol > 0 ? h20.maxVol : null,
      orbFollowRateText: gapNote,
      samples20: h20?.count ?? 0,
    });
  }

  const built: HistoricalBaselineCache = {
    key: cacheKey,
    byStock,
    sector5dShare,
    sector20dShare,
  };
  baselineCache.set(store, built);
  return built;
}

function getNepalMinutesFromOpen(date: Date, nepseAsOf: string | null): number {
  if (nepseAsOf && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(nepseAsOf)) {
    const hm = nepseAsOf.slice(11, 16);
    const [hh, mm] = hm.split(':').map(Number);
    if (Number.isFinite(hh) && Number.isFinite(mm)) {
      return clip(hh * 60 + mm - 11 * 60, 10, 240);
    }
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hh = Number(map.hour === '24' ? '0' : map.hour);
  const mm = Number(map.minute);
  return clip(hh * 60 + mm - 11 * 60, 10, 240);
}

export function computeSessionProgress(
  marketStatus: RawLiveMarketFetchResult['marketStatus'],
  nepseAsOf: string | null,
  tradingDate: string,
  intradayStore: IntradayStore,
  now = new Date()
): {
  ratio: number;
  pct: number;
  timeNormalized: boolean;
  windowLabel: string;
} {
  if (marketStatus === 'CLOSE') {
    return {
      ratio: 1,
      pct: 100,
      timeNormalized: false,
      windowLabel: 'Full session closed (100% day-to-day baseline)',
    };
  }
  const minsFromOpen = getNepalMinutesFromOpen(now, nepseAsOf);
  const empirical = intradayStore.getHistoricalEquivalentTimeFactor(minsFromOpen, tradingDate);
  if (empirical.factor !== null && empirical.sampleDates >= 2) {
    const pct = round1(empirical.factor * 100);
    return {
      ratio: clip(empirical.factor, 0.05, 1),
      pct,
      timeNormalized: empirical.factor < 0.99,
      windowLabel: `Time-normalized via ${empirical.sampleDates} prior intraday curve(s) (${pct}% of day elapsed)`,
    };
  }

  const linearRatio = clip(minsFromOpen / 240, 0.05, 1);
  const pct = round1(linearRatio * 100);
  return {
    ratio: linearRatio,
    pct,
    timeNormalized: linearRatio < 0.99,
    windowLabel:
      linearRatio < 0.99
        ? `Proportional intraday normalization (${Math.round(minsFromOpen)}/240 trading mins = ${pct}%)`
        : 'Full 240-minute session elapsed (100% baseline)',
  };
}

export interface IntradayDeltaRef {
  ltp1m?: number;
  ltp5m?: number;
  vol5m?: number;
  turn5m?: number;
  previousAnomalyScores?: Map<string, number>;
  firstDetectedMap?: Map<string, string>; // key: `${symbol}:${category}` -> ISO timestamp
}

export function evaluateQuantumStocks(opts: {
  raw: RawLiveMarketFetchResult;
  store: MarketStore;
  intradayStore: IntradayStore;
  baselineHorizon: BaselineHorizon;
  deltaRef?: IntradayDeltaRef;
  pollIntervalMs: number;
  lastError?: string | null;
  pulses?: LivePulsePoint[];
}): {
  summary: LiveMarketCommandSummary;
  stocks: LiveStockQuantum[];
  categoryCounts: Record<OpportunityCategoryId, number>;
  sectorRotations: LiveSectorRotation[];
} {
  const {
    raw,
    store,
    intradayStore,
    baselineHorizon,
    deltaRef,
    pollIntervalMs,
    lastError = null,
    pulses = [],
  } = opts;

  const progress = computeSessionProgress(
    raw.marketStatus,
    raw.nepseAsOf,
    raw.tradingDate,
    intradayStore
  );

  const hist = getHistoricalBaseline(store, raw.tradingDate);
  // Load session ticks once for the trading date for fast per-stock intraday pattern & 1m/5m delta lookups
  const sessionTicks = intradayStore.loadSessionTicks(raw.tradingDate, 360);

  const nowIso = raw.observedAt;
  const nowMs = Date.parse(nowIso);
  const firstDetectedMap = deltaRef?.firstDetectedMap ?? new Map<string, string>();
  const prevAnomalyScores = deltaRef?.previousAnomalyScores ?? new Map<string, number>();

  const stocks: LiveStockQuantum[] = raw.stocks.map((s) => {
    const h = hist.byStock.get(s.symbol);
    const prevRow = h?.prevRow ?? null;

    const prevDayVolume = prevRow ? prevRow.volume : null;
    const prevDayTurnover = prevRow ? prevRow.turnover : null;
    const prevDayClose = prevRow ? prevRow.close : null;

    const avg5dVolume = h?.avg5dVolume ?? null;
    const avg5dTurnover = h?.avg5dTurnover ?? null;
    const avg20dVolume = h?.avg20dVolume ?? null;
    const avg20dTurnover = h?.avg20dTurnover ?? null;

    const norm = progress.ratio;
    const volumeSpikeRatio1d =
      prevDayVolume && prevDayVolume > 0 ? round2(s.volume / (prevDayVolume * norm)) : 1;
    const turnoverSpikeRatio1d =
      prevDayTurnover && prevDayTurnover > 0 ? round2(s.turnover / (prevDayTurnover * norm)) : 1;
    const rvol5d = avg5dVolume && avg5dVolume > 0 ? round2(s.volume / (avg5dVolume * norm)) : 1;
    const rto5d =
      avg5dTurnover && avg5dTurnover > 0 ? round2(s.turnover / (avg5dTurnover * norm)) : 1;
    const rvol20d = avg20dVolume && avg20dVolume > 0 ? round2(s.volume / (avg20dVolume * norm)) : rvol5d;
    const rto20d =
      avg20dTurnover && avg20dTurnover > 0 ? round2(s.turnover / (avg20dTurnover * norm)) : rto5d;

    const rvol =
      baselineHorizon === '1d'
        ? volumeSpikeRatio1d
        : baselineHorizon === '5d'
          ? rvol5d
          : rvol20d;
    const rto =
      baselineHorizon === '1d'
        ? turnoverSpikeRatio1d
        : baselineHorizon === '5d'
          ? rto5d
          : rto20d;

    const rangeSpan = Math.max(0, s.high - s.low);
    const closePosPct =
      rangeSpan > 0.001
        ? round1(clip(((s.ltp - s.low) / rangeSpan) * 100, 0, 100))
        : s.changePct > 0
          ? 75
          : s.changePct < 0
            ? 25
            : 50;

    const vwapSpreadPct =
      s.vwap && s.vwap > 0 ? round2(((s.ltp - s.vwap) / s.vwap) * 100) : null;
    const avgTradeSize = s.transactions > 0 ? round2(s.turnover / s.transactions) : 0;

    // Intraday tick progression for 1m/5m deltas + ORB/pattern inspection
    let delta1mPricePct: number | null = null;
    let delta5mPricePct: number | null = null;
    let delta5mVolume: number | null = null;
    let delta5mTurnover: number | null = null;
    let earliestTickLtp: number | null = null;
    let earliestTickHigh: number | null = null;

    if (sessionTicks.length > 0) {
      let best1m: { ltp: number } | null = null;
      let best1mDiff = Infinity;
      let best5m: { ltp: number; volume: number; turnover: number } | null = null;
      let best5mDiff = Infinity;

      for (const tick of sessionTicks) {
        const item = tick.stocks[s.symbol];
        if (!item) continue;
        if (earliestTickLtp === null) {
          earliestTickLtp = item.ltp;
          earliestTickHigh = item.high;
        }
        const tMs = Date.parse(tick.timestamp);
        const ageMs = nowMs - tMs;
        if (ageMs >= 24_000) {
          const d1 = Math.abs(tMs - (nowMs - 60_000));
          if (d1 < best1mDiff) {
            best1mDiff = d1;
            best1m = item;
          }
        }
        if (ageMs >= 120_000) {
          const d5 = Math.abs(tMs - (nowMs - 300_000));
          if (d5 < best5mDiff) {
            best5mDiff = d5;
            best5m = item;
          }
        }
      }

      if (best1m && best1m.ltp > 0) {
        delta1mPricePct = round2(((s.ltp - best1m.ltp) / best1m.ltp) * 100);
      }
      if (best5m && best5m.ltp > 0) {
        delta5mPricePct = round2(((s.ltp - best5m.ltp) / best5m.ltp) * 100);
        delta5mVolume = Math.max(0, s.volume - best5m.volume);
        delta5mTurnover = round2(Math.max(0, s.turnover - best5m.turnover));
      }
    }

    // Quantitative 0-100 scores
    const absChg = Math.abs(s.changePct);
    const vwapBoost = vwapSpreadPct !== null ? clip(vwapSpreadPct * 6, -12, 12) : 0;
    const delta5Boost = delta5mPricePct !== null ? clip(delta5mPricePct * 8, -15, 15) : 0;
    const priceMomentumScore = round1(
      clip(
        35 +
          s.changePct * 4.5 +
          (closePosPct - 50) * 0.45 +
          vwapBoost +
          delta5Boost,
        0,
        100
      )
    );

    const recentVolAccel =
      delta5mVolume !== null && s.volume > 0 ? clip((delta5mVolume / s.volume) * 180, 0, 20) : 0;
    const volumeAccelerationScore = round1(
      clip(
        (rvol > 1 ? Math.min(72, 26 + (rvol - 1) * 24) : rvol * 26) +
          (volumeSpikeRatio1d > 1.5 ? 10 : 0) +
          recentVolAccel,
        0,
        100
      )
    );

    const recentTurnAccel =
      delta5mTurnover !== null && s.turnover > 0
        ? clip((delta5mTurnover / s.turnover) * 180, 0, 20)
        : 0;
    const turnoverBonus = s.turnover >= 5e7 ? 14 : s.turnover >= 1e7 ? 8 : s.turnover >= 2e6 ? 3 : 0;
    const turnoverAccelerationScore = round1(
      clip(
        (rto > 1 ? Math.min(70, 24 + (rto - 1) * 23) : rto * 24) +
          turnoverBonus +
          recentTurnAccel,
        0,
        100
      )
    );

    const divergenceBonus =
      rvol >= 1.8 && absChg <= 1.2
        ? 14
        : rvol >= 1.6 && s.changePct < -1.5
          ? 10
          : 0;
    const anomalyScore = round1(
      clip(
        volumeAccelerationScore * 0.36 +
          turnoverAccelerationScore * 0.34 +
          clip(absChg * 7.5, 0, 30) * 0.75 +
          divergenceBonus,
        0,
        100
      )
    );

    const relativeTradingActivityScore = round1(
      clip((rvol * 0.5 + rto * 0.5) * 28, 0, 100)
    );

    // Volatility & Risk Radar Metrics
    const denomPrice = s.prevClose > 0 ? s.prevClose : s.ltp || 1;
    const intradayRangePct = round2(denomPrice > 0 ? (rangeSpan / denomPrice) * 100 : 0);
    const hist20dVolatilityPct = h?.hist20dVolatilityPct ?? null;
    const avg20dRange = h?.avg20dRangePct ?? null;
    const volatilityRatio =
      avg20dRange && avg20dRange > 0.2 ? round2(intradayRangePct / avg20dRange) : 1;

    const volatilityScore = round1(
      clip(
        intradayRangePct * 7.5 +
          (volatilityRatio > 1 ? (volatilityRatio - 1) * 24 : 0) +
          (hist20dVolatilityPct ? hist20dVolatilityPct * 3 : 0),
        0,
        100
      )
    );

    const riskFlags: string[] = [];
    if (volatilityRatio >= 1.8 && intradayRangePct >= 3.0) {
      riskFlags.push(`Volatility Expansion (${volatilityRatio.toFixed(1)}x 20D avg range)`);
    }
    if (intradayRangePct >= 6.0) {
      riskFlags.push(`Wide Price Swing (${intradayRangePct.toFixed(1)}% intraday range)`);
    }
    if (absChg >= 8.0) {
      riskFlags.push(`Near ±10% Circuit Limit (${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(1)}%)`);
    }
    if (s.turnover > 0 && s.turnover < 1_000_000 && absChg >= 3.0) {
      riskFlags.push('Thin Liquidity Swing (< Rs 10L turnover)');
    }
    if (rvol >= 2.5 && s.changePct <= -2.0) {
      riskFlags.push('High-Volume Drawdown Pressure');
    }

    const riskLevel: LiveStockQuantum['riskLevel'] =
      riskFlags.length >= 2 || volatilityScore >= 72 || absChg >= 8.0
        ? 'Elevated Risk'
        : riskFlags.length === 1 || volatilityScore >= 46
          ? 'Moderate'
          : 'Low';

    // Liquidity Intelligence Metrics
    const turnoverCr = Math.max(0.01, s.turnover / 1e7);
    const amihudIlliquidity = s.turnover > 0 ? round2(absChg / turnoverCr) : 99;
    const liquidityTier: LiveStockQuantum['liquidityTier'] =
      s.turnover >= 30_000_000 && (s.transactions === 0 || s.transactions >= 120)
        ? 'Institutional Deep'
        : s.turnover >= 7_500_000
          ? 'Liquid'
          : s.turnover >= 1_500_000
            ? 'Moderate'
            : 'Thin / Impact Risk';

    const liquidityFlags: string[] = [];
    if (s.turnover >= 10_000_000 && s.transactions > 0 && s.transactions <= 45) {
      liquidityFlags.push(
        `Concentrated Trade Size (Rs ${(avgTradeSize / 1e5).toFixed(1)}L/trade over ${s.transactions} trades)`
      );
    }
    if (s.turnover > 0 && s.turnover < 1_500_000 && absChg >= 2.5) {
      liquidityFlags.push(
        `High Price Impact (${amihudIlliquidity.toFixed(1)}%/Cr Amihud ratio)`
      );
    }
    if (s.high > s.low && amihudIlliquidity >= 8 && s.turnover > 0) {
      liquidityFlags.push('Wide Range on Modest Capital');
    }

    // 5-Factor Market Opportunity Score (0..100)
    const rvolPts = round1(clip((rvol / 3.2) * 25, 0, 25));
    const turnoverAccelPts = round1(clip((turnoverAccelerationScore / 100) * 25, 0, 25));
    const momentumPts = round1(clip((priceMomentumScore / 100) * 20, 0, 20));
    // Constructive volatility sweet spot (controlled expansion vs chaotic thin spike)
    const volConstructiveFactor =
      s.turnover >= 1_000_000
        ? volatilityScore >= 20 && volatilityScore <= 72
          ? clip((volatilityScore / 65) * 15, 0, 15)
          : volatilityScore > 72
            ? 10
            : 4
        : 2;
    const volatilityPts = round1(volConstructiveFactor);
    const max20Vol = h?.max20dVolume ?? null;
    const histRatio = max20Vol && max20Vol > 0 ? s.volume / (max20Vol * norm) : rvol * 0.6;
    const historicalActivityPts = round1(clip(histRatio * 15, 0, 15));

    const opportunityBreakdown: OpportunityScoreBreakdown = {
      rvolPts,
      turnoverAccelPts,
      momentumPts,
      volatilityPts,
      historicalActivityPts,
    };
    const compositeOpportunityScore = round1(
      clip(
        rvolPts + turnoverAccelPts + momentumPts + volatilityPts + historicalActivityPts,
        0,
        100
      )
    );

    // Breakout Early Warning (against 20D/60D highs & intraday high)
    const high20d = h?.high20d ?? null;
    const high60d = h?.high60d ?? null;
    const distTo20dHighPct =
      high20d && high20d > 0 && s.ltp > 0 ? round2(((s.ltp - high20d) / high20d) * 100) : null;
    const distToIntradayHighPct =
      s.high > 0 && s.ltp > 0 ? round2(((s.ltp - s.high) / s.high) * 100) : 0;

    const volConfirmed = rvol >= 1.3 && (vwapSpreadPct === null || vwapSpreadPct >= -0.2);
    let breakoutStage: BreakoutWarningInfo['stage'] = 'None';
    let breakoutNote = 'No immediate resistance breakout structure.';

    if (
      s.turnover >= 1_000_000 &&
      ((high20d && s.ltp >= high20d * 0.998 && rvol >= 1.35) ||
        (s.changePct >= 3.2 && distToIntradayHighPct >= -0.6 && rvol >= 1.4))
    ) {
      breakoutStage = 'Breaking Out';
      breakoutNote = high20d && s.ltp >= high20d * 0.998
        ? `Cleared 20D resistance Rs ${high20d.toFixed(1)} (${distTo20dHighPct !== null ? `${distTo20dHighPct >= 0 ? '+' : ''}${distTo20dHighPct.toFixed(1)}%` : ''}) on ${rvol.toFixed(2)}x RVOL.`
        : `Pushing session high Rs ${s.high.toFixed(1)} (+${s.changePct.toFixed(2)}%) with ${rvol.toFixed(2)}x volume confirmation.`;
    } else if (
      s.turnover >= 800_000 &&
      high20d &&
      distTo20dHighPct !== null &&
      distTo20dHighPct >= -2.2 &&
      distTo20dHighPct < -0.2 &&
      s.changePct >= 0.5 &&
      rvol >= 1.1
    ) {
      breakoutStage = 'Approaching High';
      breakoutNote = `Within ${Math.abs(distTo20dHighPct).toFixed(2)}% of 20D high (Rs ${high20d.toFixed(1)}) with ${rvol.toFixed(2)}x RVOL building.`;
    } else if (
      s.turnover >= 800_000 &&
      s.changePct >= 0.6 &&
      closePosPct >= 75 &&
      distToIntradayHighPct >= -0.8 &&
      rvol >= 1.15
    ) {
      breakoutStage = 'Coiling Near High';
      breakoutNote = `Tightly holding top ${100 - Math.round(closePosPct)}% of session range near high Rs ${s.high.toFixed(1)} (${rvol.toFixed(2)}x RVOL).`;
    }

    const breakoutWatch: BreakoutWarningInfo = {
      stage: breakoutStage,
      high20d,
      high60d,
      distTo20dHighPct,
      distToIntradayHighPct,
      volumeConfirmed: volConfirmed,
      note: breakoutNote,
    };

    // Volume Divergence Detector
    let divergenceType: VolumeDivergenceType = 'None';
    let divergenceDetail: string | null = null;
    if (s.turnover >= 500_000) {
      if (rvol >= 1.45 && (s.changePct <= -0.9 || (s.high > s.prevClose * 1.02 && closePosPct <= 30))) {
        divergenceType = 'Bearish Distribution Divergence';
        divergenceDetail = `${rvol.toFixed(2)}x RVOL into price weakness (${s.changePct.toFixed(2)}%, ClosePos ${closePosPct.toFixed(0)}%).`;
      } else if (s.changePct >= 1.8 && rvol < 0.82 && (h?.samples20 ?? 0) >= 5) {
        divergenceType = 'Unconfirmed Low-Vol Rally';
        divergenceDetail = `Price up +${s.changePct.toFixed(2)}% on thin ${rvol.toFixed(2)}x RVOL (below historical average).`;
      } else if ((rvol >= 1.65 || rto >= 1.65) && absChg <= 1.05) {
        divergenceType = 'Stealth Accumulation / Churn';
        divergenceDetail = `High participation (${rvol.toFixed(2)}x RVOL, ${rto.toFixed(2)}x RTO) absorbed inside ${s.changePct.toFixed(2)}% net price delta.`;
      }
    }

    // Intraday Pattern Recognition
    const intradayPatterns: IntradayPatternMatch[] = [];
    if (s.turnover >= 600_000) {
      if (
        earliestTickHigh !== null &&
        s.ltp > earliestTickHigh * 1.005 &&
        s.changePct >= 1.2 &&
        rvol >= 1.25
      ) {
        intradayPatterns.push({
          id: 'orb',
          name: 'Opening Range Breakout (ORB)',
          bias: 'Bullish',
          confidenceLabel: rvol >= 1.8 ? 'High Match' : 'Moderate Match',
          evidence: `LTP Rs ${s.ltp.toFixed(1)} cleared early session high Rs ${earliestTickHigh.toFixed(1)} with ${rvol.toFixed(2)}x RVOL.`,
          histOccurrenceNote: h?.orbFollowRateText ?? 'Tracked against 20D history',
        });
      }

      if (
        s.open <= s.prevClose * 1.002 &&
        s.low < (s.vwap ?? s.prevClose) &&
        s.vwap !== null &&
        s.ltp > s.vwap * 1.002 &&
        closePosPct >= 62
      ) {
        intradayPatterns.push({
          id: 'vwap_reclaim',
          name: 'VWAP Reclaim & Hold',
          bias: 'Bullish',
          confidenceLabel: rvol >= 1.4 ? 'High Match' : 'Moderate Match',
          evidence: `Dipped to Rs ${s.low.toFixed(1)}, reclaimed VWAP Rs ${s.vwap.toFixed(1)} (+${(vwapSpreadPct ?? 0).toFixed(2)}% above).`,
          histOccurrenceNote: `${h?.samples20 ?? 0} baseline sessions compared`,
        });
      }

      if (
        avg20dRange !== null &&
        avg20dRange > 0 &&
        intradayRangePct <= avg20dRange * 0.72 &&
        rvol >= 1.3 &&
        closePosPct >= 55
      ) {
        intradayPatterns.push({
          id: 'range_coil',
          name: 'Range Coil Compression',
          bias: 'Neutral',
          confidenceLabel: rvol >= 1.7 ? 'High Match' : 'Moderate Match',
          evidence: `Tight ${intradayRangePct.toFixed(2)}% range (${volatilityRatio.toFixed(2)}x 20D norm) while volume runs ${rvol.toFixed(2)}x.`,
          histOccurrenceNote: `20D avg range ${avg20dRange.toFixed(2)}%`,
        });
      }

      if (closePosPct >= 85 && s.changePct >= 1.0 && (rvol >= 1.35 || (delta5mTurnover ?? 0) >= 1_500_000)) {
        intradayPatterns.push({
          id: 'high_close_accum',
          name: 'Strong High-Range Close',
          bias: 'Bullish',
          confidenceLabel: closePosPct >= 92 && rvol >= 1.6 ? 'High Match' : 'Moderate Match',
          evidence: `Holding ${closePosPct.toFixed(0)}% of intraday high-low range on ${rvol.toFixed(2)}x RVOL.`,
          histOccurrenceNote: `RTO ${rto.toFixed(2)}x vs ${baselineHorizon.toUpperCase()} norm`,
        });
      }

      if (s.high >= s.prevClose * 1.025 && closePosPct <= 35) {
        intradayPatterns.push({
          id: 'morning_fade',
          name: 'Intraday Spike Fade / Rejection',
          bias: 'Bearish',
          confidenceLabel: rvol >= 1.5 ? 'High Match' : 'Moderate Match',
          evidence: `Tested Rs ${s.high.toFixed(1)} (+${(((s.high - s.prevClose) / (s.prevClose || 1)) * 100).toFixed(1)}%) then slid to ${closePosPct.toFixed(0)}% range position.`,
          histOccurrenceNote: `Range ${intradayRangePct.toFixed(2)}% vs 20D avg ${avg20dRange?.toFixed(2) ?? 'N/A'}%`,
        });
      }

      if (s.open < s.prevClose * 0.99 && s.ltp >= s.prevClose && closePosPct >= 68) {
        intradayPatterns.push({
          id: 'gap_reversal',
          name: 'Gap-Down Reversal',
          bias: 'Bullish',
          confidenceLabel: rvol >= 1.4 ? 'High Match' : 'Moderate Match',
          evidence: `Opened below close (Rs ${s.open.toFixed(1)}) and recovered above prior close Rs ${s.prevClose.toFixed(1)}.`,
          histOccurrenceNote: `${h?.samples20 ?? 0} baseline sessions compared`,
        });
      }
    }

    // Directional pressure strictly inferred from price/VWAP/range + participation
    let directionalPressure: DirectionalPressureLabel = 'Neutral';
    const pressureRaw = clip(
      s.changePct * 8 +
        (closePosPct - 50) * 0.7 +
        (vwapSpreadPct ?? 0) * 10 +
        (rvol >= 1.5 ? Math.sign(s.changePct || 1) * 10 : 0),
      -100,
      100
    );

    if (rvol >= 1.6 && absChg <= 1.1 && s.volume > 0) {
      directionalPressure = 'Absorption / Flat Volume';
    } else if (
      s.changePct >= 0.75 &&
      closePosPct >= 62 &&
      (vwapSpreadPct === null || vwapSpreadPct >= -0.25)
    ) {
      directionalPressure = 'Buying Pressure';
    } else if (s.changePct <= -0.75 && closePosPct <= 42) {
      directionalPressure = 'Selling Pressure';
    } else if (rvol < 0.6 && s.volume > 0 && absChg >= 1.5) {
      directionalPressure = 'Weakening Participation';
    }

    const activityState: LiveStockQuantum['activityState'] =
      anomalyScore >= 72 || rvol >= 2.5 || rto >= 2.5
        ? 'Highly Unusual'
        : anomalyScore >= 52 || rvol >= 1.5 || rto >= 1.5
          ? 'Elevated'
          : rvol < 0.55 && s.turnover < 1_000_000
            ? 'Quiet'
            : 'Normal';

    // Evaluate 12 Dynamic Opportunity Scanner Categories
    const prevAnom = prevAnomalyScores.get(s.symbol);
    const trend: StockOpportunitySignal['trend'] =
      prevAnom === undefined
        ? 'Steady'
        : anomalyScore >= prevAnom + 2.5
          ? 'Strengthening'
          : anomalyScore <= prevAnom - 2.5
            ? 'Weakening'
            : 'Steady';

    const signals: StockOpportunitySignal[] = [];
    const addSignal = (
      category: Exclude<OpportunityCategoryId, 'all'>,
      label: string,
      score: number,
      triggeredMetric: string,
      reason: string,
      priceConfirmed: boolean
    ) => {
      const key = `${s.symbol}:${category}`;
      if (!firstDetectedMap.has(key)) {
        firstDetectedMap.set(key, nowIso);
      }
      const bounded = round1(clip(score, 0, 100));
      signals.push({
        category,
        label,
        score: bounded,
        triggeredMetric,
        reason,
        strength: bounded >= 75 ? 'Strong' : bounded >= 55 ? 'Moderate' : 'Emerging',
        trend,
        priceConfirmed,
        firstDetectedAt: firstDetectedMap.get(key)!,
      });
    };

    const hasMinLiquidity = s.volume > 0 && s.turnover >= 300_000;

    if (hasMinLiquidity && s.changePct >= 1.0 && s.changePct <= 4.5 && rvol >= 1.3 && closePosPct >= 62) {
      addSignal(
        'early_momentum',
        'Early Momentum Candidate',
        50 + rvol * 10 + s.changePct * 4,
        `RVOL ${rvol.toFixed(2)}x · +${s.changePct.toFixed(2)}%`,
        `Fresh upside move (+${s.changePct.toFixed(2)}%) supported by ${rvol.toFixed(2)}x normalized volume and ${closePosPct.toFixed(0)}% range position.`,
        true
      );
    }

    if (hasMinLiquidity && rvol >= 2.0) {
      addSignal(
        'volume_breakouts',
        'Strong Volume Breakout',
        45 + Math.min(45, (rvol - 1) * 18) + (s.changePct > 0 ? 10 : 0),
        `RVOL ${rvol.toFixed(2)}x (${s.volume.toLocaleString()} sh)`,
        `Traded quantity running at ${rvol.toFixed(2)}x time-normalized baseline.`,
        s.changePct >= 1.0
      );
    }

    if (hasMinLiquidity && (rto >= 2.2 || s.turnover >= 50_000_000)) {
      addSignal(
        'turnover_explosion',
        'Turnover Explosion',
        45 + Math.min(40, (rto - 1) * 16) + (s.turnover >= 1e8 ? 15 : 6),
        `RTO ${rto.toFixed(2)}x · ${formatCrShort(s.turnover)}`,
        `Capital turnover ${formatCrShort(s.turnover)} (${rto.toFixed(2)}x normalized historical baseline).`,
        s.changePct > 0
      );
    }

    if (hasMinLiquidity && s.changePct >= 3.2 && closePosPct >= 72 && rvol >= 1.2) {
      addSignal(
        'price_breakout',
        'Price Breakout Watchlist',
        55 + s.changePct * 3.5 + (rvol >= 1.8 ? 12 : 0),
        `+${s.changePct.toFixed(2)}% · High Rs ${s.high.toFixed(1)}`,
        `Strong price expansion near session high (Rs ${s.high.toFixed(1)}) with ${rvol.toFixed(2)}x volume confirmation.`,
        true
      );
    }

    if (hasMinLiquidity && rvol >= 1.5 && absChg <= 1.5 && closePosPct >= 50) {
      addSignal(
        'accumulation_like',
        'Accumulation-Like Activity',
        52 + (rvol - 1) * 16 + (closePosPct - 50) * 0.3,
        `RVOL ${rvol.toFixed(2)}x · Flat Δ ${s.changePct.toFixed(2)}%`,
        `Elevated volume (${rvol.toFixed(2)}x) absorbed within a tight ${s.changePct.toFixed(2)}% price move.`,
        false
      );
    }

    if (hasMinLiquidity && s.changePct <= -1.5 && rvol >= 1.4 && closePosPct <= 38) {
      addSignal(
        'selling_pressure',
        'Selling Pressure Watchlist',
        52 + Math.abs(s.changePct) * 4 + (rvol - 1) * 12,
        `${s.changePct.toFixed(2)}% · RVOL ${rvol.toFixed(2)}x`,
        `Downside price pressure (${s.changePct.toFixed(2)}%) accompanied by ${rvol.toFixed(2)}x elevated volume near session low.`,
        true
      );
    }

    if (hasMinLiquidity && rvol >= 1.8) {
      addSignal(
        'high_rvol',
        'High Relative Volume',
        42 + Math.min(55, rvol * 16),
        `RVOL ${rvol.toFixed(2)}x`,
        `Volume pacing ${(rvol * 100).toFixed(0)}% of time-normalized baseline.`,
        s.changePct > 0.5
      );
    }

    if (hasMinLiquidity && rto >= 1.8) {
      addSignal(
        'high_rto',
        'High Relative Turnover',
        42 + Math.min(55, rto * 16),
        `RTO ${rto.toFixed(2)}x`,
        `Turnover pacing ${(rto * 100).toFixed(0)}% of time-normalized baseline.`,
        s.changePct > 0.5
      );
    }

    if (
      hasMinLiquidity &&
      s.open < s.prevClose * 0.99 &&
      s.ltp >= s.prevClose &&
      closePosPct >= 70
    ) {
      addSignal(
        'momentum_reversal',
        'Momentum Reversal Candidate',
        58 + (closePosPct - 60) * 0.5 + (rvol >= 1.3 ? 10 : 0),
        `Reclaimed Rs ${s.prevClose.toFixed(1)} · Close Pos ${closePosPct.toFixed(0)}%`,
        `Opened weak (Rs ${s.open.toFixed(1)}) but reclaimed prior close (Rs ${s.prevClose.toFixed(1)}) into upper range.`,
        true
      );
    }

    if (hasMinLiquidity && anomalyScore >= 65) {
      addSignal(
        'unusual_activity',
        'Unusual Market Activity',
        anomalyScore,
        `Anomaly ${anomalyScore.toFixed(0)}/100`,
        `Composite statistical anomaly across volume (${rvol.toFixed(2)}x), turnover (${rto.toFixed(2)}x), and price displacement.`,
        absChg >= 1.0 && rvol >= 1.3
      );
    }

    if (
      hasMinLiquidity &&
      ((breakoutStage === 'Approaching High' || breakoutStage === 'Coiling Near High') ||
        (s.changePct >= 0.8 && s.changePct < 3.2 && closePosPct >= 75 && (rvol >= 1.2 || rto >= 1.2)))
    ) {
      addSignal(
        'potential_breakout',
        'Potential Breakout Watchlist',
        48 + closePosPct * 0.3 + rvol * 8,
        `Near High Rs ${s.high.toFixed(1)} · RVOL ${rvol.toFixed(2)}x`,
        breakoutStage !== 'None'
          ? breakoutNote
          : `Coiling near intraday high (Rs ${s.high.toFixed(1)}, ${closePosPct.toFixed(0)}% range position) with rising participation.`,
        true
      );
    }

    if (
      hasMinLiquidity &&
      ((s.high > s.prevClose * 1.02 && closePosPct <= 35) ||
        (delta5mPricePct !== null && delta5mPricePct <= -0.8 && s.changePct > 0))
    ) {
      addSignal(
        'weakening_momentum',
        'Weakening Momentum',
        54 + (50 - closePosPct) * 0.6 + (rvol >= 1.4 ? 10 : 0),
        `High Rs ${s.high.toFixed(1)} → LTP Rs ${s.ltp.toFixed(1)}`,
        `Gave back intraday gains (close position ${closePosPct.toFixed(0)}% of range after testing Rs ${s.high.toFixed(1)}).`,
        false
      );
    }

    signals.sort((a, b) => b.score - a.score);

    return {
      ...s,
      avgTradeSize,
      closePosPct,
      vwapSpreadPct,
      prevDayVolume,
      prevDayTurnover,
      prevDayClose,
      avg5dVolume,
      avg5dTurnover,
      avg20dVolume,
      avg20dTurnover,
      historicalSamples: h?.samples20 ?? 0,
      rvol,
      rto,
      volumeSpikeRatio1d,
      turnoverSpikeRatio1d,
      rvol5d,
      rto5d,
      delta1mPricePct,
      delta5mPricePct,
      delta5mVolume,
      delta5mTurnover,
      priceMomentumScore,
      volumeAccelerationScore,
      turnoverAccelerationScore,
      anomalyScore,
      compositeOpportunityScore,
      opportunityBreakdown,
      relativeTradingActivityScore,
      breakoutWatch,
      divergenceType,
      divergenceDetail,
      intradayPatterns,
      intradayRangePct,
      hist20dVolatilityPct,
      volatilityRatio,
      volatilityScore,
      riskLevel,
      riskFlags,
      amihudIlliquidity,
      liquidityTier,
      liquidityFlags,
      ranks: {
        opportunityRank: 1,
        opportunityDelta: 0,
        turnoverRank: 1,
        turnoverDelta: 0,
        volumeRank: 1,
        volumeDelta: 0,
        momentumRank: 1,
        momentumDelta: 0,
      },
      directionalPressure,
      directionalPressureScore: round1(pressureRaw),
      activityState,
      signals,
      primarySignal: signals[0]?.label ?? null,
    };
  });

  // Sort default ranking by unusual market behavior (anomalyScore + turnover boost)
  stocks.sort(
    (a, b) =>
      b.anomalyScore - a.anomalyScore ||
      b.rto - a.rto ||
      b.turnover - a.turnover
  );

  // Category counts
  const categoryCounts: Record<OpportunityCategoryId, number> = {
    all: stocks.length,
    early_momentum: 0,
    volume_breakouts: 0,
    turnover_explosion: 0,
    price_breakout: 0,
    accumulation_like: 0,
    selling_pressure: 0,
    high_rvol: 0,
    high_rto: 0,
    momentum_reversal: 0,
    unusual_activity: 0,
    potential_breakout: 0,
    weakening_momentum: 0,
  };
  for (const st of stocks) {
    const seenCat = new Set<OpportunityCategoryId>();
    for (const sig of st.signals) {
      if (!seenCat.has(sig.category)) {
        seenCat.add(sig.category);
        categoryCounts[sig.category] += 1;
      }
    }
  }

  // Market-wide breadth, turnover & sector indices merge
  const advancers = stocks.filter((s) => s.changePct > 0.01).length;
  const decliners = stocks.filter((s) => s.changePct < -0.01).length;
  const unchanged = stocks.length - advancers - decliners;
  const totalTurnover =
    raw.marketSummary.totalTurnover ?? stocks.reduce((acc, s) => acc + s.turnover, 0);
  const totalVolume =
    raw.marketSummary.totalVolume ?? stocks.reduce((acc, s) => acc + s.volume, 0);
  const totalTransactions =
    raw.marketSummary.totalTransactions ?? stocks.reduce((acc, s) => acc + s.transactions, 0);
  const totalScripsTraded =
    raw.marketSummary.totalScripsTraded ?? stocks.filter((s) => s.volume > 0).length;

  const buyingStocks = stocks.filter((s) => s.directionalPressureScore >= 18);
  const sellingStocks = stocks.filter((s) => s.directionalPressureScore <= -18);
  const buyingTurn = buyingStocks.reduce((a, s) => a + s.turnover, 0);
  const sellingTurn = sellingStocks.reduce((a, s) => a + s.turnover, 0);
  const totalMeasuredTurn = Math.max(1, totalTurnover);
  const buyingPressurePct = round1(clip((buyingTurn / totalMeasuredTurn) * 100, 0, 100));
  const sellingPressurePct = round1(clip((sellingTurn / totalMeasuredTurn) * 100, 0, 100));
  const neutralPressurePct = round1(Math.max(0, 100 - buyingPressurePct - sellingPressurePct));

  const adRatio = decliners > 0 ? round2(advancers / decliners) : advancers > 0 ? 5 : 1;
  const breadthPct = stocks.length > 0 ? round1((advancers / stocks.length) * 100) : 50;

  const nepsePct = raw.nepseIndex?.perChange ?? 0;
  const sentimentScore = round1(
    clip(
      50 +
        nepsePct * 12 +
        (breadthPct - 50) * 0.45 +
        (buyingPressurePct - sellingPressurePct) * 0.35,
      0,
      100
    )
  );
  const sentimentLabel: LiveMarketCommandSummary['sentimentLabel'] =
    sentimentScore >= 65
      ? 'Bullish'
      : sentimentScore >= 53
        ? 'Constructive'
        : sentimentScore >= 42
          ? 'Neutral / Mixed'
          : 'Bearish';

  const sentimentExplanation = `${sentimentLabel} (${sentimentScore.toFixed(0)}/100): NEPSE ${
    nepsePct >= 0 ? '+' : ''
  }${nepsePct.toFixed(2)}% with ${advancers} advancers vs ${decliners} decliners (${adRatio.toFixed(
    2
  )}x A/D ratio) and ${buyingPressurePct.toFixed(0)}% buying-tilted turnover vs ${sellingPressurePct.toFixed(
    0
  )}% selling-tilted turnover.`;

  // Merge official sub-indices + sectorwise turnover + stock breadth + rotation intelligence
  const subIdxMap = new Map(raw.subIndices.map((idx) => [idx.name.toLowerCase(), idx]));
  const sectorSumMap = new Map(raw.sectorSummary.map((s) => [s.sectorName.toLowerCase(), s]));
  const bySectorStocks = new Map<string, LiveStockQuantum[]>();
  for (const s of stocks) {
    const arr = bySectorStocks.get(s.sector) || [];
    arr.push(s);
    bySectorStocks.set(s.sector, arr);
  }

  const findSubIndex = (sectorName: string) => {
    const lower = sectorName.toLowerCase();
    for (const [k, v] of subIdxMap.entries()) {
      if (
        k.includes(lower) ||
        (lower === 'commercial banks' && k.includes('banking')) ||
        (lower === 'hydropower' && k.includes('hydro')) ||
        (lower === 'development banks' && k.includes('development bank')) ||
        (lower === 'manufacturing & processing' && k.includes('manufacturing')) ||
        (lower === 'hotels & tourism' && k.includes('hotel')) ||
        (lower === 'trading & others' && k.includes('trading'))
      ) {
        return v;
      }
    }
    return null;
  };

  const sectorIndices: LiveSectorActivity[] = Array.from(bySectorStocks.entries())
    .map(([sector, list]) => {
      const idxQuote = findSubIndex(sector);
      const secSum = sectorSumMap.get(sector.toLowerCase());
      const turnover = secSum?.turnover ?? list.reduce((acc, s) => acc + s.turnover, 0);
      const volume = secSum?.volume ?? list.reduce((acc, s) => acc + s.volume, 0);
      const transactions =
        secSum?.transactions ?? list.reduce((acc, s) => acc + s.transactions, 0);
      const avgChangePct =
        list.length > 0
          ? round2(list.reduce((acc, s) => acc + s.changePct, 0) / list.length)
          : 0;
      return {
        sector,
        indexValue: idxQuote?.currentValue ?? null,
        indexChange: idxQuote?.change ?? null,
        indexChangePct: idxQuote?.perChange ?? null,
        turnover,
        volume,
        transactions,
        turnoverSharePct: totalTurnover > 0 ? round1((turnover / totalTurnover) * 100) : 0,
        advancers: list.filter((s) => s.changePct > 0.01).length,
        decliners: list.filter((s) => s.changePct < -0.01).length,
        unchanged: list.filter((s) => Math.abs(s.changePct) <= 0.01).length,
        avgChangePct,
      };
    })
    .sort((a, b) => b.turnover - a.turnover);

  const sectorRotations: LiveSectorRotation[] = sectorIndices.map((sec) => {
    const list = bySectorStocks.get(sec.sector) || [];
    const avg5 = hist.sector5dShare.get(sec.sector) ?? null;
    const avg20 = hist.sector20dShare.get(sec.sector) ?? null;
    const delta5 = avg5 !== null ? round1(sec.turnoverSharePct - avg5) : 0;
    const delta20 = avg20 !== null ? round1(sec.turnoverSharePct - avg20) : 0;
    const perf = sec.indexChangePct ?? sec.avgChangePct;
    const totalDec = sec.advancers + sec.decliners;
    const breadthRatio = totalDec > 0 ? round2(sec.advancers / totalDec) : 0.5;

    let rotationPhase: LiveSectorRotation['rotationPhase'] = 'Lagging';
    if (delta5 >= 0.4 && perf >= 0.1) {
      rotationPhase = 'Rotating In (Leading)';
    } else if (delta5 >= 0.4 || (delta20 >= 0.8 && breadthRatio >= 0.5)) {
      rotationPhase = 'Emerging Accumulation';
    } else if (delta5 <= -0.4 && perf < 0.2) {
      rotationPhase = 'Rotating Out (Weakening)';
    } else if (perf >= 0.3 && breadthRatio >= 0.55) {
      rotationPhase = 'Rotating In (Leading)';
    }

    const topLeaders = [...list]
      .sort((a, b) => b.turnover - a.turnover)
      .slice(0, 3)
      .map((s) => ({
        symbol: s.symbol,
        changePct: s.changePct,
        rvol: s.rvol,
        turnover: s.turnover,
      }));

    return {
      sector: sec.sector,
      currentSharePct: sec.turnoverSharePct,
      avg5dSharePct: avg5,
      avg20dSharePct: avg20,
      shareDelta5dPct: delta5,
      shareDelta20dPct: delta20,
      indexChangePct: sec.indexChangePct,
      avgChangePct: sec.avgChangePct,
      breadthRatio,
      turnover: sec.turnover,
      rotationPhase,
      topLeaders,
    };
  });

  // Compute 5-minute market shift summary if multiple pulses exist
  let fiveMinuteShiftSummary =
    'Awaiting multi-minute intraday observations during active trading to quantify 5-minute turnover velocity.';
  if (pulses.length >= 2) {
    const latestP = pulses[pulses.length - 1];
    const fiveAgoIdx = Math.max(0, pulses.length - 6);
    const refP = pulses[fiveAgoIdx];
    const turnDiff = latestP.totalTurnover - refP.totalTurnover;
    const advDiff = latestP.advancers - refP.advancers;
    const activeDeltas = stocks
      .filter((s) => (s.delta5mTurnover ?? 0) > 0)
      .sort((a, b) => (b.delta5mTurnover ?? 0) - (a.delta5mTurnover ?? 0))
      .slice(0, 3);
    const leaderText =
      activeDeltas.length > 0
        ? ` Top active movers: ${activeDeltas
            .map(
              (s) =>
                `${s.symbol} (${(s.delta5mPricePct ?? 0) >= 0 ? '+' : ''}${(
                  s.delta5mPricePct ?? 0
                ).toFixed(2)}%, +${formatCrShort(s.delta5mTurnover ?? 0)})`
            )
            .join(', ')}.`
        : '';
    fiveMinuteShiftSummary = `Over recent observations (${refP.timeLabel} → ${latestP.timeLabel}), turnover moved by +${formatCrShort(
      Math.max(0, turnDiff)
    )} and advancers shifted by ${advDiff >= 0 ? '+' : ''}${advDiff}.${leaderText}`;
  }

  return {
    summary: {
      tradingDate: raw.tradingDate,
      observedAt: raw.observedAt,
      nepseAsOf: raw.nepseAsOf,
      marketStatus: raw.marketStatus,
      dataMode: raw.dataMode,
      sourceName: raw.sourceName,
      sourceLatencyMs: raw.latencyMs,
      pollIntervalMs,
      sessionProgressPct: progress.pct,
      timeNormalized: progress.timeNormalized,
      baselineHorizon,
      baselineWindowLabel: progress.windowLabel,
      nepseIndex: raw.nepseIndex,
      sensitiveIndex: raw.sensitiveIndex,
      floatIndex: raw.floatIndex,
      sensitiveFloatIndex: raw.sensitiveFloatIndex,
      sectorIndices,
      totalTurnover,
      totalVolume,
      totalTransactions,
      totalScripsTraded,
      advancers,
      decliners,
      unchanged,
      adRatio,
      breadthPct,
      buyingPressurePct,
      sellingPressurePct,
      neutralPressurePct,
      sentimentScore,
      sentimentLabel,
      sentimentExplanation,
      fiveMinuteShiftSummary,
      unavailableLimitations: raw.limitations,
      lastError,
    },
    stocks,
    categoryCounts,
    sectorRotations,
  };
}
