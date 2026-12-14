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
import { computeNepseCircuitLimits, round2, roundToNepseTick } from './nepseCostModel.ts';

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
}

interface SimSymbolState {
  closes: number[];
  highs: number[];
  lows: number[];
  volumes: number[];
  trs: number[];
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
  buyTotal: number;
  stopPrice: number;
  targetPrice: number;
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
  const holdingDays = Math.max(1, Math.min(20, Math.round(Number(rawInput.holdingDays) || 5)));
  const stopLossPct = Math.max(1, Math.min(15, Number(rawInput.stopLossPct) || 4.0));
  const takeProfitPct = Math.max(2, Math.min(35, Number(rawInput.takeProfitPct) || 8.5));
  const minRvol = Math.max(0.8, Math.min(5, Number(rawInput.minRvol) || 1.3));
  const minTurnoverNpr = Math.max(200_000, Number(rawInput.minTurnoverNpr) || 2_000_000);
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
      avgWinPct: 0,
      avgLossPct: 0,
      avgNetReturnPct: 0,
      profitFactor: 0,
      totalNetReturnPct: 0,
      endingEquityNpr: initialCapitalNpr,
      maxDrawdownPct: 0,
      sharpeLikeRatio: null,
      falseBreakoutRatePct: 0,
      stopLossHitRatePct: 0,
      targetHitRatePct: 0,
      avgHoldingDays: 0,
      inSampleStats: { from: '', to: '', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetReturnPct: 0 },
      outOfSampleStats: { from: '', to: '', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetReturnPct: 0 },
      regimePerformance: [
        { regime: 'Bullish', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0 },
        { regime: 'Sideways', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0 },
        { regime: 'Bearish', trades: 0, winRatePct: 0, avgNetReturnPct: 0, totalNetPnlNpr: 0 },
      ],
      equityCurve: [],
      trades: [],
      caveats: ['Insufficient archived historical trading sessions (< 15) for walk-forward simulation.'],
    };
  }

  const warmupNeeded = Math.min(30, Math.max(10, Math.floor(allDates.length / 3)));
  const startIdx = Math.max(warmupNeeded, allDates.length - lookbackSessions);
  const warmupStartIdx = Math.max(0, startIdx - 55);
  const simDates = allDates.slice(warmupStartIdx);
  const evalOffset = startIdx - warmupStartIdx;
  const evalDates = simDates.slice(evalOffset);
  const splitIdx = evalOffset + Math.max(5, Math.floor(evalDates.length * 0.55));
  const splitDate = simDates[splitIdx] ?? simDates[simDates.length - 1];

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
    let dayRetSum = 0;
    let dayRetCnt = 0;
    for (const r of dayRows) {
      if (r.close > 0) {
        rowMap.set(r.symbol, r);
        if (typeof r.diff_pct === 'number' && Number.isFinite(r.diff_pct)) {
          dayRetSum += r.diff_pct;
          dayRetCnt += 1;
        }
      }
    }
    const equalWeightDayRet = dayRetCnt > 0 ? dayRetSum / dayRetCnt : 0;
    // Causal regime BEFORE updating with today's return
    const prior10 = marketEqReturns.slice(-10);
    const cum10 = prior10.reduce((a, b) => a + b, 0);
    const currentRegime: 'Bullish' | 'Sideways' | 'Bearish' =
      prior10.length < 4 ? 'Sideways' : cum10 >= 2.2 ? 'Bullish' : cum10 <= -2.2 ? 'Bearish' : 'Sideways';
    marketEqReturns.push(equalWeightDayRet);

    const isSimPeriod = i >= evalOffset;

    // 1. Exits on open positions
    if (isSimPeriod) {
      for (const [sym, pos] of Array.from(openPositions.entries())) {
        const bar = rowMap.get(sym);
        if (!bar) continue;

        let exitPrice: number | null = null;
        let exitReason: string | null = null;
        if (bar.low > 0 && bar.low <= pos.stopPrice) {
          exitPrice = bar.open > 0 && bar.open < pos.stopPrice ? bar.open : pos.stopPrice;
          exitReason = 'Stop Loss';
        } else if (bar.high >= pos.targetPrice) {
          exitPrice = bar.open >= pos.targetPrice ? bar.open : pos.targetPrice;
          exitReason = 'Take Profit';
        } else if (i - pos.entryIdx >= holdingDays) {
          exitPrice = bar.close;
          exitReason = 'Time Exit';
        }

        if (exitPrice !== null && exitReason) {
          const cleanExit = roundToNepseTick(exitPrice);
          const sell = calcNepseSellProceeds(pos.shares, cleanExit, pos.buyTotal, slippagePct, cgtRate);
          cash += sell.netReceivable;
          const netRetPct = pos.buyTotal > 0 ? round2((sell.netProfit / pos.buyTotal) * 100) : 0;
          trades.push({
            symbol: sym,
            entryDate: pos.entryDate,
            exitDate: date,
            holdingDays: Math.max(1, i - pos.entryIdx),
            entryPrice: pos.entryPrice,
            exitPrice: cleanExit,
            shares: pos.shares,
            netReturnPct: netRetPct,
            netPnlNpr: round2(sell.netProfit),
            exitReason,
            regimeAtEntry: pos.regimeAtEntry,
          });
          openPositions.delete(sym);
        }
      }
    }

    // 2. Scan causal entries
    const candidates: Array<{ row: PriceRow; score: number }> = [];
    for (const r of dayRows) {
      if (r.close <= 0 || r.volume <= 0) continue;
      if (/^(?:[A-Z]{2,8}(?:20)?[89]\d(?:\/\d{2,4})?[A-Z/]*|[A-Z]{1,5}(?:MF|SY|EF|HF|BF|GF|SF|VF|GS|IF)\d+|C30MF|H8020|NMB50|RBBF40|LSH12)$|MF\d+$|DEB\d*$/i.test(r.symbol)) {
        continue;
      }
      let st = states.get(r.symbol);
      if (!st) {
        st = {
          closes: [],
          highs: [],
          lows: [],
          volumes: [],
          trs: [],
          avgGain14: null,
          avgLoss14: null,
          ema20: null,
          ema50: null,
          prevClose: null,
        };
        states.set(r.symbol, st);
      }

      const priorVols = st.volumes.slice(-20);
      const avg20Vol = priorVols.length >= 5 ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length : r.volume;
      const priorHigh20 = st.highs.length >= 10 ? Math.max(...st.highs.slice(-20)) : null;
      const priorEma20 = st.ema20;
      const priorEma50 = st.ema50;
      const priorTr5 = st.trs.length >= 5 ? st.trs.slice(-5).reduce((a, b) => a + b, 0) / 5 : null;
      const priorTr20 = st.trs.length >= 15 ? st.trs.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, st.trs.length) : null;
      const vcr = priorTr5 !== null && priorTr20 !== null && priorTr20 > 0 ? priorTr5 / priorTr20 : null;
      const prior3VolAvg =
        st.volumes.length >= 4
          ? st.volumes.slice(-3).reduce((a, b) => a + b, 0) / 3
          : null;
      const hadDryUp = prior3VolAvg !== null && avg20Vol > 0 ? prior3VolAvg / avg20Vol <= 0.78 : false;

      const rvol = avg20Vol > 0 ? round2(r.volume / avg20Vol) : 1;
      const prevCloseRef = st.prevClose ?? r.prev_close ?? r.close;
      const trToday = Math.max(
        r.high - r.low,
        Math.abs(r.high - prevCloseRef),
        Math.abs(r.low - prevCloseRef)
      );

      st.closes.push(r.close);
      st.highs.push(r.high > 0 ? r.high : r.close);
      st.lows.push(r.low > 0 ? r.low : r.close);
      st.volumes.push(r.volume);
      st.trs.push(trToday);
      if (st.closes.length > 80) {
        st.closes.shift();
        st.highs.shift();
        st.lows.shift();
        st.volumes.shift();
        st.trs.shift();
      }
      const rsiRes = calcRsiStep(st.avgGain14, st.avgLoss14, st.closes);
      st.avgGain14 = rsiRes.avgGain;
      st.avgLoss14 = rsiRes.avgLoss;
      st.ema20 = stepEma(st.ema20, st.closes, 20);
      st.ema50 = stepEma(st.ema50, st.closes, 50);

      if (!isSimPeriod || openPositions.has(r.symbol) || r.turnover < minTurnoverNpr) {
        st.prevClose = r.close;
        continue;
      }

      const prevClose = r.prev_close > 0 ? r.prev_close : prevCloseRef;
      const { upperCircuit } = computeNepseCircuitLimits(prevClose);
      if (upperCircuit > 0 && r.close >= upperCircuit * 0.992) {
        st.prevClose = r.close;
        continue;
      }

      const chg = r.diff_pct ?? (prevClose > 0 ? ((r.close - prevClose) / prevClose) * 100 : 0);
      const range = Math.max(0.01, r.high - r.low);
      const closePos = ((r.close - r.low) / range) * 100;
      const vwap = r.vwap && r.vwap > 0 ? r.vwap : r.close;

      let matched = false;
      let rankScore = 0;

      if (strategyId === 'orb_high_close') {
        if (rvol >= minRvol && chg >= 1.5 && closePos >= 70 && r.close >= vwap) {
          matched = true;
          rankScore = rvol * 20 + chg * 5 + closePos * 0.3;
        }
      } else if (strategyId === 'breakout_20d_rvol') {
        if (priorHigh20 !== null && r.close >= priorHigh20 * 0.995 && rvol >= minRvol && closePos >= 65 && chg > 0.5) {
          matched = true;
          rankScore = rvol * 22 + chg * 4;
        }
      } else if (strategyId === 'vwap_ema_pullback') {
        if (
          priorEma20 !== null &&
          priorEma50 !== null &&
          priorEma20 > priorEma50 &&
          r.close >= priorEma50 &&
          Math.abs((r.close - priorEma20) / priorEma20) <= 0.025 &&
          r.close >= r.open &&
          closePos >= 58 &&
          rvol >= Math.max(0.95, minRvol * 0.8)
        ) {
          matched = true;
          rankScore = closePos * 0.5 + rvol * 15;
        }
      } else if (strategyId === 'stealth_accum') {
        if (rvol >= Math.max(1.5, minRvol) && chg >= -0.8 && chg <= 2.2 && closePos >= 60) {
          matched = true;
          rankScore = rvol * 25 + closePos * 0.25;
        }
      } else if (strategyId === 'oversold_support_bounce') {
        if (rsiRes.rsi !== null && rsiRes.rsi <= 35 && r.close > r.open && closePos >= 60 && rvol >= Math.max(1.0, minRvol * 0.8)) {
          matched = true;
          rankScore = (40 - rsiRes.rsi) * 2 + rvol * 15;
        }
      } else if (strategyId === 'consolidated_coil_breakout') {
        const coiled = (vcr !== null && vcr <= 0.88) || hadDryUp;
        if (coiled && rvol >= Math.max(1.4, minRvol) && chg >= 1.2 && closePos >= 65 && (priorHigh20 === null || r.close >= priorHigh20 * 0.975)) {
          matched = true;
          rankScore = rvol * 22 + (hadDryUp ? 20 : 0) + (vcr ? (1 - vcr) * 35 : 0);
        }
      } else if (strategyId === 'floorsheet_accum_breakout') {
        const fsNas = fsNasByDateSym.get(`${date}::${r.symbol.toUpperCase()}`);
        const hasFsAccum = fsNas !== undefined ? fsNas >= 60 : rvol >= 1.65 && chg >= -0.3 && chg <= 3.0 && closePos >= 62;
        if (hasFsAccum && closePos >= 60 && rvol >= Math.max(1.1, minRvol * 0.85)) {
          matched = true;
          rankScore = (fsNas ?? 62) + rvol * 18 + closePos * 0.2;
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
          buyTotal: buy.total,
          stopPrice: roundToNepseTick(entryPrice * (1 - stopLossPct / 100)),
          targetPrice: roundToNepseTick(entryPrice * (1 + takeProfitPct / 100)),
          regimeAtEntry: currentRegime,
        });
      }
    }

    // 4. Mark equity
    if (isSimPeriod) {
      let openVal = 0;
      for (const pos of openPositions.values()) {
        const cur = rowMap.get(pos.symbol)?.close ?? pos.entryPrice;
        const est = calcNepseSellProceeds(pos.shares, cur, pos.buyTotal, slippagePct, cgtRate);
        openVal += est.netReceivable;
      }
      const equity = round2(cash + openVal);
      if (equity > peakEquity) peakEquity = equity;
      const ddPct = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
      if (ddPct > maxDd) maxDd = ddPct;
      if (prevEquity > 0) dailyReturns.push((equity - prevEquity) / prevEquity);
      prevEquity = equity;
      equityCurve.push({ date, equityNpr: equity, drawdownPct: ddPct });
    }
  }

  // Close remaining open positions at final session
  const finalDate = simDates[simDates.length - 1];
  const finalRows = new Map(store.getDayPrices(finalDate, false).map((r) => [r.symbol, r]));
  for (const [sym, pos] of openPositions.entries()) {
    const exitPrice = roundToNepseTick(finalRows.get(sym)?.close ?? pos.entryPrice);
    const sell = calcNepseSellProceeds(pos.shares, exitPrice, pos.buyTotal, slippagePct, cgtRate);
    cash += sell.netReceivable;
    trades.push({
      symbol: sym,
      entryDate: pos.entryDate,
      exitDate: finalDate,
      holdingDays: Math.max(1, simDates.length - 1 - pos.entryIdx),
      entryPrice: pos.entryPrice,
      exitPrice,
      shares: pos.shares,
      netReturnPct: pos.buyTotal > 0 ? round2((sell.netProfit / pos.buyTotal) * 100) : 0,
      netPnlNpr: round2(sell.netProfit),
      exitReason: 'Time Exit',
      regimeAtEntry: pos.regimeAtEntry,
    });
  }

  const wins = trades.filter((t) => t.netPnlNpr > 0);
  const losses = trades.filter((t) => t.netPnlNpr <= 0);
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
  const targetHits = trades.filter((t) => t.exitReason === 'Take Profit');
  const falseBreakouts = trades.filter((t) => t.holdingDays <= 2 && t.netPnlNpr < 0);

  // Walk-forward IS vs OOS stats
  const isTrades = trades.filter((t) => t.entryDate < splitDate);
  const oosTrades = trades.filter((t) => t.entryDate >= splitDate);

  const summarizeBucket = (arr: typeof trades) => {
    const w = arr.filter((t) => t.netPnlNpr > 0).length;
    const sumPnl = arr.reduce((a, b) => a + b.netPnlNpr, 0);
    return {
      trades: arr.length,
      winRatePct: arr.length > 0 ? round2((w / arr.length) * 100) : 0,
      avgNetReturnPct: arr.length > 0 ? round2(arr.reduce((a, b) => a + b.netReturnPct, 0) / arr.length) : 0,
      totalNetReturnPct: round2((sumPnl / initialCapitalNpr) * 100),
    };
  };

  const isSummary = summarizeBucket(isTrades);
  const oosSummary = summarizeBucket(oosTrades);

  const regimePerformance: MarketRegimeStat[] = (['Bullish', 'Sideways', 'Bearish'] as const).map((regime) => {
    const rTrades = trades.filter((t) => t.regimeAtEntry === regime);
    const rWins = rTrades.filter((t) => t.netPnlNpr > 0).length;
    return {
      regime,
      trades: rTrades.length,
      winRatePct: rTrades.length > 0 ? round2((rWins / rTrades.length) * 100) : 0,
      avgNetReturnPct:
        rTrades.length > 0 ? round2(rTrades.reduce((a, b) => a + b.netReturnPct, 0) / rTrades.length) : 0,
      totalNetPnlNpr: round2(rTrades.reduce((a, b) => a + b.netPnlNpr, 0)),
    };
  });

  const caveats = [
    'Strictly causal walk-forward simulation over archived NEPSE EOD bars with full NEPSE brokerage, SEBON fee, DP Rs 25, CGT, and slippage.',
    `Walk-forward split: In-Sample (${evalDates[0] ?? ''}..${splitDate}) vs Out-of-Sample (${splitDate}..${finalDate}).`,
  ];
  if (strategyId === 'floorsheet_accum_breakout') {
    caveats.push(
      floorsheetBackedDates > 0
        ? `Used archived floorsheet broker NAS on ${floorsheetBackedDates} matching session(s) and causal volume-absorption proxy on earlier sessions.`
        : 'No floorsheet sessions overlapped this historical window; used causal volume-absorption proxy.'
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
    avgWinPct: wins.length > 0 ? round2(wins.reduce((a, b) => a + b.netReturnPct, 0) / wins.length) : 0,
    avgLossPct: losses.length > 0 ? round2(Math.abs(losses.reduce((a, b) => a + b.netReturnPct, 0) / losses.length)) : 0,
    avgNetReturnPct: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.netReturnPct, 0) / trades.length) : 0,
    profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? null : 0,
    totalNetReturnPct: round2(((endingEquity - initialCapitalNpr) / initialCapitalNpr) * 100),
    endingEquityNpr: round2(endingEquity),
    maxDrawdownPct: round2(maxDd),
    sharpeLikeRatio,
    falseBreakoutRatePct: trades.length > 0 ? round2((falseBreakouts.length / trades.length) * 100) : 0,
    stopLossHitRatePct: trades.length > 0 ? round2((stopHits.length / trades.length) * 100) : 0,
    targetHitRatePct: trades.length > 0 ? round2((targetHits.length / trades.length) * 100) : 0,
    avgHoldingDays: trades.length > 0 ? round2(trades.reduce((a, b) => a + b.holdingDays, 0) / trades.length) : 0,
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
  eligible.sort(
    (a, b) =>
      b.outOfSampleStats.avgNetReturnPct - a.outOfSampleStats.avgNetReturnPct ||
      b.outOfSampleStats.totalNetReturnPct - a.outOfSampleStats.totalNetReturnPct
  );
  return {
    generatedAt: new Date().toISOString(),
    strategies,
    bestOutOfSampleStrategyId: eligible[0]?.strategyId ?? strategies[0]?.strategyId ?? null,
  };
}
