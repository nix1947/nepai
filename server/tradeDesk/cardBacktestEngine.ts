import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type {
  BacktestTradeLogItem,
  CardBacktestCheck,
  StrategyBacktestSummary,
  StrategyScannerId,
  SymbolBacktestSummary,
  TradeDeskMethodId,
} from '../../src/types/tradeDesk.ts';
import type { AdvancedBacktestResult, AdvancedBacktestStrategyId } from '../../src/types/tradeDeskIntel.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import { runAdvancedWalkForwardBacktest } from '../live/advancedBacktester.ts';
import { computeNepseCircuitLimits, round2, roundToNepseTick } from '../live/nepseCostModel.ts';
import type { MarketStore } from '../marketStore.ts';

const strategyBacktestCacheByStore = new WeakMap<
  MarketStore,
  Map<string, StrategyBacktestSummary>
>();

const STRATEGY_NAMES: Record<AdvancedBacktestStrategyId, string> = {
  orb_high_close: 'High-Close Momentum & VWAP Thrust',
  breakout_20d_rvol: '20-Day Resistance Breakout + RVOL',
  vwap_ema_pullback: 'Uptrend Pullback to EMA20 / VWAP',
  stealth_accum: 'Stealth Accumulation / Controlled Volume Churn',
  oversold_support_bounce: 'Oversold RSI Reversal Bounce',
  consolidated_coil_breakout: 'Consolidated Volatility-Coil Breakout',
  floorsheet_accum_breakout: 'Floorsheet Accumulation + Breakout Confluence',
};

export function mapRecommendationToBacktestStrategy(params: {
  methodId?: TradeDeskMethodId;
  setupLabel?: string;
  strategyMatches?: StrategyScannerId[];
}): {
  strategyId: AdvancedBacktestStrategyId;
  mappedFromLabel: string;
  defaultHoldingDays: number;
} {
  const setup = (params.setupLabel || '').toLowerCase();
  const matches = new Set(params.strategyMatches ?? []);

  if (matches.has('downtrend_reversal') || setup.includes('reversal')) {
    return {
      strategyId: 'oversold_support_bounce',
      mappedFromLabel: params.setupLabel || 'Downtrend Reversal',
      defaultHoldingDays: 7,
    };
  }
  if (
    params.methodId === 'concentrated_volume' ||
    setup.includes('floorsheet') ||
    setup.includes('floor sheet') ||
    setup.includes('smart-money') ||
    setup.includes('accum')
  ) {
    return {
      strategyId: 'floorsheet_accum_breakout',
      mappedFromLabel: params.setupLabel || 'Floorsheet Accumulation',
      defaultHoldingDays: 10,
    };
  }
  if (
    params.methodId === 'pullback_vwap' ||
    matches.has('swing_trading') ||
    matches.has('concentrated_swing') ||
    setup.includes('pullback') ||
    setup.includes('demand')
  ) {
    return {
      strategyId: 'vwap_ema_pullback',
      mappedFromLabel: params.setupLabel || 'EMA20 / VWAP Pullback',
      defaultHoldingDays: 8,
    };
  }
  if (
    params.methodId === 'fundamental_breakout' ||
    matches.has('accum_explosive') ||
    matches.has('positional_trading') ||
    matches.has('concentrated_positional') ||
    setup.includes('coil') ||
    setup.includes('base') ||
    setup.includes('consolidat')
  ) {
    return {
      strategyId: 'consolidated_coil_breakout',
      mappedFromLabel: params.setupLabel || 'Consolidated Coil Breakout',
      defaultHoldingDays: 10,
    };
  }
  if (
    params.methodId === 'qtr_blowup_live' ||
    setup.includes('orb') ||
    setup.includes('vwap')
  ) {
    return {
      strategyId: 'orb_high_close',
      mappedFromLabel: params.setupLabel || 'High-Close VWAP Thrust',
      defaultHoldingDays: 5,
    };
  }
  if (
    params.methodId === 'breakout_momentum' ||
    matches.has('momentum_trading') ||
    matches.has('price_action_trading')
  ) {
    return {
      strategyId: 'breakout_20d_rvol',
      mappedFromLabel: params.setupLabel || '20-Day Breakout + RVOL',
      defaultHoldingDays: 7,
    };
  }
  return {
    strategyId: 'consolidated_coil_breakout',
    mappedFromLabel: params.setupLabel || 'Consolidated Breakout',
    defaultHoldingDays: 10,
  };
}

function summarizeStrategyResult(
  res: AdvancedBacktestResult,
  mappedFromLabel: string
): StrategyBacktestSummary {
  const winsCount = Math.max(
    0,
    Math.min(res.totalTrades, Math.round((res.winRatePct / 100) * res.totalTrades))
  );
  const lossesCount = Math.max(0, res.totalTrades - winsCount);

  return {
    strategyId: res.strategyId,
    strategyName: res.strategyName,
    mappedFromLabel,
    evaluatedFrom: res.evaluatedFrom,
    evaluatedTo: res.evaluatedTo,
    sessionsEvaluated: res.sessionsEvaluated,
    totalTrades: res.totalTrades,
    winsCount,
    lossesCount,
    winRatePct: res.winRatePct,
    avgWinPct: res.avgWinPct,
    avgLossPct: res.avgLossPct,
    avgNetReturnPct: res.avgNetReturnPct,
    profitFactor: res.profitFactor,
    totalNetReturnPct: res.totalNetReturnPct,
    maxDrawdownPct: res.maxDrawdownPct,
    falseBreakoutRatePct: res.falseBreakoutRatePct,
    stopLossHitRatePct: res.stopLossHitRatePct,
    targetHitRatePct: res.targetHitRatePct,
    outOfSampleWinRatePct: res.outOfSampleStats.winRatePct,
    outOfSampleAvgReturnPct: res.outOfSampleStats.avgNetReturnPct,
    regimeBreakdown: res.regimePerformance.map((reg) => {
      const w = Math.max(0, Math.min(reg.trades, Math.round((reg.winRatePct / 100) * reg.trades)));
      return {
        regime: reg.regime,
        trades: reg.trades,
        winsCount: w,
        lossesCount: Math.max(0, reg.trades - w),
        winRatePct: reg.winRatePct,
        avgNetReturnPct: reg.avgNetReturnPct,
      };
    }),
    caveats: res.caveats,
  };
}

export function getCachedStrategyBacktestSummary(params: {
  marketStore: MarketStore;
  floorSheetStore?: FloorSheetStore;
  strategyId: AdvancedBacktestStrategyId;
  mappedFromLabel: string;
  lookbackSessions?: number;
  holdingDays?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
}): StrategyBacktestSummary {
  const dates = params.marketStore.getDates();
  const latestDate = dates[dates.length - 1] ?? '';
  const fsCount = params.floorSheetStore?.getAvailableDates().length ?? 0;
  const lookbackSessions = Math.max(25, Math.min(240, Math.round(params.lookbackSessions ?? 120)));
  const holdingDays = Math.max(3, Math.min(20, Math.round(params.holdingDays ?? 7)));
  const stopLossPct = round2(Math.max(1.5, Math.min(15, params.stopLossPct ?? 4.0)));
  const takeProfitPct = round2(Math.max(2.0, Math.min(35, params.takeProfitPct ?? 8.5)));

  const cacheKey = `${latestDate}|${dates.length}|${fsCount}|${params.strategyId}|${lookbackSessions}|${holdingDays}|${stopLossPct}|${takeProfitPct}`;
  let storeMap = strategyBacktestCacheByStore.get(params.marketStore);
  if (!storeMap) {
    storeMap = new Map<string, StrategyBacktestSummary>();
    strategyBacktestCacheByStore.set(params.marketStore, storeMap);
  }
  const hit = storeMap.get(cacheKey);
  if (hit) {
    return hit.mappedFromLabel === params.mappedFromLabel
      ? hit
      : { ...hit, mappedFromLabel: params.mappedFromLabel };
  }

  const adv = runAdvancedWalkForwardBacktest(
    params.marketStore,
    {
      strategyId: params.strategyId,
      lookbackSessions,
      holdingDays,
      stopLossPct,
      takeProfitPct,
      slippagePct: 0.15,
      cgtRatePct: 7.5,
      initialCapitalNpr: 500_000,
      maxPositions: 5,
    },
    params.floorSheetStore
  );
  const summary = summarizeStrategyResult(adv, params.mappedFromLabel);
  if (storeMap.size >= 40) storeMap.clear();
  storeMap.set(cacheKey, summary);
  return summary;
}

function calcStepRsi(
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

function stepEmaValue(prevEma: number | null, closes: number[], period: number): number | null {
  if (closes.length < period) return null;
  if (prevEma === null) {
    return closes.slice(-period).reduce((a, b) => a + b, 0) / period;
  }
  const k = 2 / (period + 1);
  return closes[closes.length - 1] * k + prevEma * (1 - k);
}

export function runSymbolBacktestCheck(params: {
  marketStore: MarketStore;
  floorSheetStore?: FloorSheetStore;
  symbol: string;
  strategyId: AdvancedBacktestStrategyId;
  lookbackSessions?: number;
  holdingDays?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  slippagePct?: number;
}): SymbolBacktestSummary {
  const sym = params.symbol.toUpperCase();
  const strategyId = params.strategyId;
  const strategyName = STRATEGY_NAMES[strategyId] ?? strategyId;
  const lookbackSessions = Math.max(25, Math.min(360, Math.round(params.lookbackSessions ?? 140)));
  const holdingDays = Math.max(2, Math.min(30, Math.round(params.holdingDays ?? 10)));
  const stopLossPct = round2(Math.max(1.5, Math.min(18, params.stopLossPct ?? 4.5)));
  const takeProfitPct = round2(Math.max(2.0, Math.min(40, params.takeProfitPct ?? 9.5)));
  const rawSlip = Number(params.slippagePct);
  const slippagePct = Math.max(0, Math.min(1.5, Number.isFinite(rawSlip) ? rawSlip : 0.15));

  const allRows: PriceRow[] = params.marketStore
    .getSymbolHistory(sym)
    .filter((r) => r.close > 0 && r.open > 0);

  if (allRows.length < 18) {
    return {
      symbol: sym,
      strategyId,
      strategyName,
      evaluatedFrom: allRows[0]?.date ?? '',
      evaluatedTo: allRows[allRows.length - 1]?.date ?? '',
      sessionsEvaluated: allRows.length,
      stopLossPctUsed: stopLossPct,
      takeProfitPctUsed: takeProfitPct,
      holdingDaysUsed: holdingDays,
      totalTrades: 0,
      winsCount: 0,
      lossesCount: 0,
      winRatePct: 0,
      avgWinPct: 0,
      avgLossPct: 0,
      avgNetReturnPct: 0,
      totalNetReturnPct: 0,
      profitFactor: null,
      bestTradePct: null,
      worstTradePct: null,
      avgHoldingDays: 0,
      recentTrades: [],
      note: `Only ${allRows.length} archived trading session(s) exist for ${sym}; at least 18 sessions are needed for causal backtesting.`,
    };
  }

  const warmupCount = Math.min(25, Math.max(8, Math.floor(allRows.length / 4)));
  const startIdx = Math.max(warmupCount, allRows.length - lookbackSessions);
  const warmupStart = Math.max(0, startIdx - 55);
  const rows = allRows.slice(warmupStart);
  const evalOffset = startIdx - warmupStart;
  const evalRows = rows.slice(evalOffset);

  const fsNasByDate = new Map<string, number>();
  if (params.floorSheetStore && strategyId === 'floorsheet_accum_breakout') {
    try {
      const avail = new Set(params.floorSheetStore.getAvailableDates());
      const overlap = rows.map((r) => r.date).filter((d) => avail.has(d));
      if (overlap.length > 0) {
        const summaries = params.floorSheetStore.repo.getStockSummariesForDates(overlap);
        for (const [d, bucket] of summaries.entries()) {
          const hit = bucket.rows.find((x) => x.symbol.toUpperCase() === sym);
          if (hit) fsNasByDate.set(d, hit.metrics.nas);
        }
      }
    } catch {
      // non-fatal fallback to causal volume proxy
    }
  }

  const closes: number[] = [];
  const highs: number[] = [];
  const volumes: number[] = [];
  const trs: number[] = [];
  let avgGain14: number | null = null;
  let avgLoss14: number | null = null;
  let ema20: number | null = null;
  let ema50: number | null = null;
  let prevClose: number | null = null;

  let openPos: {
    entryDate: string;
    entryIdx: number;
    entryPrice: number;
    shares: number;
    buyTotal: number;
    stopPrice: number;
    targetPrice: number;
  } | null = null;

  const trades: BacktestTradeLogItem[] = [];
  let simCapital = 100_000;
  const cgtRate = 0.075;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const isEval = i >= evalOffset;

    // 1. Check exit on open position first using today's OHLC (conservative stop-before-target)
    if (isEval && openPos) {
      let exitPrice: number | null = null;
      let exitReason: string | null = null;
      if (r.low > 0 && r.low <= openPos.stopPrice) {
        exitPrice = r.open > 0 && r.open < openPos.stopPrice ? r.open : openPos.stopPrice;
        exitReason = 'Stop Loss';
      } else if (r.high >= openPos.targetPrice) {
        exitPrice = r.open >= openPos.targetPrice ? r.open : openPos.targetPrice;
        exitReason = 'Take Profit';
      } else if (i - openPos.entryIdx >= holdingDays) {
        exitPrice = r.close;
        exitReason = 'Time Exit';
      }

      if (exitPrice !== null && exitReason) {
        const cleanExit = roundToNepseTick(exitPrice);
        const sell = calcNepseSellProceeds(
          openPos.shares,
          cleanExit,
          openPos.buyTotal,
          slippagePct,
          cgtRate
        );
        const netRetPct = openPos.buyTotal > 0 ? round2((sell.netProfit / openPos.buyTotal) * 100) : 0;
        simCapital = Math.max(10_000, simCapital + sell.netProfit);
        trades.push({
          symbol: sym,
          entryDate: openPos.entryDate,
          exitDate: r.date,
          holdingDays: Math.max(1, i - openPos.entryIdx),
          entryPrice: openPos.entryPrice,
          exitPrice: cleanExit,
          netReturnPct: netRetPct,
          netPnlNpr: round2(sell.netProfit),
          outcome: sell.netProfit > 0 ? 'Win' : 'Loss',
          exitReason,
        });
        openPos = null;
      }
    }

    // 2. Snapshot strictly prior indicator values before updating with today's bar
    const priorVols = volumes.slice(-20);
    const avg20Vol =
      priorVols.length >= 5 ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length : r.volume;
    const priorHigh20 = highs.length >= 10 ? Math.max(...highs.slice(-20)) : null;
    const priorEma20 = ema20;
    const priorEma50 = ema50;
    const priorTr5 = trs.length >= 5 ? trs.slice(-5).reduce((a, b) => a + b, 0) / 5 : null;
    const priorTr20 =
      trs.length >= 15
        ? trs.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, trs.length)
        : null;
    const vcr = priorTr5 !== null && priorTr20 !== null && priorTr20 > 0 ? priorTr5 / priorTr20 : null;
    const prior3VolAvg =
      volumes.length >= 4 ? volumes.slice(-3).reduce((a, b) => a + b, 0) / 3 : null;
    const hadDryUp =
      prior3VolAvg !== null && avg20Vol > 0 ? prior3VolAvg / avg20Vol <= 0.82 : false;
    const rvol = avg20Vol > 0 ? round2(r.volume / avg20Vol) : 1;

    const prevRef = prevClose ?? (r.prev_close > 0 ? r.prev_close : r.close);
    const trToday = Math.max(
      r.high - r.low,
      Math.abs(r.high - prevRef),
      Math.abs(r.low - prevRef)
    );

    closes.push(r.close);
    highs.push(r.high > 0 ? r.high : r.close);
    volumes.push(Math.max(0, r.volume || 0));
    trs.push(trToday);
    if (closes.length > 80) {
      closes.shift();
      highs.shift();
      volumes.shift();
      trs.shift();
    }

    const rsiStep = calcStepRsi(avgGain14, avgLoss14, closes);
    avgGain14 = rsiStep.avgGain;
    avgLoss14 = rsiStep.avgLoss;
    ema20 = stepEmaValue(ema20, closes, 20);
    ema50 = stepEmaValue(ema50, closes, 50);

    // 3. Evaluate causal entry signal if no position is currently open
    if (isEval && !openPos && i < rows.length - 1 && r.volume > 0) {
      const refPrev = r.prev_close > 0 ? r.prev_close : prevRef;
      const { upperCircuit } = computeNepseCircuitLimits(refPrev);
      const nearCircuit = upperCircuit > 0 && r.close >= upperCircuit * 0.992;

      if (!nearCircuit) {
        const chg = r.diff_pct ?? (refPrev > 0 ? ((r.close - refPrev) / refPrev) * 100 : 0);
        const range = Math.max(0.01, r.high - r.low);
        const closePos = ((r.close - r.low) / range) * 100;
        const vwap = r.vwap && r.vwap > 0 ? r.vwap : r.close;

        let matched = false;
        if (strategyId === 'orb_high_close') {
          matched = rvol >= 1.2 && chg >= 1.2 && closePos >= 65 && r.close >= vwap;
        } else if (strategyId === 'breakout_20d_rvol') {
          matched =
            priorHigh20 !== null &&
            r.close >= priorHigh20 * 0.99 &&
            rvol >= 1.2 &&
            closePos >= 60 &&
            chg > 0.3;
        } else if (strategyId === 'vwap_ema_pullback') {
          matched =
            priorEma20 !== null &&
            (priorEma50 === null || priorEma20 >= priorEma50 * 0.99) &&
            Math.abs((r.close - priorEma20) / priorEma20) <= 0.03 &&
            r.close >= r.open &&
            closePos >= 55 &&
            rvol >= 0.9;
        } else if (strategyId === 'stealth_accum') {
          matched = rvol >= 1.4 && chg >= -0.8 && chg <= 2.5 && closePos >= 58;
        } else if (strategyId === 'oversold_support_bounce') {
          matched =
            rsiStep.rsi !== null &&
            rsiStep.rsi <= 38 &&
            r.close > r.open &&
            closePos >= 58 &&
            rvol >= 0.95;
        } else if (strategyId === 'consolidated_coil_breakout') {
          const coiled = (vcr !== null && vcr <= 0.92) || hadDryUp;
          matched =
            coiled &&
            rvol >= 1.25 &&
            chg >= 0.8 &&
            closePos >= 60 &&
            (priorHigh20 === null || r.close >= priorHigh20 * 0.96);
        } else if (strategyId === 'floorsheet_accum_breakout') {
          const fsNas = fsNasByDate.get(r.date);
          const hasFsAccum =
            fsNas !== undefined
              ? fsNas >= 56
              : rvol >= 1.35 && chg >= -0.5 && chg <= 3.5 && closePos >= 58;
          matched = hasFsAccum && closePos >= 56 && rvol >= 1.0;
        }

        if (matched) {
          const entryPrice = roundToNepseTick(r.close);
          const shares = Math.max(10, Math.floor(100_000 / (entryPrice * 1.005) / 10) * 10);
          const buy = calcNepseBuyCost(shares, entryPrice, slippagePct);
          openPos = {
            entryDate: r.date,
            entryIdx: i,
            entryPrice,
            shares,
            buyTotal: buy.total,
            stopPrice: roundToNepseTick(entryPrice * (1 - stopLossPct / 100)),
            targetPrice: roundToNepseTick(entryPrice * (1 + takeProfitPct / 100)),
          };
        }
      }
    }

    prevClose = r.close;
  }

  // Close open position on final bar so sample stays complete
  if (openPos && rows.length > 0) {
    const last = rows[rows.length - 1];
    const cleanExit = roundToNepseTick(last.close);
    const sell = calcNepseSellProceeds(
      openPos.shares,
      cleanExit,
      openPos.buyTotal,
      slippagePct,
      cgtRate
    );
    const netRetPct = openPos.buyTotal > 0 ? round2((sell.netProfit / openPos.buyTotal) * 100) : 0;
    simCapital = Math.max(10_000, simCapital + sell.netProfit);
    trades.push({
      symbol: sym,
      entryDate: openPos.entryDate,
      exitDate: last.date,
      holdingDays: Math.max(1, rows.length - 1 - openPos.entryIdx),
      entryPrice: openPos.entryPrice,
      exitPrice: cleanExit,
      netReturnPct: netRetPct,
      netPnlNpr: round2(sell.netProfit),
      outcome: sell.netProfit > 0 ? 'Win' : 'Loss',
      exitReason: 'Mark-to-Close',
    });
  }

  const wins = trades.filter((t) => t.outcome === 'Win');
  const losses = trades.filter((t) => t.outcome === 'Loss');
  const grossWin = wins.reduce((s, t) => s + Math.max(0, t.netPnlNpr), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.netPnlNpr), 0));
  const winRatePct = trades.length > 0 ? round2((wins.length / trades.length) * 100) : 0;
  const avgWinPct =
    wins.length > 0 ? round2(wins.reduce((s, t) => s + t.netReturnPct, 0) / wins.length) : 0;
  const avgLossPct =
    losses.length > 0
      ? round2(Math.abs(losses.reduce((s, t) => s + t.netReturnPct, 0) / losses.length))
      : 0;
  const avgNetReturnPct =
    trades.length > 0
      ? round2(trades.reduce((s, t) => s + t.netReturnPct, 0) / trades.length)
      : 0;
  const totalNetReturnPct = round2(((simCapital - 100_000) / 100_000) * 100);
  const profitFactor = grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? null : 0;
  const returns = trades.map((t) => t.netReturnPct);
  const bestTradePct = returns.length > 0 ? Math.max(...returns) : null;
  const worstTradePct = returns.length > 0 ? Math.min(...returns) : null;
  const avgHoldingDays =
    trades.length > 0
      ? round2(trades.reduce((s, t) => s + t.holdingDays, 0) / trades.length)
      : 0;

  const evalFrom = evalRows[0]?.date ?? rows[0]?.date ?? '';
  const evalTo = evalRows[evalRows.length - 1]?.date ?? rows[rows.length - 1]?.date ?? '';

  const note =
    trades.length === 0
      ? `No prior ${strategyName} trigger occurred for ${sym} between ${evalFrom} and ${evalTo} (${evalRows.length} sessions).`
      : `Causal simulation on ${sym} (${evalFrom} to ${evalTo}, ${evalRows.length} sessions, SL -${stopLossPct}% / TP +${takeProfitPct}%, max ${holdingDays}D hold, after NEPSE fees & 7.5% CGT): ${wins.length}W / ${losses.length}L (${winRatePct.toFixed(0)}% win rate).`;

  return {
    symbol: sym,
    strategyId,
    strategyName,
    evaluatedFrom: evalFrom,
    evaluatedTo: evalTo,
    sessionsEvaluated: evalRows.length,
    stopLossPctUsed: stopLossPct,
    takeProfitPctUsed: takeProfitPct,
    holdingDaysUsed: holdingDays,
    totalTrades: trades.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    winRatePct,
    avgWinPct,
    avgLossPct,
    avgNetReturnPct,
    totalNetReturnPct,
    profitFactor,
    bestTradePct,
    worstTradePct,
    avgHoldingDays,
    recentTrades: trades.slice(-15).reverse(),
    note,
  };
}

export function evaluateCardBacktestVerdict(params: {
  symbol: string;
  strategyBacktest: StrategyBacktestSummary;
  symbolBacktest: SymbolBacktestSummary;
}): {
  verdict: CardBacktestCheck['verdict'];
  verdictNote: string;
} {
  const { symbol, strategyBacktest, symbolBacktest } = params;
  let verdict: CardBacktestCheck['verdict'] = 'Insufficient Sample';
  let verdictNote = '';

  const hasSymSample = symbolBacktest.totalTrades >= 3;
  const hasStratSample = strategyBacktest.totalTrades >= 8;

  if (!hasSymSample && !hasStratSample) {
    verdict = 'Insufficient Sample';
    verdictNote = `Limited historical sample (${symbolBacktest.totalTrades} triggers on ${symbol}, ${strategyBacktest.totalTrades} market-wide); treat setup as forward-only.`;
  } else if (
    (symbolBacktest.totalTrades >= 3 &&
      symbolBacktest.winRatePct >= 55 &&
      symbolBacktest.avgNetReturnPct > 0.3 &&
      (symbolBacktest.profitFactor === null || symbolBacktest.profitFactor >= 1.3)) ||
    (strategyBacktest.winRatePct >= 48 &&
      strategyBacktest.avgNetReturnPct > 0.4 &&
      (symbolBacktest.totalTrades < 2 || symbolBacktest.winRatePct >= 50))
  ) {
    verdict = 'Strong Historical Edge';
    verdictNote = `${symbol} logged ${symbolBacktest.winsCount}W/${symbolBacktest.lossesCount}L (${symbolBacktest.winRatePct.toFixed(0)}% WR, avg ${symbolBacktest.avgNetReturnPct >= 0 ? '+' : ''}${symbolBacktest.avgNetReturnPct.toFixed(1)}%) under ${strategyBacktest.strategyName}.`;
  } else if (
    (symbolBacktest.totalTrades >= 2 &&
      symbolBacktest.winRatePct >= 45 &&
      symbolBacktest.avgNetReturnPct >= -0.2) ||
    (strategyBacktest.winRatePct >= 38 && strategyBacktest.avgNetReturnPct >= 0)
  ) {
    verdict = 'Moderate Historical Edge';
    verdictNote = `${symbol}: ${symbolBacktest.winsCount}W/${symbolBacktest.lossesCount}L (${symbolBacktest.winRatePct.toFixed(0)}% WR); NEPSE-wide strategy ${strategyBacktest.winsCount}W/${strategyBacktest.lossesCount}L (${strategyBacktest.winRatePct.toFixed(0)}% WR).`;
  } else {
    verdict = 'Weak Historical Edge';
    verdictNote = `Caution: ${strategyBacktest.strategyName} recorded ${strategyBacktest.winsCount}W/${strategyBacktest.lossesCount}L (${strategyBacktest.winRatePct.toFixed(0)}% WR, avg ${strategyBacktest.avgNetReturnPct.toFixed(1)}%) across recent NEPSE sessions${symbolBacktest.totalTrades > 0 ? `; ${symbol} ${symbolBacktest.winsCount}W/${symbolBacktest.lossesCount}L` : ''}. Require strict market-gate & broker confirmation.`;
  }

  return { verdict, verdictNote };
}

export function buildCardBacktestCheck(params: {
  marketStore: MarketStore;
  floorSheetStore?: FloorSheetStore;
  symbol: string;
  methodId?: TradeDeskMethodId;
  setupLabel?: string;
  strategyMatches?: StrategyScannerId[];
  planEntry?: number;
  planStopLoss?: number;
  planTarget1?: number;
}): CardBacktestCheck {
  const mapped = mapRecommendationToBacktestStrategy({
    methodId: params.methodId,
    setupLabel: params.setupLabel,
    strategyMatches: params.strategyMatches,
  });

  // Derive realistic SL% / TP% from the trade card plan when valid, clamped sensibly
  let stopLossPct = 4.5;
  let takeProfitPct = 9.5;
  if (params.planEntry && params.planEntry > 0) {
    if (params.planStopLoss && params.planStopLoss > 0 && params.planStopLoss < params.planEntry) {
      const rawSl = ((params.planEntry - params.planStopLoss) / params.planEntry) * 100;
      stopLossPct = round2(Math.max(2.0, Math.min(12.0, rawSl)));
    }
    if (params.planTarget1 && params.planTarget1 > params.planEntry) {
      const rawTp = ((params.planTarget1 - params.planEntry) / params.planEntry) * 100;
      takeProfitPct = round2(Math.max(3.5, Math.min(30.0, rawTp)));
    }
  }

  const strategyBacktest = getCachedStrategyBacktestSummary({
    marketStore: params.marketStore,
    floorSheetStore: params.floorSheetStore,
    strategyId: mapped.strategyId,
    mappedFromLabel: mapped.mappedFromLabel,
    lookbackSessions: 120,
    holdingDays: Math.min(10, mapped.defaultHoldingDays),
    stopLossPct: 4.0,
    takeProfitPct: 8.5,
  });

  const symbolBacktest = runSymbolBacktestCheck({
    marketStore: params.marketStore,
    floorSheetStore: params.floorSheetStore,
    symbol: params.symbol,
    strategyId: mapped.strategyId,
    lookbackSessions: 180,
    holdingDays: mapped.defaultHoldingDays,
    stopLossPct,
    takeProfitPct,
  });

  const { verdict, verdictNote } = evaluateCardBacktestVerdict({
    symbol: params.symbol,
    strategyBacktest,
    symbolBacktest,
  });

  return {
    verdict,
    verdictNote,
    strategyBacktest,
    symbolBacktest,
  };
}
