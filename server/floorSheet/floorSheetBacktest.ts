import type {
  BrokerClassificationConfig,
  FloorSheetBacktestConditionStat,
  FloorSheetBacktestHorizon,
  FloorSheetBacktestResponse,
  FloorSheetBacktestTrade,
} from '../../src/types/floorSheet.ts';
import type { MarketStore } from '../marketStore.ts';
import { buildFloorSheetSessionContext } from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';
import { buildTradingIntelligenceFromContext } from './tradingIntelligence.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return round2(
    sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid]
  );
}

/**
 * Strictly causal market regime classification on date T using ONLY EOD bars <= T.
 */
function classifyCausalMarketRegime(
  marketStore: MarketStore,
  asOfDate: string
): 'Bullish' | 'Neutral' | 'Bearish' {
  const allDates = marketStore.getDates().filter((d) => d <= asOfDate);
  if (allDates.length < 3) return 'Neutral';

  const latestRows = marketStore.getDayPrices(allDates[allDates.length - 1], true);
  if (latestRows.length === 0) return 'Neutral';

  let adv = 0;
  let dec = 0;
  let chgSum = 0;
  let chgCount = 0;

  for (const r of latestRows) {
    const pct = r.diff_pct ?? (r.prev_close > 0 ? ((r.close - r.prev_close) / r.prev_close) * 100 : null);
    if (pct === null) continue;
    chgSum += pct;
    chgCount++;
    if (pct > 0.1) adv++;
    else if (pct < -0.1) dec++;
  }

  // Also check 5-day breadth trend up to T
  const recent5 = allDates.slice(-5);
  let fiveDayBreadthSum = 0;
  for (const d of recent5) {
    const rows = marketStore.getDayPrices(d, true);
    let dAdv = 0;
    let dDec = 0;
    for (const r of rows) {
      if (r.diff > 0) dAdv++;
      else if (r.diff < 0) dDec++;
    }
    const tot = dAdv + dDec;
    if (tot > 0) fiveDayBreadthSum += (dAdv - dDec) / tot;
  }

  const breadthToday = adv + dec > 0 ? (adv - dec) / (adv + dec) : 0;
  const avgChg = chgCount > 0 ? chgSum / chgCount : 0;

  if ((breadthToday > 0.14 && avgChg > 0.15) || fiveDayBreadthSum > 0.6) {
    return 'Bullish';
  }
  if ((breadthToday < -0.14 && avgChg < -0.15) || fiveDayBreadthSum < -0.6) {
    return 'Bearish';
  }
  return 'Neutral';
}

export function runCausalFloorSheetBacktest(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  horizonDays?: FloorSheetBacktestHorizon;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): FloorSheetBacktestResponse {
  const horizonDays: FloorSheetBacktestHorizon =
    params.horizonDays === 1 ||
    params.horizonDays === 3 ||
    params.horizonDays === 5 ||
    params.horizonDays === 10
      ? params.horizonDays
      : 5;

  const fsDates = params.floorSheetStore.getAvailableDates();
  const marketDates = params.marketStore.getDates();

  const trades: FloorSheetBacktestTrade[] = [];
  let datesEvaluated = 0;

  for (const entryDate of fsDates) {
    const mIdx = marketDates.indexOf(entryDate);
    if (mIdx < 0 || mIdx + horizonDays >= marketDates.length) {
      continue; // Not enough future market EOD bars to score exit at T + horizonDays
    }
    const exitDate = marketDates[mIdx + horizonDays];

    // Causal view: buildFloorSheetSessionContext with targetDate = entryDate
    // ONLY inspects floor sheet dates <= entryDate and MarketStore history <= entryDate.
    const ctx = buildFloorSheetSessionContext({
      floorSheetStore: params.floorSheetStore,
      marketStore: params.marketStore,
      date: entryDate,
      brokerConfig: params.brokerConfig,
    });
    if (!ctx) continue;

    // Strictly pass NO liveEngine so future live snapshots never leak into past dates
    const intel = buildTradingIntelligenceFromContext({
      ctx,
      marketStore: params.marketStore,
      liveEngine: null,
      minTurnover: 300_000,
    });

    const exitPrices = new Map<string, number>();
    for (const row of params.marketStore.getDayPrices(exitDate, false)) {
      const px = row.close > 0 ? row.close : row.ltp;
      if (px > 0) exitPrices.set(row.symbol.toUpperCase(), px);
    }

    const regime = classifyCausalMarketRegime(params.marketStore, entryDate);
    let evaluatedAnyOnDate = false;

    for (const sig of intel.signals) {
      if (sig.signal !== 'BUY' && sig.signal !== 'SELL') continue;
      const entryPrice = sig.ltp;
      const exitPrice = exitPrices.get(sig.symbol.toUpperCase());
      if (!entryPrice || entryPrice <= 0 || !exitPrice || exitPrice <= 0) continue;

      evaluatedAnyOnDate = true;
      const rawReturnPct = ((exitPrice - entryPrice) / entryPrice) * 100;
      const effectiveReturnPct =
        sig.signal === 'BUY' ? rawReturnPct : -rawReturnPct;

      trades.push({
        entryDate,
        exitDate,
        symbol: sig.symbol,
        signal: sig.signal,
        confidenceScore: sig.confidenceScore,
        entryPrice: round2(entryPrice),
        exitPrice: round2(exitPrice),
        returnPct: round2(effectiveReturnPct),
        win: effectiveReturnPct > 0,
        nas: sig.supportingMetrics.nas,
        bsi: sig.supportingMetrics.bsi,
        drs: sig.supportingMetrics.drs,
        regime,
      });
    }

    if (evaluatedAnyOnDate) datesEvaluated++;
  }

  const buyTrades = trades.filter((t) => t.signal === 'BUY');
  const sellTrades = trades.filter((t) => t.signal === 'SELL');

  const returns = trades.map((t) => t.returnPct);
  const wins = trades.filter((t) => t.win);
  const losses = trades.filter((t) => !t.win);

  const winRatePct =
    trades.length > 0 ? round2((wins.length / trades.length) * 100) : null;
  const avgReturnPct =
    returns.length > 0
      ? round2(returns.reduce((a, b) => a + b, 0) / returns.length)
      : null;
  const medianReturnPct = median(returns);

  // Sequential equity drawdown across chronological trades
  let maxDrawdownPct: number | null = null;
  if (trades.length > 0) {
    let eq = 100;
    let peak = 100;
    let worstDd = 0;
    for (const t of trades) {
      eq *= 1 + t.returnPct / 100;
      if (eq > peak) peak = eq;
      const dd = ((peak - eq) / peak) * 100;
      if (dd > worstDd) worstDd = dd;
    }
    maxDrawdownPct = round2(worstDd);
  }

  const grossProfit = wins.reduce((s, t) => s + Math.max(0, t.returnPct), 0);
  const grossLoss = Math.abs(
    losses.reduce((s, t) => s + Math.min(0, t.returnPct), 0)
  );
  const profitFactor =
    trades.length > 0
      ? grossLoss > 0
        ? round2(grossProfit / grossLoss)
        : grossProfit > 0
          ? 99.9
          : null
      : null;

  const avgWin =
    wins.length > 0
      ? wins.reduce((s, t) => s + t.returnPct, 0) / wins.length
      : null;
  const avgLoss =
    losses.length > 0
      ? Math.abs(losses.reduce((s, t) => s + t.returnPct, 0) / losses.length)
      : null;
  const avgRiskRewardAchieved =
    avgWin !== null && avgLoss !== null && avgLoss > 0
      ? round2(avgWin / avgLoss)
      : null;

  const summarizeBucket = (arr: FloorSheetBacktestTrade[]) => ({
    count: arr.length,
    winRatePct:
      arr.length > 0
        ? round2((arr.filter((x) => x.win).length / arr.length) * 100)
        : null,
    avgReturnPct:
      arr.length > 0
        ? round2(arr.reduce((s, x) => s + x.returnPct, 0) / arr.length)
        : null,
  });

  const regimes: Array<'Bullish' | 'Neutral' | 'Bearish'> = [
    'Bullish',
    'Neutral',
    'Bearish',
  ];
  const byMarketCondition: FloorSheetBacktestConditionStat[] = regimes.map(
    (regime) => {
      const bucket = trades.filter((t) => t.regime === regime);
      const summary = summarizeBucket(bucket);
      return {
        regime,
        trades: summary.count,
        winRatePct: summary.winRatePct,
        avgReturnPct: summary.avgReturnPct,
      };
    }
  );

  const recentTrades = [...trades].reverse().slice(0, 80);

  return {
    generatedAt: new Date().toISOString(),
    horizonDays,
    datesEvaluated,
    strictlyCausal: true,
    totalSignalsEvaluated: trades.length,
    buySignalsCount: buyTrades.length,
    sellSignalsCount: sellTrades.length,
    winRatePct,
    avgReturnPct,
    medianReturnPct,
    maxDrawdownPct,
    profitFactor,
    avgRiskRewardAchieved,
    bySignal: {
      BUY: summarizeBucket(buyTrades),
      SELL: summarizeBucket(sellTrades),
    },
    byMarketCondition,
    recentTrades,
    methodologyNote:
      trades.length > 0
        ? `Strictly causal out-of-sample simulation across ${datesEvaluated} floor sheet date(s): signals at close T use only floor sheet & price bars <= T and are scored against EOD close at T+${horizonDays} trading days (gross return, before brokerage/SEBON fees).`
        : fsDates.length === 0
          ? 'No archived floor sheet sessions exist yet under data/floorsheet/. Collect or import historical floor sheet sessions alongside EOD price CSVs to run causal backtesting.'
          : `Archived floor sheet date(s) (${fsDates.join(', ')}) do not yet have ${horizonDays} subsequent EOD trading day(s) in data/*.csv to evaluate T+${horizonDays} outcomes.`,
  };
}
