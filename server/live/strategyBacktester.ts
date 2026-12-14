import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import type {
  BacktestStrategyId,
  BacktestTradeRecord,
  StrategyBacktestRequest,
  StrategyBacktestResult,
  StrategyComparisonResponse,
} from '../../src/types/liveMarket.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { MarketStore } from '../marketStore.ts';
import { computeNepseCircuitLimits, round2, roundToNepseTick } from './nepseCostModel.ts';

interface StrategyDefinition {
  id: BacktestStrategyId;
  name: string;
  description: string;
}

export const BACKTEST_STRATEGIES: StrategyDefinition[] = [
  {
    id: 'orb_high_close',
    name: 'High-Close Momentum & VWAP Thrust',
    description:
      'Long entries when close holds above VWAP in top 30% of intraday range with strong RVOL & positive daily expansion (proxy for ORB continuation).',
  },
  {
    id: 'breakout_20d_rvol',
    name: '20-Day Resistance Breakout + RVOL',
    description:
      'Long entries breaking above prior 20-session high confirmed by relative volume expansion and non-circuit-locked headroom.',
  },
  {
    id: 'vwap_ema_pullback',
    name: 'Uptrend Pullback to EMA20 / VWAP',
    description:
      'Long entries during shallow pullbacks near 20-day EMA inside an established EMA20 > EMA50 uptrend with positive close recovery.',
  },
  {
    id: 'stealth_accum',
    name: 'Stealth Accumulation / High-Vol Churn',
    description:
      'Elevated relative volume (>=1.6x) paired with controlled price spread and upper-half close before wider breakout expansion.',
  },
  {
    id: 'oversold_support_bounce',
    name: 'Oversold RSI Reversal Bounce',
    description:
      'Short-term mean-reversion bounce when 14-day RSI drops below 35 and closes strong green in upper range on >=1.1x RVOL.',
  },
];

interface SymbolHistoryState {
  closes: number[];
  highs: number[];
  volumes: number[];
  avgGain14: number | null;
  avgLoss14: number | null;
  ema20: number | null;
  ema50: number | null;
  prevClose: number | null;
}

function calcWilderRsiStep(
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
    const rsi = al === 0 ? 100 : round2(100 - 100 / (1 + ag / al));
    return { rsi, avgGain: ag, avgLoss: al };
  }
  const diff = closes[closes.length - 1] - closes[closes.length - 2];
  const g = diff > 0 ? diff : 0;
  const l = diff < 0 ? Math.abs(diff) : 0;
  const ag = (prevGain * 13 + g) / 14;
  const al = (prevLoss * 13 + l) / 14;
  const rsi = al === 0 ? 100 : round2(100 - 100 / (1 + ag / al));
  return { rsi, avgGain: ag, avgLoss: al };
}

function updateEma(prevEma: number | null, closes: number[], period: number): number | null {
  if (closes.length < period) return null;
  if (prevEma === null) {
    const tail = closes.slice(-period);
    return tail.reduce((a, b) => a + b, 0) / period;
  }
  const k = 2 / (period + 1);
  return closes[closes.length - 1] * k + prevEma * (1 - k);
}

interface OpenSimPos {
  symbol: string;
  entryDate: string;
  entryIdx: number;
  entryPrice: number;
  shares: number;
  buyTotal: number;
  buyFee: number;
  stopPrice: number;
  targetPrice: number;
  rvolAtEntry: number;
}

export function normalizeBacktestRequest(
  raw: Partial<StrategyBacktestRequest>
): StrategyBacktestRequest {
  const validIds = new Set(BACKTEST_STRATEGIES.map((s) => s.id));
  return {
    strategyId: validIds.has(raw.strategyId as BacktestStrategyId)
      ? (raw.strategyId as BacktestStrategyId)
      : 'orb_high_close',
    lookbackSessions: Math.max(25, Math.min(240, Math.round(Number(raw.lookbackSessions) || 60))),
    holdingDays: Math.max(1, Math.min(15, Math.round(Number(raw.holdingDays) || 3))),
    stopLossPct: Math.max(1, Math.min(15, Number(raw.stopLossPct) || 3.5)),
    takeProfitPct: Math.max(1.5, Math.min(30, Number(raw.takeProfitPct) || 7.0)),
    minRvol: Math.max(0.8, Math.min(5, Number(raw.minRvol) || 1.3)),
    minTurnoverNpr: Math.max(200_000, Number(raw.minTurnoverNpr) || 2_000_000),
    slippagePct: Math.max(
      0,
      Math.min(1.5, Number.isFinite(Number(raw.slippagePct)) ? Number(raw.slippagePct) : 0.15)
    ),
    cgtRatePct: raw.cgtRatePct === 5 ? 5 : 7.5,
    initialCapitalNpr: Math.max(50_000, Math.min(50_000_000, Number(raw.initialCapitalNpr) || 500_000)),
    maxPositions: Math.max(1, Math.min(12, Math.round(Number(raw.maxPositions) || 5))),
  };
}

export function runHistoricalStrategyBacktest(
  store: MarketStore,
  rawReq: Partial<StrategyBacktestRequest>
): StrategyBacktestResult {
  const req = normalizeBacktestRequest(rawReq);
  const strat =
    BACKTEST_STRATEGIES.find((s) => s.id === req.strategyId) ?? BACKTEST_STRATEGIES[0];

  const allDates = store.getDates();
  // Need ~25 warmup sessions before simulation starts for 20D/50D/RSI calculations
  const warmupNeeded = Math.min(35, Math.max(10, Math.floor(allDates.length / 3)));
  const startIdx = Math.max(warmupNeeded, allDates.length - req.lookbackSessions);
  const warmupStartIdx = Math.max(0, startIdx - 55);
  const simDates = allDates.slice(warmupStartIdx);

  if (allDates.length < 12) {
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
      endingEquityNpr: req.initialCapitalNpr,
      maxDrawdownPct: 0,
      sharpeLikeRatio: null,
      totalFeesPaidNpr: 0,
      totalCgtPaidNpr: 0,
      equityCurve: [],
      trades: [],
      caveats: ['Insufficient historical sessions stored in MarketStore to run a causal backtest.'],
    };
  }

  const states = new Map<string, SymbolHistoryState>();
  const openPositions = new Map<string, OpenSimPos>();
  const trades: BacktestTradeRecord[] = [];
  let cash = req.initialCapitalNpr;
  let totalFeesPaid = 0;
  let totalCgtPaid = 0;
  let peakEquity = req.initialCapitalNpr;
  let maxDd = 0;
  const equityCurve: StrategyBacktestResult['equityCurve'] = [];
  const dailyReturns: number[] = [];
  let prevEquity = req.initialCapitalNpr;

  const evalOffset = startIdx - warmupStartIdx;
  const cgtRate = req.cgtRatePct / 100;

  for (let i = 0; i < simDates.length; i++) {
    const date = simDates[i];
    const dayRows = store.getDayPrices(date, false);
    const rowMap = new Map<string, PriceRow>();
    for (const r of dayRows) {
      if (r.close > 0) rowMap.set(r.symbol, r);
    }

    const isSimPeriod = i >= evalOffset;

    // 1. Check exits on currently open positions using TODAY'S OHLC (never same-day entry)
    if (isSimPeriod) {
      for (const [sym, pos] of Array.from(openPositions.entries())) {
        const bar = rowMap.get(sym);
        if (!bar) continue;

        let exitPrice: number | null = null;
        let exitReason: BacktestTradeRecord['exitReason'] | null = null;

        // Conservative assumption: if low breaches stopLoss, assume stop triggered first
        if (bar.low > 0 && bar.low <= pos.stopPrice) {
          exitPrice = bar.open > 0 && bar.open < pos.stopPrice ? bar.open : pos.stopPrice;
          exitReason = 'Stop Loss';
        } else if (bar.high >= pos.targetPrice) {
          exitPrice = bar.open >= pos.targetPrice ? bar.open : pos.targetPrice;
          exitReason = 'Take Profit';
        } else if (i - pos.entryIdx >= req.holdingDays) {
          exitPrice = bar.close;
          exitReason = 'Time Exit';
        }

        if (exitPrice !== null && exitReason) {
          const cleanExit = roundToNepseTick(exitPrice);
          const sell = calcNepseSellProceeds(
            pos.shares,
            cleanExit,
            pos.buyTotal,
            req.slippagePct,
            cgtRate
          );
          cash += sell.netReceivable;
          totalFeesPaid += pos.buyFee + sell.fee;
          totalCgtPaid += sell.cgt;

          const grossRet =
            pos.entryPrice > 0
              ? round2(((cleanExit - pos.entryPrice) / pos.entryPrice) * 100)
              : 0;
          const netRet =
            pos.buyTotal > 0 ? round2((sell.netProfit / pos.buyTotal) * 100) : 0;

          trades.push({
            symbol: sym,
            entryDate: pos.entryDate,
            exitDate: date,
            entryPrice: pos.entryPrice,
            exitPrice: cleanExit,
            shares: pos.shares,
            grossReturnPct: grossRet,
            netReturnPct: netRet,
            netPnlNpr: round2(sell.netProfit),
            feesAndTaxNpr: round2(pos.buyFee + sell.fee + sell.cgt),
            exitReason,
            rvolAtEntry: pos.rvolAtEntry,
          });
          openPositions.delete(sym);
        }
      }
    }

    // 2. Scan for causal signals using STRICTLY PRIOR indicator state + today's bar close entry
    const candidates: Array<{ row: PriceRow; rvol: number; score: number }> = [];

    for (const r of dayRows) {
      if (r.close <= 0 || r.volume <= 0) continue;
      let st = states.get(r.symbol);
      if (!st) {
        st = {
          closes: [],
          highs: [],
          volumes: [],
          avgGain14: null,
          avgLoss14: null,
          ema20: null,
          ema50: null,
          prevClose: null,
        };
        states.set(r.symbol, st);
      }

      // Compute causal prior-day metrics BEFORE pushing today's row
      const priorVols = st.volumes.slice(-20);
      const avg20Vol =
        priorVols.length >= 5
          ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length
          : r.volume;
      const priorHigh20 =
        st.highs.length >= 10 ? Math.max(...st.highs.slice(-20)) : null;
      const priorEma20 = st.ema20;
      const priorEma50 = st.ema50;
      const rvol = avg20Vol > 0 ? round2(r.volume / avg20Vol) : 1;

      // Update state including today's close for RSI/EMA
      st.closes.push(r.close);
      st.highs.push(r.high > 0 ? r.high : r.close);
      st.volumes.push(r.volume);
      if (st.closes.length > 80) {
        st.closes.shift();
        st.highs.shift();
        st.volumes.shift();
      }
      const rsiRes = calcWilderRsiStep(st.avgGain14, st.avgLoss14, st.closes);
      st.avgGain14 = rsiRes.avgGain;
      st.avgLoss14 = rsiRes.avgLoss;
      st.ema20 = updateEma(st.ema20, st.closes, 20);
      st.ema50 = updateEma(st.ema50, st.closes, 50);

      if (!isSimPeriod) {
        st.prevClose = r.close;
        continue;
      }
      if (openPositions.has(r.symbol)) {
        st.prevClose = r.close;
        continue;
      }
      if (r.turnover < req.minTurnoverNpr) {
        st.prevClose = r.close;
        continue;
      }

      // Skip upper-circuit locked bars (unrealistic fill in real NEPSE order book)
      const prevClose = r.prev_close > 0 ? r.prev_close : st.prevClose ?? r.close;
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

      if (req.strategyId === 'orb_high_close') {
        if (rvol >= req.minRvol && chg >= 1.5 && closePos >= 70 && r.close >= vwap) {
          matched = true;
          rankScore = rvol * 20 + chg * 5 + closePos * 0.3;
        }
      } else if (req.strategyId === 'breakout_20d_rvol') {
        if (
          priorHigh20 !== null &&
          r.close >= priorHigh20 * 0.995 &&
          rvol >= req.minRvol &&
          closePos >= 65 &&
          chg > 0.5
        ) {
          matched = true;
          rankScore = rvol * 22 + chg * 4;
        }
      } else if (req.strategyId === 'vwap_ema_pullback') {
        if (
          priorEma20 !== null &&
          priorEma50 !== null &&
          priorEma20 > priorEma50 &&
          r.close >= priorEma50 &&
          Math.abs((r.close - priorEma20) / priorEma20) <= 0.025 &&
          r.close >= r.open &&
          closePos >= 58 &&
          rvol >= Math.max(0.95, req.minRvol * 0.8)
        ) {
          matched = true;
          rankScore = closePos * 0.5 + rvol * 15;
        }
      } else if (req.strategyId === 'stealth_accum') {
        if (rvol >= Math.max(1.6, req.minRvol) && chg >= -0.8 && chg <= 2.2 && closePos >= 60) {
          matched = true;
          rankScore = rvol * 25 + closePos * 0.25;
        }
      } else if (req.strategyId === 'oversold_support_bounce') {
        if (
          rsiRes.rsi !== null &&
          rsiRes.rsi <= 35 &&
          r.close > r.open &&
          closePos >= 60 &&
          rvol >= Math.max(1.0, req.minRvol * 0.8)
        ) {
          matched = true;
          rankScore = (40 - rsiRes.rsi) * 2 + rvol * 15;
        }
      }

      if (matched) {
        candidates.push({ row: r, rvol, score: rankScore });
      }
      st.prevClose = r.close;
    }

    // 3. Allocate entries into available portfolio slots (end-of-day close fill -> exit starts next session)
    if (isSimPeriod && openPositions.size < req.maxPositions && candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score || b.row.turnover - a.row.turnover);
      const slotsOpen = req.maxPositions - openPositions.size;
      const slice = candidates.slice(0, slotsOpen);

      for (const c of slice) {
        const targetAlloc = Math.min(cash * 0.98, req.initialCapitalNpr / req.maxPositions);
        const entryPrice = roundToNepseTick(c.row.close);
        if (entryPrice <= 0 || targetAlloc < entryPrice * 10) continue;

        const shares = Math.floor(targetAlloc / (entryPrice * (1 + req.slippagePct / 100)) / 10) * 10;
        if (shares < 10) continue;

        const buy = calcNepseBuyCost(shares, entryPrice, req.slippagePct);
        if (buy.total > cash) continue;

        cash -= buy.total;
        openPositions.set(c.row.symbol, {
          symbol: c.row.symbol,
          entryDate: date,
          entryIdx: i,
          entryPrice,
          shares,
          buyTotal: buy.total,
          buyFee: buy.fee,
          stopPrice: roundToNepseTick(entryPrice * (1 - req.stopLossPct / 100)),
          targetPrice: roundToNepseTick(entryPrice * (1 + req.takeProfitPct / 100)),
          rvolAtEntry: c.rvol,
        });
      }
    }

    // 4. Mark-to-market daily equity curve
    if (isSimPeriod) {
      let openVal = 0;
      for (const pos of openPositions.values()) {
        const cur = rowMap.get(pos.symbol)?.close ?? pos.entryPrice;
        const est = calcNepseSellProceeds(pos.shares, cur, pos.buyTotal, req.slippagePct, cgtRate);
        openVal += est.netReceivable;
      }
      const equity = round2(cash + openVal);
      if (equity > peakEquity) peakEquity = equity;
      const ddPct = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
      if (ddPct > maxDd) maxDd = ddPct;
      if (prevEquity > 0) {
        dailyReturns.push((equity - prevEquity) / prevEquity);
      }
      prevEquity = equity;
      equityCurve.push({ date, equityNpr: equity, drawdownPct: ddPct });
    }
  }

  // Close remaining open positions at final available session close so metrics include all active trades
  const finalDate = simDates[simDates.length - 1];
  const finalRows = new Map(store.getDayPrices(finalDate, false).map((r) => [r.symbol, r]));
  for (const [sym, pos] of openPositions.entries()) {
    const exitPrice = roundToNepseTick(finalRows.get(sym)?.close ?? pos.entryPrice);
    const sell = calcNepseSellProceeds(pos.shares, exitPrice, pos.buyTotal, req.slippagePct, cgtRate);
    cash += sell.netReceivable;
    totalFeesPaid += pos.buyFee + sell.fee;
    totalCgtPaid += sell.cgt;
    trades.push({
      symbol: sym,
      entryDate: pos.entryDate,
      exitDate: finalDate,
      entryPrice: pos.entryPrice,
      exitPrice,
      shares: pos.shares,
      grossReturnPct:
        pos.entryPrice > 0 ? round2(((exitPrice - pos.entryPrice) / pos.entryPrice) * 100) : 0,
      netReturnPct: pos.buyTotal > 0 ? round2((sell.netProfit / pos.buyTotal) * 100) : 0,
      netPnlNpr: round2(sell.netProfit),
      feesAndTaxNpr: round2(pos.buyFee + sell.fee + sell.cgt),
      exitReason: 'Time Exit',
      rvolAtEntry: pos.rvolAtEntry,
    });
  }

  const wins = trades.filter((t) => t.netPnlNpr > 0);
  const losses = trades.filter((t) => t.netPnlNpr <= 0);
  const grossWinNpr = wins.reduce((a, b) => a + b.netPnlNpr, 0);
  const grossLossNpr = Math.abs(losses.reduce((a, b) => a + b.netPnlNpr, 0));

  const endingEquity =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equityNpr : round2(cash);

  let sharpeLike: number | null = null;
  if (dailyReturns.length >= 10) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / dailyReturns.length;
    const sd = Math.sqrt(variance);
    if (sd > 0) sharpeLike = round2((mean / sd) * Math.sqrt(240));
  }

  return {
    strategyId: strat.id,
    strategyName: strat.name,
    description: strat.description,
    evaluatedFrom: simDates[evalOffset] ?? allDates[0],
    evaluatedTo: finalDate,
    sessionsEvaluated: Math.max(0, simDates.length - evalOffset),
    totalTrades: trades.length,
    winRatePct: trades.length > 0 ? round2((wins.length / trades.length) * 100) : 0,
    avgWinPct:
      wins.length > 0
        ? round2(wins.reduce((a, b) => a + b.netReturnPct, 0) / wins.length)
        : 0,
    avgLossPct:
      losses.length > 0
        ? round2(Math.abs(losses.reduce((a, b) => a + b.netReturnPct, 0) / losses.length))
        : 0,
    avgNetReturnPct:
      trades.length > 0
        ? round2(trades.reduce((a, b) => a + b.netReturnPct, 0) / trades.length)
        : 0,
    profitFactor:
      grossLossNpr > 0 ? round2(grossWinNpr / grossLossNpr) : grossWinNpr > 0 ? null : 0,
    totalNetReturnPct: round2(((endingEquity - req.initialCapitalNpr) / req.initialCapitalNpr) * 100),
    endingEquityNpr: round2(endingEquity),
    maxDrawdownPct: round2(maxDd),
    sharpeLikeRatio: sharpeLike,
    totalFeesPaidNpr: round2(totalFeesPaid),
    totalCgtPaidNpr: round2(totalCgtPaid),
    equityCurve,
    trades: trades.slice(-80).reverse(),
    caveats: [
      'Strictly causal historical simulation over archived NEPSE EOD bars; deducts full NEPSE buy/sell brokerage slabs, 0.015% SEBON fee, Rs 25 DP charge, CGT on gains, and configured slippage.',
      'Entries near +10% upper circuit locks (>=9.2% close over prev close / circuit bound) are skipped to reflect zero-supply order-book queues.',
      'Past backtest performance does not guarantee future NEPSE returns.',
    ],
  };
}

export function compareAllHistoricalStrategies(
  store: MarketStore,
  baseReq: Partial<StrategyBacktestRequest>
): StrategyComparisonResponse {
  const paramsUsed = normalizeBacktestRequest(baseReq);
  const strategies = BACKTEST_STRATEGIES.map((s) =>
    runHistoricalStrategyBacktest(store, { ...paramsUsed, strategyId: s.id })
  );
  const eligible = strategies.filter((s) => s.totalTrades >= 3);
  eligible.sort((a, b) => b.avgNetReturnPct - a.avgNetReturnPct || b.totalNetReturnPct - a.totalNetReturnPct);

  return {
    generatedAt: new Date().toISOString(),
    paramsUsed,
    strategies,
    bestByExpectancy: eligible[0]?.strategyId ?? null,
  };
}
