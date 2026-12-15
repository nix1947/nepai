import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type {
  AdvancedBacktestComparisonResponse,
  AdvancedBacktestResult,
  AdvancedBacktestStrategyId,
  MarketRegimeStat,
} from '../../src/types/tradeDeskIntel.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import { computeNepseCircuitLimits, round2, roundToNepseTick } from './nepseCostModel.ts';

export const NON_EQUITY_SYMBOL_RE =
  /^(?:[A-Z]{2,8}(?:20)?[89]\d(?:\/\d{2,4})?[A-Z/]*|[A-Z]{1,5}(?:MF|SY|EF|HF|BF|GF|SF|VF|GS|IF)\d+|C30MF|H8020|NMB50|RBBF40|LSH12)$|MF\d+$|DEB\d*$/i;

export interface NepseEquityBenchmarkCurve {
  dates: string[];
  dailyRetPct: number[];
  cumClose: number[];
  dateToIndex: Map<string, number>;
  returnBetweenDates: (entryDate: string, exitDate: string) => number;
  returnOverLookback: (date: string, lookbackSessions: number) => number;
}

const nepseCurveCacheByStore = new WeakMap<
  MarketStore,
  { key: string; curve: NepseEquityBenchmarkCurve }
>();

export function buildNepseEquityBenchmarkCurve(
  store: MarketStore,
  datesInput?: string[]
): NepseEquityBenchmarkCurve {
  const dates = datesInput ?? store.getDates();
  const key = `${dates.length}|${dates[0] ?? ''}|${dates[dates.length - 1] ?? ''}`;
  const cached = nepseCurveCacheByStore.get(store);
  if (cached && cached.key === key) {
    return cached.curve;
  }

  const dailyRetPct: number[] = [];
  const cumClose: number[] = [];
  const dateToIndex = new Map<string, number>();
  let idxLevel = 100;

  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    dateToIndex.set(d, i);
    const rows = store.getDayPrices(d, false);
    let sum = 0;
    let cnt = 0;
    for (const r of rows) {
      if (r.close <= 0 || r.volume <= 0) continue;
      if (NON_EQUITY_SYMBOL_RE.test(r.symbol)) continue;
      const chg =
        typeof r.diff_pct === 'number' && Number.isFinite(r.diff_pct)
          ? r.diff_pct
          : r.prev_close > 0
            ? ((r.close - r.prev_close) / r.prev_close) * 100
            : null;
      if (chg !== null && Number.isFinite(chg) && Math.abs(chg) <= 11) {
        sum += chg;
        cnt += 1;
      }
    }
    const dayRet = cnt > 0 ? sum / cnt : 0;
    idxLevel *= 1 + dayRet / 100;
    dailyRetPct.push(dayRet);
    cumClose.push(idxLevel);
  }

  const returnBetweenDates = (entryDate: string, exitDate: string): number => {
    const i0 = dateToIndex.get(entryDate);
    const i1 = dateToIndex.get(exitDate);
    if (i0 === undefined || i1 === undefined || i1 <= i0 || cumClose[i0] <= 0) return 0;
    return round2(((cumClose[i1] / cumClose[i0]) - 1) * 100);
  };

  const returnOverLookback = (date: string, lookbackSessions: number): number => {
    const i1 = dateToIndex.get(date);
    if (i1 === undefined) return 0;
    const i0 = Math.max(0, i1 - lookbackSessions);
    if (i1 <= i0 || cumClose[i0] <= 0) return 0;
    return ((cumClose[i1] / cumClose[i0]) - 1) * 100;
  };

  const curve: NepseEquityBenchmarkCurve = {
    dates,
    dailyRetPct,
    cumClose,
    dateToIndex,
    returnBetweenDates,
    returnOverLookback,
  };
  nepseCurveCacheByStore.set(store, { key, curve });
  return curve;
}

interface AdvStrategyMeta {
  id: AdvancedBacktestStrategyId;
  name: string;
  description: string;
}

export const ADVANCED_BACKTEST_STRATEGIES: AdvStrategyMeta[] = [
  {
    id: 'orb_high_close',
    name: 'High-Close Momentum & VWAP Thrust',
    description:
      'Long entries holding above VWAP in top 30% of daily range on strong relative volume and positive close.',
  },
  {
    id: 'breakout_20d_rvol',
    name: '20-Day Resistance Breakout + RVOL',
    description:
      'Price breaks prior 20-session high confirmed by relative volume expansion with +10% circuit headroom.',
  },
  {
    id: 'vwap_ema_pullback',
    name: 'Uptrend Pullback to EMA20 / VWAP',
    description:
      'Pullback near EMA20 inside an EMA20 > EMA50 uptrend with positive close recovery.',
  },
  {
    id: 'stealth_accum',
    name: 'Stealth Accumulation / Controlled Volume Churn',
    description:
      'Elevated RVOL (>= 1.6x) paired with tight spread (-0.8%..+2.2%) and upper-half closing strength.',
  },
  {
    id: 'oversold_support_bounce',
    name: 'Oversold RSI Reversal Bounce',
    description:
      'Mean-reversion long when Wilder RSI14 dips <= 35 and reverses green in upper 40% of range.',
  },
  {
    id: 'consolidated_coil_breakout',
    name: 'Consolidated Volatility-Coil Breakout',
    description:
      'ATR5/ATR20 volatility contraction (< 0.85) or prior volume dry-up followed by 1.5x+ RVOL upper breakout.',
  },
  {
    id: 'floorsheet_accum_breakout',
    name: 'Floorsheet Accumulation + Breakout Confluence',
    description:
      'Combines multi-session floorsheet net accumulation (or volume absorption fallback on pre-archive dates) with upper range expansion.',
  },
  {
    id: 'nepse_alpha_outperformer',
    name: 'NEPSE Alpha Outperformer (Upside-Capture RS)',
    description:
      'Targets EMA20 > EMA50 structural leaders with positive 20D/5D RS vs NEPSE, sector tailwind, Up/Down volume >= 1.2x, and strong NEPSE up-day capture entered on quiet low-noise coils.',
  },
  {
    id: 'support_consol_2_3_breakout',
    name: 'Support & Long-Consol 2–3% Breakout (Alpha-Gated)',
    description:
      '35-session tight consolidation base with volume breakout 1.5–4.2% (~2–3% sweet spot) above consolidation VWAP average price, gated by EMA20 > EMA50, RS20 >= 1.5%, Up/Down volume >= 1.2x, and sector tailwind.',
  },
  {
    id: 'accum_explosive_breakout',
    name: 'Accumulation → Explosive Breakout (Optimized)',
    description:
      'Rising support base with green accumulation and Up/Down Vol >= 1.25x, gated to EMA20 > EMA50 pre-surge/early-ignition coils (close <= EMA20*1.045), RS20 >= 1.5%, and positive sector RS.',
  },
  {
    id: 'downtrend_reversal_confirmed',
    name: 'Downtrend → Bullish Reversal (Stage-2 Confirmed)',
    description:
      'Post-drawdown (-17%+) higher-low base (>= 20 sessions) confirmed by EMA20 > EMA50 golden flip, close >= EMA20, RS20 >= 1.0%, and Up/Down Vol >= 1.2x to avoid falling-knife traps.',
  },
  {
    id: 'triple_lock_win_max',
    name: 'Win-Rate Triple-Lock + 50% T1 Ratchet',
    description:
      'Stage-2 EMA20 > EMA50 institutional leaders (Rs 1 Cr+ avg turnover, RS20 >= 2%, RS5 >= -0.5%, Up/Down Vol >= 1.25x, Sector RS >= -0.3%, regime-aware) entered on quiet non-chasing coils near EMA20 with 50% T1 (+4.5%) scale-out and +2.0% net-green breakeven stop ratchet.',
  },
];

export interface AdvancedBacktestInput {
  strategyId?: AdvancedBacktestStrategyId;
  lookbackSessions?: number;
  holdingDays?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  minRvol?: number;
  minTurnoverNpr?: number;
  slippagePct?: number;
  cgtRatePct?: 7.5 | 5;
  initialCapitalNpr?: number;
  maxPositions?: number;
  enableScaleOutLock?: boolean;
  t1ScaleOutPct?: number;
  breakevenFloorPct?: number;
}

interface SimSymbolObs {
  chg: number;
  vol: number;
  turn: number;
  nepseChg: number;
}

interface SimSymbolState {
  closes: number[];
  highs: number[];
  lows: number[];
  volumes: number[];
  turnovers: number[];
  trs: number[];
  recentObs: SimSymbolObs[];
  avgGain14: number | null;
  avgLoss14: number | null;
  ema20: number | null;
  ema50: number | null;
  prevClose: number | null;
}

interface SimOpenPos {
  symbol: string;
  entryDate: string;
  entryIdx: number;
  entryPrice: number;
  shares: number;
  remShares: number;
  buyTotal: number;
  remBuyTotal: number;
  realizedPnlNpr: number;
  stopPrice: number;
  t1Price: number | null;
  targetPrice: number;
  t1Hit: boolean;
  regimeAtEntry: 'Bullish' | 'Sideways' | 'Bearish';
}

function calcRsiStep(
  prevGain: number | null,
  prevLoss: number | null,
  closes: number[]
): { rsi: number | null; avgGain: number | null; avgLoss: number | null } {
  if (closes.length < 15) return { rsi: null, avgGain: null, avgLoss: null };
  if (prevGain === null || prevLoss === null) {
    let g = 0;
    let l = 0;
    for (let i = closes.length - 14; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff > 0) g += diff;
      else l += Math.abs(diff);
    }
    const ag = g / 14;
    const al = l / 14;
    return { rsi: al === 0 ? 100 : round2(100 - 100 / (1 + ag / al)), avgGain: ag, avgLoss: al };
  }
  const diff = closes[closes.length - 1] - closes[closes.length - 2];
  const ag = (prevGain * 13 + (diff > 0 ? diff : 0)) / 14;
  const al = (prevLoss * 13 + (diff < 0 ? Math.abs(diff) : 0)) / 14;
  return { rsi: al === 0 ? 100 : round2(100 - 100 / (1 + ag / al)), avgGain: ag, avgLoss: al };
}

function stepEma(prevEma: number | null, closes: number[], period: number): number | null {
  if (closes.length < period) return null;
  if (prevEma === null) {
    return closes.slice(-period).reduce((a, b) => a + b, 0) / period;
  }
  const k = 2 / (period + 1);
  return closes[closes.length - 1] * k + prevEma * (1 - k);
}

function medianOf(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function runAdvancedWalkForwardBacktest(
  store: MarketStore,
  rawInput: AdvancedBacktestInput,
  floorSheetStore?: FloorSheetStore
): AdvancedBacktestResult {
  const validIds = new Set(ADVANCED_BACKTEST_STRATEGIES.map((s) => s.id));
  const strategyId: AdvancedBacktestStrategyId = validIds.has(rawInput.strategyId as AdvancedBacktestStrategyId)
    ? (rawInput.strategyId as AdvancedBacktestStrategyId)
    : 'consolidated_coil_breakout';
  const strat = ADVANCED_BACKTEST_STRATEGIES.find((s) => s.id === strategyId) ?? ADVANCED_BACKTEST_STRATEGIES[0];

  const lookbackSessions = Math.max(25, Math.min(240, Math.round(Number(rawInput.lookbackSessions) || 80)));
  const isTripleLock = strategyId === 'triple_lock_win_max';
  const holdingDays = Math.max(
    1,
    Math.min(25, Math.round(Number(rawInput.holdingDays) || (isTripleLock ? 15 : 5)))
  );
  const stopLossPct = Math.max(
    1,
    Math.min(18, Number(rawInput.stopLossPct) || (isTripleLock ? 7.0 : 4.0))
  );
  const takeProfitPct = Math.max(
    2,
    Math.min(40, Number(rawInput.takeProfitPct) || (isTripleLock ? 16.0 : 8.5))
  );
  const enableScaleOutLock =
    rawInput.enableScaleOutLock !== undefined
      ? Boolean(rawInput.enableScaleOutLock)
      : isTripleLock;
  const t1ScaleOutPct = Math.max(
    2.5,
    Math.min(takeProfitPct * 0.85, Number(rawInput.t1ScaleOutPct) || (isTripleLock ? 4.5 : 5.0))
  );
  const breakevenFloorPct = Math.max(
    0.5,
    Math.min(t1ScaleOutPct - 0.5, Number(rawInput.breakevenFloorPct) || (isTripleLock ? 2.0 : 1.5))
  );
  const minRvol = Math.max(0.8, Math.min(5, Number(rawInput.minRvol) || 1.3));
  const hasExplicitMinTurnover =
    rawInput.minTurnoverNpr !== undefined && Number.isFinite(Number(rawInput.minTurnoverNpr));
  const minTurnoverNpr = Math.max(200_000, Number(rawInput.minTurnoverNpr) || 2_000_000);
  const alphaMinTurn20Npr = hasExplicitMinTurnover ? minTurnoverNpr : 10_000_000;
  const supMinTurn20Npr = hasExplicitMinTurnover ? minTurnoverNpr : 4_000_000;
  const aeMinTurn20Npr = hasExplicitMinTurnover ? minTurnoverNpr : 5_000_000;
  const drMinTurn20Npr = hasExplicitMinTurnover ? minTurnoverNpr : 3_500_000;
  const tlMinTurn20Npr = hasExplicitMinTurnover ? minTurnoverNpr : 10_000_000;
  const rawSlip = Number(rawInput.slippagePct);
  const slippagePct = Math.max(0, Math.min(1.5, Number.isFinite(rawSlip) ? rawSlip : 0.15));
  const cgtRatePct: 7.5 | 5 = rawInput.cgtRatePct === 5 ? 5 : 7.5;
  const initialCapitalNpr = Math.max(50_000, Math.min(50_000_000, Number(rawInput.initialCapitalNpr) || 500_000));
  const maxPositions = Math.max(1, Math.min(12, Math.round(Number(rawInput.maxPositions) || 5)));

  const allDates = store.getDates();
  if (allDates.length < 15) {
    return {
      strategyId: strat.id,
      strategyName: strat.name,
      description: strat.description,
      evaluatedFrom: allDates[0] ?? '',
      evaluatedTo: allDates[allDates.length - 1] ?? '',
      sessionsEvaluated: 0,
      totalTrades: 0,
      winRatePct: 0,
      beatNepseWinRatePct: 0,
      hugeMarginBeatRatePct: 0,
      avgWinPct: 0,
      avgLossPct: 0,
      avgNetReturnPct: 0,
      avgAlphaVsNepsePct: 0,
      medianAlphaVsNepsePct: 0,
      benchmarkAvgReturnPct: 0,
      benchmarkTotalReturnPct: 0,
      profitFactor: 0,
      totalNetReturnPct: 0,
      endingEquityNpr: initialCapitalNpr,
      maxDrawdownPct: 0,
      sharpeLikeRatio: null,
      falseBreakoutRatePct: 0,
      stopLossHitRatePct: 0,
      targetHitRatePct: 0,
      avgHoldingDays: 0,
      uptrendWindowStats: {
        trades: 0,
        rawWinRatePct: 0,
        beatNepseWinRatePct: 0,
        hugeMarginBeatRatePct: 0,
        avgNetReturnPct: 0,
        avgBenchmarkReturnPct: 0,
        avgAlphaVsNepsePct: 0,
      },
      inSampleStats: {
        from: '',
        to: '',
        trades: 0,
        winRatePct: 0,
        beatNepseWinRatePct: 0,
        hugeMarginBeatRatePct: 0,
        avgNetReturnPct: 0,
        avgAlphaVsNepsePct: 0,
        totalNetReturnPct: 0,
      },
      outOfSampleStats: {
        from: '',
        to: '',
        trades: 0,
        winRatePct: 0,
        beatNepseWinRatePct: 0,
        hugeMarginBeatRatePct: 0,
        avgNetReturnPct: 0,
        avgAlphaVsNepsePct: 0,
        totalNetReturnPct: 0,
      },
      regimePerformance: [
        { regime: 'Bullish', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0, beatNepseWinRatePct: 0, avgAlphaVsNepsePct: 0 },
        { regime: 'Sideways', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0, beatNepseWinRatePct: 0, avgAlphaVsNepsePct: 0 },
        { regime: 'Bearish', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0, beatNepseWinRatePct: 0, avgAlphaVsNepsePct: 0 },
      ],
      equityCurve: [],
      trades: [],
      caveats: ['Insufficient archived historical trading sessions (< 15) for walk-forward simulation.'],
    };
  }

  const benchmarkCurve = buildNepseEquityBenchmarkCurve(store, allDates);

  const warmupNeeded = Math.min(30, Math.max(10, Math.floor(allDates.length / 3)));
  const startIdx = Math.max(warmupNeeded, allDates.length - lookbackSessions);
  const warmupStartIdx = Math.max(0, startIdx - 55);
  const simDates = allDates.slice(warmupStartIdx);
  const evalOffset = startIdx - warmupStartIdx;
  const evalDates = simDates.slice(evalOffset);
  const splitIdx = evalOffset + Math.max(5, Math.floor(evalDates.length * 0.55));
  const splitDate = simDates[splitIdx] ?? simDates[simDates.length - 1];

  const evalFirstDate = evalDates[0] ?? simDates[0];
  const evalBaseGlobalIdx = benchmarkCurve.dateToIndex.get(evalFirstDate) ?? 0;
  const benchBaseLevel = evalBaseGlobalIdx > 0 ? benchmarkCurve.cumClose[evalBaseGlobalIdx - 1] : 100;

  // Optional causal floorsheet lookup for dates present in FloorSheetStore
  const fsNasByDateSym = new Map<string, number>();
  let floorsheetBackedDates = 0;
  if (floorSheetStore && strategyId === 'floorsheet_accum_breakout') {
    const availFs = new Set(floorSheetStore.getAvailableDates());
    const overlapping = simDates.filter((d) => availFs.has(d));
    floorsheetBackedDates = overlapping.length;
    if (overlapping.length > 0) {
      const summaries = floorSheetStore.repo.getStockSummariesForDates(overlapping);
      for (const [d, bucket] of summaries.entries()) {
        for (const row of bucket.rows) {
          fsNasByDateSym.set(`${d}::${row.symbol.toUpperCase()}`, row.metrics.nas);
        }
      }
    }
  }

  const states = new Map<string, SimSymbolState>();
  const openPositions = new Map<string, SimOpenPos>();
  const trades: AdvancedBacktestResult['trades'] = [];

  let cash = initialCapitalNpr;
  let peakEquity = initialCapitalNpr;
  let maxDd = 0;
  const equityCurve: AdvancedBacktestResult['equityCurve'] = [];
  const dailyReturns: number[] = [];
  const marketEqReturns: number[] = [];
  let prevEquity = initialCapitalNpr;
  const cgtRate = cgtRatePct / 100;

  for (let i = 0; i < simDates.length; i++) {
    const date = simDates[i];
    const dayRows = store.getDayPrices(date, false);
    const rowMap = new Map<string, PriceRow>();
    for (const r of dayRows) {
      if (r.close > 0) rowMap.set(r.symbol, r);
    }

    const globalIdx = benchmarkCurve.dateToIndex.get(date);
    const equalWeightDayRet =
      globalIdx !== undefined ? benchmarkCurve.dailyRetPct[globalIdx] ?? 0 : 0;

    // Causal regime BEFORE updating with today's return
    const prior10 = marketEqReturns.slice(-10);
    const cum10 = prior10.reduce((a, b) => a + b, 0);
    const currentRegime: 'Bullish' | 'Sideways' | 'Bearish' =
      prior10.length < 4 ? 'Sideways' : cum10 >= 2.2 ? 'Bullish' : cum10 <= -2.2 ? 'Bearish' : 'Sideways';
    marketEqReturns.push(equalWeightDayRet);

    const isSimPeriod = i >= evalOffset;

    // 1. Exits & optional 50% T1 Scale-Out + Breakeven Ratchet on open positions
    if (isSimPeriod) {
      for (const [sym, pos] of Array.from(openPositions.entries())) {
        const bar = rowMap.get(sym);
        if (!bar) continue;

        if (
          enableScaleOutLock &&
          pos.t1Price !== null &&
          !pos.t1Hit &&
          bar.high >= pos.t1Price &&
          (bar.low <= 0 || bar.low > pos.stopPrice) &&
          pos.remShares >= 20
        ) {
          const sellSh = Math.floor(pos.remShares / 2 / 10) * 10;
          if (sellSh >= 10 && pos.remShares - sellSh >= 10) {
            const partBuy = pos.buyTotal * (sellSh / pos.shares);
            const t1Exec = roundToNepseTick(bar.open >= pos.t1Price ? bar.open : pos.t1Price);
            const s1 = calcNepseSellProceeds(sellSh, t1Exec, partBuy, slippagePct, cgtRate);
            cash += s1.netReceivable;
            pos.realizedPnlNpr += s1.netProfit;
            pos.remShares -= sellSh;
            pos.remBuyTotal -= partBuy;
            pos.t1Hit = true;
            pos.stopPrice = Math.max(
              pos.stopPrice,
              roundToNepseTick(pos.entryPrice * (1 + breakevenFloorPct / 100))
            );
          }
        }

        let exitPrice: number | null = null;
        let exitReason: string | null = null;
        if (bar.low > 0 && bar.low <= pos.stopPrice) {
          exitPrice = bar.open > 0 && bar.open < pos.stopPrice ? bar.open : pos.stopPrice;
          exitReason = pos.t1Hit ? 'T1 Lock + BE Trail' : 'Stop Loss';
        } else if (bar.high >= pos.targetPrice) {
          exitPrice = bar.open >= pos.targetPrice ? bar.open : pos.targetPrice;
          exitReason = pos.t1Hit ? 'T1 + T2 Full Exit' : 'Take Profit';
        } else if (i - pos.entryIdx >= holdingDays) {
          exitPrice = bar.close;
          exitReason = pos.t1Hit ? 'T1 + Time Exit' : 'Time Exit';
        }

        if (exitPrice !== null && exitReason) {
          const cleanExit = roundToNepseTick(exitPrice);
          const sell = calcNepseSellProceeds(
            pos.remShares,
            cleanExit,
            pos.remBuyTotal,
            slippagePct,
            cgtRate
          );
          cash += sell.netReceivable;
          const totalNetProfit = pos.realizedPnlNpr + sell.netProfit;
          const netRetPct = pos.buyTotal > 0 ? round2((totalNetProfit / pos.buyTotal) * 100) : 0;
          const nepseRetPct = benchmarkCurve.returnBetweenDates(pos.entryDate, date);
          const alphaPct = round2(netRetPct - nepseRetPct);
          trades.push({
            symbol: sym,
            entryDate: pos.entryDate,
            exitDate: date,
            holdingDays: Math.max(1, i - pos.entryIdx),
            entryPrice: pos.entryPrice,
            exitPrice: cleanExit,
            shares: pos.shares,
            netReturnPct: netRetPct,
            nepseReturnPct: nepseRetPct,
            alphaVsNepsePct: alphaPct,
            beatNepse: netRetPct > nepseRetPct,
            hugeMarginBeat: alphaPct >= 5.0,
            netPnlNpr: round2(totalNetProfit),
            exitReason,
            regimeAtEntry: pos.regimeAtEntry,
          });
          openPositions.delete(sym);
        }
      }
    }

    // 2a. Update causal rolling state & collect sector 20D return stats
    const nepseRet20 = benchmarkCurve.returnOverLookback(date, 20);
    const nepseRet10 = benchmarkCurve.returnOverLookback(date, 10);
    const nepseRet5 = benchmarkCurve.returnOverLookback(date, 5);
    const sectorRet20Sums = new Map<string, { sum: number; count: number }>();

    interface PreparedRowFeatures {
      row: PriceRow;
      st: SimSymbolState;
      rvol: number;
      priorHigh20: number | null;
      priorEma20: number | null;
      priorEma50: number | null;
      vcr: number | null;
      hadDryUp: boolean;
      prevCloseRef: number;
      rsi: number | null;
      chg: number;
      ret20: number | null;
      ret5: number | null;
      rs20: number | null;
      rs5: number | null;
      avgTurn20: number;
      turnAccel: number;
      upDownVol20: number;
      avgAbsMove20: number;
      upCapture: number;
      consol35RangePct: number | null;
      consol35AvgPrice: number | null;
      distFromConsol35AvgPct: number | null;
      consol35Low: number | null;
      accumRisingSupportOk: boolean;
      accumBaseRangePct: number | null;
      reversalMatureBaseOk: boolean;
      reversalDrawdownPct: number;
    }

    const prepared: PreparedRowFeatures[] = [];

    for (const r of dayRows) {
      if (r.close <= 0 || r.volume <= 0) continue;
      if (NON_EQUITY_SYMBOL_RE.test(r.symbol)) continue;

      let st = states.get(r.symbol);
      if (!st) {
        st = {
          closes: [],
          highs: [],
          lows: [],
          volumes: [],
          turnovers: [],
          trs: [],
          recentObs: [],
          avgGain14: null,
          avgLoss14: null,
          ema20: null,
          ema50: null,
          prevClose: null,
        };
        states.set(r.symbol, st);
      }

      const priorVols = st.volumes.slice(-20);
      const avg20Vol =
        priorVols.length >= 5 ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length : r.volume;
      const priorHigh20 = st.highs.length >= 10 ? Math.max(...st.highs.slice(-20)) : null;
      const priorEma20 = st.ema20;
      const priorEma50 = st.ema50;
      const priorTr5 = st.trs.length >= 5 ? st.trs.slice(-5).reduce((a, b) => a + b, 0) / 5 : null;
      const priorTr20 =
        st.trs.length >= 15
          ? st.trs.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, st.trs.length)
          : null;
      const vcr = priorTr5 !== null && priorTr20 !== null && priorTr20 > 0 ? priorTr5 / priorTr20 : null;
      const prior3VolAvg =
        st.volumes.length >= 4
          ? st.volumes.slice(-3).reduce((a, b) => a + b, 0) / 3
          : null;
      const hadDryUp = prior3VolAvg !== null && avg20Vol > 0 ? prior3VolAvg / avg20Vol <= 0.78 : false;

      const rvol = avg20Vol > 0 ? round2(r.volume / avg20Vol) : 1;
      const prevCloseRef = st.prevClose ?? (r.prev_close > 0 ? r.prev_close : r.close);
      const trToday = Math.max(
        r.high - r.low,
        Math.abs(r.high - prevCloseRef),
        Math.abs(r.low - prevCloseRef)
      );
      const chg = r.diff_pct ?? (prevCloseRef > 0 ? ((r.close - prevCloseRef) / prevCloseRef) * 100 : 0);

      // Compute causal prior 35-session consolidation, rising-support, and downtrend-curl metrics BEFORE pushing today's bar
      let consol35RangePct: number | null = null;
      let consol35AvgPrice: number | null = null;
      let distFromConsol35AvgPct: number | null = null;
      let consol35Low: number | null = null;
      if (st.closes.length >= 25) {
        const cLen = Math.min(35, st.closes.length);
        const cHighs = st.highs.slice(-cLen);
        const cLows = st.lows.slice(-cLen);
        const cCloses = st.closes.slice(-cLen);
        const cVols = st.volumes.slice(-cLen);
        const cTurns = st.turnovers.slice(-cLen);
        const cHi = Math.max(...cHighs);
        const cLo = Math.min(...cLows);
        if (cLo > 0) {
          consol35Low = cLo;
          consol35RangePct = ((cHi - cLo) / cLo) * 100;
          const vSum = cVols.reduce((a, b) => a + b, 0);
          const tSum = cTurns.reduce((a, b) => a + b, 0);
          const avgP =
            vSum > 0
              ? tSum / vSum
              : cCloses.reduce((a, b) => a + b, 0) / Math.max(1, cCloses.length);
          if (avgP > 0) {
            consol35AvgPrice = avgP;
            distFromConsol35AvgPct = ((r.close - avgP) / avgP) * 100;
          }
        }
      }

      let accumRisingSupportOk = false;
      let accumBaseRangePct: number | null = null;
      if (st.closes.length >= 24) {
        const bLen = Math.min(45, st.closes.length);
        const bLows = st.lows.slice(-bLen);
        const bHighs = st.highs.slice(-bLen);
        const third = Math.floor(bLen / 3);
        if (third >= 5) {
          const l1 = Math.min(...bLows.slice(0, third));
          const l2 = Math.min(...bLows.slice(third, third * 2));
          const l3 = Math.min(...bLows.slice(third * 2));
          const bLo = Math.min(...bLows);
          const bHi = Math.max(...bHighs);
          if (bLo > 0) {
            accumBaseRangePct = ((bHi - bLo) / bLo) * 100;
            if (l1 > 0 && l2 >= l1 * 0.975 && l3 >= l2 * 0.99 && l3 >= l1 * 1.008) {
              accumRisingSupportOk = true;
            }
          }
        }
      }

      let reversalMatureBaseOk = false;
      let reversalDrawdownPct = 0;
      if (st.highs.length >= 30) {
        const wLen = Math.min(80, st.highs.length);
        const wHighs = st.highs.slice(-wLen);
        const wLows = st.lows.slice(-wLen);
        let peakIdx = 0;
        let peakVal = -1;
        const peakLimit = Math.max(6, wLen - 18);
        for (let k = 0; k < peakLimit; k++) {
          if (wHighs[k] > peakVal) {
            peakVal = wHighs[k];
            peakIdx = k;
          }
        }
        let troughIdx = peakIdx;
        let troughVal = Infinity;
        for (let k = peakIdx + 1; k < wLen; k++) {
          if (wLows[k] > 0 && wLows[k] < troughVal) {
            troughVal = wLows[k];
            troughIdx = k;
          }
        }
        if (peakVal > 0 && Number.isFinite(troughVal) && troughVal > 0) {
          reversalDrawdownPct = ((peakVal - troughVal) / peakVal) * 100;
          const barsSinceTrough = wLen - troughIdx;
          const postLows = wLows.slice(troughIdx + 1);
          const recentLow = postLows.length >= 4 ? Math.min(...postLows.slice(-Math.min(8, postLows.length))) : 0;
          if (
            reversalDrawdownPct >= 17 &&
            troughIdx - peakIdx >= 6 &&
            barsSinceTrough >= 18 &&
            r.close >= troughVal * 1.02 &&
            recentLow >= troughVal * 1.005
          ) {
            reversalMatureBaseOk = true;
          }
        }
      }

      st.closes.push(r.close);
      st.highs.push(r.high > 0 ? r.high : r.close);
      st.lows.push(r.low > 0 ? r.low : r.close);
      st.volumes.push(r.volume);
      st.turnovers.push(r.turnover > 0 ? r.turnover : r.close * r.volume);
      st.trs.push(trToday);
      st.recentObs.push({
        chg,
        vol: r.volume,
        turn: r.turnover > 0 ? r.turnover : r.close * r.volume,
        nepseChg: equalWeightDayRet,
      });
      if (st.closes.length > 80) {
        st.closes.shift();
        st.highs.shift();
        st.lows.shift();
        st.volumes.shift();
        st.turnovers.shift();
        st.trs.shift();
      }
      if (st.recentObs.length > 25) {
        st.recentObs.shift();
      }

      const rsiRes = calcRsiStep(st.avgGain14, st.avgLoss14, st.closes);
      st.avgGain14 = rsiRes.avgGain;
      st.avgLoss14 = rsiRes.avgLoss;
      st.ema20 = stepEma(st.ema20, st.closes, 20);
      st.ema50 = stepEma(st.ema50, st.closes, 50);

      const ret20 =
        st.closes.length >= 21 && st.closes[st.closes.length - 21] > 0
          ? ((r.close - st.closes[st.closes.length - 21]) / st.closes[st.closes.length - 21]) * 100
          : null;
      const ret5 =
        st.closes.length >= 6 && st.closes[st.closes.length - 6] > 0
          ? ((r.close - st.closes[st.closes.length - 6]) / st.closes[st.closes.length - 6]) * 100
          : null;
      const rs20 = ret20 !== null ? ret20 - nepseRet20 : null;
      const rs5 = ret5 !== null ? ret5 - nepseRet5 : null;

      const symSector = getNepseSector(r.symbol, r.name);
      if (ret20 !== null && symSector && st.turnovers.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, st.turnovers.length) >= 1_500_000) {
        const bucket = sectorRet20Sums.get(symSector) ?? { sum: 0, count: 0 };
        bucket.sum += ret20;
        bucket.count += 1;
        sectorRet20Sums.set(symSector, bucket);
      }

      const last20Obs = st.recentObs.slice(-20);
      let upVol = 0;
      let downVol = 0;
      let absMoveSum = 0;
      let upDaysNepseSum = 0;
      let upDaysSymSum = 0;
      let upDaysCnt = 0;
      for (const o of last20Obs) {
        if (o.chg > 0.1) upVol += o.vol;
        else if (o.chg < -0.1) downVol += o.vol;
        absMoveSum += Math.abs(o.chg);
        if (o.nepseChg > 0.25) {
          upDaysNepseSum += o.nepseChg;
          upDaysSymSum += o.chg;
          upDaysCnt += 1;
        }
      }
      const upDownVol20 = last20Obs.length >= 10 ? upVol / Math.max(1, downVol) : 1;
      const avgAbsMove20 = last20Obs.length > 0 ? absMoveSum / last20Obs.length : 0;
      const upCapture = upDaysCnt >= 3 ? upDaysSymSum / Math.max(0.5, upDaysNepseSum) : 1.0;

      const t20Arr = st.turnovers.slice(-20);
      const t5Arr = st.turnovers.slice(-5);
      const avgTurn20 = t20Arr.length > 0 ? t20Arr.reduce((a, b) => a + b, 0) / t20Arr.length : r.turnover;
      const avgTurn5 = t5Arr.length > 0 ? t5Arr.reduce((a, b) => a + b, 0) / t5Arr.length : r.turnover;
      const turnAccel = avgTurn20 > 0 ? avgTurn5 / avgTurn20 : 1;

      prepared.push({
        row: r,
        st,
        rvol,
        priorHigh20,
        priorEma20,
        priorEma50,
        vcr,
        hadDryUp,
        prevCloseRef,
        rsi: rsiRes.rsi,
        chg,
        ret20,
        ret5,
        rs20,
        rs5,
        avgTurn20,
        turnAccel,
        upDownVol20,
        avgAbsMove20,
        upCapture,
        consol35RangePct,
        consol35AvgPrice,
        distFromConsol35AvgPct,
        consol35Low,
        accumRisingSupportOk,
        accumBaseRangePct,
        reversalMatureBaseOk,
        reversalDrawdownPct,
      });
    }

    // 2b. Scan causal entries
    const candidates: Array<{ row: PriceRow; score: number }> = [];
    for (const p of prepared) {
      const r = p.row;
      const st = p.st;

      if (!isSimPeriod || openPositions.has(r.symbol)) {
        st.prevClose = r.close;
        continue;
      }

      const usesAvgTurnGate =
        strategyId === 'nepse_alpha_outperformer' ||
        strategyId === 'support_consol_2_3_breakout' ||
        strategyId === 'accum_explosive_breakout' ||
        strategyId === 'downtrend_reversal_confirmed' ||
        strategyId === 'triple_lock_win_max';
      if (!usesAvgTurnGate && r.turnover < minTurnoverNpr) {
        st.prevClose = r.close;
        continue;
      }

      const prevClose = r.prev_close > 0 ? r.prev_close : p.prevCloseRef;
      const { upperCircuit } = computeNepseCircuitLimits(prevClose);
      if (upperCircuit > 0 && r.close >= upperCircuit * 0.992) {
        st.prevClose = r.close;
        continue;
      }

      const chg = p.chg;
      const range = Math.max(0.01, r.high - r.low);
      const closePos = ((r.close - r.low) / range) * 100;
      const vwap = r.vwap && r.vwap > 0 ? r.vwap : r.close;

      let matched = false;
      let rankScore = 0;

      if (strategyId === 'orb_high_close') {
        if (p.rvol >= minRvol && chg >= 1.5 && closePos >= 70 && r.close >= vwap) {
          matched = true;
          rankScore = p.rvol * 20 + chg * 5 + closePos * 0.3;
        }
      } else if (strategyId === 'breakout_20d_rvol') {
        if (
          p.priorHigh20 !== null &&
          r.close >= p.priorHigh20 * 0.995 &&
          p.rvol >= minRvol &&
          closePos >= 65 &&
          chg > 0.5
        ) {
          matched = true;
          rankScore = p.rvol * 22 + chg * 4;
        }
      } else if (strategyId === 'vwap_ema_pullback') {
        if (
          p.priorEma20 !== null &&
          p.priorEma50 !== null &&
          p.priorEma20 > p.priorEma50 &&
          r.close >= p.priorEma50 &&
          Math.abs((r.close - p.priorEma20) / p.priorEma20) <= 0.025 &&
          r.close >= r.open &&
          closePos >= 58 &&
          p.rvol >= Math.max(0.95, minRvol * 0.8)
        ) {
          matched = true;
          rankScore = closePos * 0.5 + p.rvol * 15;
        }
      } else if (strategyId === 'stealth_accum') {
        if (p.rvol >= Math.max(1.5, minRvol) && chg >= -0.8 && chg <= 2.2 && closePos >= 60) {
          matched = true;
          rankScore = p.rvol * 25 + closePos * 0.25;
        }
      } else if (strategyId === 'oversold_support_bounce') {
        if (
          p.rsi !== null &&
          p.rsi <= 35 &&
          r.close > r.open &&
          closePos >= 60 &&
          p.rvol >= Math.max(1.0, minRvol * 0.8)
        ) {
          matched = true;
          rankScore = (40 - p.rsi) * 2 + p.rvol * 15;
        }
      } else if (strategyId === 'consolidated_coil_breakout') {
        const coiled = (p.vcr !== null && p.vcr <= 0.88) || p.hadDryUp;
        if (
          coiled &&
          p.rvol >= Math.max(1.4, minRvol) &&
          chg >= 1.2 &&
          closePos >= 65 &&
          (p.priorHigh20 === null || r.close >= p.priorHigh20 * 0.975)
        ) {
          matched = true;
          rankScore = p.rvol * 22 + (p.hadDryUp ? 20 : 0) + (p.vcr ? (1 - p.vcr) * 35 : 0);
        }
      } else if (strategyId === 'floorsheet_accum_breakout') {
        const fsNas = fsNasByDateSym.get(`${date}::${r.symbol.toUpperCase()}`);
        const hasFsAccum =
          fsNas !== undefined ? fsNas >= 60 : p.rvol >= 1.65 && chg >= -0.3 && chg <= 3.0 && closePos >= 62;
        if (hasFsAccum && closePos >= 60 && p.rvol >= Math.max(1.1, minRvol * 0.85)) {
          matched = true;
          rankScore = (fsNas ?? 62) + p.rvol * 18 + closePos * 0.2;
        }
      } else if (strategyId === 'nepse_alpha_outperformer') {
        const symSector = getNepseSector(r.symbol, r.name);
        const secBucket = symSector ? sectorRet20Sums.get(symSector) : undefined;
        const sectorRs20 =
          secBucket && secBucket.count > 0 ? secBucket.sum / secBucket.count - nepseRet20 : 0;
        const ema20Now = st.ema20;
        const ema50Now = st.ema50;
        if (
          ema20Now !== null &&
          ema50Now !== null &&
          ema20Now > ema50Now &&
          r.close >= ema20Now * 0.975 &&
          r.close <= ema20Now * 1.045 &&
          p.rs20 !== null &&
          p.rs20 >= 2.0 &&
          p.rs5 !== null &&
          p.rs5 >= -0.5 &&
          sectorRs20 >= -0.5 &&
          p.upDownVol20 >= 1.2 &&
          p.avgTurn20 >= alphaMinTurn20Npr &&
          p.avgAbsMove20 <= 1.75 &&
          chg >= -2.0 &&
          chg <= 3.0
        ) {
          matched = true;
          const capBoost = Math.max(0.5, Math.min(2.5, p.upCapture)) * 28;
          const rsBoost = Math.min(40, p.rs20 * 1.8 + p.rs5 * 1.4);
          const udvBoost = Math.min(25, (p.upDownVol20 - 1.0) * 16);
          const turnBoost = Math.min(18, Math.max(0, (p.turnAccel - 0.8) * 14));
          const liqBoost = Math.max(0, Math.log10(Math.max(1e6, p.avgTurn20) / 1e6)) * 6;
          rankScore = capBoost + rsBoost + udvBoost + turnBoost + liqBoost;
        }
      } else if (strategyId === 'support_consol_2_3_breakout') {
        const symSector = getNepseSector(r.symbol, r.name);
        const secBucket = symSector ? sectorRet20Sums.get(symSector) : undefined;
        const sectorRs20 =
          secBucket && secBucket.count > 0 ? secBucket.sum / secBucket.count - nepseRet20 : 0;
        const ema20Now = st.ema20;
        const ema50Now = st.ema50;
        if (
          p.consol35RangePct !== null &&
          p.consol35RangePct <= 24 &&
          p.distFromConsol35AvgPct !== null &&
          p.distFromConsol35AvgPct >= 1.5 &&
          p.distFromConsol35AvgPct <= 4.2 &&
          p.rvol >= Math.max(1.25, minRvol * 0.95) &&
          chg > 0.3 &&
          closePos >= 55 &&
          ema20Now !== null &&
          ema50Now !== null &&
          ema20Now > ema50Now &&
          r.close >= ema20Now &&
          p.rs20 !== null &&
          p.rs20 >= 1.5 &&
          p.upDownVol20 >= 1.2 &&
          sectorRs20 >= -0.5 &&
          p.avgTurn20 >= supMinTurn20Npr
        ) {
          matched = true;
          const sweetSpotBonus =
            p.distFromConsol35AvgPct >= 2.0 && p.distFromConsol35AvgPct <= 3.2 ? 12 : 0;
          rankScore =
            p.rs20 * 4 +
            p.upDownVol20 * 18 +
            Math.max(0.5, Math.min(2.5, p.upCapture)) * 20 +
            p.rvol * 10 +
            sweetSpotBonus;
        }
      } else if (strategyId === 'accum_explosive_breakout') {
        const symSector = getNepseSector(r.symbol, r.name);
        const secBucket = symSector ? sectorRet20Sums.get(symSector) : undefined;
        const sectorRs20 =
          secBucket && secBucket.count > 0 ? secBucket.sum / secBucket.count - nepseRet20 : 0;
        const ema20Now = st.ema20;
        const ema50Now = st.ema50;
        if (
          p.accumRisingSupportOk &&
          p.accumBaseRangePct !== null &&
          p.accumBaseRangePct <= 28 &&
          ema20Now !== null &&
          ema50Now !== null &&
          ema20Now > ema50Now &&
          r.close >= ema20Now &&
          r.close <= ema20Now * 1.045 &&
          p.rs20 !== null &&
          p.rs20 >= 1.5 &&
          p.upDownVol20 >= 1.25 &&
          sectorRs20 >= -0.5 &&
          p.rvol >= 1.05 &&
          p.avgTurn20 >= aeMinTurn20Npr
        ) {
          matched = true;
          rankScore =
            55 +
            p.rs20 * 3 +
            Math.max(0.5, Math.min(2.5, p.upCapture)) * 18 +
            p.upDownVol20 * 14 +
            p.rvol * 8;
        }
      } else if (strategyId === 'downtrend_reversal_confirmed') {
        const ema20Now = st.ema20;
        const ema50Now = st.ema50;
        if (
          p.reversalMatureBaseOk &&
          ema20Now !== null &&
          ema50Now !== null &&
          ema20Now > ema50Now &&
          r.close >= ema20Now &&
          p.rs20 !== null &&
          p.rs20 >= 1.0 &&
          p.upDownVol20 >= 1.2 &&
          p.avgTurn20 >= drMinTurn20Npr
        ) {
          matched = true;
          rankScore =
            40 +
            p.rs20 * 4 +
            p.upDownVol20 * 15 +
            Math.max(0.5, Math.min(2.5, p.upCapture)) * 12 +
            p.reversalDrawdownPct * 0.4;
        }
      } else if (strategyId === 'triple_lock_win_max') {
        const symSector = getNepseSector(r.symbol, r.name);
        const secBucket = symSector ? sectorRet20Sums.get(symSector) : undefined;
        const sectorRs20 =
          secBucket && secBucket.count > 0 ? secBucket.sum / secBucket.count - nepseRet20 : 0;
        const ema20Now = st.ema20;
        const ema50Now = st.ema50;
        const regimeOk =
          nepseRet10 > -2.0 ||
          (p.rs20 !== null && p.rs20 >= 4.5 && p.rs5 !== null && p.rs5 >= 1.0);
        if (
          regimeOk &&
          ema20Now !== null &&
          ema50Now !== null &&
          ema20Now > ema50Now &&
          r.close >= ema20Now * 0.975 &&
          r.close <= ema20Now * 1.045 &&
          p.rs20 !== null &&
          p.rs20 >= 2.0 &&
          p.rs5 !== null &&
          p.rs5 >= -0.5 &&
          sectorRs20 >= -0.3 &&
          p.upDownVol20 >= 1.25 &&
          p.avgTurn20 >= tlMinTurn20Npr &&
          p.turnAccel >= 0.8 &&
          p.avgAbsMove20 <= 1.75 &&
          chg >= -2.0 &&
          chg <= 3.0
        ) {
          matched = true;
          rankScore =
            Math.max(0.5, Math.min(2.5, p.upCapture)) * 28 +
            Math.min(40, p.rs20 * 1.8 + p.rs5 * 1.4) +
            Math.min(25, (p.upDownVol20 - 1.0) * 16) +
            Math.min(18, Math.max(0, (p.turnAccel - 0.8) * 14)) +
            Math.max(0, Math.log10(Math.max(1e6, p.avgTurn20) / 1e6)) * 6;
        }
      }

      if (matched) {
        candidates.push({ row: r, score: rankScore });
      }
      st.prevClose = r.close;
    }

    // 3. Allocate new entries
    if (isSimPeriod && openPositions.size < maxPositions && candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score || b.row.turnover - a.row.turnover);
      const slotsOpen = maxPositions - openPositions.size;
      for (const c of candidates.slice(0, slotsOpen)) {
        const targetAlloc = Math.min(cash * 0.98, initialCapitalNpr / maxPositions);
        const entryPrice = roundToNepseTick(c.row.close);
        if (entryPrice <= 0 || targetAlloc < entryPrice * 10) continue;
        const shares = Math.floor(targetAlloc / (entryPrice * (1 + slippagePct / 100)) / 10) * 10;
        if (shares < 10) continue;
        const buy = calcNepseBuyCost(shares, entryPrice, slippagePct);
        if (buy.total > cash) continue;
        cash -= buy.total;
        openPositions.set(c.row.symbol, {
          symbol: c.row.symbol,
          entryDate: date,
          entryIdx: i,
          entryPrice,
          shares,
          remShares: shares,
          buyTotal: buy.total,
          remBuyTotal: buy.total,
          realizedPnlNpr: 0,
          stopPrice: roundToNepseTick(entryPrice * (1 - stopLossPct / 100)),
          t1Price: enableScaleOutLock ? roundToNepseTick(entryPrice * (1 + t1ScaleOutPct / 100)) : null,
          targetPrice: roundToNepseTick(entryPrice * (1 + takeProfitPct / 100)),
          t1Hit: false,
          regimeAtEntry: currentRegime,
        });
      }
    }

    // 4. Mark equity
    if (isSimPeriod) {
      let openVal = 0;
      for (const pos of openPositions.values()) {
        const cur = rowMap.get(pos.symbol)?.close ?? pos.entryPrice;
        const est = calcNepseSellProceeds(pos.remShares, cur, pos.remBuyTotal, slippagePct, cgtRate);
        openVal += est.netReceivable;
      }
      const equity = round2(cash + openVal);
      if (equity > peakEquity) peakEquity = equity;
      const ddPct = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
      if (ddPct > maxDd) maxDd = ddPct;
      if (prevEquity > 0) dailyReturns.push((equity - prevEquity) / prevEquity);
      prevEquity = equity;
      const gIdx = benchmarkCurve.dateToIndex.get(date);
      const benchLvl = gIdx !== undefined ? benchmarkCurve.cumClose[gIdx] ?? benchBaseLevel : benchBaseLevel;
      const benchmarkEquityNpr =
        benchBaseLevel > 0 ? round2(initialCapitalNpr * (benchLvl / benchBaseLevel)) : initialCapitalNpr;
      equityCurve.push({ date, equityNpr: equity, drawdownPct: ddPct, benchmarkEquityNpr });
    }
  }

  // Close remaining open positions at final session
  const finalDate = simDates[simDates.length - 1];
  const finalRows = new Map(store.getDayPrices(finalDate, false).map((r) => [r.symbol, r]));
  for (const [sym, pos] of openPositions.entries()) {
    const exitPrice = roundToNepseTick(finalRows.get(sym)?.close ?? pos.entryPrice);
    const sell = calcNepseSellProceeds(pos.remShares, exitPrice, pos.remBuyTotal, slippagePct, cgtRate);
    cash += sell.netReceivable;
    const totalNetProfit = pos.realizedPnlNpr + sell.netProfit;
    const netRetPct = pos.buyTotal > 0 ? round2((totalNetProfit / pos.buyTotal) * 100) : 0;
    const nepseRetPct = benchmarkCurve.returnBetweenDates(pos.entryDate, finalDate);
    const alphaPct = round2(netRetPct - nepseRetPct);
    trades.push({
      symbol: sym,
      entryDate: pos.entryDate,
      exitDate: finalDate,
      holdingDays: Math.max(1, simDates.length - 1 - pos.entryIdx),
      entryPrice: pos.entryPrice,
      exitPrice,
      shares: pos.shares,
      netReturnPct: netRetPct,
      nepseReturnPct: nepseRetPct,
      alphaVsNepsePct: alphaPct,
      beatNepse: netRetPct > nepseRetPct,
      hugeMarginBeat: alphaPct >= 5.0,
      netPnlNpr: round2(totalNetProfit),
      exitReason: pos.t1Hit ? 'T1 + Time Exit' : 'Time Exit',
      regimeAtEntry: pos.regimeAtEntry,
    });
  }

  const wins = trades.filter((t) => t.netPnlNpr > 0);
  const losses = trades.filter((t) => t.netPnlNpr <= 0);
  const beatNepseTrades = trades.filter((t) => t.beatNepse);
  const hugeBeatTrades = trades.filter((t) => t.hugeMarginBeat);
  const grossWin = wins.reduce((a, b) => a + b.netPnlNpr, 0);
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b.netPnlNpr, 0));

  const endingEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equityNpr : round2(cash);

  let sharpeLikeRatio: number | null = null;
  if (dailyReturns.length >= 10) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const sd = Math.sqrt(dailyReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / dailyReturns.length);
    if (sd > 0) sharpeLikeRatio = round2((mean / sd) * Math.sqrt(240));
  }

  const stopHits = trades.filter((t) => t.exitReason === 'Stop Loss');
  const targetHits = trades.filter(
    (t) => t.exitReason === 'Take Profit' || t.exitReason === 'T1 + T2 Full Exit'
  );
  const scaleOutHits = trades.filter((t) => t.exitReason.startsWith('T1'));
  const falseBreakouts = trades.filter((t) => t.holdingDays <= 2 && t.netPnlNpr < 0);

  // Walk-forward IS vs OOS stats
  const isTrades = trades.filter((t) => t.entryDate < splitDate);
  const oosTrades = trades.filter((t) => t.entryDate >= splitDate);

  const summarizeBucket = (arr: typeof trades) => {
    const w = arr.filter((t) => t.netPnlNpr > 0).length;
    const bn = arr.filter((t) => t.beatNepse).length;
    const hb = arr.filter((t) => t.hugeMarginBeat).length;
    const sumPnl = arr.reduce((a, b) => a + b.netPnlNpr, 0);
    return {
      trades: arr.length,
      winRatePct: arr.length > 0 ? round2((w / arr.length) * 100) : 0,
      beatNepseWinRatePct: arr.length > 0 ? round2((bn / arr.length) * 100) : 0,
      hugeMarginBeatRatePct: arr.length > 0 ? round2((hb / arr.length) * 100) : 0,
      avgNetReturnPct:
        arr.length > 0 ? round2(arr.reduce((a, b) => a + b.netReturnPct, 0) / arr.length) : 0,
      avgAlphaVsNepsePct:
        arr.length > 0 ? round2(arr.reduce((a, b) => a + b.alphaVsNepsePct, 0) / arr.length) : 0,
      totalNetReturnPct: round2((sumPnl / initialCapitalNpr) * 100),
    };
  };

  const isSummary = summarizeBucket(isTrades);
  const oosSummary = summarizeBucket(oosTrades);

  // NEPSE Uptrend Windows (trades whose matched-window NEPSE benchmark return > 0%)
  const upTrades = trades.filter((t) => t.nepseReturnPct > 0);
  const upRawWins = upTrades.filter((t) => t.netPnlNpr > 0).length;
  const upBeatNepse = upTrades.filter((t) => t.beatNepse).length;
  const upHugeBeat = upTrades.filter((t) => t.hugeMarginBeat).length;
  const uptrendWindowStats = {
    trades: upTrades.length,
    rawWinRatePct: upTrades.length > 0 ? round2((upRawWins / upTrades.length) * 100) : 0,
    beatNepseWinRatePct: upTrades.length > 0 ? round2((upBeatNepse / upTrades.length) * 100) : 0,
    hugeMarginBeatRatePct: upTrades.length > 0 ? round2((upHugeBeat / upTrades.length) * 100) : 0,
    avgNetReturnPct:
      upTrades.length > 0 ? round2(upTrades.reduce((a, b) => a + b.netReturnPct, 0) / upTrades.length) : 0,
    avgBenchmarkReturnPct:
      upTrades.length > 0 ? round2(upTrades.reduce((a, b) => a + b.nepseReturnPct, 0) / upTrades.length) : 0,
    avgAlphaVsNepsePct:
      upTrades.length > 0 ? round2(upTrades.reduce((a, b) => a + b.alphaVsNepsePct, 0) / upTrades.length) : 0,
  };

  const regimePerformance: MarketRegimeStat[] = (['Bullish', 'Sideways', 'Bearish'] as const).map((regime) => {
    const rTrades = trades.filter((t) => t.regimeAtEntry === regime);
    const rWins = rTrades.filter((t) => t.netPnlNpr > 0).length;
    const rBeat = rTrades.filter((t) => t.beatNepse).length;
    return {
      regime,
      trades: rTrades.length,
      winRatePct: rTrades.length > 0 ? round2((rWins / rTrades.length) * 100) : 0,
      avgNetReturnPct:
        rTrades.length > 0 ? round2(rTrades.reduce((a, b) => a + b.netReturnPct, 0) / rTrades.length) : 0,
      totalNetPnlNpr: round2(rTrades.reduce((a, b) => a + b.netPnlNpr, 0)),
      beatNepseWinRatePct: rTrades.length > 0 ? round2((rBeat / rTrades.length) * 100) : 0,
      avgAlphaVsNepsePct:
        rTrades.length > 0 ? round2(rTrades.reduce((a, b) => a + b.alphaVsNepsePct, 0) / rTrades.length) : 0,
    };
  });

  const evalEndGlobalIdx = benchmarkCurve.dateToIndex.get(finalDate) ?? (benchmarkCurve.cumClose.length - 1);
  const benchEndLevel = benchmarkCurve.cumClose[evalEndGlobalIdx] ?? benchBaseLevel;
  const benchmarkTotalReturnPct =
    benchBaseLevel > 0 ? round2(((benchEndLevel / benchBaseLevel) - 1) * 100) : 0;

  const caveats = [
    'Strictly causal walk-forward simulation over archived NEPSE EOD bars with full NEPSE brokerage, SEBON fee, DP Rs 25, CGT, and slippage.',
    'Benchmark alpha compares each trade net return against the matched [entryDate, exitDate] equal-weight NEPSE equity index return; Huge-Margin Beat counts >= +5.0% excess alpha.',
    `Walk-forward split: In-Sample (${evalDates[0] ?? ''}..${splitDate}) vs Out-of-Sample (${splitDate}..${finalDate}).`,
  ];
  if (strategyId === 'floorsheet_accum_breakout') {
    caveats.push(
      floorsheetBackedDates > 0
        ? `Used archived floorsheet broker NAS on ${floorsheetBackedDates} matching session(s) and causal volume-absorption proxy on earlier sessions.`
        : 'No floorsheet sessions overlapped this historical window; used causal volume-absorption proxy.'
    );
  }
  if (strategyId === 'nepse_alpha_outperformer' && holdingDays < 10) {
    caveats.push(
      'NEPSE Alpha Outperformer is calibrated for 12–18 session swing holds (SL ~7% / TP ~22%) so Up/Down volume leaders have time to compound excess alpha over NEPSE fees.'
    );
  }

  if (enableScaleOutLock) {
    caveats.push(
      `Win-Rate Scale-Out Lock active: sells 50% at T1 (+${t1ScaleOutPct.toFixed(1)}%) and ratchets stop-loss to +${breakevenFloorPct.toFixed(1)}% above entry.`
    );
  }

  return {
    strategyId: strat.id,
    strategyName: strat.name,
    description: strat.description,
    evaluatedFrom: evalDates[0] ?? allDates[0],
    evaluatedTo: finalDate,
    sessionsEvaluated: evalDates.length,
    totalTrades: trades.length,
    winRatePct: trades.length > 0 ? round2((wins.length / trades.length) * 100) : 0,
    beatNepseWinRatePct: trades.length > 0 ? round2((beatNepseTrades.length / trades.length) * 100) : 0,
    hugeMarginBeatRatePct: trades.length > 0 ? round2((hugeBeatTrades.length / trades.length) * 100) : 0,
    avgWinPct: wins.length > 0 ? round2(wins.reduce((a, b) => a + b.netReturnPct, 0) / wins.length) : 0,
    avgLossPct: losses.length > 0 ? round2(Math.abs(losses.reduce((a, b) => a + b.netReturnPct, 0) / losses.length)) : 0,
    avgNetReturnPct: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.netReturnPct, 0) / trades.length) : 0,
    avgAlphaVsNepsePct: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.alphaVsNepsePct, 0) / trades.length) : 0,
    medianAlphaVsNepsePct: trades.length > 0 ? round2(medianOf(trades.map((t) => t.alphaVsNepsePct))) : 0,
    benchmarkAvgReturnPct: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.nepseReturnPct, 0) / trades.length) : 0,
    benchmarkTotalReturnPct,
    profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? null : 0,
    totalNetReturnPct: round2(((endingEquity - initialCapitalNpr) / initialCapitalNpr) * 100),
    endingEquityNpr: round2(endingEquity),
    maxDrawdownPct: round2(maxDd),
    sharpeLikeRatio,
    falseBreakoutRatePct: trades.length > 0 ? round2((falseBreakouts.length / trades.length) * 100) : 0,
    stopLossHitRatePct: trades.length > 0 ? round2((stopHits.length / trades.length) * 100) : 0,
    targetHitRatePct: trades.length > 0 ? round2((targetHits.length / trades.length) * 100) : 0,
    scaleOutLockApplied: enableScaleOutLock,
    scaleOutHitRatePct: trades.length > 0 ? round2((scaleOutHits.length / trades.length) * 100) : 0,
    avgHoldingDays: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.holdingDays, 0) / trades.length) : 0,
    uptrendWindowStats,
    inSampleStats: {
      from: evalDates[0] ?? '',
      to: splitDate,
      ...isSummary,
    },
    outOfSampleStats: {
      from: splitDate,
      to: finalDate,
      ...oosSummary,
    },
    regimePerformance,
    equityCurve,
    trades: trades.slice(-80).reverse(),
    caveats,
  };
}

export function compareAdvancedStrategies(
  store: MarketStore,
  baseInput: AdvancedBacktestInput,
  floorSheetStore?: FloorSheetStore
): AdvancedBacktestComparisonResponse {
  const strategies = ADVANCED_BACKTEST_STRATEGIES.map((s) =>
    runAdvancedWalkForwardBacktest(store, { ...baseInput, strategyId: s.id }, floorSheetStore)
  );
  const eligible = strategies.filter((s) => s.outOfSampleStats.trades >= 2);
  const byReturn = [...eligible].sort(
    (a, b) =>
      b.outOfSampleStats.avgNetReturnPct - a.outOfSampleStats.avgNetReturnPct ||
      b.outOfSampleStats.totalNetReturnPct - a.outOfSampleStats.totalNetReturnPct
  );
  const byAlpha = [...eligible].sort(
    (a, b) =>
      b.outOfSampleStats.avgAlphaVsNepsePct - a.outOfSampleStats.avgAlphaVsNepsePct ||
      b.outOfSampleStats.beatNepseWinRatePct - a.outOfSampleStats.beatNepseWinRatePct ||
      b.hugeMarginBeatRatePct - a.hugeMarginBeatRatePct
  );
  const benchmarkTotalReturnPct = strategies[0]?.benchmarkTotalReturnPct ?? 0;
  return {
    generatedAt: new Date().toISOString(),
    benchmarkTotalReturnPct,
    strategies,
    bestOutOfSampleStrategyId: byReturn[0]?.strategyId ?? strategies[0]?.strategyId ?? null,
    bestAlphaOutOfSampleStrategyId: byAlpha[0]?.strategyId ?? strategies[0]?.strategyId ?? null,
  };
}
