import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type { MasterScreenerResponse, MasterScreenerRow } from '../../src/types/fundamental.ts';
import type { LiveTerminalSnapshot } from '../../src/types/liveMarket.ts';
import type { Phase2StockAnalysisRow } from '../../src/types/phase2.ts';
import {
  DEFAULT_CUSTOM_POSITIONAL_ALGO,
  TRADE_DESK_METHOD_LABELS,
  type BullishPatternCandidateRead,
  type BullishPatternScanSummary,
  type ClassicalVolumeBreakoutRead,
  type CustomPositionalAlgoConfig,
  type DeployGoalMode,
  type MarketGateSummary,
  type MultiHorizonTrendMetrics,
  type PortfolioHoldingAction,
  type PortfolioHoldingEvaluation,
  type PositionalAlgoPresetId,
  type PositionalStopStyle,
  type PositionalTrendPlaybookTag,
  type PriceActionSetupRead,
  type ProfitLockAdvisory,
  type StrategyScannerId,
  type TopBuyerBrokerRef,
  type TradeDeskMethodId,
  type TradeDeskRecommendation,
  type TradeDeskResponse,
  type TradeDeskSellItem,
  type TradingStyleTag,
  type TrendDailyBar,
} from '../../src/types/tradeDesk.ts';
import {
  calcNepseBuyCost,
  calcNepseSellProceeds,
  solvePriceForNetProceeds,
} from '../../src/utils/nepseFees.ts';
import { mergeAnalyzerConfig } from '../analyzer/config.ts';
import { detectPriceAction } from '../analyzer/priceAction.ts';
import { detectMarketStructure } from '../analyzer/structure.ts';
import { detectAllSwings } from '../analyzer/swings.ts';
import { detectSupplyDemandZones } from '../analyzer/zones.ts';
import { buildFloorSheetDashboard } from '../floorSheet/floorSheetAnalytics.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import { buildNDayFloorsheetUniverse } from '../floorSheet/nDayFloorsheetEngine.ts';
import { buildPhase2StockUniverse } from '../floorSheet/phase2ConfigAndMetrics.ts';
import type { NDayFloorsheetSymbolIntel } from '../../src/types/tradeDeskIntel.ts';
import { detectBullishBreakoutPatterns } from './patternBreakoutScanner.ts';
import { runAdvancedWalkForwardBacktest } from '../live/advancedBacktester.ts';
import {
  computeAfterCostRr,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from '../live/nepseCostModel.ts';
import { computeTechnicalIndicators } from '../live/technicalIndicators.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import type { Phase5ArchiveStore } from '../phase5/archiveStore.ts';
import {
  buildStockDecisionDashboard,
  createDecisionDashboardContext,
} from './decisionDashboardBuilder.ts';

type WinRateBoostCacheEntry = {
  key: string;
  sessionsAnalyzed: number;
  baselineStrategyName: string;
  baselineWinRatePct: number;
  baselineBeatNepsePct: number;
  tripleLockWinRatePct: number;
  tripleLockBeatNepsePct: number;
  tripleLockOosWinRatePct: number;
  tripleLockOosBeatNepsePct: number;
  tripleLockAvgNetReturnPct: number;
  tripleLockProfitFactor: number | null;
  tripleLockTrades: number;
  winRateLiftPp: number;
  ruleSummary: string;
};

const winRateBoostCacheByStore = new WeakMap<MarketStore, WinRateBoostCacheEntry>();

function getCachedWinRateBoostProof(
  marketStore: MarketStore,
  floorSheetStore?: FloorSheetStore
): WinRateBoostCacheEntry {
  const dates = marketStore.getDates();
  const key = `${dates.length}|${dates[0] ?? ''}|${dates[dates.length - 1] ?? ''}`;
  const cached = winRateBoostCacheByStore.get(marketStore);
  if (cached && cached.key === key) {
    return cached;
  }

  const lb = Math.max(25, Math.min(95, dates.length > 50 ? 95 : dates.length));
  const baseline = runAdvancedWalkForwardBacktest(
    marketStore,
    {
      strategyId: 'triple_lock_win_max',
      lookbackSessions: lb,
      holdingDays: 15,
      stopLossPct: 7,
      takeProfitPct: 16,
      enableScaleOutLock: false,
    },
    floorSheetStore
  );
  const tripleLock = runAdvancedWalkForwardBacktest(
    marketStore,
    {
      strategyId: 'triple_lock_win_max',
      lookbackSessions: lb,
      holdingDays: 15,
      stopLossPct: 7,
      takeProfitPct: 16,
      enableScaleOutLock: true,
      t1ScaleOutPct: 4.5,
      breakevenFloorPct: 2.0,
    },
    floorSheetStore
  );

  const entry: WinRateBoostCacheEntry = {
    key,
    sessionsAnalyzed: tripleLock.sessionsEvaluated || dates.length,
    baselineStrategyName: 'Single-Exit Stage-2 Breakout (No T1 Lock)',
    baselineWinRatePct: baseline.winRatePct,
    baselineBeatNepsePct: baseline.beatNepseWinRatePct,
    tripleLockWinRatePct: tripleLock.winRatePct,
    tripleLockBeatNepsePct: tripleLock.beatNepseWinRatePct,
    tripleLockOosWinRatePct: tripleLock.outOfSampleStats.winRatePct,
    tripleLockOosBeatNepsePct: tripleLock.outOfSampleStats.beatNepseWinRatePct,
    tripleLockAvgNetReturnPct: tripleLock.avgNetReturnPct,
    tripleLockProfitFactor: tripleLock.profitFactor,
    tripleLockTrades: tripleLock.totalTrades,
    winRateLiftPp: round2(tripleLock.winRatePct - baseline.winRatePct),
    ruleSummary:
      'Stage-2 EMA20 > EMA50 · Rs 1 Cr+ Turnover · RS20 >= +2% · Up/Down Vol >= 1.25x · Quiet Coil · Sell 50% @ T1 (+4.5%) & Ratchet SL to +2.0% Net-Green Floor',
  };
  winRateBoostCacheByStore.set(marketStore, entry);
  return entry;
}

export interface DeskHeldHoldingInput {
  symbol: string;
  shares: number;
  buyPrice: number;
  stopLoss?: number | null;
  targetPrice?: number | null;
}

export interface DeskPaperPositionInput {
  id: string;
  symbol: string;
  shares: number;
  entryPrice: number;
  stopLoss: number;
  targets: number[];
}

interface SymbolNDayStats {
  samples: number;
  priorBars: AnalyzerBar[];
  prevNDayHigh: number | null;
  prevNDayLow: number | null;
  avgNDayVol: number;
  avgNDayTurnCr: number;
  returnNDaysPct: number | null;
  upDaysCount: number;
  winDayPct: number | null;
  vcpTightnessNote: string | null;
  rsi14: number | null;
  macdHist: number | null;
  ema20: number | null;
  ema50: number | null;
  atr14: number | null;
  atrPct: number | null;
  nearestSupport: number | null;
  nearestResistance: number | null;
  macroLow: number | null;
  macroHigh: number | null;
  latestW52Low: number | null;
  latestW52High: number | null;
  baseFloorPrice: number | null;
  baseCeilingPrice: number | null;
  baseBoxRangePct: number | null;
  baseMedianVol: number | null;
  recentPriorClusterDays: number;
  recentPriorMaxVol: number;
  ema20SlopePct: number | null;
  baseTouchCount: number;
}

interface Phase5IntelSummary {
  bullFactsCount: number;
  bearFactsCount: number;
  positiveNewsCount: number;
  negativeNewsCount: number;
  headlineNote: string | null;
  corporateActionNote: string | null;
  bearishNote: string | null;
}

interface FloorSheetDayMetric {
  tradingDate?: string;
  fsVwap: number;
  totalValue: number;
  totalQty: number;
  netFlowCr: number;
  nas: number;
  drs: number;
  bsi: number;
  accumBuyVal: number;
  accumBuyQty: number;
  topBuyers: TopBuyerBrokerRef[];
}

function calcAtr14FromBars(bars: AnalyzerBar[]): number | null {
  if (bars.length < 2) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    trs.push(
      Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prevClose),
        Math.abs(cur.low - prevClose)
      )
    );
  }
  const tail = trs.slice(-14);
  if (tail.length === 0) return null;
  return round2(tail.reduce((a, b) => a + b, 0) / tail.length);
}

const histStatsMemoByStore = new WeakMap<
  MarketStore,
  Map<string, Map<string, SymbolNDayStats>>
>();

const fsDeskPrepMemoByStore = new WeakMap<
  FloorSheetStore,
  Map<
    string,
    {
      floorMap: Map<
        string,
        {
          nas: number;
          drs: number;
          bsi: number;
          netTop5FlowCr: number;
          tradingDate: string;
          fsVwap: number | null;
          topBuyers: TopBuyerBrokerRef[];
        }
      >;
      phase2Map: Map<string, Phase2StockAnalysisRow>;
      fsHistoryBySymDate: Map<string, Map<string, FloorSheetDayMetric>>;
      fsOrderedBySym: Map<string, FloorSheetDayMetric[]>;
      floorSheetDatesUsed: string[];
      nDayBySymbol: Map<string, NDayFloorsheetSymbolIntel>;
    }
  >
>();

const phase5MemoByArchive = new WeakMap<
  Phase5ArchiveStore,
  { expiresAt: number; cache: Map<string, Phase5IntelSummary> }
>();

const classicalPaMemoByStore = new WeakMap<
  MarketStore,
  Map<
    string,
    {
      classicalVolumeBreakout: ClassicalVolumeBreakoutRead;
      priceAction: PriceActionSetupRead;
      consolidationDaysUsed: number;
    }
  >
>();

function computeHistoricalNDayStats(
  store: MarketStore,
  tradingDate: string,
  lookbackDays: number
): Map<string, SymbolNDayStats> {
  const allDates = store.getDates();
  const lastAllDate = allDates.length > 0 ? allDates[allDates.length - 1] : '';
  const memoKey = `${tradingDate}|${lookbackDays}|${allDates.length}|${lastAllDate}`;
  let storeMap = histStatsMemoByStore.get(store);
  if (!storeMap) {
    storeMap = new Map();
    histStatsMemoByStore.set(store, storeMap);
  }
  const hit = storeMap.get(memoKey);
  if (hit) return hit;

  const priorDates = allDates.filter((d) => d < tradingDate);
  const fetchDates = priorDates.slice(-Math.max(180, lookbackDays + 20));
  const barsBySym = new Map<string, AnalyzerBar[]>();

  for (const d of fetchDates) {
    for (const r of store.getDayPrices(d, false)) {
      if (r.close <= 0) continue;
      const sym = r.symbol.toUpperCase();
      const arr = barsBySym.get(sym) ?? [];
      const prevClose = r.prev_close > 0 ? r.prev_close : r.close;
      arr.push({
        idx: arr.length,
        date: r.date,
        open: r.open > 0 ? r.open : r.close,
        high: r.high > 0 ? r.high : r.close,
        low: r.low > 0 ? r.low : r.close,
        close: r.close,
        volume: Math.max(0, r.volume || 0),
        turnover: Math.max(0, r.turnover || 0),
        trans: r.trans ?? 0,
        vwap: r.vwap ?? null,
        w52_high: r.w52_high ?? null,
        w52_low: r.w52_low ?? null,
        diff_pct: r.diff_pct ?? null,
        atr14: 0,
        isUpperCircuit: prevClose > 0 ? r.close >= prevClose * 1.095 : false,
        isLowerCircuit: prevClose > 0 ? r.close <= prevClose * 0.905 : false,
        possibleCorpActionGap: false,
        corpActionNote: null,
      });
      barsBySym.set(sym, arr);
    }
  }

  const out = new Map<string, SymbolNDayStats>();

  for (const [symbol, allBars] of barsBySym.entries()) {
    if (allBars.length < 2) continue;
    const windowBars = allBars.slice(-Math.max(1, lookbackDays));
    const volBaselineBars = allBars.slice(-Math.max(5, lookbackDays));
    const samples = windowBars.length;
    const prevNDayHigh = Math.max(...windowBars.map((b) => b.high));
    const prevNDayLow = Math.min(...windowBars.map((b) => b.low));
    const avgNDayVol =
      volBaselineBars.reduce((s, b) => s + b.volume, 0) / volBaselineBars.length;
    const avgNDayTurnCr =
      volBaselineBars.reduce((s, b) => s + b.turnover, 0) / volBaselineBars.length / 1e7;

    const basePrev =
      allBars.length > samples ? allBars[allBars.length - samples - 1].close : windowBars[0].open;
    const lastBar = windowBars[windowBars.length - 1];
    const returnNDaysPct =
      basePrev > 0 ? round2(((lastBar.close - basePrev) / basePrev) * 100) : null;
    let upDaysCount = 0;
    for (let i = 0; i < windowBars.length; i++) {
      const globalIdx = allBars.length - samples + i;
      const prevC = globalIdx > 0 ? allBars[globalIdx - 1].close : windowBars[i].open;
      if (windowBars[i].close > prevC) upDaysCount += 1;
    }
    const winDayPct = round2((upDaysCount / samples) * 100);

    let vcpTightnessNote: string | null = null;
    if (allBars.length >= 10) {
      const last5 = allBars.slice(-5);
      const priorRest = allBars.slice(-Math.max(15, lookbackDays), -5);
      if (priorRest.length >= 4) {
        const range5Pct =
          lastBar.close > 0
            ? ((Math.max(...last5.map((b) => b.high)) - Math.min(...last5.map((b) => b.low))) /
                lastBar.close) *
              100
            : 99;
        const rangePriorPct =
          lastBar.close > 0
            ? ((Math.max(...priorRest.map((b) => b.high)) -
                Math.min(...priorRest.map((b) => b.low))) /
                lastBar.close) *
              100
            : 99;
        if (rangePriorPct > 2.5 && range5Pct <= rangePriorPct * 0.6) {
          vcpTightnessNote = `Tight ${range5Pct.toFixed(1)}% 5D range vs ${rangePriorPct.toFixed(1)}% base`;
        }
      }
    }

    const bundle = computeTechnicalIndicators(allBars);
    const atr14 = calcAtr14FromBars(allBars);
    const lastClose = lastBar.close;

    const supportCandidates = [
      bundle.pivots?.s1 ?? null,
      bundle.pivots?.p ?? null,
      bundle.summary.latestEma20,
      prevNDayLow,
    ].filter((v): v is number => v !== null && v > 0 && v <= lastClose * 1.02);

    const resistanceCandidates = [
      bundle.pivots?.r1 ?? null,
      bundle.pivots?.r2 ?? null,
      prevNDayHigh,
    ].filter((v): v is number => v !== null && v >= lastClose * 0.99);

    const w52Lows = allBars.map((b) => b.w52_low).filter((v): v is number => typeof v === 'number' && v > 0);
    const w52Highs = allBars.map((b) => b.w52_high).filter((v): v is number => typeof v === 'number' && v > 0);
    const latestW52Low = w52Lows.length > 0 ? round2(w52Lows[w52Lows.length - 1]) : null;
    const latestW52High = w52Highs.length > 0 ? round2(w52Highs[w52Highs.length - 1]) : null;
    const macroLow = round2(
      Math.min(...allBars.map((b) => b.low), ...(w52Lows.length > 0 ? [Math.min(...w52Lows)] : []))
    );
    const macroHigh = round2(
      Math.max(...allBars.map((b) => b.high), ...(w52Highs.length > 0 ? [Math.max(...w52Highs)] : []))
    );

    const preBreakoutBars = allBars.length >= 14 ? allBars.slice(0, -3) : allBars;
    let quietBaseSlice = preBreakoutBars.slice(-Math.min(20, preBreakoutBars.length));
    for (const candidateLen of [75, 55, 40, 30, 20]) {
      if (preBreakoutBars.length < candidateLen && candidateLen !== 20) continue;
      const cand = preBreakoutBars.slice(-Math.min(candidateLen, preBreakoutBars.length));
      if (cand.length < 5) continue;
      const cLo = Math.min(...cand.map((b) => b.low));
      const cHi = Math.max(...cand.map((b) => b.high));
      const cRng = cLo > 0 ? ((cHi - cLo) / cLo) * 100 : 999;
      if (cRng <= 24) {
        quietBaseSlice = cand;
        break;
      }
    }
    const baseFloorPrice =
      quietBaseSlice.length >= 5 ? round2(Math.min(...quietBaseSlice.map((b) => b.low))) : null;
    const baseCeilingPrice =
      quietBaseSlice.length >= 5 ? round2(Math.max(...quietBaseSlice.map((b) => b.high))) : null;
    const baseBoxRangePct =
      baseFloorPrice && baseCeilingPrice && baseFloorPrice > 0
        ? round2(((baseCeilingPrice - baseFloorPrice) / baseFloorPrice) * 100)
        : null;
    const baseVolsSorted = quietBaseSlice
      .map((b) => b.volume)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const baseMedianVol =
      baseVolsSorted.length > 0 ? baseVolsSorted[Math.floor(baseVolsSorted.length / 2)] : null;
    const baseTouchCount =
      baseFloorPrice && baseFloorPrice > 0
        ? quietBaseSlice.filter((b) => b.low <= baseFloorPrice * 1.045).length
        : 0;
    const recentPrior4 = allBars.slice(-4);
    const recentPriorMaxVol =
      recentPrior4.length > 0 ? Math.max(...recentPrior4.map((b) => b.volume)) : 0;
    const recentPriorClusterDays =
      baseMedianVol && baseMedianVol > 0
        ? recentPrior4.filter(
            (b) => b.volume >= baseMedianVol * 1.45 && b.close >= b.open * 0.992
          ).length
        : 0;

    const ema20Series = bundle.ema20;
    const ema20Now = ema20Series.length > 0 ? ema20Series[ema20Series.length - 1].value : null;
    const ema20Prev5 = ema20Series.length >= 6 ? ema20Series[ema20Series.length - 6].value : null;
    const ema20SlopePct =
      ema20Now !== null && ema20Prev5 !== null && ema20Prev5 > 0
        ? round2(((ema20Now - ema20Prev5) / ema20Prev5) * 100)
        : null;

    out.set(symbol, {
      samples,
      priorBars: allBars,
      prevNDayHigh,
      prevNDayLow,
      avgNDayVol,
      avgNDayTurnCr: round2(avgNDayTurnCr),
      returnNDaysPct,
      upDaysCount,
      winDayPct,
      vcpTightnessNote,
      rsi14: bundle.summary.latestRsi14,
      macdHist: bundle.summary.latestMacdHist,
      ema20: bundle.summary.latestEma20,
      ema50: bundle.summary.latestEma50,
      atr14,
      atrPct: atr14 !== null && lastClose > 0 ? round2((atr14 / lastClose) * 100) : null,
      nearestSupport:
        supportCandidates.length > 0 ? roundToNepseTick(Math.max(...supportCandidates)) : null,
      nearestResistance:
        resistanceCandidates.length > 0
          ? roundToNepseTick(Math.min(...resistanceCandidates))
          : null,
      macroLow,
      macroHigh,
      latestW52Low,
      latestW52High,
      baseFloorPrice,
      baseCeilingPrice,
      baseBoxRangePct,
      baseMedianVol,
      recentPriorClusterDays,
      recentPriorMaxVol,
      ema20SlopePct,
      baseTouchCount,
    });
  }

  if (storeMap.size >= 8) storeMap.clear();
  storeMap.set(memoKey, out);
  return out;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeHorizonAnchor(
  series: AnalyzerBar[],
  days: number
): { refPrice: number | null; movePct: number | null } {
  if (series.length === 0) return { refPrice: null, movePct: null };
  const last = series[series.length - 1];
  if (series.length === 1) {
    const movePct = last.diff_pct !== null ? round2(last.diff_pct) : null;
    const refPrice =
      movePct !== null && 100 + movePct !== 0
        ? round2(last.close / (1 + movePct / 100))
        : round2(last.open);
    return { refPrice, movePct };
  }
  const k = Math.min(days, series.length);
  const anchorIdx = series.length - k - 1;
  const base = anchorIdx >= 0 ? series[anchorIdx].close : series[0].open;
  if (base <= 0) return { refPrice: null, movePct: null };
  return {
    refPrice: round2(base),
    movePct: round2(((last.close - base) / base) * 100),
  };
}

function computeHorizonReturn(series: AnalyzerBar[], days: number): number | null {
  return computeHorizonAnchor(series, days).movePct;
}

const PA_ANALYZER_CFG = mergeAnalyzerConfig({
  swingLeft: 2,
  swingRight: 2,
  externalSwingLeft: 4,
  externalSwingRight: 4,
  srTolerancePct: 1.8,
  atrPeriod: 14,
});

function stampRollingAtr14(series: AnalyzerBar[]): AnalyzerBar[] {
  if (series.length === 0) return [];
  const out: AnalyzerBar[] = new Array(series.length);
  const trs: number[] = [];
  for (let i = 0; i < series.length; i++) {
    const b = series[i];
    const prevC = i > 0 ? series[i - 1].close : b.open;
    const tr = Math.max(
      b.high - b.low,
      Math.abs(b.high - prevC),
      Math.abs(b.low - prevC)
    );
    trs.push(tr);
    const tail = trs.slice(-14);
    const atr = tail.reduce((a, v) => a + v, 0) / tail.length;
    out[i] = { ...b, idx: i, atr14: round2(atr) };
  }
  return out;
}

function buildMarketGateSummary(params: {
  marketStore: MarketStore;
  liveSnapshot: LiveTerminalSnapshot | null;
  tradingDate: string;
  lookbackDays: number;
}): MarketGateSummary {
  const snap = params.liveSnapshot;
  const nepseIndexValue = snap?.summary.nepseIndex?.currentValue ?? null;
  const nepseIndexChangePct = snap?.summary.nepseIndex?.perChange ?? null;
  const advancers = snap?.summary.advancers ?? 0;
  const decliners = snap?.summary.decliners ?? 0;
  const unchanged = snap?.summary.unchanged ?? 0;

  let pulse: ReturnType<MarketStore['getHomepageCommand']> | null = null;
  try {
    const allDates = params.marketStore.getDates();
    const targetPulseDate = allDates.includes(params.tradingDate)
      ? params.tradingDate
      : allDates[allDates.length - 1];
    if (targetPulseDate) {
      pulse = params.marketStore.getHomepageCommand(
        targetPulseDate,
        Math.max(5, params.lookbackDays),
        true
      );
    }
  } catch {
    pulse = null;
  }

  const effAdv = advancers > 0 || decliners > 0 ? advancers : pulse?.summary.advancers ?? 0;
  const effDec = advancers > 0 || decliners > 0 ? decliners : pulse?.summary.decliners ?? 0;
  const effUnch = advancers > 0 || decliners > 0 ? unchanged : pulse?.summary.unchanged ?? 0;
  const breadthRatioPct =
    effAdv + effDec > 0
      ? round2((effAdv / (effAdv + effDec)) * 100)
      : pulse
        ? round2(clamp(pulse.summary.adRatio * 50, 0, 100))
        : 50;

  const liveTurnoverCr = snap?.summary.totalTurnover ? snap.summary.totalTurnover / 1e7 : 0;
  const pulseTurnoverCr = pulse?.summary.todayTurnover ? pulse.summary.todayTurnover / 1e7 : 0;
  const dailyMarketTurnoverCr = round2(liveTurnoverCr > 0 ? liveTurnoverCr : pulseTurnoverCr);

  const avg5dMarketTurnoverCr =
    pulse?.summary.avg5dTurnover && pulse.summary.avg5dTurnover > 0
      ? round2(pulse.summary.avg5dTurnover / 1e7)
      : null;
  const avgNdMarketTurnoverCr =
    pulse?.summary.avgNdTurnover && pulse.summary.avgNdTurnover > 0
      ? round2(pulse.summary.avgNdTurnover / 1e7)
      : null;

  const turnoverVs5dPct =
    avg5dMarketTurnoverCr && avg5dMarketTurnoverCr > 0 && dailyMarketTurnoverCr > 0
      ? round2(((dailyMarketTurnoverCr - avg5dMarketTurnoverCr) / avg5dMarketTurnoverCr) * 100)
      : pulse?.summary.turnoverVs5dPct !== null && pulse?.summary.turnoverVs5dPct !== undefined
        ? round2(pulse.summary.turnoverVs5dPct)
        : null;

  const turnoverVsNdPct =
    avgNdMarketTurnoverCr && avgNdMarketTurnoverCr > 0 && dailyMarketTurnoverCr > 0
      ? round2(((dailyMarketTurnoverCr - avgNdMarketTurnoverCr) / avgNdMarketTurnoverCr) * 100)
      : pulse?.summary.turnoverVsNdPct !== null && pulse?.summary.turnoverVsNdPct !== undefined
        ? round2(pulse.summary.turnoverVsNdPct)
        : null;

  const netFlowTiltPct =
    pulse?.summary.netFlowTiltPct !== null && pulse?.summary.netFlowTiltPct !== undefined
      ? round2(pulse.summary.netFlowTiltPct)
      : null;

  const chg = nepseIndexChangePct ?? (breadthRatioPct >= 56 ? 0.5 : breadthRatioPct <= 38 ? -0.75 : 0.05);

  const nepseIndexTrend: MarketGateSummary['nepseIndexTrend'] =
    chg >= 0.45 && breadthRatioPct >= 56 && (turnoverVs5dPct === null || turnoverVs5dPct >= 5)
      ? 'Bullish Expansion'
      : (chg >= 0.05 && breadthRatioPct >= 50) || (breadthRatioPct >= 58 && chg > -0.15)
        ? 'Uptrend / Constructive'
        : chg <= -0.7 || breadthRatioPct <= 35 || ((netFlowTiltPct ?? 0) <= -24 && chg < -0.25)
          ? 'Bearish / Distribution'
          : 'Sideways / Selective';

  const liquidityRegime: MarketGateSummary['liquidityRegime'] =
    (turnoverVs5dPct !== null && turnoverVs5dPct >= 15) ||
    (turnoverVsNdPct !== null && turnoverVsNdPct >= 15)
      ? 'Expanding High Liquidity'
      : (turnoverVs5dPct !== null && turnoverVs5dPct <= -20) ||
          (dailyMarketTurnoverCr > 0 && dailyMarketTurnoverCr < 150 && (turnoverVs5dPct ?? 0) < -5)
        ? 'Thin / Contracting Liquidity'
        : 'Healthy Balanced Liquidity';

  const rawSectorSource =
    (snap?.sectorRotations ?? []).length > 0
      ? (snap?.sectorRotations ?? []).map((sr) => ({
          sector: sr.sector,
          avgChangePct: round2(sr.avgChangePct),
          turnoverSharePct: round2(sr.currentSharePct),
          rotationPhase: sr.rotationPhase as string,
        }))
      : (pulse?.sectorHeatmap ?? []).map((sh) => ({
          sector: sh.sector,
          avgChangePct: round2(sh.avgChangePct),
          turnoverSharePct: round2(sh.turnoverSharePct),
          rotationPhase:
            sh.rotationDeltaPct >= 1.5 && sh.avgChangePct > 0
              ? 'Rotating In (Leading)'
              : sh.rotationDeltaPct >= 0.5
                ? 'Emerging Accumulation'
                : sh.avgChangePct < -0.4
                  ? 'Rotating Out (Weakening)'
                  : 'Lagging',
        }));

  const phaseRank = (phase: string): number =>
    phase === 'Rotating In (Leading)'
      ? 3
      : phase === 'Emerging Accumulation'
        ? 2
        : phase === 'Lagging'
          ? 1
          : 0;

  const leadingSectors = [...rawSectorSource]
    .filter(
      (s) =>
        s.avgChangePct >= 0.1 ||
        s.rotationPhase === 'Rotating In (Leading)' ||
        s.rotationPhase === 'Emerging Accumulation'
    )
    .sort((a, b) => {
      const aPos = a.avgChangePct > 0 ? 1 : 0;
      const bPos = b.avgChangePct > 0 ? 1 : 0;
      if (aPos !== bPos) return bPos - aPos;
      return (
        phaseRank(b.rotationPhase) - phaseRank(a.rotationPhase) ||
        b.avgChangePct - a.avgChangePct ||
        b.turnoverSharePct - a.turnoverSharePct
      );
    })
    .slice(0, 4);

  const laggingSectors = [...rawSectorSource]
    .sort((a, b) => a.avgChangePct - b.avgChangePct)
    .filter((s) => s.avgChangePct < 0)
    .slice(0, 3);

  let gateStatus: MarketGateSummary['gateStatus'] = 'SELECTIVE_CAUTION';
  let maxAllowedConfidencePct = 88;
  const gateReasons: string[] = [];

  if (
    nepseIndexTrend === 'Bearish / Distribution' ||
    chg <= -0.65 ||
    breadthRatioPct <= 36 ||
    (liquidityRegime === 'Thin / Contracting Liquidity' && chg < 0)
  ) {
    gateStatus = 'DEFENSIVE_HALT';
    maxAllowedConfidencePct = 76;
  } else if (
    (nepseIndexTrend === 'Bullish Expansion' || nepseIndexTrend === 'Uptrend / Constructive') &&
    breadthRatioPct >= 52 &&
    liquidityRegime !== 'Thin / Contracting Liquidity'
  ) {
    gateStatus = 'RISK_ON_OPEN';
    maxAllowedConfidencePct = 100;
  } else {
    gateStatus = 'SELECTIVE_CAUTION';
    // Allow strict >=90 ONLY if market breadth >= 52% and turnover isn't contracting
    maxAllowedConfidencePct =
      breadthRatioPct >= 52 &&
      chg >= 0 &&
      (turnoverVs5dPct === null || turnoverVs5dPct >= 8)
        ? 93
        : 88;
  }

  if (nepseIndexValue !== null) {
    gateReasons.push(
      `NEPSE Index ${nepseIndexValue.toFixed(2)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%) classified as ${nepseIndexTrend}.`
    );
  } else {
    gateReasons.push(`Index Trend ${nepseIndexTrend} inferred from market breadth (${effAdv} adv / ${effDec} dec).`);
  }

  gateReasons.push(
    `Market Breadth ${breadthRatioPct.toFixed(0)}% positive (${effAdv}↑ vs ${effDec}↓)${
      netFlowTiltPct !== null ? `, Net Flow Tilt ${netFlowTiltPct >= 0 ? '+' : ''}${netFlowTiltPct.toFixed(1)}%` : ''
    }.`
  );

  if (dailyMarketTurnoverCr > 0) {
    gateReasons.push(
      `Daily Turnover Rs ${dailyMarketTurnoverCr.toFixed(1)} Cr (${liquidityRegime}${
        turnoverVs5dPct !== null ? `, ${turnoverVs5dPct >= 0 ? '+' : ''}${turnoverVs5dPct.toFixed(0)}% vs 5D avg` : ''
      }).`
    );
  }

  if (gateStatus === 'DEFENSIVE_HALT') {
    gateReasons.push('High-Conviction >=90% BUY gate LOCKED: weak index/breadth or contracting turnover prevents high-conviction long deployment.');
  } else if (gateStatus === 'SELECTIVE_CAUTION' && maxAllowedConfidencePct < 90) {
    gateReasons.push('Selective Market Gate: BUY confidence capped below 90% until index trend, breadth (>=52%), and turnover expansion align.');
  }

  const gateSummary =
    gateStatus === 'RISK_ON_OPEN'
      ? `Risk-On Market Gate OPEN · ${nepseIndexTrend} · ${breadthRatioPct.toFixed(0)}% breadth · ${liquidityRegime}`
      : gateStatus === 'DEFENSIVE_HALT'
        ? `Defensive Market Gate LOCKED (Max ${maxAllowedConfidencePct}%) · ${nepseIndexTrend} · Capital Preservation Active`
        : `Selective Caution Gate (Cap ${maxAllowedConfidencePct}%) · ${nepseIndexTrend} · Focus on Top Leading Sectors`;

  return {
    nepseIndexValue: nepseIndexValue !== null ? round2(nepseIndexValue) : null,
    nepseIndexChangePct: nepseIndexChangePct !== null ? round2(nepseIndexChangePct) : null,
    nepseIndexTrend,
    advancers: effAdv,
    decliners: effDec,
    unchanged: effUnch,
    breadthRatioPct,
    dailyMarketTurnoverCr,
    avg5dMarketTurnoverCr,
    avgNdMarketTurnoverCr,
    turnoverVs5dPct,
    turnoverVsNdPct,
    netFlowTiltPct,
    liquidityRegime,
    leadingSectors,
    laggingSectors,
    gateStatus,
    maxAllowedConfidencePct,
    gateSummary,
    gateReasons,
  };
}

function analyzeClassicalAndPriceAction(params: {
  fullSeries: AnalyzerBar[];
  lookbackDays: number;
  ltp: number;
  rvolN: number;
  rtoN: number;
  turnoverCr: number;
  closePosPct: number;
  breakoutCleared: boolean;
  vcpTightnessNote: string | null;
  cai: number | null;
  nas: number | null;
}): {
  classicalVolumeBreakout: ClassicalVolumeBreakoutRead;
  priceAction: PriceActionSetupRead;
  consolidationDaysUsed: number;
} {
  const stamped = stampRollingAtr14(params.fullSeries);
  const n = stamped.length;
  const lastBar = stamped[n - 1];

  // Defaults if series is very short
  let priceAction: PriceActionSetupRead = {
    structureTrend: 'Ranging',
    lastBreak: null,
    lastBreakDirection: null,
    candlePattern: null,
    patternBias: null,
    srZoneKind: null,
    srLevel: null,
    srDistPct: null,
    demandZone: null,
    supplyZone: null,
    isBreakoutRetest: false,
    isDemandZoneBounce: false,
    isTrendReversal: false,
    vsaSignal: null,
    score: 35,
    summary: 'Limited bar history for structural price-action mapping.',
  };

  if (n >= 8) {
    const swings = detectAllSwings(stamped, PA_ANALYZER_CFG);
    const { breaks, trendState } = detectMarketStructure(stamped, swings, PA_ANALYZER_CFG);
    const sdZones = detectSupplyDemandZones(stamped);
    const pa = detectPriceAction(stamped, swings, PA_ANALYZER_CFG);

    const lastBreak = breaks.length > 0 ? breaks[breaks.length - 1] : null;
    const recentBreaks = breaks.filter((b) => b.barIndex >= n - 6);
    const bullishReversalBreak = recentBreaks.find(
      (b) => b.direction === 'bullish' && (b.kind === 'CHoCH' || b.kind === 'MSS')
    );

    const recentCandles = pa.candlePatterns.filter((c) => c.barIndex >= n - 3);
    const bullCandle =
      recentCandles.find((c) => c.direction === 'bullish') ??
      recentCandles[recentCandles.length - 1] ??
      null;

    // Nearest S/R Zone (prefer nearest Support/Flip zone below LTP when identifying support anchor)
    const sortedSr = [...pa.srZones].sort(
      (a, b) => Math.abs(params.ltp - a.mid) - Math.abs(params.ltp - b.mid)
    );
    const topSr = sortedSr[0] ?? null;
    const supportSr =
      [...pa.srZones]
        .filter((z) => z.kind !== 'Resistance' && z.mid <= params.ltp * 1.015)
        .sort((a, b) => Math.abs(params.ltp - a.mid) - Math.abs(params.ltp - b.mid))[0] ?? null;
    const effectiveSr = supportSr ?? topSr;
    const srDistPct =
      effectiveSr && effectiveSr.mid > 0
        ? round2(((params.ltp - effectiveSr.mid) / effectiveSr.mid) * 100)
        : null;

    // Nearest Demand Zone below or around LTP
    const demandCandidates = sdZones
      .filter((z) => z.kind === 'Demand' && z.bottom <= params.ltp * 1.02)
      .sort((a, b) => b.top - a.top);
    const nearestDemand = demandCandidates[0] ?? null;
    const demandZone = nearestDemand
      ? {
          low: nearestDemand.bottom,
          high: nearestDemand.top,
          freshness: nearestDemand.freshness,
          pattern: nearestDemand.pattern,
          distPct: round2(((params.ltp - nearestDemand.top) / Math.max(0.1, nearestDemand.top)) * 100),
        }
      : null;

    // Nearest Supply Zone above LTP
    const supplyCandidates = sdZones
      .filter((z) => z.kind === 'Supply' && z.top >= params.ltp * 0.995)
      .sort((a, b) => a.bottom - b.bottom);
    const nearestSupply = supplyCandidates[0] ?? null;
    const supplyZone = nearestSupply
      ? {
          low: nearestSupply.bottom,
          high: nearestSupply.top,
          freshness: nearestSupply.freshness,
          pattern: nearestSupply.pattern,
          distPct: round2(((nearestSupply.bottom - params.ltp) / Math.max(0.1, params.ltp)) * 100),
        }
      : null;

    const recentBoEvents = pa.breakoutEvents.filter((e) => e.barIndex >= n - 4);
    const isBreakoutRetest =
      recentBoEvents.some((e) => e.direction === 'bullish' && (e.kind === 'Retest' || e.kind === 'Breakout')) ||
      (topSr !== null &&
        topSr.kind !== 'Resistance' &&
        lastBar.low <= topSr.top * 1.012 &&
        params.ltp >= topSr.mid &&
        params.closePosPct >= 52);

    const isDemandZoneBounce =
      demandZone !== null &&
      lastBar.low <= demandZone.high * 1.022 &&
      params.ltp >= demandZone.low &&
      params.closePosPct >= 50;

    const isTrendReversal =
      Boolean(bullishReversalBreak) ||
      (trendState === 'Bullish' &&
        Boolean(bullCandle && bullCandle.direction === 'bullish') &&
        (isDemandZoneBounce || (topSr !== null && topSr.kind === 'Support')));

    const recentVsa = pa.vsaSignals.filter((v) => v.barIndex >= n - 3);
    const topVsa =
      recentVsa.find((v) => v.direction === 'bullish') ??
      recentVsa[recentVsa.length - 1] ??
      null;

    let paScore = 24;
    if (trendState === 'Bullish') paScore += 20;
    else if (trendState === 'Ranging') paScore += 9;
    if (lastBreak?.direction === 'bullish') {
      paScore += lastBreak.kind === 'CHoCH' || lastBreak.kind === 'MSS' ? 14 : 10;
    } else if (lastBreak?.direction === 'bearish') {
      paScore -= 12;
    }
    if (isBreakoutRetest) paScore += 16;
    if (isDemandZoneBounce) paScore += demandZone?.freshness === 'Fresh' ? 16 : 11;
    if (bullCandle?.direction === 'bullish') paScore += 10;
    else if (bullCandle?.direction === 'bearish') paScore -= 10;
    if (topVsa?.direction === 'bullish') paScore += 9;
    else if (topVsa?.direction === 'bearish') paScore -= 12;
    if (supplyZone && supplyZone.distPct < 2.2) paScore -= 10;
    else if (!supplyZone || supplyZone.distPct >= 5.5) paScore += 6;

    paScore = round2(clamp(paScore, 0, 100));

    const parts: string[] = [];
    parts.push(`${trendState} structure`);
    if (lastBreak) parts.push(`${lastBreak.kind} (${lastBreak.direction})`);
    if (isBreakoutRetest) parts.push('S/R Breakout Retest');
    if (isDemandZoneBounce && demandZone) parts.push(`${demandZone.freshness} ${demandZone.pattern} Demand Bounce`);
    if (bullCandle && bullCandle.direction === 'bullish') parts.push(bullCandle.pattern);
    if (topVsa && topVsa.direction === 'bullish') parts.push(topVsa.kind);

    priceAction = {
      structureTrend: trendState,
      lastBreak: lastBreak?.kind ?? null,
      lastBreakDirection: lastBreak?.direction ?? null,
      candlePattern: bullCandle?.pattern ?? null,
      patternBias: bullCandle?.direction ?? null,
      srZoneKind: effectiveSr?.kind ?? null,
      srLevel: effectiveSr?.mid ?? null,
      srDistPct,
      demandZone,
      supplyZone,
      isBreakoutRetest,
      isDemandZoneBounce,
      isTrendReversal,
      vsaSignal: topVsa?.kind ?? null,
      score: paScore,
      summary: parts.join(' · '),
    };
  }

  // Classical Volume Breakout Strategy from Support / Accumulation / Consolidation
  let classical: ClassicalVolumeBreakoutRead = {
    triggered: false,
    patternKind: 'None',
    supportOrBaseLevel: null,
    consolidationRangePct: null,
    breakoutAbovePct: null,
    rvolConfirmed: params.rvolN >= 1.35,
    turnoverConfirmed: params.rtoN >= 1.2 && params.turnoverCr >= 0.25,
    score: 15,
    summary: 'No verified volume breakout from support/base active.',
  };

  const consolidationDaysUsed = Math.max(5, Math.min(params.lookbackDays || 20, 30));
  if (n >= 7) {
    const baseSlice = stamped.slice(Math.max(0, n - 1 - consolidationDaysUsed), n - 1);
    const baseHigh = baseSlice.length > 0 ? Math.max(...baseSlice.map((b) => b.high)) : lastBar.high;
    const baseLow = baseSlice.length > 0 ? Math.min(...baseSlice.map((b) => b.low)) : lastBar.low;
    const baseRangePct =
      baseLow > 0 ? round2(((baseHigh - baseLow) / baseLow) * 100) : 99;

    const nearRecentBars = stamped.slice(Math.max(0, n - 7), n - 1);
    const supportAnchor =
      priceAction.demandZone?.high ??
      (priceAction.srZoneKind !== 'Resistance' ? priceAction.srLevel : null) ??
      baseLow;
    const testedSupportBase =
      nearRecentBars.some((b) => b.low <= supportAnchor * 1.032 && b.close >= supportAnchor * 0.97) ||
      lastBar.low <= supportAnchor * 1.028 ||
      priceAction.isDemandZoneBounce ||
      priceAction.isBreakoutRetest;

    const rvolConfirmed = params.rvolN >= 1.35;
    const turnoverConfirmed =
      (params.rtoN >= 1.2 || params.rvolN >= 1.5) && params.turnoverCr >= 0.2;

    // Breakout above consolidation ceiling OR tight coil upper-edge expansion OR volume surge off support
    const tightBase = baseRangePct <= 14 || Boolean(params.vcpTightnessNote);
    const clearedBaseCeiling = params.ltp > baseHigh * 0.992 || params.breakoutCleared;
    const tightCoilThrust =
      tightBase &&
      params.ltp >= baseHigh * 0.985 &&
      lastBar.close > lastBar.open &&
      params.rvolN >= 1.5;
    const prevDayBar = n >= 2 ? stamped[n - 2] : null;
    const lastBarGainPct =
      prevDayBar && prevDayBar.close > 0
        ? ((lastBar.close - prevDayBar.close) / prevDayBar.close) * 100
        : 0;
    const surgingOffSupport =
      testedSupportBase &&
      params.ltp >= supportAnchor * 1.008 &&
      params.ltp <= supportAnchor * 1.065 &&
      (lastBar.close > lastBar.open || lastBarGainPct >= 0.5) &&
      params.closePosPct >= 56;

    const triggered =
      rvolConfirmed &&
      turnoverConfirmed &&
      params.closePosPct >= 55 &&
      (clearedBaseCeiling || tightCoilThrust || surgingOffSupport);

    let patternKind: ClassicalVolumeBreakoutRead['patternKind'] = 'None';
    if (triggered) {
      if (surgingOffSupport && !clearedBaseCeiling) {
        patternKind = 'Support Zone Breakout';
      } else if (
        (params.cai !== null && params.cai >= 56) ||
        (params.nas !== null && params.nas >= 56)
      ) {
        patternKind = 'Accumulation Base Breakout';
      } else if (tightBase) {
        patternKind = 'Consolidation Coil Breakout';
      } else {
        patternKind = 'Support Zone Breakout';
      }
    } else if (testedSupportBase && tightBase) {
      patternKind = 'Consolidation Coil Breakout';
    }

    const breakoutAbovePct =
      baseHigh > 0 ? round2(((params.ltp - baseHigh) / baseHigh) * 100) : null;

    let cvScore = 15;
    if (rvolConfirmed) cvScore += params.rvolN >= 2.0 ? 28 : 20;
    else if (params.rvolN >= 1.15) cvScore += 10;
    if (turnoverConfirmed) cvScore += 15;
    if (clearedBaseCeiling) cvScore += 20;
    else if (surgingOffSupport) cvScore += 16;
    if (testedSupportBase) cvScore += 12;
    if (tightBase) cvScore += 10;
    if (params.closePosPct >= 70) cvScore += 7;
    cvScore = round2(clamp(cvScore, 0, 100));

    const summary = triggered
      ? `${patternKind} above Rs ${supportAnchor.toFixed(1)} (${params.rvolN.toFixed(2)}x RVOL, ${baseRangePct.toFixed(1)}% base range)`
      : patternKind !== 'None'
        ? `Coiling near ${baseRangePct.toFixed(1)}% base (${params.rvolN.toFixed(2)}x RVOL — awaiting expansion)`
        : `No classical volume breakout (${params.rvolN.toFixed(2)}x RVOL)`;

    classical = {
      triggered,
      patternKind,
      supportOrBaseLevel: round2(supportAnchor),
      consolidationRangePct: baseRangePct,
      breakoutAbovePct,
      rvolConfirmed,
      turnoverConfirmed,
      score: cvScore,
      summary,
    };
  }

  return {
    classicalVolumeBreakout: classical,
    priceAction,
    consolidationDaysUsed,
  };
}

function summarizePhase5ForSymbol(
  archive: Phase5ArchiveStore | undefined,
  symbol: string,
  cache: Map<string, Phase5IntelSummary>
): Phase5IntelSummary | null {
  if (!archive) return null;
  const cached = cache.get(symbol);
  if (cached) return cached;

  try {
    const facts = archive.getCompanyKnowledgeFacts(symbol);
    const news = archive.getCompanyNews(symbol, 10);
    const actions = archive.getCompanyCorporateActions(symbol);

    if (facts.length === 0 && news.length === 0 && actions.length === 0) {
      const empty: Phase5IntelSummary = {
        bullFactsCount: 0,
        bearFactsCount: 0,
        positiveNewsCount: 0,
        negativeNewsCount: 0,
        headlineNote: null,
        corporateActionNote: null,
        bearishNote: null,
      };
      cache.set(symbol, empty);
      return empty;
    }

    let bullFactsCount = 0;
    let bearFactsCount = 0;
    for (const f of facts) {
      const st = f.statement.toLowerCase();
      if (
        f.topic === 'Risk Factor' ||
        /\b(loss|decline|downgrade|default|npl rise|penalty|suspension|delay)\b/.test(st)
      ) {
        bearFactsCount += 1;
      } else if (
        f.topic === 'Earnings Driver' ||
        f.topic === 'Expansion & Pipeline' ||
        f.topic === 'Dividend Policy' ||
        /\b(growth|surge|profit|commissioned|bonus|dividend|upgrade|expansion|surplus)\b/.test(st)
      ) {
        bullFactsCount += 1;
      }
    }

    const positiveNews = news.filter((n) => n.sentimentBias === 'Positive');
    const negativeNews = news.filter((n) => n.sentimentBias === 'Negative');

    const topPositiveNews = [...positiveNews].sort((a, b) => b.importanceScore - a.importanceScore)[0];
    const topNegativeNews = [...negativeNews].sort((a, b) => b.importanceScore - a.importanceScore)[0];
    const topFact = facts[0];

    const rawHeadline =
      topPositiveNews?.title ||
      (topFact ? topFact.statement : null) ||
      news[0]?.title ||
      null;
    const headlineNote = rawHeadline
      ? rawHeadline.length > 115
        ? `${rawHeadline.slice(0, 112)}…`
        : rawHeadline
      : null;

    const latestAction = actions[0];
    const corporateActionNote = latestAction ? latestAction.headline.slice(0, 95) : null;

    const rawBear =
      topNegativeNews?.title ||
      facts.find((f) => f.topic === 'Risk Factor')?.statement ||
      null;
    const bearishNote = rawBear
      ? rawBear.length > 115
        ? `${rawBear.slice(0, 112)}…`
        : rawBear
      : null;

    const summary: Phase5IntelSummary = {
      bullFactsCount,
      bearFactsCount,
      positiveNewsCount: positiveNews.length,
      negativeNewsCount: negativeNews.length,
      headlineNote,
      corporateActionNote,
      bearishNote,
    };
    cache.set(symbol, summary);
    return summary;
  } catch {
    return null;
  }
}

export function buildTradeDeskRecommendations(params: {
  marketStore: MarketStore;
  liveSnapshot: LiveTerminalSnapshot | null;
  masterScreener: MasterScreenerResponse;
  floorSheetStore?: FloorSheetStore;
  phase5Archive?: Phase5ArchiveStore;
  fundamentalVault?: FundamentalVault;
  regulatoryKb?: RegulatoryKnowledgeBase;
  heldHoldings?: DeskHeldHoldingInput[];
  paperPositions?: DeskPaperPositionInput[];
  lookbackDays?: number;
  deployBudgetNpr?: number;
  deployGoal?: DeployGoalMode;
  maxSingleStockPct?: number;
  minAvgTurnCr?: number;
  roundLot10?: boolean;
  positionalAlgoConfig?: Partial<CustomPositionalAlgoConfig> | null;
}): TradeDeskResponse {
  const lookbackDays = clamp(Math.round(params.lookbackDays ?? 20), 1, 120);
  const deployBudgetNpr = Math.max(10_000, Math.round(params.deployBudgetNpr ?? 200_000));
  const deployGoal: DeployGoalMode = params.deployGoal ?? 'balanced';
  const maxSingleStockPct = clamp(params.maxSingleStockPct ?? 25, 10, 50);
  const minAvgTurnCr = Math.max(0, params.minAvgTurnCr ?? 0.35);
  const roundLot10 = params.roundLot10 !== false;

  const snap = params.liveSnapshot;
  const tradingDate =
    snap?.summary.tradingDate ||
    params.masterScreener.marketDate ||
    new Date().toISOString().slice(0, 10);

  const histStatsMap = computeHistoricalNDayStats(params.marketStore, tradingDate, lookbackDays);
  const masterMap = new Map<string, MasterScreenerRow>();
  for (const r of params.masterScreener.rows) {
    masterMap.set(r.symbol.toUpperCase(), r);
  }

  const heldMap = new Map<string, DeskHeldHoldingInput>();
  for (const h of params.heldHoldings ?? []) {
    if (h.symbol && h.shares > 0) {
      heldMap.set(h.symbol.trim().toUpperCase(), h);
    }
  }

  const paperMap = new Map<string, DeskPaperPositionInput>();
  for (const p of params.paperPositions ?? []) {
    if (p.symbol && p.shares > 0) {
      paperMap.set(p.symbol.trim().toUpperCase(), p);
    }
  }

  const marketDatesNow = params.marketStore.getDates();
  const marketFingerprint = `${marketDatesNow.length}|${marketDatesNow[marketDatesNow.length - 1] ?? ''}`;

  // Equal-weight NEPSE daily/5D/20D benchmark return map for causal relative strength & upside capture
  const eqRetByDate = new Map<string, number>();
  const priorBenchDates = marketDatesNow.filter((d) => d < tradingDate).slice(-45);
  const benchDailyRets: number[] = [];
  for (const d of priorBenchDates) {
    const dayRows = params.marketStore.getDayPrices(d, false);
    let rSum = 0;
    let rCnt = 0;
    for (const r of dayRows) {
      if (r.close <= 0) continue;
      const rc =
        typeof r.diff_pct === 'number' && Number.isFinite(r.diff_pct)
          ? r.diff_pct
          : r.prev_close > 0
            ? ((r.close - r.prev_close) / r.prev_close) * 100
            : null;
      if (rc !== null && Number.isFinite(rc) && Math.abs(rc) <= 11) {
        rSum += rc;
        rCnt += 1;
      }
    }
    if (rCnt > 0) {
      const avg = rSum / rCnt;
      eqRetByDate.set(d, avg);
      benchDailyRets.push(avg);
    }
  }
  const todayEqRet =
    snap?.summary.nepseIndex?.perChange !== null && snap?.summary.nepseIndex?.perChange !== undefined
      ? snap.summary.nepseIndex.perChange
      : snap && snap.stocks.length > 0
        ? snap.stocks.reduce((a, b) => a + b.changePct, 0) / snap.stocks.length
        : null;
  if (todayEqRet !== null && Number.isFinite(todayEqRet)) {
    eqRetByDate.set(tradingDate, todayEqRet);
    benchDailyRets.push(todayEqRet);
  }
  const bench5Slice = benchDailyRets.slice(-5);
  const bench10Slice = benchDailyRets.slice(-10);
  const bench20Slice = benchDailyRets.slice(-20);
  const nepse5dBenchPct =
    bench5Slice.length >= 3
      ? round2((bench5Slice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100)
      : null;
  const nepse10dBenchPct =
    bench10Slice.length >= 4
      ? round2((bench10Slice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100)
      : null;
  const nepse20dBenchPct =
    bench20Slice.length >= 5
      ? round2((bench20Slice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100)
      : null;

  let floorMap = new Map<
    string,
    {
      nas: number;
      drs: number;
      bsi: number;
      netTop5FlowCr: number;
      tradingDate: string;
      fsVwap: number | null;
      topBuyers: TopBuyerBrokerRef[];
    }
  >();
  let phase2Map = new Map<string, Phase2StockAnalysisRow>();
  let fsHistoryBySymDate = new Map<string, Map<string, FloorSheetDayMetric>>();
  let fsOrderedBySym = new Map<string, FloorSheetDayMetric[]>();
  let floorSheetDatesUsed: string[] = [];
  let nDayBySymbol = new Map<string, NDayFloorsheetSymbolIntel>();

  if (params.floorSheetStore) {
    const availFsDates = params.floorSheetStore.getAvailableDates();
    if (availFsDates.length > 0) {
      const fsPrepKey = `${params.floorSheetStore.cacheVersion}|${availFsDates.join(',')}|${marketFingerprint}|${lookbackDays}`;
      let fsPrepMap = fsDeskPrepMemoByStore.get(params.floorSheetStore);
      if (!fsPrepMap) {
        fsPrepMap = new Map();
        fsDeskPrepMemoByStore.set(params.floorSheetStore, fsPrepMap);
      }
      const fsPrepHit = fsPrepMap.get(fsPrepKey);
      if (fsPrepHit) {
        floorMap = fsPrepHit.floorMap;
        phase2Map = fsPrepHit.phase2Map;
        fsHistoryBySymDate = fsPrepHit.fsHistoryBySymDate;
        fsOrderedBySym = fsPrepHit.fsOrderedBySym;
        floorSheetDatesUsed = fsPrepHit.floorSheetDatesUsed;
        nDayBySymbol = fsPrepHit.nDayBySymbol;
      } else {
        try {
          const fsDash = buildFloorSheetDashboard({
            floorSheetStore: params.floorSheetStore,
            marketStore: params.marketStore,
          });
          if (fsDash.tradingDate) {
            for (const s of fsDash.allStocks) {
              floorMap.set(s.symbol.toUpperCase(), {
                nas: s.metrics.nas,
                drs: s.metrics.drs,
                bsi: s.metrics.bsi,
                netTop5FlowCr: round2(s.netTop5FlowValue / 1e7),
                tradingDate: fsDash.tradingDate,
                fsVwap: s.totalQty > 0 ? round2(s.totalValue / s.totalQty) : null,
                topBuyers: (s.topBuyBrokers || []).slice(0, 3).map((b) => ({
                  brokerId: b.brokerId,
                  sharePct: round2(b.sharePct),
                  avgRate: round2(b.avgRate),
                  netValueCr: round2(b.netValue / 1e7),
                })),
              });
            }
          }
        } catch {
          // non-fatal
        }

        try {
          const p2 = buildPhase2StockUniverse({
            floorSheetStore: params.floorSheetStore,
            marketStore: params.marketStore,
          });
          if (p2?.stockBySymbol) {
            phase2Map = p2.stockBySymbol;
          }
          if (p2?.sessions && p2.sessions.length > 0) {
            const slicedSessions = p2.sessions.slice(-Math.min(lookbackDays, p2.sessions.length));
            floorSheetDatesUsed = slicedSessions.map((ss) => ss.tradingDate);
            for (const sess of slicedSessions) {
              for (const row of sess.stocks) {
                const sym = row.symbol.toUpperCase();
                if (row.totalQty <= 0) continue;
                let dayAccumVal = 0;
                let dayAccumQty = 0;
                const dayBuyRefs: TopBuyerBrokerRef[] = [];
                for (const b of row.topBuyBrokers || []) {
                  if (b.netValue > 0 && b.avgRate > 0 && b.qty > 0) {
                    dayAccumVal += b.value;
                    dayAccumQty += b.qty;
                  }
                  if (dayBuyRefs.length < 3) {
                    dayBuyRefs.push({
                      brokerId: b.brokerId,
                      sharePct: round2(b.sharePct),
                      avgRate: round2(b.avgRate),
                      netValueCr: round2(b.netValue / 1e7),
                    });
                  }
                }
                const metric: FloorSheetDayMetric = {
                  tradingDate: sess.tradingDate,
                  fsVwap: round2(row.totalValue / row.totalQty),
                  totalValue: row.totalValue,
                  totalQty: row.totalQty,
                  netFlowCr: round2(row.netTop5FlowValue / 1e7),
                  nas: row.metrics.nas,
                  drs: row.metrics.drs,
                  bsi: row.metrics.bsi,
                  accumBuyVal: dayAccumVal,
                  accumBuyQty: dayAccumQty,
                  topBuyers: dayBuyRefs,
                };
                const dMap = fsHistoryBySymDate.get(sym) ?? new Map<string, FloorSheetDayMetric>();
                dMap.set(sess.tradingDate, metric);
                fsHistoryBySymDate.set(sym, dMap);

                const ord = fsOrderedBySym.get(sym) ?? [];
                ord.push(metric);
                fsOrderedBySym.set(sym, ord);
              }
            }
          }
        } catch {
          // non-fatal
        }

        try {
          const nDayRes = buildNDayFloorsheetUniverse({
            floorSheetStore: params.floorSheetStore,
            marketStore: params.marketStore,
            masterScreener: params.masterScreener,
            windowDays: lookbackDays,
            endDate: tradingDate || undefined,
          });
          nDayBySymbol = nDayRes.bySymbol;
        } catch {
          // non-fatal
        }

        if (fsPrepMap.size >= 8) fsPrepMap.clear();
        fsPrepMap.set(fsPrepKey, {
          floorMap,
          phase2Map,
          fsHistoryBySymDate,
          fsOrderedBySym,
          floorSheetDatesUsed,
          nDayBySymbol,
        });
      }
    }
  }

  const dashboardCtx = createDecisionDashboardContext({
    tradingDate,
    lookbackDays,
    marketStore: params.marketStore,
    floorSheetStore: params.floorSheetStore,
    masterScreener: params.masterScreener,
    nDayBySymbol,
    fundamentalVault: params.fundamentalVault,
    regulatoryKb: params.regulatoryKb,
    phase5Archive: params.phase5Archive,
  });

  let phase5Cache: Map<string, Phase5IntelSummary>;
  if (params.phase5Archive) {
    const now = Date.now();
    const existingP5 = phase5MemoByArchive.get(params.phase5Archive);
    if (existingP5 && existingP5.expiresAt > now) {
      phase5Cache = existingP5.cache;
    } else {
      phase5Cache = new Map<string, Phase5IntelSummary>();
      phase5MemoByArchive.set(params.phase5Archive, {
        expiresAt: now + 60_000,
        cache: phase5Cache,
      });
    }
  } else {
    phase5Cache = new Map<string, Phase5IntelSummary>();
  }

  let classicalPaMap = classicalPaMemoByStore.get(params.marketStore);
  if (!classicalPaMap) {
    classicalPaMap = new Map();
    classicalPaMemoByStore.set(params.marketStore, classicalPaMap);
  }

  // Step 0: Evaluate Macro NEPSE Market Gate BEFORE any BUY evaluation
  const marketGate = buildMarketGateSummary({
    marketStore: params.marketStore,
    liveSnapshot: snap,
    tradingDate,
    lookbackDays,
  });
  const leadingSectorSet = new Set(marketGate.leadingSectors.map((ls) => ls.sector));
  const sectorRotationMap = new Map(
    (snap?.sectorRotations ?? []).map((sr) => [sr.sector, sr])
  );

  const liveStocks = snap?.stocks ?? [];
  const nepseChg = marketGate.nepseIndexChangePct ?? 0;
  const adv = marketGate.advancers;
  const dec = marketGate.decliners;

  const regimeLabel: TradeDeskResponse['marketRegime']['label'] =
    marketGate.gateStatus === 'RISK_ON_OPEN'
      ? 'Risk-On / Breakout Favorable'
      : marketGate.gateStatus === 'DEFENSIVE_HALT'
        ? 'Defensive / Capital Preservation'
        : 'Selective Rotation';

  interface StockInputItem {
    symbol: string;
    companyName: string;
    sector: string;
    ltp: number;
    prevClose: number;
    changePct: number;
    open: number;
    high: number;
    low: number;
    volume: number;
    turnoverCr: number;
    transactions: number;
    vwap: number | null;
    vwapSpreadPct: number | null;
    closePosPct: number;
    rvol20: number;
    rto20: number;
    rvol1d: number;
    compositeOpportunityScore: number;
    directionalPressureScore: number;
    breakoutStage: string;
    divergenceType: string;
    hasOrb: boolean;
    hasVwapReclaim: boolean;
    hasHighCloseAccum: boolean;
  }

  const baseStockInputs: StockInputItem[] =
    liveStocks.length > 0
      ? liveStocks.map((s) => ({
          symbol: s.symbol.toUpperCase(),
          companyName: s.companyName,
          sector: s.sector,
          ltp: s.ltp,
          prevClose: s.prevClose,
          changePct: s.changePct,
          open: s.open,
          high: s.high,
          low: s.low,
          volume: s.volume,
          turnoverCr: s.turnover / 1e7,
          transactions: s.transactions,
          vwap: s.vwap,
          vwapSpreadPct: s.vwapSpreadPct,
          closePosPct: s.closePosPct,
          rvol20: s.rvol,
          rto20: s.rto,
          rvol1d: s.volumeSpikeRatio1d,
          compositeOpportunityScore: s.compositeOpportunityScore,
          directionalPressureScore: s.directionalPressureScore,
          breakoutStage: s.breakoutWatch.stage,
          divergenceType: s.divergenceType,
          hasOrb: s.intradayPatterns.some((p) => p.id === 'orb'),
          hasVwapReclaim: s.intradayPatterns.some((p) => p.id === 'vwap_reclaim'),
          hasHighCloseAccum: s.intradayPatterns.some((p) => p.id === 'high_close_accum'),
        }))
      : params.masterScreener.rows.map((r) => ({
          symbol: r.symbol.toUpperCase(),
          companyName: r.companyName,
          sector: r.sector,
          ltp: r.ltp ?? 0,
          prevClose: r.ltp ?? 0,
          changePct: r.changePct ?? 0,
          open: r.ltp ?? 0,
          high: r.ltp ?? 0,
          low: r.ltp ?? 0,
          volume: r.liquidity.latestVolume,
          turnoverCr: r.liquidity.latestTurnoverCr,
          transactions: 0,
          vwap: r.ltp ?? null,
          vwapSpreadPct: r.technical.vwapPct,
          closePosPct: 60,
          rvol20: r.liquidity.volumeSpikeMult ?? 1,
          rto20: r.liquidity.turnoverSpikeMult ?? 1,
          rvol1d: r.liquidity.volumeSpikeMult ?? 1,
          compositeOpportunityScore: r.liquidity.playerInterestScore,
          directionalPressureScore: (r.changePct ?? 0) * 10,
          breakoutStage: r.technical.breakout20d ? 'Breaking Out' : 'None',
          divergenceType: 'None',
          hasOrb: false,
          hasVwapReclaim: false,
          hasHighCloseAccum: r.liquidity.accumulationFlag,
        }));

  const inputSymSet = new Set(baseStockInputs.map((i) => i.symbol));
  const extraPositionInputs: StockInputItem[] = [];
  for (const sym of new Set([...heldMap.keys(), ...paperMap.keys()])) {
    if (inputSymSet.has(sym)) continue;
    const master = masterMap.get(sym);
    const held = heldMap.get(sym);
    const paper = paperMap.get(sym);
    const fallbackLtp = master?.ltp && master.ltp > 0 ? master.ltp : paper?.entryPrice ?? held?.buyPrice ?? 0;
    if (fallbackLtp <= 0) continue;
    extraPositionInputs.push({
      symbol: sym,
      companyName: master?.companyName ?? sym,
      sector: master?.sector ?? 'Others',
      ltp: fallbackLtp,
      prevClose: fallbackLtp,
      changePct: master?.changePct ?? 0,
      open: fallbackLtp,
      high: fallbackLtp,
      low: fallbackLtp,
      volume: master?.liquidity.latestVolume ?? 0,
      turnoverCr: master?.liquidity.latestTurnoverCr ?? 0,
      transactions: 0,
      vwap: fallbackLtp,
      vwapSpreadPct: master?.technical.vwapPct ?? null,
      closePosPct: 50,
      rvol20: master?.liquidity.volumeSpikeMult ?? 1,
      rto20: master?.liquidity.turnoverSpikeMult ?? 1,
      rvol1d: master?.liquidity.volumeSpikeMult ?? 1,
      compositeOpportunityScore: master?.liquidity.playerInterestScore ?? 0,
      directionalPressureScore: (master?.changePct ?? 0) * 10,
      breakoutStage: 'None',
      divergenceType: 'None',
      hasOrb: false,
      hasVwapReclaim: false,
      hasHighCloseAccum: false,
    });
  }

  const allEvaluatedInputs = [...baseStockInputs, ...extraPositionInputs];
  const candidates: TradeDeskRecommendation[] = [];
  const sellItems: TradeDeskSellItem[] = [];
  const profitLockAdvisories: ProfitLockAdvisory[] = [];
  const sectorRet20Agg = new Map<string, { sum: number; count: number }>();
  const tripleLockRawBySym = new Map<
    string,
    {
      avgTurn20Cr: number;
      avgAbsMove20Pct: number;
      turnAccel: number;
      ret20dPct: number | null;
      rs20Pct: number | null;
      rs5Pct: number | null;
      upDownVol20Ratio: number | null;
      upsideCaptureRatio: number | null;
    }
  >();

  // Cache per-symbol evaluation context for held/paper Portfolio Evaluator
  const evalCtxBySym = new Map<
    string,
    {
      ltp: number;
      sector: string;
      changePct: number;
      rvolN: number;
      aboveEma20: boolean;
      emaAligned: boolean;
      ema20: number | null;
      rsi14: number | null;
      atr14: number;
      priceAction: PriceActionSetupRead;
      classicalVolumeBreakout: ClassicalVolumeBreakoutRead;
      sellItem: TradeDeskSellItem | null;
      profitLock: ProfitLockAdvisory | null;
      candidate: TradeDeskRecommendation | null;
      master: MasterScreenerRow | undefined;
      p2Row: Phase2StockAnalysisRow | undefined;
      windowNetAccCr: number | null;
      effVwapSpreadPct: number | null;
      bullishPatterns: BullishPatternScanSummary;
    }
  >();

  for (const s of allEvaluatedInputs) {
    if (s.ltp <= 0) continue;
    const master = masterMap.get(s.symbol);
    const hist = histStatsMap.get(s.symbol);
    const fsEdge = floorMap.get(s.symbol);
    const p2Row = phase2Map.get(s.symbol);
    const heldPos = heldMap.get(s.symbol);
    const paperPos = paperMap.get(s.symbol);
    const isUserHolding = Boolean(heldPos);
    const isPaperOpen = Boolean(paperPos);

    const avgNDayTurnCr = hist?.avgNDayTurnCr ?? master?.liquidity.avgTurnover20Cr ?? s.turnoverCr;
    const rvolN =
      hist && hist.avgNDayVol > 0 ? round2(s.volume / hist.avgNDayVol) : round2(s.rvol20 || 1);
    const rtoN =
      avgNDayTurnCr > 0 ? round2(s.turnoverCr / avgNDayTurnCr) : round2(s.rto20 || 1);

    const ema20 = hist?.ema20 ?? master?.technical.ema20 ?? null;
    const ema50 = hist?.ema50 ?? null;
    const rsi14 = hist?.rsi14 ?? master?.technical.rsi14 ?? null;
    const macdHist = hist?.macdHist ?? null;
    const aboveEma20 = ema20 !== null ? s.ltp >= ema20 : Boolean(master?.technical.aboveEma20);
    const emaAligned = ema20 !== null && ema50 !== null ? ema20 >= ema50 : aboveEma20;

    // -------------------------------------------------------------------------
    // Multi-Horizon Trend + Price & Turnover Incremental Staircase + FS VWAP
    // -------------------------------------------------------------------------
    const todayBar: AnalyzerBar = {
      idx: hist?.priorBars.length ?? 0,
      date: tradingDate,
      open: s.open > 0 ? s.open : s.ltp,
      high: s.high > 0 ? s.high : s.ltp,
      low: s.low > 0 ? s.low : s.ltp,
      close: s.ltp,
      volume: s.volume,
      turnover: s.turnoverCr * 1e7,
      trans: s.transactions,
      vwap: s.vwap,
      w52_high: null,
      w52_low: null,
      diff_pct: s.changePct,
      atr14: 0,
      isUpperCircuit: false,
      isLowerCircuit: false,
      possibleCorpActionGap: false,
      corpActionNote: null,
    };
    const fullSeries = [...(hist?.priorBars ?? []), todayBar];
    const winSlice = fullSeries.slice(-lookbackDays);

    let priceUpStreak = 0;
    for (let i = fullSeries.length - 1; i >= 0; i--) {
      const cur = fullSeries[i];
      const prevC = i > 0 ? fullSeries[i - 1].close : cur.open;
      const chg = i === fullSeries.length - 1 ? s.changePct : prevC > 0 ? ((cur.close - prevC) / prevC) * 100 : 0;
      if (chg > 0.05) priceUpStreak++;
      else break;
    }

    let priceDownStreak = 0;
    for (let i = fullSeries.length - 1; i >= 0; i--) {
      const cur = fullSeries[i];
      const prevC = i > 0 ? fullSeries[i - 1].close : cur.open;
      const chg = i === fullSeries.length - 1 ? s.changePct : prevC > 0 ? ((cur.close - prevC) / prevC) * 100 : 0;
      if (chg < -0.05) priceDownStreak++;
      else break;
    }

    let higherHighsCount = 0;
    let higherLowsCount = 0;
    for (let i = 1; i < winSlice.length; i++) {
      if (winSlice[i].high >= winSlice[i - 1].high) higherHighsCount++;
      if (winSlice[i].low >= winSlice[i - 1].low) higherLowsCount++;
    }

    let turnoverIncrementalStreak = 0;
    for (let i = fullSeries.length - 1; i >= 1; i--) {
      if (fullSeries[i].turnover > fullSeries[i - 1].turnover * 1.02) {
        turnoverIncrementalStreak++;
      } else {
        break;
      }
    }

    let turnoverTrendPct: number | null = null;
    if (winSlice.length >= 2) {
      const mid = Math.floor(winSlice.length / 2);
      const firstHalf = winSlice.slice(0, mid);
      const secondHalf = winSlice.slice(mid);
      const avg1 = firstHalf.reduce((acc, b) => acc + b.turnover, 0) / firstHalf.length;
      const avg2 = secondHalf.reduce((acc, b) => acc + b.turnover, 0) / secondHalf.length;
      if (avg1 > 0) turnoverTrendPct = round2(((avg2 - avg1) / avg1) * 100);
    } else if (hist && hist.avgNDayTurnCr > 0) {
      turnoverTrendPct = round2(((s.turnoverCr - hist.avgNDayTurnCr) / hist.avgNDayTurnCr) * 100);
    }

    const avgWindowTurnoverCr =
      winSlice.length > 0
        ? round2(winSlice.reduce((acc, b) => acc + b.turnover / 1e7, 0) / winSlice.length)
        : round2(s.turnoverCr);

    const ret1dPct = round2(s.changePct);
    const ret2dPct = computeHorizonReturn(fullSeries, 2);
    const ret3dPct = computeHorizonReturn(fullSeries, 3);
    const ret5dPct = computeHorizonReturn(fullSeries, 5);
    const ret7dPct = computeHorizonReturn(fullSeries, 7);
    const ret20dPct = computeHorizonReturn(fullSeries, 20);
    const rsVsNepse5dPct =
      ret5dPct !== null && nepse5dBenchPct !== null
        ? round2(ret5dPct - nepse5dBenchPct)
        : ret5dPct;
    const rsVsNepse20dPct =
      ret20dPct !== null && nepse20dBenchPct !== null
        ? round2(ret20dPct - nepse20dBenchPct)
        : ret20dPct;

    const effLast20 = fullSeries.slice(-20);
    let upVol20 = 0;
    let downVol20 = 0;
    let absMoveSum20 = 0;
    let turnSum20 = 0;
    for (let k = 0; k < effLast20.length; k++) {
      const b = effLast20[k];
      const prevC =
        k > 0
          ? effLast20[k - 1].close
          : fullSeries[fullSeries.length - effLast20.length - 1]?.close ?? b.open;
      const bChg = b.diff_pct ?? (prevC > 0 ? ((b.close - prevC) / prevC) * 100 : 0);
      if (bChg > 0.1) upVol20 += b.volume;
      else if (bChg < -0.1) downVol20 += b.volume;
      absMoveSum20 += Math.abs(bChg);
      turnSum20 += b.turnover > 0 ? b.turnover : b.close * b.volume;
    }
    const upDownVol20Ratio = effLast20.length >= 8 ? round2(upVol20 / Math.max(1, downVol20)) : null;
    const avgTurn20Cr =
      effLast20.length > 0 ? round2(turnSum20 / effLast20.length / 1e7) : round2(s.turnoverCr);
    const avgAbsMove20Pct =
      effLast20.length > 0 ? round2(absMoveSum20 / effLast20.length) : round2(Math.abs(s.changePct));
    const effLast5 = effLast20.slice(-5);
    const avgTurn5Cr =
      effLast5.length > 0
        ? effLast5.reduce((a, b) => a + (b.turnover > 0 ? b.turnover : b.close * b.volume), 0) /
          effLast5.length /
          1e7
        : avgTurn20Cr;
    const turnAccel20 = avgTurn20Cr > 0 ? round2(avgTurn5Cr / avgTurn20Cr) : 1;

    if (ret20dPct !== null && s.sector && avgTurn20Cr >= 0.15) {
      const secAgg = sectorRet20Agg.get(s.sector) ?? { sum: 0, count: 0 };
      secAgg.sum += ret20dPct;
      secAgg.count += 1;
      sectorRet20Agg.set(s.sector, secAgg);
    }

    const effLast40 = fullSeries.slice(-40);
    let upCapNepseSum = 0;
    let upCapSymSum = 0;
    let upCapDays = 0;
    for (let k = 0; k < effLast40.length; k++) {
      const b = effLast40[k];
      const prevC =
        k > 0
          ? effLast40[k - 1].close
          : fullSeries[fullSeries.length - effLast40.length - 1]?.close ?? b.open;
      const bChg = b.diff_pct ?? (prevC > 0 ? ((b.close - prevC) / prevC) * 100 : 0);
      const nepseDChg = eqRetByDate.get(b.date) ?? 0;
      if (nepseDChg > 0.1) {
        upCapNepseSum += nepseDChg;
        upCapSymSum += bChg;
        upCapDays += 1;
      }
    }
    const upsideCaptureRatio =
      upCapDays >= 2 && upCapNepseSum > 0.2 ? round2(upCapSymSum / upCapNepseSum) : null;

    tripleLockRawBySym.set(s.symbol, {
      avgTurn20Cr,
      avgAbsMove20Pct,
      turnAccel: turnAccel20,
      ret20dPct,
      rs20Pct: rsVsNepse20dPct,
      rs5Pct: rsVsNepse5dPct,
      upDownVol20Ratio,
      upsideCaptureRatio,
    });

    let consol35RangePct: number | null = null;
    let distFromConsol35AvgPct: number | null = null;
    if ((hist?.priorBars.length ?? 0) >= 20 && hist) {
      const cLen = Math.min(35, hist.priorBars.length);
      const cSlice = hist.priorBars.slice(-cLen);
      const cHi = Math.max(...cSlice.map((b) => b.high));
      const cLo = Math.min(...cSlice.map((b) => b.low));
      if (cLo > 0) {
        consol35RangePct = round2(((cHi - cLo) / cLo) * 100);
        const vSum = cSlice.reduce((a, b) => a + b.volume, 0);
        const tSum = cSlice.reduce((a, b) => a + b.turnover, 0);
        const avgP =
          vSum > 0
            ? tSum / vSum
            : cSlice.reduce((a, b) => a + b.close, 0) / Math.max(1, cSlice.length);
        if (avgP > 0) {
          distFromConsol35AvgPct = round2(((s.ltp - avgP) / avgP) * 100);
        }
      }
    }

    const horizonAnchor = computeHorizonAnchor(fullSeries, lookbackDays);
    const windowReturnPct =
      lookbackDays === 1 ? ret1dPct : horizonAnchor.movePct;
    const nDayRefPrice = horizonAnchor.refPrice;
    const nDayMovePct = windowReturnPct;

    // N-day Consolidation Average Price, Support Average Price & 52W Range
    const consolidationAvgDaysUsed = winSlice.length;
    let consolidationAvgPrice: number | null = null;
    if (winSlice.length > 0) {
      let cTurn = 0;
      let cVol = 0;
      for (const wb of winSlice) {
        if (wb.volume > 0 && wb.turnover > 0) {
          cTurn += wb.turnover;
          cVol += wb.volume;
        }
      }
      if (cVol > 0) {
        consolidationAvgPrice = round2(cTurn / cVol);
      } else {
        consolidationAvgPrice = round2(
          winSlice.reduce((acc, wb) => acc + wb.close, 0) / winSlice.length
        );
      }
    }

    let nDaySupportAvgPrice: number | null = null;
    if (winSlice.length > 0) {
      const sortedLows = winSlice
        .map((wb) => wb.low)
        .filter((v) => Number.isFinite(v) && v > 0)
        .sort((a, b) => a - b);
      if (sortedLows.length > 0) {
        const supportTake = Math.max(1, Math.ceil(sortedLows.length * 0.4));
        const supportCluster = sortedLows.slice(0, supportTake);
        nDaySupportAvgPrice = round2(
          supportCluster.reduce((acc, v) => acc + v, 0) / supportCluster.length
        );
      }
    }

    const rawW52Low = hist?.latestW52Low ?? hist?.macroLow ?? null;
    const rawW52High = hist?.latestW52High ?? hist?.macroHigh ?? null;
    const week52Low =
      rawW52Low !== null && rawW52Low > 0
        ? round2(Math.min(rawW52Low, s.low > 0 ? s.low : rawW52Low))
        : hist?.macroLow ?? null;
    const week52High =
      rawW52High !== null && rawW52High > 0
        ? round2(Math.max(rawW52High, s.high > 0 ? s.high : rawW52High))
        : hist?.macroHigh ?? null;
    const week52PositionPct =
      week52Low !== null && week52High !== null && week52High > week52Low
        ? round2(clamp(((s.ltp - week52Low) / (week52High - week52Low)) * 100, 0, 100))
        : null;

    // Floor Sheet VWAP & Cumulative Net Accumulation over window
    const fsDaysList = fsOrderedBySym.get(s.symbol) ?? [];
    const fsDateMap = fsHistoryBySymDate.get(s.symbol);
    let floorSheetVwap1d: number | null = fsEdge?.fsVwap ?? null;
    if (floorSheetVwap1d === null && fsDaysList.length > 0) {
      floorSheetVwap1d = fsDaysList[fsDaysList.length - 1].fsVwap;
    }

    let floorSheetVwapWindow: number | null = null;
    let windowNetAccCr: number | null = null;
    let windowAvgNas: number | null = null;
    let windowAvgDrs: number | null = null;
    let windowBrokerAccumWap: number | null = null;
    let windowBrokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | 'Consolidation VWAP' | null = null;
    let topAccumBrokersNote: string | null = null;

    if (fsDaysList.length > 0) {
      const sumVal = fsDaysList.reduce((acc, d) => acc + d.totalValue, 0);
      const sumQty = fsDaysList.reduce((acc, d) => acc + d.totalQty, 0);
      if (sumQty > 0) floorSheetVwapWindow = round2(sumVal / sumQty);
      windowNetAccCr = round2(fsDaysList.reduce((acc, d) => acc + d.netFlowCr, 0));
      windowAvgNas = round2(fsDaysList.reduce((acc, d) => acc + d.nas, 0) / fsDaysList.length);
      windowAvgDrs = round2(fsDaysList.reduce((acc, d) => acc + d.drs, 0) / fsDaysList.length);

      const sumAccumVal = fsDaysList.reduce((acc, d) => acc + d.accumBuyVal, 0);
      const sumAccumQty = fsDaysList.reduce((acc, d) => acc + d.accumBuyQty, 0);
      if (sumAccumQty > 0) {
        windowBrokerAccumWap = round2(sumAccumVal / sumAccumQty);
        windowBrokerAccumSource = 'Broker Accum Avg';
      } else if (floorSheetVwapWindow !== null) {
        windowBrokerAccumWap = floorSheetVwapWindow;
        windowBrokerAccumSource = 'Floorsheet VWAP';
      }

      const bAgg = new Map<string, number>();
      for (const d of fsDaysList) {
        for (const b of d.topBuyers) {
          if (b.netValueCr > 0) {
            bAgg.set(b.brokerId, (bAgg.get(b.brokerId) ?? 0) + b.netValueCr);
          }
        }
      }
      const topB = Array.from(bAgg.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      if (topB.length > 0) {
        topAccumBrokersNote = topB
          .map(([id, cr]) => `#${id} (+${cr.toFixed(2)}Cr)`)
          .join(', ');
      }
    } else if (fsEdge) {
      windowNetAccCr = fsEdge.netTop5FlowCr;
      windowAvgNas = round2(fsEdge.nas);
      windowAvgDrs = round2(fsEdge.drs);
      const posBuyers = (fsEdge.topBuyers || []).filter((b) => b.netValueCr > 0 && b.avgRate > 0);
      if (posBuyers.length > 0) {
        const wSum = posBuyers.reduce((acc, b) => acc + b.avgRate * b.netValueCr, 0);
        const wWeight = posBuyers.reduce((acc, b) => acc + b.netValueCr, 0);
        windowBrokerAccumWap = wWeight > 0 ? round2(wSum / wWeight) : fsEdge.fsVwap;
        windowBrokerAccumSource = 'Broker Accum Avg';
        topAccumBrokersNote = posBuyers
          .slice(0, 3)
          .map((b) => `#${b.brokerId} (+${b.netValueCr.toFixed(2)}Cr)`)
          .join(', ');
      } else if (fsEdge.fsVwap) {
        windowBrokerAccumWap = fsEdge.fsVwap;
        windowBrokerAccumSource = 'Floorsheet VWAP';
      }
    }

    if (windowBrokerAccumWap === null && hist && hist.priorBars.length >= 5) {
      let turnSum = 0;
      let volSum = 0;
      for (const pb of hist.priorBars.slice(-20)) {
        if (pb.volume > 0 && pb.turnover > 0) {
          turnSum += pb.turnover;
          volSum += pb.volume;
        }
      }
      if (volSum > 0) {
        windowBrokerAccumWap = round2(turnSum / volSum);
        windowBrokerAccumSource = 'Consolidation VWAP';
      }
    }

    // Top 3 Accumulating Brokers' Overall Avg & Support-Line Avg Buying Price
    const ndSymbolIntel = nDayBySymbol.get(s.symbol.toUpperCase());
    let top3AccumBrokers: Array<{
      brokerId: string;
      avgBuyRate: number;
      netValueCr: number;
      sharePct: number;
      pctOfFloat: number | null;
    }> = [];
    if (ndSymbolIntel && ndSymbolIntel.repeatedBuyers.length > 0) {
      top3AccumBrokers = ndSymbolIntel.repeatedBuyers
        .filter((b) => b.avgBuyRate > 0 && b.netQty > 0)
        .sort((a, b) => b.netValueCr - a.netValueCr)
        .slice(0, 3)
        .map((b) => ({
          brokerId: b.brokerId,
          avgBuyRate: round2(b.avgBuyRate),
          netValueCr: round2(b.netValueCr),
          sharePct: round2(b.sharePct),
          pctOfFloat: b.pctOfFloatedShares ?? null,
        }));
    }
    if (top3AccumBrokers.length === 0 && fsDaysList.length > 0) {
      const aggMap = new Map<
        string,
        { netCr: number; weightedPrice: number; weight: number; sharePctMax: number }
      >();
      for (const d of fsDaysList) {
        for (const b of d.topBuyers) {
          if (b.netValueCr > 0 && b.avgRate > 0) {
            const cur = aggMap.get(b.brokerId) ?? {
              netCr: 0,
              weightedPrice: 0,
              weight: 0,
              sharePctMax: 0,
            };
            cur.netCr += b.netValueCr;
            cur.weightedPrice += b.avgRate * b.netValueCr;
            cur.weight += b.netValueCr;
            cur.sharePctMax = Math.max(cur.sharePctMax, b.sharePct);
            aggMap.set(b.brokerId, cur);
          }
        }
      }
      top3AccumBrokers = Array.from(aggMap.entries())
        .sort((a, b) => b[1].netCr - a[1].netCr)
        .slice(0, 3)
        .map(([brokerId, st]) => ({
          brokerId,
          avgBuyRate: round2(st.weight > 0 ? st.weightedPrice / st.weight : 0),
          netValueCr: round2(st.netCr),
          sharePct: round2(st.sharePctMax),
          pctOfFloat: null,
        }));
    }
    if (top3AccumBrokers.length === 0 && fsEdge && fsEdge.topBuyers.length > 0) {
      top3AccumBrokers = fsEdge.topBuyers
        .filter((b) => b.netValueCr > 0 && b.avgRate > 0)
        .slice(0, 3)
        .map((b) => ({
          brokerId: b.brokerId,
          avgBuyRate: round2(b.avgRate),
          netValueCr: round2(b.netValueCr),
          sharePct: round2(b.sharePct),
          pctOfFloat: null,
        }));
    }

    if (top3AccumBrokers.length > 0) {
      topAccumBrokersNote = top3AccumBrokers
        .map((b) => `#${b.brokerId} (+${b.netValueCr.toFixed(2)}Cr)`)
        .join(', ');
    }

    let top3BrokersAvgBuyPrice: number | null = null;
    if (top3AccumBrokers.length > 0) {
      let wSum = 0;
      let wDen = 0;
      for (const b of top3AccumBrokers) {
        const w = Math.max(0.01, b.netValueCr);
        wSum += b.avgBuyRate * w;
        wDen += w;
      }
      if (wDen > 0) top3BrokersAvgBuyPrice = round2(wSum / wDen);
    }

    let top3SupportBuyAvgPrice: number | null = null;
    if (fsDaysList.length > 0) {
      const supCeiling =
        nDaySupportAvgPrice && nDaySupportAvgPrice > 0
          ? nDaySupportAvgPrice * 1.045
          : consolidationAvgPrice ?? s.ltp;
      const top3Ids = new Set(top3AccumBrokers.map((b) => b.brokerId));
      let sWeighted = 0;
      let sWeight = 0;
      for (const d of fsDaysList) {
        if (d.fsVwap > supCeiling) continue;
        for (const b of d.topBuyers) {
          if (b.avgRate > 0 && b.netValueCr > 0 && (top3Ids.size === 0 || top3Ids.has(b.brokerId))) {
            sWeighted += b.avgRate * b.netValueCr;
            sWeight += b.netValueCr;
          }
        }
      }
      if (sWeight > 0) {
        top3SupportBuyAvgPrice = round2(sWeighted / sWeight);
      }
    }
    if (top3SupportBuyAvgPrice === null && top3BrokersAvgBuyPrice !== null) {
      top3SupportBuyAvgPrice = top3BrokersAvgBuyPrice;
    }
    const top3BrokerRefRate = top3SupportBuyAvgPrice ?? top3BrokersAvgBuyPrice;
    const top3BrokerSpreadPct =
      top3BrokerRefRate && top3BrokerRefRate > 0
        ? round2(((s.ltp - top3BrokerRefRate) / top3BrokerRefRate) * 100)
        : null;

    const effectiveVwap: number | null =
      floorSheetVwapWindow && lookbackDays > 1
        ? floorSheetVwapWindow
        : floorSheetVwap1d ?? (s.vwap ? round2(s.vwap) : null);
    const vwapSource: MultiHorizonTrendMetrics['vwapSource'] =
      floorSheetVwapWindow && lookbackDays > 1
        ? 'FloorSheet_ND'
        : floorSheetVwap1d
          ? 'FloorSheet_1D'
          : s.vwap
            ? 'Live_Session'
            : 'None';
    const effVwapSpreadPct =
      effectiveVwap && effectiveVwap > 0
        ? round2(((s.ltp - effectiveVwap) / effectiveVwap) * 100)
        : s.vwapSpreadPct !== null
          ? round2(s.vwapSpreadPct)
          : null;

    const dailyBars: TrendDailyBar[] = fullSeries.slice(-7).map((bar, idx, arr) => {
      const prevClose = idx > 0 ? arr[idx - 1].close : bar.open;
      const chg =
        bar.date === tradingDate
          ? s.changePct
          : prevClose > 0
            ? ((bar.close - prevClose) / prevClose) * 100
            : 0;
      const fsDay = fsDateMap?.get(bar.date);
      return {
        date: bar.date,
        close: round2(bar.close),
        changePct: round2(chg),
        turnoverCr: round2(bar.turnover / 1e7),
        fsVwap: fsDay ? fsDay.fsVwap : bar.vwap ? round2(bar.vwap) : null,
        netFlowCr: fsDay ? fsDay.netFlowCr : null,
      };
    });

    const isBuyMomentumQual =
      (rvolN >= 1.25 || (turnoverTrendPct ?? 0) >= 18 || turnoverIncrementalStreak >= 1) &&
      ((ret1dPct ?? 0) >= 0.6 || (ret2dPct ?? 0) >= 1.4 || (ret3dPct ?? 0) >= 2.0) &&
      (effVwapSpreadPct === null || effVwapSpreadPct >= -0.6) &&
      s.closePosPct >= 52;

    const isBuyPositionQual =
      aboveEma20 &&
      ((windowNetAccCr ?? 0) > 0 || (windowAvgNas ?? 0) >= 54 || (p2Row?.metrics12.continuousAccumIndex ?? 0) >= 54) &&
      (emaAligned || (higherLowsCount >= Math.max(1, Math.floor((winSlice.length - 1) * 0.5))) || (master?.masterScore ?? 0) >= 58);

    const buyStyle: TradingStyleTag =
      isBuyMomentumQual && isBuyPositionQual
        ? 'BOTH'
        : isBuyMomentumQual
          ? 'MOMENTUM'
          : 'POSITION';

    const isStealthAccum =
      ((p2Row?.metrics12.continuousAccumIndex ?? 0) >= 58 ||
        (windowAvgNas ?? 0) >= 58 ||
        (windowNetAccCr ?? 0) > 0.25) &&
      (ret3dPct ?? 0) >= -0.5 &&
      (ret3dPct ?? 0) <= 5.0 &&
      s.closePosPct >= 50 &&
      rvolN < 2.1;

    const buyArchetype: MultiHorizonTrendMetrics['trendArchetype'] =
      buyStyle === 'BOTH'
        ? 'Dual Position + Momentum'
        : isStealthAccum
          ? 'Stealth Accumulation'
          : isBuyMomentumQual
            ? 'Momentum Ignition'
            : 'Incremental Climb';

    const isSellMomentumQual =
      s.changePct <= -1.2 ||
      priceDownStreak >= 2 ||
      s.divergenceType === 'Bearish Distribution Divergence' ||
      Boolean(p2Row?.dumpAlert.active);

    const isSellPositionQual =
      !aboveEma20 ||
      (windowNetAccCr ?? 0) < -0.15 ||
      (windowAvgDrs ?? 0) >= 58 ||
      (p2Row?.metrics12.continuousDistIndex ?? 0) >= 56 ||
      master?.comingQuarterOutlook.direction === 'Blow Down' ||
      Boolean(master?.fundamentals.lockInOverhangFlag);

    const sellStyle: TradingStyleTag =
      isSellMomentumQual && isSellPositionQual
        ? 'BOTH'
        : isSellMomentumQual
          ? 'MOMENTUM'
          : 'POSITION';

    const sellArchetype: MultiHorizonTrendMetrics['trendArchetype'] =
      s.divergenceType === 'Bearish Distribution Divergence'
        ? 'Trend Reversal'
        : sellStyle === 'MOMENTUM'
          ? 'Momentum Dump'
          : 'Positional Distribution';

    const baseTrendObj: Omit<MultiHorizonTrendMetrics, 'tradingStyle' | 'trendArchetype'> = {
      windowDays: lookbackDays,
      windowReturnPct,
      ret1dPct,
      ret2dPct,
      ret3dPct,
      ret5dPct,
      ret7dPct,
      priceUpStreak,
      priceDownStreak,
      higherHighsCount,
      higherLowsCount,
      turnoverIncrementalStreak,
      turnoverTrendPct,
      avgWindowTurnoverCr,
      floorSheetVwap1d,
      floorSheetVwapWindow,
      effectiveVwap,
      vwapSource,
      vwapSpreadPct: effVwapSpreadPct,
      windowNetAccCr,
      windowAvgNas,
      windowAvgDrs,
      dailyBars,
    };

    // Fetch Phase-5 knowledge for liquid tickers or held/paper positions or high-signal stocks
    const shouldCheckPhase5 =
      isUserHolding ||
      isPaperOpen ||
      s.turnoverCr >= 0.1 ||
      (p2Row?.metrics12.continuousAccumIndex ?? 0) >= 55 ||
      (p2Row?.metrics12.continuousDistIndex ?? 0) >= 55 ||
      Boolean(p2Row?.dumpAlert.active);
    const p5Intel = shouldCheckPhase5
      ? summarizePhase5ForSymbol(params.phase5Archive, s.symbol, phase5Cache)
      : null;

    // Classical Volume Breakout & Algorithmic Price Action Analysis
    const shouldAnalyzePa =
      isUserHolding ||
      isPaperOpen ||
      (s.volume > 0 && s.turnoverCr >= 0.04) ||
      fullSeries.length >= 12;
    const paBreakoutCleared = Boolean(
      (hist?.prevNDayHigh && s.ltp > hist.prevNDayHigh) || s.breakoutStage === 'Breaking Out'
    );
    const paCai = p2Row?.metrics12.continuousAccumIndex ?? null;
    const paNas = fsEdge?.nas ?? null;
    let paResult: {
      classicalVolumeBreakout: ClassicalVolumeBreakoutRead;
      priceAction: PriceActionSetupRead;
      consolidationDaysUsed: number;
    };
    if (shouldAnalyzePa) {
      const paKey = `${marketFingerprint}|${tradingDate}|${lookbackDays}|${s.symbol}|${s.ltp}|${s.high}|${s.low}|${s.volume}|${s.turnoverCr}|${s.closePosPct}|${paBreakoutCleared ? 1 : 0}|${paCai ?? ''}|${paNas ?? ''}`;
      const paHit = classicalPaMap.get(paKey);
      if (paHit) {
        paResult = paHit;
      } else {
        paResult = analyzeClassicalAndPriceAction({
          fullSeries,
          lookbackDays,
          ltp: s.ltp,
          rvolN,
          rtoN,
          turnoverCr: s.turnoverCr,
          closePosPct: s.closePosPct,
          breakoutCleared: paBreakoutCleared,
          vcpTightnessNote: hist?.vcpTightnessNote ?? null,
          cai: paCai,
          nas: paNas,
        });
        if (classicalPaMap.size >= 1600) classicalPaMap.clear();
        classicalPaMap.set(paKey, paResult);
      }
    } else {
      paResult = {
        consolidationDaysUsed: Math.max(5, Math.min(lookbackDays, 30)),
        classicalVolumeBreakout: {
          triggered: false,
          patternKind: 'None' as const,
          supportOrBaseLevel: null,
          consolidationRangePct: null,
          breakoutAbovePct: null,
          rvolConfirmed: false,
          turnoverConfirmed: false,
          score: 0,
          summary: 'Insufficient volume/liquidity.',
        },
        priceAction: {
          structureTrend: 'Ranging' as const,
          lastBreak: null,
          lastBreakDirection: null,
          candlePattern: null,
          patternBias: null,
          srZoneKind: null,
          srLevel: null,
          srDistPct: null,
          demandZone: null,
          supplyZone: null,
          isBreakoutRetest: false,
          isDemandZoneBounce: false,
          isTrendReversal: false,
          vsaSignal: null,
          score: 0,
          summary: 'Insufficient history.',
        },
      };
    }
    const { classicalVolumeBreakout, priceAction, consolidationDaysUsed } = paResult;

    let emittedSellItem: TradeDeskSellItem | null = null;
    let emittedProfitLock: ProfitLockAdvisory | null = null;
    let emittedCandidate: TradeDeskRecommendation | null = null;

    // =========================================================================
    // A. SELL / PROFIT-BOOK / DISTRIBUTION WARNING EVALUATION (Aaja Bechnu Parne)
    // =========================================================================
    const sellReasons: string[] = [];
    let sellScore = 0;
    let slBreached = false;
    let targetReached = false;

    if (heldPos?.stopLoss && heldPos.stopLoss > 0 && s.ltp <= heldPos.stopLoss) {
      slBreached = true;
      sellScore += 42;
      sellReasons.push(`Holding SL breached: LTP Rs ${s.ltp.toFixed(1)} <= SL Rs ${heldPos.stopLoss.toFixed(1)}.`);
    } else if (heldPos?.targetPrice && heldPos.targetPrice > 0 && s.ltp >= heldPos.targetPrice) {
      targetReached = true;
      sellScore += 28;
      sellReasons.push(`Holding Target reached: LTP Rs ${s.ltp.toFixed(1)} >= Target Rs ${heldPos.targetPrice.toFixed(1)} — consider booking profits.`);
    }

    if (paperPos && s.ltp <= paperPos.stopLoss) {
      slBreached = true;
      sellScore += 42;
      sellReasons.push(`Paper SL breached: LTP Rs ${s.ltp.toFixed(1)} <= SL Rs ${paperPos.stopLoss.toFixed(1)}.`);
    } else if (paperPos && paperPos.targets[0] && s.ltp >= paperPos.targets[0]) {
      targetReached = true;
      sellScore += 28;
      sellReasons.push(`Paper Target 1 reached: LTP Rs ${s.ltp.toFixed(1)} >= T1 Rs ${paperPos.targets[0].toFixed(1)}.`);
    }

    if (p2Row?.dumpAlert.active) {
      const sevPts = p2Row.dumpAlert.severity === 'Critical' ? 34 : p2Row.dumpAlert.severity === 'High' ? 28 : 20;
      sellScore += sevPts;
      sellReasons.push(
        `Phase-2 Dump Alert (${p2Row.dumpAlert.severity}): ${p2Row.dumpAlert.reasons[0] || 'Heavy broker distribution spike'}.`
      );
    }
    if (p2Row && p2Row.metrics12.continuousDistIndex >= 58) {
      sellScore += 20;
      sellReasons.push(
        `Phase-2 Continuous Distribution CDI ${p2Row.metrics12.continuousDistIndex.toFixed(0)}/100 (Dump Prob ${p2Row.metrics12.dumpProbabilityScore.toFixed(0)}%).`
      );
    }
    if (p2Row && p2Row.distStreakSessions >= 2) {
      sellScore += 10;
      sellReasons.push(`${p2Row.distStreakSessions} consecutive broker distribution sessions.`);
    }
    if ((fsEdge && (fsEdge.drs >= 58 || fsEdge.bsi <= -14)) || (windowNetAccCr !== null && windowNetAccCr <= -0.3)) {
      sellScore += 18;
      sellReasons.push(
        `Floor Sheet Net Distribution over ${lookbackDays}D: ${windowNetAccCr !== null ? `Net ${windowNetAccCr.toFixed(2)} Cr` : ''} (DRS ${(windowAvgDrs ?? fsEdge?.drs ?? 0).toFixed(0)}, BSI ${(fsEdge?.bsi ?? 0).toFixed(0)}).`
      );
    }

    if (priceDownStreak >= 2 && (turnoverTrendPct ?? 0) >= 12) {
      sellScore += 14;
      sellReasons.push(
        `${priceDownStreak}D consecutive decline with rising sell turnover (+${turnoverTrendPct?.toFixed(0)}%).`
      );
    }
    if (effVwapSpreadPct !== null && effVwapSpreadPct <= -1.2 && s.directionalPressureScore <= -15) {
      sellScore += 12;
      sellReasons.push(
        `Trading ${effVwapSpreadPct.toFixed(1)}% below ${vwapSource.replace('_', ' ')} VWAP (Rs ${effectiveVwap?.toFixed(1)}) under selling pressure.`
      );
    }

    if (s.divergenceType === 'Bearish Distribution Divergence') {
      sellScore += 24;
      sellReasons.push('Live Bearish Distribution Divergence (high turnover/volume failing to hold gains).');
    } else if (s.changePct <= -1.4 && rvolN >= 1.25 && s.closePosPct <= 40) {
      sellScore += 20;
      sellReasons.push(`Heavy-volume breakdown (${s.changePct.toFixed(2)}% on ${rvolN.toFixed(2)}x RVOL, weak ${s.closePosPct.toFixed(0)}% close).`);
    }

    if (!aboveEma20 && ((windowReturnPct ?? 0) < -2.5 || !emaAligned)) {
      sellScore += 14;
      sellReasons.push(
        `Technical downtrend below EMA20 (Rs ${ema20?.toFixed(1) ?? '—'}${windowReturnPct !== null ? `, ${lookbackDays}D ${windowReturnPct.toFixed(1)}%` : ''}).`
      );
    }
    if (rsi14 !== null && rsi14 >= 75 && s.closePosPct <= 42) {
      sellScore += 12;
      sellReasons.push(`Overbought exhaustion RSI(${rsi14.toFixed(0)}) closing weak (${s.closePosPct.toFixed(0)}%).`);
    }

    if (master?.comingQuarterOutlook.direction === 'Blow Down') {
      sellScore += 22;
      sellReasons.push(`Fundamental Blow-Down risk flagged for ${master.comingQuarterOutlook.comingQuarterLabel}.`);
    }
    if (master?.fundamentals.lockInOverhangFlag) {
      sellScore += 20;
      sellReasons.push('CDSC promoter/share lock-in expiry overhang active.');
    }
    if (master?.fundamentals.regulatoryStanding === 'Alert') {
      sellScore += 20;
      sellReasons.push('Regulatory Knowledge Base risk alert active.');
    }
    const mosPctRaw = master?.valuation.marginOfSafetyPct ?? null;
    if (master?.fundamentals.verdict === 'AVOID' || (mosPctRaw !== null && mosPctRaw <= -20)) {
      sellScore += 14;
      sellReasons.push(
        mosPctRaw !== null && mosPctRaw <= -20
          ? `Overvalued by ${Math.abs(mosPctRaw).toFixed(0)}% vs Fair Value.`
          : 'Fundamental screener verdict is AVOID.'
      );
    }
    if (p5Intel && (p5Intel.bearFactsCount >= 2 || p5Intel.negativeNewsCount >= 2) && p5Intel.bearishNote) {
      sellScore += 10;
      sellReasons.push(`Phase-5 Intel Risk: ${p5Intel.bearishNote}`);
    }

    const cappedSellScore = round2(clamp(sellScore, 0, 100));
    const shouldEmitSell =
      ((isUserHolding || isPaperOpen) && (cappedSellScore >= 24 || slBreached || targetReached)) ||
      (!isUserHolding && !isPaperOpen && cappedSellScore >= 40 && (s.turnoverCr >= 0.08 || s.volume > 0));

    if (shouldEmitSell && sellReasons.length > 0) {
      const actionLabel: TradeDeskSellItem['actionLabel'] =
        slBreached || cappedSellScore >= 62
          ? 'STRONG SELL / EXIT'
          : targetReached && !slBreached && cappedSellScore < 55
            ? 'PROFIT BOOK / TRIM'
            : 'DISTRIBUTION WARNING';

      const estEntry = paperPos?.entryPrice ?? heldPos?.buyPrice ?? null;
      let estNetPnlPct: number | null = null;
      if (estEntry && estEntry > 0) {
        const refShares = paperPos?.shares ?? heldPos?.shares ?? 100;
        const bc = calcNepseBuyCost(refShares, estEntry);
        const sc = calcNepseSellProceeds(refShares, s.ltp, bc.total, 0, 0.075);
        estNetPnlPct = bc.total > 0 ? round2((sc.netProfit / bc.total) * 100) : null;
      }

      const idealExitZoneLow = roundToNepseTick(s.ltp * 0.992);
      const idealExitZoneHigh = roundToNepseTick(Math.max(s.ltp * 1.012, effectiveVwap ?? s.vwap ?? s.ltp));
      const hardExitTrigger = roundToNepseTick(
        heldPos?.stopLoss && heldPos.stopLoss < s.ltp
          ? heldPos.stopLoss
          : paperPos?.stopLoss && paperPos.stopLoss < s.ltp
            ? paperPos.stopLoss
            : Math.min(s.low, s.ltp * 0.975)
      );

      emittedSellItem = {
        symbol: s.symbol,
        companyName: s.companyName,
        sector: s.sector,
        sellScore: cappedSellScore,
        actionLabel,
        isUserHolding,
        isPaperOpen,
        heldShares: paperPos?.shares ?? heldPos?.shares ?? null,
        heldAvgPrice: estEntry ? round2(estEntry) : null,
        paperPositionId: paperPos?.id ?? null,
        live: {
          ltp: round2(s.ltp),
          changePct: round2(s.changePct),
          turnoverCr: round2(s.turnoverCr),
          rvolN,
          closePosPct: round2(s.closePosPct),
          vwapSpreadPct: effVwapSpreadPct,
          divergenceType: s.divergenceType,
          directionalPressureScore: round2(s.directionalPressureScore),
        },
        technical: {
          rsi14: rsi14 !== null ? round2(rsi14) : null,
          ema20: ema20 !== null ? round2(ema20) : null,
          aboveEma20,
          returnNDaysPct: windowReturnPct,
        },
        floorSheetPhase2: {
          nas: fsEdge ? round2(fsEdge.nas) : null,
          drs: fsEdge ? round2(fsEdge.drs) : null,
          bsi: fsEdge ? round2(fsEdge.bsi) : null,
          cai: p2Row ? round2(p2Row.metrics12.continuousAccumIndex) : null,
          cdi: p2Row ? round2(p2Row.metrics12.continuousDistIndex) : null,
          dumpProbability: p2Row ? round2(p2Row.metrics12.dumpProbabilityScore) : null,
          distStreak: p2Row?.distStreakSessions ?? 0,
          dumpAlertSeverity: p2Row?.dumpAlert.active ? p2Row.dumpAlert.severity : null,
        },
        trendSignals: {
          ...baseTrendObj,
          tradingStyle: sellStyle,
          trendArchetype: sellArchetype,
        },
        fundamentalRisk: {
          verdict: master?.fundamentals.verdict ?? 'WATCHLIST',
          marginOfSafetyPct: mosPctRaw !== null ? round2(mosPctRaw) : null,
          comingQuarterDirection: master?.comingQuarterOutlook.direction ?? 'Steady',
          lockInOverhangFlag: Boolean(master?.fundamentals.lockInOverhangFlag),
          regulatoryStanding: master?.fundamentals.regulatoryStanding ?? 'Clean',
        },
        phase5BearishNote: p5Intel?.bearishNote ?? null,
        exitPlan: {
          idealExitZoneLow,
          idealExitZoneHigh,
          hardExitTrigger,
          estimatedNetPnlPct: estNetPnlPct,
        },
        sellReasons,
      };
      sellItems.push(emittedSellItem);
    }

    const atr14 =
      hist?.atr14 && hist.atr14 > 0
        ? hist.atr14
        : round2(Math.max(s.ltp * 0.022, s.high - s.low));

    const secRotPre = sectorRotationMap.get(s.sector);
    const bullishPatterns = detectBullishBreakoutPatterns({
      symbol: s.symbol,
      bars: hist?.priorBars ?? [],
      ltp: s.ltp,
      prevClose: s.prevClose > 0 ? s.prevClose : s.ltp,
      open: s.open > 0 ? s.open : s.ltp,
      high: s.high > 0 ? s.high : s.ltp,
      low: s.low > 0 ? s.low : s.ltp,
      volume: s.volume,
      turnoverCr: s.turnoverCr,
      tradingDate,
      ema20,
      ema50,
      atr14,
      nas: fsEdge ? round2(fsEdge.nas) : windowAvgNas,
      cai: p2Row ? round2(p2Row.metrics12.continuousAccumIndex) : null,
      cdi: p2Row ? round2(p2Row.metrics12.continuousDistIndex) : null,
      windowNetAccCr,
      sectorPositiveOrLeading:
        leadingSectorSet.has(s.sector) || (secRotPre?.avgChangePct ?? -1) >= 0,
      dumpAlertActive: Boolean(p2Row?.dumpAlert.active),
      sampleCapitalNpr: deployBudgetNpr * 0.25,
      rsVsNepse20dPct,
      rsVsNepse5dPct,
      upsideCaptureRatio,
    });

    // =========================================================================
    // A2. PROFIT-LOCK & TRAILING STOP ADVISOR FOR HELD / PAPER WINNERS
    // =========================================================================
    if ((paperPos || heldPos) && s.ltp > 0) {
      const posSource: 'paper' | 'holding' = paperPos ? 'paper' : 'holding';
      const refShares = paperPos?.shares ?? heldPos?.shares ?? 0;
      const refEntry = paperPos?.entryPrice ?? heldPos?.buyPrice ?? 0;
      const refSl = paperPos?.stopLoss ?? heldPos?.stopLoss ?? null;
      if (refShares > 0 && refEntry > 0 && s.ltp >= refEntry * 0.992) {
        const buyCost = calcNepseBuyCost(refShares, refEntry);
        const sellNow = calcNepseSellProceeds(refShares, s.ltp, buyCost.total, 0, 0.075);
        const breakevenPrice = roundToNepseTick(
          solvePriceForNetProceeds(refShares, buyCost.total, 0.075, buyCost.total)
        );
        const emaAnchor = ema20 && ema20 < s.ltp * 0.992 ? ema20 : 0;
        const atrTrail = s.ltp - 1.45 * atr14;
        const floorLock =
          s.ltp >= breakevenPrice * 1.025
            ? Math.max(breakevenPrice * 1.004, refEntry * 1.006)
            : refSl ?? breakevenPrice;
        const rawTrail = Math.max(floorLock, emaAnchor, atrTrail);
        const suggestedTrailingStop = roundToNepseTick(
          Math.min(s.ltp * 0.99, Math.max(rawTrail, refSl ?? rawTrail))
        );
        const sellTrail = calcNepseSellProceeds(
          refShares,
          suggestedTrailingStop,
          buyCost.total,
          0,
          0.075
        );
        const lockedGainPct =
          buyCost.total > 0 ? round2((sellTrail.netProfit / buyCost.total) * 100) : 0;
        const unrlPct =
          buyCost.total > 0 ? round2((sellNow.netProfit / buyCost.total) * 100) : 0;
        const cdiNow = p2Row?.metrics12.continuousDistIndex ?? 0;
        const caiNow = p2Row?.metrics12.continuousAccumIndex ?? 50;

        if (unrlPct >= 0.4 || s.ltp > breakevenPrice) {
          let stance: ProfitLockAdvisory['stance'] = 'RIDE & TRAIL';
          let lockRationale = `Floor Sheet & trend support holding; raise stop-loss to Rs ${suggestedTrailingStop.toFixed(1)} to protect ${lockedGainPct >= 0 ? `+${lockedGainPct.toFixed(1)}%` : `${lockedGainPct.toFixed(1)}%`} net.`;
          if (
            (rsi14 !== null && rsi14 >= 71 && s.closePosPct <= 48) ||
            (unrlPct >= 8 && (cdiNow >= 54 || s.directionalPressureScore < -10))
          ) {
            stance = 'BOOK 50% + TRAIL';
            lockRationale = `Strong +${unrlPct.toFixed(1)}% net gain with RSI/flow cooling (CDI ${cdiNow.toFixed(0)}). Scale out 50% now & trail runner at Rs ${suggestedTrailingStop.toFixed(1)}.`;
          } else if (cdiNow >= 52 || (effVwapSpreadPct !== null && effVwapSpreadPct < -0.5)) {
            stance = 'TIGHTEN STOP';
            lockRationale = `Intraday VWAP/CDI mixed; tighten stop to Rs ${suggestedTrailingStop.toFixed(1)} (above BE Rs ${breakevenPrice.toFixed(1)}) so profit never turns red.`;
          } else if (caiNow >= 58 || (fsEdge?.nas ?? 0) >= 56) {
            lockRationale = `Brokers still accumulating (CAI ${caiNow.toFixed(0)}${windowNetAccCr !== null ? `, Net ${windowNetAccCr >= 0 ? '+' : ''}${windowNetAccCr.toFixed(2)} Cr` : ''}). Trail stop at Rs ${suggestedTrailingStop.toFixed(1)} to let runner expand.`;
          }

          emittedProfitLock = {
            symbol: s.symbol,
            sourceType: posSource,
            paperPositionId: paperPos?.id ?? null,
            shares: refShares,
            entryPrice: round2(refEntry),
            breakevenPrice,
            ltp: round2(s.ltp),
            currentStopLoss: refSl ? round2(refSl) : null,
            suggestedTrailingStop,
            lockedProfitAtTrailNpr: round2(sellTrail.netProfit),
            lockedGainPct,
            unrealizedNetPnlNpr: round2(sellNow.netProfit),
            unrealizedNetPnlPct: unrlPct,
            stance,
            nas: fsEdge ? round2(fsEdge.nas) : null,
            cai: p2Row ? round2(p2Row.metrics12.continuousAccumIndex) : null,
            cdi: p2Row ? round2(p2Row.metrics12.continuousDistIndex) : null,
            windowNetAccCr,
            rationale: lockRationale,
          };
          profitLockAdvisories.push(emittedProfitLock);
        }
      }
    }

    const recordEvalCtx = () => {
      if (isUserHolding || isPaperOpen) {
        evalCtxBySym.set(s.symbol, {
          ltp: s.ltp,
          sector: s.sector,
          changePct: s.changePct,
          rvolN,
          aboveEma20,
          emaAligned,
          ema20,
          rsi14,
          atr14,
          priceAction,
          classicalVolumeBreakout,
          sellItem: emittedSellItem,
          profitLock: emittedProfitLock,
          candidate: emittedCandidate,
          master,
          p2Row,
          windowNetAccCr,
          effVwapSpreadPct,
          bullishPatterns,
        });
      }
    };

    // =========================================================================
    // B. BUY / CONFLUENCE CANDIDATE EVALUATION (Aaja Kinnu Parne)
    // =========================================================================
    if (
      s.volume <= 0 ||
      s.turnoverCr < 0.04 ||
      /\b(Promoter|Debenture|Mutual Fund|Preference|Yojana|Bond|Rinpatra|Balanced Fund|Growth Fund|Growth Scheme|Investment Fund|Equity Fund|Hybrid Fund)\b/i.test(s.companyName) ||
      /^(?:[A-Z]{2,8}(?:20)?[89]\d(?:\/\d{2,4})?[A-Z/]*|[A-Z]{1,5}(?:MF|SY|EF|HF|BF|GF|SF|VF|GS|IF)\d+|C30MF|H8020|NMB50|RBBF40|LSH12)$|MF\d+$|DEB\d*$/i.test(s.symbol)
    ) {
      recordEvalCtx();
      continue;
    }
    if (master?.fundamentals.lockInOverhangFlag) {
      recordEvalCtx();
      continue;
    }
    if (master?.fundamentals.regulatoryStanding === 'Alert') {
      recordEvalCtx();
      continue;
    }
    if (master?.fundamentals.verdict === 'AVOID') {
      recordEvalCtx();
      continue;
    }
    if (master?.comingQuarterOutlook.direction === 'Blow Down') {
      recordEvalCtx();
      continue;
    }
    if (s.divergenceType === 'Bearish Distribution Divergence') {
      recordEvalCtx();
      continue;
    }
    if (p2Row?.dumpAlert.active) {
      recordEvalCtx();
      continue;
    }

    const { upperCircuit } = computeNepseCircuitLimits(s.prevClose > 0 ? s.prevClose : s.ltp);
    const distToUpperCircuitPct =
      upperCircuit > 0 ? round2(((upperCircuit - s.ltp) / s.ltp) * 100) : 10;
    const nearCircuitLock = distToUpperCircuitPct <= 1.05;
    if (nearCircuitLock) {
      recordEvalCtx();
      continue;
    }

    const prevNDayHigh = hist?.prevNDayHigh ?? null;
    const distToNHighPct =
      prevNDayHigh && prevNDayHigh > 0 ? round2(((s.ltp - prevNDayHigh) / prevNDayHigh) * 100) : null;
    const breakoutCleared =
      (prevNDayHigh !== null && s.ltp > prevNDayHigh) || s.breakoutStage === 'Breaking Out';

    // ---- Pillar 1: Live Momentum, VWAP Hold & Market Open Tape (0..25)
    let liveMomentumPts = 0;
    if (s.changePct >= 0.4 && s.changePct <= 6.8) {
      liveMomentumPts += Math.min(8.5, s.changePct * 2.0);
    } else if (s.changePct > 6.8 && s.changePct < 9.0) {
      liveMomentumPts += 6.5;
    } else if (s.changePct >= -0.6 && s.changePct < 0.4) {
      liveMomentumPts += 3;
    }
    if (s.closePosPct >= 75) liveMomentumPts += 6;
    else if (s.closePosPct >= 60) liveMomentumPts += 4;
    else if (s.closePosPct >= 48) liveMomentumPts += 2;
    if (effectiveVwap && s.ltp >= effectiveVwap) liveMomentumPts += 4.5;
    if (s.directionalPressureScore >= 20) liveMomentumPts += 3;
    if (s.hasOrb || s.hasVwapReclaim || s.hasHighCloseAccum) liveMomentumPts += 2.5;
    liveMomentumPts = round2(clamp(liveMomentumPts, 0, 25));

    // ---- Pillar 2: N-Day Breakout, Turnover & Price Incremental Trend (0..25)
    let breakoutVolumePts = 0;
    if (rvolN >= 2.2) breakoutVolumePts += 8.5;
    else if (rvolN >= 1.5) breakoutVolumePts += 6.5;
    else if (rvolN >= 1.2) breakoutVolumePts += 4.5;
    else if (rvolN >= 0.95) breakoutVolumePts += 2;
    if (rtoN >= 1.4) breakoutVolumePts += 3;
    else if (rtoN >= 1.1) breakoutVolumePts += 1.5;
    if (breakoutCleared) breakoutVolumePts += 6;
    else if (distToNHighPct !== null && distToNHighPct >= -2.5) breakoutVolumePts += 4;
    else if (s.breakoutStage === 'Approaching High' || s.breakoutStage === 'Coiling Near High') {
      breakoutVolumePts += 3.5;
    }
    if (priceUpStreak >= 2 || (turnoverTrendPct !== null && turnoverTrendPct >= 20)) {
      breakoutVolumePts += 3;
    }
    if (turnoverIncrementalStreak >= 2) breakoutVolumePts += 1.5;
    if (hist?.vcpTightnessNote) breakoutVolumePts += 2;
    if ((hist?.winDayPct ?? 0) >= 55) breakoutVolumePts += 1.5;
    breakoutVolumePts = round2(clamp(breakoutVolumePts, 0, 25));

    // ---- Pillar 3: Technical Uptrend + Floor Sheet Net Acc & Phase-2 (0..25)
    let technicalPts = 0;
    if (aboveEma20) technicalPts += 5;
    if (emaAligned) technicalPts += 4;
    if (rsi14 !== null) {
      if (rsi14 >= 52 && rsi14 <= 68) technicalPts += 5;
      else if (rsi14 >= 42 && rsi14 < 52) technicalPts += 3.5;
      else if (rsi14 > 68 && rsi14 <= 76) technicalPts += 2;
    } else if (master && master.technical.technicalScore >= 60) {
      technicalPts += 4;
    }
    if (macdHist !== null && macdHist > 0) technicalPts += 3;

    if (p2Row) {
      if (p2Row.metrics12.continuousAccumIndex >= 62) technicalPts += 3.5;
      else if (p2Row.metrics12.continuousAccumIndex >= 54) technicalPts += 2;
      if (p2Row.metrics12.breakoutReadinessScore >= 60) technicalPts += 2;
      if ((windowNetAccCr ?? 0) > 0.25) technicalPts += 1.5;
      if (p2Row.metrics12.continuousDistIndex >= 58) technicalPts -= 3;
    } else if (fsEdge) {
      if (fsEdge.nas >= 60 && fsEdge.bsi > 3) technicalPts += 5;
      else if (fsEdge.nas >= 52) technicalPts += 2.5;
    } else if (master && (master.technical.vsD120Pct ?? -5) > 0) {
      technicalPts += 2.5;
    }
    technicalPts = round2(clamp(technicalPts, 0, 25));

    // ---- Pillar 4: Fundamental, Valuation, Qtr & Phase-5 Financial Knowledge (0..25)
    let fundamentalPts = 0;
    const fundOverall = master?.fundamentals.overallScore ?? 0;
    const mosPct = master?.valuation.marginOfSafetyPct ?? null;
    const hasFund = Boolean(master?.hasFundamentalData);
    if (hasFund) {
      fundamentalPts += clamp(fundOverall * 0.11, 0, 9.5);
      if (mosPct !== null && mosPct >= 15) fundamentalPts += 5.5;
      else if (mosPct !== null && mosPct >= 5) fundamentalPts += 3.5;
      else if (mosPct !== null && mosPct >= -5) fundamentalPts += 1.5;

      const qDir = master?.comingQuarterOutlook.direction ?? 'Steady';
      if (qDir === 'Blow Up') fundamentalPts += 4.5;
      else if (qDir === 'Moderate Upside') fundamentalPts += 3;
      else if (qDir === 'Steady') fundamentalPts += 1.5;

      if ((master?.earnings.epsYoyPct ?? 0) >= 12 || (master?.fundamentals.roePct ?? 0) >= 14) {
        fundamentalPts += 3.5;
      } else if ((master?.earnings.epsYoyPct ?? 0) > 0) {
        fundamentalPts += 2;
      }
    } else {
      fundamentalPts = 6;
    }
    if (p5Intel) {
      const netBull = p5Intel.bullFactsCount + p5Intel.positiveNewsCount - (p5Intel.bearFactsCount + p5Intel.negativeNewsCount);
      if (netBull >= 2) fundamentalPts += 2;
      else if (netBull === 1 || p5Intel.corporateActionNote) fundamentalPts += 1;
      else if (netBull <= -2) fundamentalPts -= 2;
    }
    fundamentalPts = round2(clamp(fundamentalPts, 0, 25));

    const confluenceScore = round2(
      liveMomentumPts + breakoutVolumePts + technicalPts + fundamentalPts
    );

    const idealEntry = roundToNepseTick(s.ltp);
    const zoneLow = roundToNepseTick(
      Math.max(
        idealEntry * 0.99,
        effectiveVwap && effectiveVwap < idealEntry
          ? Math.max(idealEntry * 0.992, effectiveVwap * 0.998)
          : idealEntry * 0.992
      )
    );
    const zoneHigh = roundToNepseTick(Math.min(upperCircuit * 0.985, idealEntry * 1.008));

    const slFloor = idealEntry * 0.91;
    const slCap = idealEntry * 0.974;
    const atrStop = idealEntry - Math.max(atr14 * 1.3, idealEntry * 0.032);
    const supportAnchor =
      hist?.nearestSupport && hist.nearestSupport < idealEntry * 0.985
        ? hist.nearestSupport * 0.99
        : atrStop;
    const stopLoss = roundToNepseTick(clamp(Math.max(atrStop, supportAnchor * 0.995), slFloor, slCap));
    const riskPerShare = Math.max(0.5, idealEntry - stopLoss);

    const minT1 = idealEntry + riskPerShare * 2.85 + idealEntry * 0.014;
    const resistT1 =
      hist?.nearestResistance && hist.nearestResistance > idealEntry * 1.06
        ? hist.nearestResistance
        : minT1;
    const target1 = roundToNepseTick(Math.max(minT1, resistT1));

    const fairVal = master?.valuation.compositeFairValue ?? null;
    const rawT2 =
      fairVal && fairVal > target1 * 1.03
        ? Math.min(fairVal, idealEntry * 1.38)
        : Math.max(target1 * 1.08, idealEntry + riskPerShare * 4.2);
    const target2 = roundToNepseTick(rawT2);

    const netRr = computeAfterCostRr({
      entryPrice: idealEntry,
      stopLoss,
      targetPrice: target1,
    }).netRr;

    let methodId: TradeDeskMethodId = 'breakout_momentum';
    let setupLabel = `${lookbackDays}D ${buyStyle === 'BOTH' ? 'Pos + Mom' : buyStyle === 'MOMENTUM' ? 'Momentum' : 'Position'} Setup`;
    if (hasFund && (mosPct ?? -99) >= 8 && (breakoutCleared || rvolN >= 1.25 || (distToNHighPct ?? -99) >= -3)) {
      methodId = 'fundamental_breakout';
      setupLabel = `Undervalued Gem + ${lookbackDays}D Breakout`;
    } else if (
      master?.comingQuarterOutlook.direction === 'Blow Up' &&
      (rvolN >= 1.1 || s.changePct > 0.2)
    ) {
      methodId = 'qtr_blowup_live';
      setupLabel = `${master.comingQuarterOutlook.comingQuarterLabel} Blow-Up Catalyst`;
    } else if (
      emaAligned &&
      effVwapSpreadPct !== null &&
      effVwapSpreadPct >= -1.2 &&
      effVwapSpreadPct <= 1.2 &&
      s.changePct >= -0.8 &&
      s.changePct <= 2.2 &&
      s.closePosPct >= 52
    ) {
      methodId = 'pullback_vwap';
      setupLabel = 'Uptrend FS-VWAP / EMA20 Pullback';
    } else if (breakoutCleared) {
      methodId = 'breakout_momentum';
      setupLabel = `${lookbackDays}D High Volume Breakout`;
    } else if (rvolN >= 1.35 && s.changePct > 0.5) {
      methodId = 'breakout_momentum';
      setupLabel = 'Live Volume Surge & Thrust';
    }

    const reasons: string[] = [];
    if (breakoutCleared && prevNDayHigh) {
      reasons.push(
        `Cleared ${lookbackDays}D high Rs ${prevNDayHigh.toFixed(1)} (+${(distToNHighPct ?? 0).toFixed(1)}%) on ${rvolN.toFixed(2)}x RVOL.`
      );
    } else if (distToNHighPct !== null && distToNHighPct >= -3.5) {
      reasons.push(
        `Pressing ${Math.abs(distToNHighPct).toFixed(1)}% below ${lookbackDays}D high Rs ${prevNDayHigh?.toFixed(1)} on ${rvolN.toFixed(2)}x RVOL.`
      );
    } else if (rvolN >= 1.25) {
      reasons.push(`Volume surge ${rvolN.toFixed(2)}x vs baseline (Rs ${s.turnoverCr.toFixed(2)} Cr today).`);
    }
    if (priceUpStreak >= 2 || (turnoverTrendPct !== null && turnoverTrendPct >= 15)) {
      reasons.push(
        `${lookbackDays}D Trend: ${priceUpStreak}D up-streak${turnoverTrendPct !== null ? `, turnover ${turnoverTrendPct >= 0 ? '+' : ''}${turnoverTrendPct.toFixed(0)}%` : ''}, ${higherLowsCount} higher-lows (${buyArchetype}).`
      );
    }
    if (effectiveVwap && s.ltp >= effectiveVwap) {
      reasons.push(
        `Holding ${effVwapSpreadPct !== null ? `+${effVwapSpreadPct.toFixed(1)}%` : ''} above ${vwapSource.replace('_', ' ')} VWAP Rs ${effectiveVwap.toFixed(1)} (${s.closePosPct.toFixed(0)}% close).`
      );
    }
    if (hist?.vcpTightnessNote) {
      reasons.push(`VCP Coil: ${hist.vcpTightnessNote}.`);
    }
    if (p2Row && (p2Row.metrics12.continuousAccumIndex >= 56 || p2Row.accumStreakSessions >= 2)) {
      reasons.push(
        `Floor Sheet Net Acc ${windowNetAccCr !== null ? `${windowNetAccCr >= 0 ? '+' : ''}${windowNetAccCr.toFixed(2)} Cr` : ''} · CAI ${p2Row.metrics12.continuousAccumIndex.toFixed(0)}, Readiness ${p2Row.metrics12.breakoutReadinessScore.toFixed(0)}.`
      );
    } else if (fsEdge && fsEdge.nas >= 56) {
      reasons.push(`Broker Floor Sheet accumulation NAS ${fsEdge.nas.toFixed(0)} (BSI ${fsEdge.bsi.toFixed(0)}, Net ${fsEdge.netTop5FlowCr.toFixed(2)} Cr).`);
    }
    if (hasFund && mosPct !== null && mosPct >= 5) {
      reasons.push(
        `Trading at +${mosPct.toFixed(0)}% Margin of Safety vs Fair Value Rs ${fairVal?.toFixed(0) ?? '—'} (Master ${master?.masterScore.toFixed(0)}).`
      );
    } else if (master?.comingQuarterOutlook.direction === 'Blow Up') {
      reasons.push(
        `${master.comingQuarterOutlook.comingQuarterLabel} earnings acceleration outlook (${master.comingQuarterOutlook.score}/100).`
      );
    }
    if (p5Intel?.headlineNote) {
      reasons.push(`Financial Archive Intel: ${p5Intel.headlineNote}`);
    }

    if (classicalVolumeBreakout.triggered) {
      reasons.push(`Classical Breakout: ${classicalVolumeBreakout.summary}.`);
    }
    if (priceAction.score >= 52) {
      reasons.push(`Price Action: ${priceAction.summary}.`);
    }
    if (
      bullishPatterns.accumExplosive?.isTriggered &&
      bullishPatterns.accumExplosive.scores.compositeScore >= 58
    ) {
      reasons.push(
        `Pattern 1 (Accum → Explosive · ${bullishPatterns.accumExplosive.stage}): ${bullishPatterns.accumExplosive.highlights[0] ?? `Confirm > Rs ${bullishPatterns.accumExplosive.breakoutConfirmLevel}`}.`
      );
    }
    if (
      bullishPatterns.downtrendReversal?.isTriggered &&
      bullishPatterns.downtrendReversal.scores.compositeScore >= 58
    ) {
      reasons.push(
        `Pattern 2 (Downtrend Reversal · ${bullishPatterns.downtrendReversal.stage}): ${bullishPatterns.downtrendReversal.highlights[0] ?? `Confirm > Rs ${bullishPatterns.downtrendReversal.breakoutConfirmLevel}`}.`
      );
    }

    const riskNotes: string[] = [];
    if (avgNDayTurnCr < 0.35) riskNotes.push(`Moderate liquidity (${avgNDayTurnCr.toFixed(2)} Cr baseline avg).`);
    if (rsi14 !== null && rsi14 >= 72) riskNotes.push(`Elevated RSI(${rsi14.toFixed(0)}) — avoid chasing gap-ups.`);
    if (s.divergenceType === 'Unconfirmed Low-Vol Rally') riskNotes.push('Low intraday volume confirmation — monitor follow-through.');
    if (p2Row && p2Row.metrics12.continuousDistIndex >= 55) {
      riskNotes.push(`Phase-2 distribution watch (CDI ${p2Row.metrics12.continuousDistIndex.toFixed(0)}).`);
    }
    if (master?.comingQuarterOutlook.direction === 'Downside Risk') {
      riskNotes.push(`${master.comingQuarterOutlook.comingQuarterLabel} Downside Risk watch.`);
    }
    if (priceAction.supplyZone && priceAction.supplyZone.distPct < 3.0) {
      riskNotes.push(
        `Overhead ${priceAction.supplyZone.freshness} Supply Zone ${priceAction.supplyZone.low.toFixed(0)}–${priceAction.supplyZone.high.toFixed(0)} (+${priceAction.supplyZone.distPct.toFixed(1)}%).`
      );
    }

    // Strict Calibrated Confidence Score (0..100) — NEVER artificially inflated
    let rawConf = 0;
    // 1. Market Gate & Sector Rotation Alignment (0..15)
    const secInLead = leadingSectorSet.has(s.sector);
    const secRot = sectorRotationMap.get(s.sector);
    const secPositive =
      (secRot?.avgChangePct ?? -99) >= 0.1 ||
      (secInLead && (secRot?.avgChangePct ?? 0) >= 0);
    if (marketGate.gateStatus === 'RISK_ON_OPEN') {
      rawConf += 11 + (secPositive ? 2.5 : 0) + (marketGate.liquidityRegime === 'Expanding High Liquidity' ? 1.5 : 0);
    } else if (marketGate.gateStatus === 'SELECTIVE_CAUTION') {
      rawConf += 5 + (secPositive ? 3.5 : 0);
    } else {
      rawConf -= 10;
    }

    // 2. Classical Volume Breakout + Liquidity (0..22)
    if (classicalVolumeBreakout.triggered) {
      rawConf += 12;
      if (rvolN >= 2.0) rawConf += 6;
      else if (rvolN >= 1.5) rawConf += 4.5;
      if (s.closePosPct >= 70 && effectiveVwap && s.ltp >= effectiveVwap) rawConf += 4;
    } else {
      rawConf += clamp(classicalVolumeBreakout.score * 0.14, 0, 12);
    }

    // 3. Algorithmic Price Action Alignment (0..23)
    if (priceAction.structureTrend === 'Bullish' || priceAction.isTrendReversal) rawConf += 7.5;
    else if (priceAction.structureTrend === 'Ranging') rawConf += 3;
    if (priceAction.isBreakoutRetest || priceAction.isDemandZoneBounce) rawConf += 7.5;
    if (priceAction.patternBias === 'bullish' || (priceAction.vsaSignal && !priceAction.vsaSignal.includes('Upthrust'))) {
      rawConf += 4.5;
    }
    if (!priceAction.supplyZone || priceAction.supplyZone.distPct >= 5.0) rawConf += 3.5;

    // 4. Multi-Horizon Technical & 4-Pillar Confluence (0..20)
    rawConf += clamp((confluenceScore / 85) * 16, 0, 16);
    if (emaAligned && aboveEma20 && rsi14 !== null && rsi14 >= 48 && rsi14 <= 69) rawConf += 4;

    // 5. Institutional Flow, Fundamentals & Net R:R Discipline (0..20)
    if (
      (p2Row && p2Row.metrics12.continuousAccumIndex >= 58) ||
      (fsEdge && fsEdge.nas >= 58) ||
      (windowNetAccCr ?? 0) > 0.25
    ) {
      rawConf += 7;
    } else if ((fsEdge?.nas ?? 50) >= 52 || (windowNetAccCr ?? 0) > 0) {
      rawConf += 4;
    }
    if (
      (master?.masterScore ?? 0) >= 65 ||
      (mosPct ?? -99) >= 12 ||
      master?.comingQuarterOutlook.direction === 'Blow Up'
    ) {
      rawConf += 7;
    } else if (hasFund && (master?.fundamentals.overallScore ?? 0) >= 55) {
      rawConf += 4;
    }
    if ((netRr ?? 0) >= 2.5) rawConf += 6;
    else if ((netRr ?? 0) >= 2.0) rawConf += 4.5;
    else if ((netRr ?? 0) >= 1.5) rawConf += 2;

    // Strict cap: cannot reach 90% if market gate forbids it, or no volume/PA confirmation, or low R:R
    let structuralCap = marketGate.maxAllowedConfidencePct;
    if (!classicalVolumeBreakout.triggered && priceAction.score < 62) {
      structuralCap = Math.min(structuralCap, 87);
    }
    if ((netRr ?? 0) < 1.8) {
      structuralCap = Math.min(structuralCap, 86);
    }
    if (s.turnoverCr < 0.25 && avgNDayTurnCr < 0.25) {
      structuralCap = Math.min(structuralCap, 85);
    }
    const confidencePct = round2(clamp(rawConf, 0, structuralCap));

    // Match applicable Strategy Scanners
    const strategyMatches: StrategyScannerId[] = [];
    const isMomentumFit =
      (rvolN >= 1.25 || (turnoverTrendPct ?? 0) >= 15 || isBuyMomentumQual) &&
      s.changePct >= 0.35 &&
      s.closePosPct >= 55;
    const isPositionalFit =
      aboveEma20 &&
      (emaAligned || higherLowsCount >= 2 || priceAction.structureTrend === 'Bullish') &&
      ((windowNetAccCr ?? 0) > 0 ||
        (fsEdge?.nas ?? 0) >= 53 ||
        (p2Row?.metrics12.continuousAccumIndex ?? 0) >= 54 ||
        (master?.masterScore ?? 0) >= 60);
    const isPriceActionFit =
      priceAction.score >= 54 &&
      (priceAction.isBreakoutRetest ||
        priceAction.isDemandZoneBounce ||
        priceAction.isTrendReversal ||
        priceAction.lastBreakDirection === 'bullish' ||
        priceAction.patternBias === 'bullish' ||
        priceAction.structureTrend === 'Bullish');
    const isSwingFit =
      (methodId === 'pullback_vwap' ||
        priceAction.isBreakoutRetest ||
        priceAction.isDemandZoneBounce ||
        classicalVolumeBreakout.triggered ||
        (aboveEma20 && (rsi14 === null || (rsi14 >= 40 && rsi14 <= 66)))) &&
      (netRr ?? 0) >= 1.9;

    if (isMomentumFit) strategyMatches.push('momentum_trading');
    if (isPositionalFit) strategyMatches.push('positional_trading');
    if (isPriceActionFit) strategyMatches.push('price_action_trading');
    if (isSwingFit) strategyMatches.push('swing_trading');
    if (confidencePct >= 72 && (isPriceActionFit || classicalVolumeBreakout.triggered) && rvolN >= 1.1) {
      strategyMatches.push('todays_hc_price_action');
    }
    if (
      bullishPatterns.accumExplosive &&
      bullishPatterns.accumExplosive.scores.compositeScore >= 50 &&
      bullishPatterns.accumExplosive.stage !== 'Extended'
    ) {
      strategyMatches.push('accum_explosive');
    }
    if (
      bullishPatterns.downtrendReversal &&
      bullishPatterns.downtrendReversal.scores.compositeScore >= 50 &&
      bullishPatterns.downtrendReversal.stage !== 'Extended'
    ) {
      strategyMatches.push('downtrend_reversal');
    }

    const expectedHoldingPeriod =
      isPositionalFit && !isMomentumFit
        ? '3–8 Weeks'
        : isSwingFit || priceAction.isDemandZoneBounce || priceAction.isBreakoutRetest
          ? '5–15 Sessions'
          : isMomentumFit
            ? '2–7 Sessions'
            : '4–12 Sessions';

    // -------------------------------------------------------------------------
    // High-Win-Chance Consolidated Positional + Support-Line + 2–3% Accum Breakout Edge
    // -------------------------------------------------------------------------
    const baseRangePctVal = classicalVolumeBreakout.consolidationRangePct;
    const isLongBase = consolidationDaysUsed >= 12 || (hist?.samples ?? 0) >= 15;
    const isConsolidated =
      ((baseRangePctVal !== null && baseRangePctVal <= 15.0) ||
        Boolean(hist?.vcpTightnessNote)) &&
      isLongBase;

    // Resolve horizontal support line / demand zone underneath LTP
    let supportLinePrice: number | null = null;
    let supportLineSource:
      | 'S/R Support'
      | 'Demand Zone'
      | 'S/R Flip'
      | 'EMA20/Base Support'
      | null = null;
    if (priceAction.demandZone && priceAction.demandZone.high <= s.ltp * 1.01) {
      supportLinePrice = round2(priceAction.demandZone.high);
      supportLineSource = 'Demand Zone';
    } else if (
      priceAction.srZoneKind &&
      priceAction.srZoneKind !== 'Resistance' &&
      priceAction.srLevel &&
      priceAction.srLevel <= s.ltp * 1.01
    ) {
      supportLinePrice = round2(priceAction.srLevel);
      supportLineSource = priceAction.srZoneKind === 'Flip' ? 'S/R Flip' : 'S/R Support';
    } else if (hist?.nearestSupport && hist.nearestSupport <= s.ltp * 1.01) {
      supportLinePrice = round2(hist.nearestSupport);
      supportLineSource = 'S/R Support';
    } else if (
      classicalVolumeBreakout.supportOrBaseLevel &&
      classicalVolumeBreakout.supportOrBaseLevel <= s.ltp * 1.01
    ) {
      supportLinePrice = round2(classicalVolumeBreakout.supportOrBaseLevel);
      supportLineSource = 'EMA20/Base Support';
    } else if (ema20 && s.ltp >= ema20 && ema20 >= s.ltp * 0.94) {
      supportLinePrice = round2(ema20);
      supportLineSource = 'EMA20/Base Support';
    }

    const distFromSupportPct =
      supportLinePrice && supportLinePrice > 0
        ? round2(((s.ltp - supportLinePrice) / supportLinePrice) * 100)
        : null;

    const testedSupportZone =
      supportLinePrice !== null &&
      (classicalVolumeBreakout.patternKind === 'Support Zone Breakout' ||
        priceAction.isDemandZoneBounce ||
        priceAction.isBreakoutRetest ||
        s.low <= supportLinePrice * 1.032 ||
        (hist?.prevNDayLow !== null &&
          hist?.prevNDayLow !== undefined &&
          hist.prevNDayLow <= supportLinePrice * 1.032));

    const isSupportLineBreakout =
      testedSupportZone &&
      distFromSupportPct !== null &&
      distFromSupportPct >= 0.7 &&
      distFromSupportPct <= 5.5 &&
      rvolN >= 1.35 &&
      s.turnoverCr >= 0.2 &&
      s.changePct >= 0.4 &&
      s.closePosPct >= 55;

    const isVolumeBreakout =
      classicalVolumeBreakout.triggered ||
      isSupportLineBreakout ||
      (rvolN >= 1.35 &&
        s.turnoverCr >= 0.2 &&
        s.closePosPct >= 55 &&
        (breakoutCleared ||
          (classicalVolumeBreakout.breakoutAbovePct !== null &&
            classicalVolumeBreakout.breakoutAbovePct >= -1.5)));

    // Bottom Base Consolidation + Clustered Volume Ignition + Stage-2 Trend Start (BPCL/SAHAS/SBL/CEDB/SHL archetype)
    const macroLow = hist?.macroLow ?? null;
    const macroHigh = hist?.macroHigh ?? null;
    const baseFloorPrice = hist?.baseFloorPrice ?? supportLinePrice;
    const baseCeilingPrice = hist?.baseCeilingPrice ?? prevNDayHigh ?? null;
    const baseBoxRangePct = hist?.baseBoxRangePct ?? baseRangePctVal;
    const macroPositionPct =
      macroLow !== null && macroHigh !== null && macroHigh > macroLow && baseFloorPrice !== null
        ? round2(clamp(((baseFloorPrice - macroLow) / (macroHigh - macroLow)) * 100, 0, 100))
        : macroLow !== null && macroHigh !== null && macroHigh > macroLow
          ? round2(clamp(((s.ltp - macroLow) / (macroHigh - macroLow)) * 100, 0, 100))
          : null;
    const baseMedianVol = hist?.baseMedianVol ?? null;
    const volClusterSurgeRatio =
      baseMedianVol && baseMedianVol > 0
        ? round2(Math.max(s.volume, hist?.recentPriorMaxVol ?? 0) / baseMedianVol)
        : null;
    const todayClusterBar =
      baseMedianVol && baseMedianVol > 0 && s.volume >= baseMedianVol * 1.45 && s.closePosPct >= 52
        ? 1
        : 0;
    const volumeClusterDays = (hist?.recentPriorClusterDays ?? 0) + todayClusterBar;
    const inBottomZone =
      macroPositionPct !== null
        ? macroPositionPct <= 54
        : Boolean(priceAction.isDemandZoneBounce || isSupportLineBreakout);
    const flatBottomBox =
      (baseBoxRangePct !== null && baseBoxRangePct <= 26) || isConsolidated;
    const emergingFromBase =
      baseCeilingPrice !== null && baseCeilingPrice > 0
        ? s.ltp >= baseCeilingPrice * 0.985 &&
          (baseFloorPrice === null || s.ltp <= baseFloorPrice * 1.24)
        : Boolean(breakoutCleared || isSupportLineBreakout);
    const isTrendStart =
      (aboveEma20 || (ema20 !== null && s.ltp >= ema20 * 0.992)) &&
      ((hist?.ema20SlopePct ?? 0) >= -0.3 ||
        emaAligned ||
        priceAction.lastBreakDirection === 'bullish' ||
        priceAction.isTrendReversal) &&
      (ema50 === null ||
        ema20 === null ||
        ema20 >= ema50 * 0.90 ||
        s.ltp >= ema50 * 0.975);
    const cdiPreCheck = p2Row?.metrics12.continuousDistIndex ?? 0;
    const hasMultiWeekBase = (hist?.priorBars.length ?? 0) >= 26 && (hist?.baseTouchCount ?? 0) >= 3;
    const isBottomBaseBreakout =
      hasMultiWeekBase &&
      inBottomZone &&
      flatBottomBox &&
      emergingFromBase &&
      ((volClusterSurgeRatio ?? 0) >= 1.65 || (volumeClusterDays >= 2 && rvolN >= 1.3)) &&
      rvolN >= 1.25 &&
      s.turnoverCr >= 0.2 &&
      s.closePosPct >= 54 &&
      s.changePct >= 0.2 &&
      isTrendStart &&
      cdiPreCheck < 58 &&
      !p2Row?.dumpAlert.active;

    let bottomPts = 0;
    if (macroPositionPct !== null) {
      if (macroPositionPct <= 25) bottomPts += 28;
      else if (macroPositionPct <= 40) bottomPts += 22;
      else if (macroPositionPct <= 54) bottomPts += 14;
    }
    if (baseBoxRangePct !== null) {
      if (baseBoxRangePct <= 12) bottomPts += 22;
      else if (baseBoxRangePct <= 18) bottomPts += 17;
      else if (baseBoxRangePct <= 26) bottomPts += 11;
    }
    if ((hist?.baseTouchCount ?? 0) >= 4) bottomPts += 8;
    else if ((hist?.baseTouchCount ?? 0) >= 2) bottomPts += 5;
    if ((volClusterSurgeRatio ?? 0) >= 2.5) bottomPts += 20;
    else if ((volClusterSurgeRatio ?? 0) >= 1.65) bottomPts += 14;
    if (volumeClusterDays >= 2) bottomPts += 8;
    if (isTrendStart) bottomPts += 10;
    if (emergingFromBase) bottomPts += 6;
    const bottomBreakoutScore = round2(clamp(bottomPts, 0, 100));

    const bottomPhaseLabel:
      | 'Bottom Base Trend Start'
      | 'Support Re-Accumulation Breakout'
      | 'Higher-Low Stage-2 Ignition'
      | null = isBottomBaseBreakout
      ? (macroPositionPct ?? 50) <= 35
        ? 'Bottom Base Trend Start'
        : isSupportLineBreakout
          ? 'Support Re-Accumulation Breakout'
          : 'Higher-Low Stage-2 Ignition'
      : null;

    const setupArchetype:
      | 'Bottom Base + Support Breakout'
      | 'Bottom Base Trend Start'
      | 'Consolidation + Support Breakout'
      | 'Support Line Volume Breakout'
      | 'Consolidation Volume Breakout'
      | null =
      isBottomBaseBreakout && isSupportLineBreakout
        ? 'Bottom Base + Support Breakout'
        : isBottomBaseBreakout
          ? 'Bottom Base Trend Start'
          : isConsolidated && isSupportLineBreakout
            ? 'Consolidation + Support Breakout'
            : isSupportLineBreakout
              ? 'Support Line Volume Breakout'
              : isConsolidated && isVolumeBreakout
                ? 'Consolidation Volume Breakout'
                : null;

    const distFromAccumPct =
      windowBrokerAccumWap && windowBrokerAccumWap > 0
        ? round2(((s.ltp - windowBrokerAccumWap) / windowBrokerAccumWap) * 100)
        : null;
    const effectiveMovePct = distFromAccumPct ?? distFromSupportPct ?? nDayMovePct;
    const isAccum2To3PctZone =
      distFromAccumPct !== null && distFromAccumPct >= 1.4 && distFromAccumPct <= 3.5;
    const isLeadingSector = secPositive || (secInLead && (secRot?.avgChangePct ?? 0) >= 0);

    const sweetSpotBand: 'EXACT_2_3_PCT' | 'NEAR_1_5_4_PCT' | 'OUTSIDE_RANGE' =
      effectiveMovePct !== null && effectiveMovePct >= 1.5 && effectiveMovePct <= 3.5
        ? 'EXACT_2_3_PCT'
        : effectiveMovePct !== null &&
            ((effectiveMovePct >= 0.6 && effectiveMovePct < 1.5) ||
              (effectiveMovePct > 3.5 && effectiveMovePct <= 4.8))
          ? 'NEAR_1_5_4_PCT'
          : 'OUTSIDE_RANGE';
    const isFresh2To3PctMove =
      sweetSpotBand === 'EXACT_2_3_PCT' || sweetSpotBand === 'NEAR_1_5_4_PCT';

    const cdiVal = p2Row?.metrics12.continuousDistIndex ?? 0;
    const caiVal = p2Row?.metrics12.continuousAccumIndex ?? 50;
    const isLargeBrokerAccum =
      ((windowNetAccCr ?? 0) >= 0.2 || caiVal >= 58 || (fsEdge?.nas ?? 0) >= 56 || (windowAvgNas ?? 0) >= 12) &&
      cdiVal < 54 &&
      !p2Row?.dumpAlert.active;

    let winPts = 0;
    const edgeReasons: string[] = [];

    // A. Long tight consolidation base OR validated Support Line structure (0..22)
    if (baseRangePctVal !== null) {
      if (baseRangePctVal <= 7.0) winPts += 20;
      else if (baseRangePctVal <= 10.0) winPts += 17;
      else if (baseRangePctVal <= 13.5) winPts += 13;
      else if (baseRangePctVal <= 16.0) winPts += 8;
      else if (isSupportLineBreakout) winPts += 12;
      else winPts += 2;
    } else if (hist?.vcpTightnessNote) {
      winPts += 14;
    } else if (isSupportLineBreakout) {
      winPts += 14;
    }
    if (hist?.vcpTightnessNote) {
      winPts += 3;
      edgeReasons.push(`Tight ${consolidationDaysUsed}D VCP coil (${hist.vcpTightnessNote})`);
    } else if (baseRangePctVal !== null && baseRangePctVal <= 15) {
      edgeReasons.push(`${consolidationDaysUsed}D consolidation (${baseRangePctVal.toFixed(1)}% range)`);
    }
    if (isSupportLineBreakout && supportLinePrice !== null && distFromSupportPct !== null) {
      winPts += distFromSupportPct >= 1.2 && distFromSupportPct <= 3.8 ? 8 : 5;
      edgeReasons.push(
        `Support line volume breakout (${supportLineSource ?? 'Support'} Rs ${supportLinePrice.toFixed(1)} -> LTP Rs ${s.ltp.toFixed(1)}, +${distFromSupportPct.toFixed(2)}% on ${rvolN.toFixed(2)}x RVOL)`
      );
    }

    // B. Current Price ~2–3% Above Broker / Consolidation Accumulation Price (0..25)
    if (sweetSpotBand === 'EXACT_2_3_PCT' && windowBrokerAccumWap !== null && distFromAccumPct !== null) {
      winPts += 25;
      edgeReasons.push(
        `2–3% above ${windowBrokerAccumSource ?? 'Accum'}: Rs ${windowBrokerAccumWap.toFixed(1)} -> LTP Rs ${s.ltp.toFixed(1)} (+${distFromAccumPct.toFixed(2)}%)`
      );
    } else if (sweetSpotBand === 'NEAR_1_5_4_PCT' && windowBrokerAccumWap !== null && distFromAccumPct !== null) {
      winPts += 15;
      edgeReasons.push(
        `Near accum price (${windowBrokerAccumSource ?? 'Accum'} Rs ${windowBrokerAccumWap.toFixed(1)} -> LTP ${distFromAccumPct >= 0 ? '+' : ''}${distFromAccumPct.toFixed(2)}%)`
      );
    } else if (sweetSpotBand === 'EXACT_2_3_PCT' && nDayRefPrice !== null && nDayMovePct !== null) {
      winPts += 22;
      edgeReasons.push(
        `Fresh 2–3% sweet-spot move: ${lookbackDays}D price Rs ${nDayRefPrice.toFixed(1)} -> LTP Rs ${s.ltp.toFixed(1)} (+${nDayMovePct.toFixed(2)}%)`
      );
    } else if ((effectiveMovePct ?? 0) > 6.5) {
      winPts -= 8;
    }

    // C. Volume Breakout + VWAP Hold (0..22)
    if (classicalVolumeBreakout.triggered) {
      winPts += 10;
      edgeReasons.push(`${classicalVolumeBreakout.patternKind} on ${rvolN.toFixed(2)}x RVOL`);
    } else if (isVolumeBreakout) {
      winPts += 6;
      edgeReasons.push(`Volume breakout ${rvolN.toFixed(2)}x RVOL clearing base/support`);
    }
    if (rvolN >= 2.2) winPts += 7;
    else if (rvolN >= 1.6) winPts += 5.5;
    else if (rvolN >= 1.35) winPts += 4;
    if (s.closePosPct >= 66 && (!effectiveVwap || s.ltp >= effectiveVwap)) winPts += 5;
    else if (s.closePosPct >= 54) winPts += 2.5;

    // D. Large Broker Floor Sheet Accumulation (0..15)
    if (isLargeBrokerAccum) {
      winPts += 12;
      const instDetail =
        windowNetAccCr !== null && windowNetAccCr > 0
          ? `Net +${windowNetAccCr.toFixed(2)} Cr`
          : `CAI ${caiVal.toFixed(0)} / NAS ${(fsEdge?.nas ?? 0).toFixed(0)}`;
      edgeReasons.push(
        `Broker accumulation (${instDetail}${topAccumBrokersNote ? ` · ${topAccumBrokersNote}` : ''})`
      );
    } else if ((fsEdge?.nas ?? 0) >= 52) {
      winPts += 6;
    }
    if (cdiVal < 50 && !p2Row?.dumpAlert.active) winPts += 3;
    else if (cdiVal >= 56) winPts -= 9;

    // E. Leading Sector, Trend Alignment & Risk:Reward (0..18)
    if (aboveEma20 && emaAligned) winPts += 5;
    else if (aboveEma20) winPts += 3;
    if (rsi14 !== null && rsi14 >= 48 && rsi14 <= 66) winPts += 3;
    if (priceAction.score >= 58) winPts += 3;
    if ((netRr ?? 0) >= 2.0) winPts += 2;
    if (isLeadingSector) {
      winPts += 6;
      edgeReasons.push(`Leading Sector (${s.sector})`);
    } else if ((secRot?.avgChangePct ?? 0) < -0.45) {
      winPts -= 8;
    }

    if (isBottomBaseBreakout) {
      winPts += bottomBreakoutScore >= 75 ? 10 : 7;
      edgeReasons.push(
        `${bottomPhaseLabel ?? 'Bottom Base Trend Start'}: ${macroPositionPct !== null ? `${macroPositionPct.toFixed(0)}% macro zone · ` : ''}Base Rs ${baseFloorPrice?.toFixed(0) ?? '—'}–${baseCeilingPrice?.toFixed(0) ?? '—'} (${baseBoxRangePct?.toFixed(1) ?? '—'}% box) with ${volClusterSurgeRatio?.toFixed(1) ?? rvolN.toFixed(1)}x base vol cluster (${volumeClusterDays}d)`
      );
    }

    // F. Empirical Alpha Outperformance Edge (RS20 vs NEPSE, Up/Down Vol, Upside Capture, 35D Consol 2–3% Breakout)
    if (rsVsNepse20dPct !== null) {
      if (rsVsNepse20dPct >= 3.0) {
        winPts += 8;
        edgeReasons.push(`Strong NEPSE Alpha Leader (+${rsVsNepse20dPct.toFixed(1)}% 20D RS vs NEPSE)`);
      } else if (rsVsNepse20dPct >= 1.5) {
        winPts += 5;
        edgeReasons.push(`Positive 20D RS vs NEPSE (+${rsVsNepse20dPct.toFixed(1)}%)`);
      } else if (rsVsNepse20dPct < -2.0) {
        winPts -= 6;
      }
    }
    if (upDownVol20Ratio !== null) {
      if (upDownVol20Ratio >= 1.5) winPts += 6;
      else if (upDownVol20Ratio >= 1.2) winPts += 4;
      else if (upDownVol20Ratio < 0.85) winPts -= 4;
    }
    if (upsideCaptureRatio !== null) {
      if (upsideCaptureRatio >= 1.2) {
        winPts += 5;
        edgeReasons.push(`High NEPSE Uptrend Capture (${upsideCaptureRatio.toFixed(2)}x on green market days)`);
      } else if (upsideCaptureRatio >= 1.0) {
        winPts += 2;
      } else if (upsideCaptureRatio < 0.7) {
        winPts -= 4;
      }
    }
    if (
      consol35RangePct !== null &&
      consol35RangePct <= 24 &&
      distFromConsol35AvgPct !== null &&
      distFromConsol35AvgPct >= 1.5 &&
      distFromConsol35AvgPct <= 4.2 &&
      aboveEma20 &&
      emaAligned
    ) {
      const bonus = distFromConsol35AvgPct >= 2.0 && distFromConsol35AvgPct <= 3.2 ? 9 : 6;
      winPts += bonus;
      edgeReasons.push(
        `35D Long-Consol (${consol35RangePct.toFixed(1)}% range) +${distFromConsol35AvgPct.toFixed(2)}% above avg price`
      );
    }

    const winProbabilityScore = round2(clamp(winPts, 0, 95));

    emittedCandidate = {
      symbol: s.symbol,
      companyName: s.companyName,
      sector: s.sector,
      methodId,
      methodLabel: TRADE_DESK_METHOD_LABELS[methodId],
      setupLabel,
      confluenceScore,
      confidencePct,
      expectedHoldingPeriod,
      pillars: {
        liveMomentumPts,
        breakoutVolumePts,
        technicalPts,
        fundamentalPts,
      },
      live: {
        ltp: round2(s.ltp),
        prevClose: round2(s.prevClose),
        changePct: round2(s.changePct),
        open: round2(s.open),
        high: round2(s.high),
        low: round2(s.low),
        volume: s.volume,
        turnoverCr: round2(s.turnoverCr),
        transactions: s.transactions,
        vwap: s.vwap ? round2(s.vwap) : null,
        vwapSpreadPct: effVwapSpreadPct,
        closePosPct: round2(s.closePosPct),
        rvolN,
        rtoN,
        rvol1d: round2(s.rvol1d || 1),
        compositeOpportunityScore: round2(s.compositeOpportunityScore),
        directionalPressureScore: round2(s.directionalPressureScore),
        breakoutStage: s.breakoutStage,
        nearCircuitLock,
        distToUpperCircuitPct,
        divergenceType: s.divergenceType,
      },
      historyN: {
        lookbackDays,
        samples: hist?.samples ?? 0,
        nDayRefPrice,
        nDayMovePct,
        prevNDayHigh: prevNDayHigh ? round2(prevNDayHigh) : null,
        prevNDayLow: hist?.prevNDayLow ? round2(hist.prevNDayLow) : null,
        avgNDayTurnoverCr: avgNDayTurnCr,
        returnNDaysPct: windowReturnPct,
        upDaysCount: hist?.upDaysCount ?? 0,
        winDayPct: hist?.winDayPct ?? null,
        breakoutCleared,
        distToNHighPct,
        vcpTightnessNote: hist?.vcpTightnessNote ?? null,
        consolidationAvgPrice,
        consolidationAvgDaysUsed,
        nDaySupportAvgPrice,
        week52Low,
        week52High,
        week52PositionPct,
      },
      technical: {
        rsi14: rsi14 !== null ? round2(rsi14) : null,
        macdHist: macdHist !== null ? round2(macdHist) : null,
        ema20: ema20 !== null ? round2(ema20) : null,
        ema50: ema50 !== null ? round2(ema50) : null,
        atr14: round2(atr14),
        atrPct: hist?.atrPct ?? round2((atr14 / s.ltp) * 100),
        aboveEma20,
        emaAligned,
        nearestSupport: hist?.nearestSupport ?? null,
        nearestResistance: hist?.nearestResistance ?? null,
        trendState: master?.technical.trendState ?? (emaAligned ? 'Uptrend' : 'Base'),
      },
      fundamental: (() => {
        const verdict = master?.fundamentals.verdict ?? 'WATCHLIST';
        const lockIn = Boolean(master?.fundamentals.lockInOverhangFlag);
        const regStanding = master?.fundamentals.regulatoryStanding ?? 'Clean';
        const qDir = master?.comingQuarterOutlook.direction ?? 'Steady';
        const fundamentalStrong = Boolean(
          hasFund &&
            (fundOverall >= 60 || verdict === 'STRONG BUY' || verdict === 'BUY') &&
            !lockIn &&
            regStanding !== 'Watch' &&
            qDir !== 'Downside Risk'
        );
        const fundamentalStrongReason = !hasFund
          ? 'No fundamental filing loaded'
          : fundamentalStrong
            ? `Score ${Math.round(fundOverall)} · ${verdict}${master?.fundamentals.roePct !== null && master?.fundamentals.roePct !== undefined ? ` · ROE ${master.fundamentals.roePct.toFixed(1)}%` : ''}`
            : `Score ${Math.round(fundOverall)} · ${verdict}${lockIn ? ' · Lock-in Overhang' : ''}${regStanding === 'Watch' ? ' · Reg Watch' : ''}`;
        return {
          hasData: hasFund,
          masterScore: round2(master?.masterScore ?? 0),
          overallScore: round2(fundOverall),
          verdict,
          marginOfSafetyPct: mosPct !== null ? round2(mosPct) : null,
          compositeFairValue: fairVal !== null ? round2(fairVal) : null,
          pe: master?.valuation.pe !== null && master?.valuation.pe !== undefined ? round2(master.valuation.pe) : null,
          roePct:
            master?.fundamentals.roePct !== null && master?.fundamentals.roePct !== undefined
              ? round2(master.fundamentals.roePct)
              : null,
          epsYoyPct:
            master?.earnings.epsYoyPct !== null && master?.earnings.epsYoyPct !== undefined
              ? round2(master.earnings.epsYoyPct)
              : null,
          epsVsQ4Avg3yPct:
            master?.earnings.epsVsQ4Avg3yPct !== null &&
            master?.earnings.epsVsQ4Avg3yPct !== undefined
              ? round2(master.earnings.epsVsQ4Avg3yPct)
              : null,
          fdSpreadPct:
            master?.valuation.fdSpreadPct !== null && master?.valuation.fdSpreadPct !== undefined
              ? round2(master.valuation.fdSpreadPct)
              : null,
          comingQuarterDirection: qDir,
          comingQuarterScore: master?.comingQuarterOutlook.score ?? null,
          creditRatingLabel: master?.fundamentals.creditRatingLabel ?? null,
          lockInOverhangFlag: lockIn,
          regulatoryStanding: regStanding,
          fundamentalStrong,
          fundamentalStrongReason,
        };
      })(),
      floorSheetEdge: (() => {
        const nd = ndSymbolIntel;
        return {
          nas: fsEdge ? round2(fsEdge.nas) : nd ? nd.avgNas : windowAvgNas,
          bsi: fsEdge ? round2(fsEdge.bsi) : nd ? nd.avgBsi : null,
          netTop5FlowCr: fsEdge ? fsEdge.netTop5FlowCr : nd ? nd.netTop5FlowCr : windowNetAccCr,
          tradingDate: fsEdge ? fsEdge.tradingDate : floorSheetDatesUsed[floorSheetDatesUsed.length - 1] ?? null,
          topAccumPctOfPaidUp: nd?.topAccumPctOfPaidUp ?? null,
          topAccumPctOfFloat: nd?.topAccumPctOfFloat ?? null,
          leadAccumBrokerId: nd?.leadAccumBrokerId ?? null,
          leadAccumBrokerPctOfFloat: nd?.leadAccumBrokerPctOfFloat ?? null,
          brokerAccumTotalShares: nd?.topAccumTotalNetShares ?? null,
        };
      })(),
      classicalVolumeBreakout,
      priceAction,
      freshBreakoutEdge: {
        winProbabilityScore,
        nDayRefPrice,
        nDayMovePct,
        brokerAccumPrice: windowBrokerAccumWap,
        brokerAccumSource: windowBrokerAccumSource,
        distFromAccumPct,
        topAccumBrokersNote,
        consolidationDaysUsed,
        consolidationRangePct: baseRangePctVal,
        isConsolidated,
        isVolumeBreakout,
        isFresh2To3PctMove,
        isAccum2To3PctZone,
        isLargeBrokerAccum,
        isLeadingSector,
        rsVsNepse20dPct,
        upDownVol20Ratio,
        upsideCaptureRatio,
        consol35RangePct,
        distFromConsol35AvgPct,
        isSupportLineBreakout,
        supportLinePrice,
        supportLineSource,
        distFromSupportPct,
        setupArchetype,
        isBottomBaseBreakout,
        isTrendStart,
        bottomBreakoutScore,
        macroPositionPct,
        baseFloorPrice,
        baseCeilingPrice,
        baseBoxRangePct,
        volClusterSurgeRatio,
        volumeClusterDays,
        bottomPhaseLabel,
        sweetSpotBand,
        top3BrokersAvgBuyPrice,
        top3SupportBuyAvgPrice,
        top3BrokerSpreadPct,
        top3AccumBrokers,
        edgeReasons,
      },
      sectorAlignmentTag:
        secPositive || (secInLead && (secRot?.avgChangePct ?? 0) >= 0)
          ? 'Leading Sector'
          : (secRot?.avgChangePct ?? 0) < -0.45
            ? 'Lagging Sector'
            : 'Neutral Sector',
      strategyMatches,
      trendSignals: {
        ...baseTrendObj,
        tradingStyle: buyStyle,
        trendArchetype: buyArchetype,
      },
      phase2: p2Row
        ? {
            cai: round2(p2Row.metrics12.continuousAccumIndex),
            cdi: round2(p2Row.metrics12.continuousDistIndex),
            breakoutReadiness: round2(p2Row.metrics12.breakoutReadinessScore),
            dumpProbability: round2(p2Row.metrics12.dumpProbabilityScore),
            supplyAbsorption: round2(p2Row.metrics12.supplyAbsorptionIndex),
            accumStreak: p2Row.accumStreakSessions,
            distStreak: p2Row.distStreakSessions,
            earlyBreakoutStage: p2Row.earlyBreakoutStage,
            dumpAlertSeverity: p2Row.dumpAlert.active ? p2Row.dumpAlert.severity : null,
          }
        : undefined,
      phase5Intel: p5Intel
        ? {
            bullFactsCount: p5Intel.bullFactsCount,
            bearFactsCount: p5Intel.bearFactsCount,
            positiveNewsCount: p5Intel.positiveNewsCount,
            negativeNewsCount: p5Intel.negativeNewsCount,
            headlineNote: p5Intel.headlineNote,
            corporateActionNote: p5Intel.corporateActionNote,
          }
        : undefined,
      plan: {
        entryZoneLow: zoneLow,
        entryZoneHigh: zoneHigh,
        idealEntry,
        stopLoss,
        target1,
        target2,
        netRr,
        suggestedShares: 0,
        allocatedCapitalNpr: 0,
        buyFeeNpr: 0,
        weightPct: 0,
        expectedProfitAtT1Npr: 0,
        maxRiskAtSlNpr: 0,
      },
      reasons,
      riskNotes,
      bullishPatterns,
    };
    candidates.push(emittedCandidate);
    recordEvalCtx();
  }

  // Enrich every candidate with causal Triple-Lock Win-Rate Maximizer gates & 50% T1 Scale-Out Ratchet plan
  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx];
    const tl = tripleLockRawBySym.get(c.symbol);
    const secBucket = sectorRet20Agg.get(c.sector);
    const sectorRs20Pct =
      secBucket && secBucket.count > 0 && nepse20dBenchPct !== null
        ? round2(secBucket.sum / secBucket.count - nepse20dBenchPct)
        : secBucket && secBucket.count > 0
          ? round2(secBucket.sum / secBucket.count)
          : null;

    const ema20V = c.technical.ema20;
    const ema50V = c.technical.ema50;
    const avgTurn20Cr = tl?.avgTurn20Cr ?? c.live.turnoverCr;
    const avgAbsMove20Pct = tl?.avgAbsMove20Pct ?? Math.abs(c.live.changePct);
    const turnAccel = tl?.turnAccel ?? 1;
    const rs20Pct = tl?.rs20Pct ?? null;
    const rs5Pct = tl?.rs5Pct ?? null;
    const udvRatio = tl?.upDownVol20Ratio ?? null;
    const upCap = tl?.upsideCaptureRatio ?? null;

    const stage2UptrendOk =
      ema20V !== null &&
      ema50V !== null &&
      ema20V > ema50V &&
      c.live.ltp >= ema20V * 0.975 &&
      c.live.ltp <= ema20V * 1.045;
    const leadingSectorOk =
      (sectorRs20Pct !== null && sectorRs20Pct >= -0.3) ||
      c.sectorAlignmentTag === 'Leading Sector';
    const rsAndVolumeOk =
      (rs20Pct ?? -99) >= 2.0 &&
      (rs5Pct ?? -99) >= -0.5 &&
      (udvRatio ?? 0) >= 1.25 &&
      avgTurn20Cr >= 1.0 &&
      turnAccel >= 0.8;
    const quietCoilOk =
      avgAbsMove20Pct <= 1.75 &&
      c.live.changePct >= -2.0 &&
      c.live.changePct <= 3.0;
    const regimeGateOk =
      (nepse10dBenchPct ?? 0) > -2.0 ||
      ((rs20Pct ?? -99) >= 4.5 && (rs5Pct ?? -99) >= 1.0);
    const cleanRiskOk =
      regimeGateOk &&
      (c.plan.netRr ?? 0) >= 1.4 &&
      !c.fundamental.lockInOverhangFlag &&
      c.fundamental.regulatoryStanding !== 'Alert';

    const passedGates =
      (stage2UptrendOk ? 1 : 0) +
      (leadingSectorOk ? 1 : 0) +
      (rsAndVolumeOk ? 1 : 0) +
      (quietCoilOk ? 1 : 0) +
      (cleanRiskOk ? 1 : 0);
    const qualified = passedGates === 5;

    const idealE = Math.max(10, c.plan.idealEntry);
    const scaleOutT1Price = roundToNepseTick(idealE * 1.045);
    const breakevenRatchetStop = roundToNepseTick(idealE * 1.02);
    const t2RunnerPrice = roundToNepseTick(Math.max(c.plan.target1, idealE * 1.16));
    const sampleBuy = calcNepseBuyCost(100, idealE);
    const sampleT1Sell = calcNepseSellProceeds(100, scaleOutT1Price, sampleBuy.total, 0, 0.075);
    const sampleBeSell = calcNepseSellProceeds(100, breakevenRatchetStop, sampleBuy.total, 0, 0.075);
    const scaleOutT1NetPct =
      sampleBuy.total > 0 ? round2((sampleT1Sell.netProfit / sampleBuy.total) * 100) : 3.2;
    const beNetPct =
      sampleBuy.total > 0 ? round2((sampleBeSell.netProfit / sampleBuy.total) * 100) : 0.7;
    const breakevenProtectedGainPct = round2((scaleOutT1NetPct + beNetPct) / 2);

    const tlScore = round2(
      clamp(
        passedGates * 14 +
          (upCap !== null ? clamp(upCap, 0.5, 2.2) * 8 : 7) +
          (rs20Pct !== null ? clamp(rs20Pct, -2, 12) * 0.9 : 0) +
          (udvRatio !== null ? clamp((udvRatio - 1) * 8, 0, 8) : 0),
        10,
        99
      )
    );

    const gateDetails: string[] = [
      `${stage2UptrendOk ? 'PASS' : 'MISS'} Stage-2 Coil: EMA20${ema20V ? ` (${ema20V.toFixed(1)})` : ''} > EMA50${ema50V ? ` (${ema50V.toFixed(1)})` : ''}, LTP near EMA20`,
      `${leadingSectorOk ? 'PASS' : 'MISS'} Sector Tailwind: ${c.sector} 20D RS ${sectorRs20Pct !== null ? `${sectorRs20Pct >= 0 ? '+' : ''}${sectorRs20Pct.toFixed(1)}%` : 'N/A'}`,
      `${rsAndVolumeOk ? 'PASS' : 'MISS'} Institutional RS + Flow: RS20 ${rs20Pct !== null ? `${rs20Pct >= 0 ? '+' : ''}${rs20Pct.toFixed(1)}%` : 'N/A'} · Up/Down Vol ${udvRatio !== null ? `${udvRatio.toFixed(2)}x` : 'N/A'} · 20D Turn Rs ${avgTurn20Cr.toFixed(2)} Cr`,
      `${quietCoilOk ? 'PASS' : 'MISS'} Quiet Entry Coil: 20D Avg Move ${avgAbsMove20Pct.toFixed(2)}% (<=1.75%), Today ${c.live.changePct >= 0 ? '+' : ''}${c.live.changePct.toFixed(2)}%`,
      `${cleanRiskOk ? 'PASS' : 'MISS'} Regime & Clean Risk: NEPSE 10D ${nepse10dBenchPct !== null ? `${nepse10dBenchPct >= 0 ? '+' : ''}${nepse10dBenchPct.toFixed(1)}%` : 'N/A'} · Net R:R ${(c.plan.netRr ?? 0).toFixed(2)}x`,
    ];

    candidates[idx] = {
      ...c,
      tripleLockEdge: {
        qualified,
        passedGates,
        score: tlScore,
        stage2UptrendOk,
        leadingSectorOk,
        rsAndVolumeOk,
        quietCoilOk,
        cleanRiskOk,
        avgTurn20Cr,
        avgAbsMove20Pct,
        rs20Pct,
        rs5Pct,
        sectorRs20Pct,
        upDownVol20Ratio: udvRatio,
        upsideCaptureRatio: upCap,
        scaleOutT1Price,
        scaleOutT1NetPct,
        breakevenRatchetStop,
        breakevenProtectedGainPct,
        t2RunnerPrice,
        gateDetails,
      },
    };
  }

  const sizeScriptWithBudget = (
    item: TradeDeskRecommendation,
    capBudget: number,
    methodOverride?: TradeDeskMethodId,
    setupOverride?: string
  ): TradeDeskRecommendation => {
    const rawShares = Math.floor(capBudget / (item.plan.idealEntry * 1.005));
    const shares = roundLot10 ? Math.max(10, Math.floor(rawShares / 10) * 10) : Math.max(1, rawShares);
    const buyCost = calcNepseBuyCost(shares, item.plan.idealEntry);
    const sellT1 = calcNepseSellProceeds(shares, item.plan.target1, buyCost.total, 0, 0.075);
    const sellT2 = calcNepseSellProceeds(shares, item.plan.target2, buyCost.total, 0, 0.075);
    const sellSl = calcNepseSellProceeds(shares, item.plan.stopLoss, buyCost.total, 0, 0.075);

    const breakevenExitPrice = roundToNepseTick(
      solvePriceForNetProceeds(shares, buyCost.total, 0.075, buyCost.total)
    );
    const feeHurdlePct =
      item.plan.idealEntry > 0
        ? round2(((breakevenExitPrice - item.plan.idealEntry) / item.plan.idealEntry) * 100)
        : 0;
    const netT1Pct = buyCost.total > 0 ? round2((sellT1.netProfit / buyCost.total) * 100) : 0;
    const netT2Pct = buyCost.total > 0 ? round2((sellT2.netProfit / buyCost.total) * 100) : 0;

    // 3-Stage 50% / 30% / 20% Scale-Out Strategy (lot-consistent)
    const unitStep = roundLot10 && shares >= 30 ? 10 : 1;
    let t1Shares = Math.floor((shares * 0.5) / unitStep) * unitStep;
    let t2Shares = Math.floor((shares * 0.3) / unitStep) * unitStep;
    if (t1Shares === 0 && shares >= 2) t1Shares = Math.max(1, Math.floor(shares * 0.5));
    if (t2Shares === 0 && shares - t1Shares >= 2) t2Shares = Math.max(1, Math.floor((shares - t1Shares) * 0.6));
    let runnerShares = Math.max(0, shares - t1Shares - t2Shares);
    if (t1Shares + t2Shares + runnerShares !== shares) {
      t1Shares = shares - t2Shares - runnerShares;
    }

    const t1Fraction = shares > 0 ? t1Shares / shares : 0;
    const t2Fraction = shares > 0 ? t2Shares / shares : 0;
    const runnerFraction = shares > 0 ? runnerShares / shares : 0;

    const t1SellPart = calcNepseSellProceeds(
      t1Shares,
      item.plan.target1,
      buyCost.total * t1Fraction,
      0,
      0.075
    );
    const t2SellPart = calcNepseSellProceeds(
      t2Shares,
      item.plan.target2,
      buyCost.total * t2Fraction,
      0,
      0.075
    );
    const runnerAtT2Part = calcNepseSellProceeds(
      runnerShares,
      item.plan.target2,
      buyCost.total * runnerFraction,
      0,
      0.075
    );
    const totalScaledProfitAtT2Npr = round2(
      t1SellPart.netProfit + t2SellPart.netProfit + runnerAtT2Part.netProfit
    );
    const atrEst = item.technical.atr14 ?? round2(item.live.ltp * 0.022);
    const trailingStopPrice = roundToNepseTick(
      Math.max(
        item.technical.ema20 ?? 0,
        item.live.ltp - 1.6 * atrEst,
        item.plan.idealEntry * 0.968
      )
    );

    const vwapSpreadAbs = Math.abs(item.trendSignals?.vwapSpreadPct ?? item.live.vwapSpreadPct ?? 1.5);
    const vwapDisciplinePts = vwapSpreadAbs <= 1.6 ? 12 : vwapSpreadAbs <= 3.0 ? 7 : 2;
    const rrPts = clamp(((item.plan.netRr ?? 1.2) - 1.0) * 14, 0, 28);
    const netGainPts = clamp((netT1Pct - feeHurdlePct) * 2.1, 0, 24);
    const instPts = item.phase2
      ? clamp((item.phase2.cai - 45) * 0.5, 0, 18)
      : clamp(((item.floorSheetEdge.nas ?? 50) - 45) * 0.5, 0, 16);
    const mosPts = clamp((item.fundamental.marginOfSafetyPct ?? 0) * 0.45, 0, 18);
    const profitEfficiencyScore = round2(clamp(rrPts + netGainPts + vwapDisciplinePts + instPts + mosPts, 0, 100));

    const fsInfo = floorMap.get(item.symbol);
    const nDayBuyersFallback = (item.freshBreakoutEdge?.top3AccumBrokers ?? []).map((b) => ({
      brokerId: b.brokerId,
      sharePct: b.sharePct,
      avgRate: b.avgBuyRate,
      netValueCr: b.netValueCr,
    }));
    const topBuyerBrokers =
      nDayBuyersFallback.length > 0 ? nDayBuyersFallback : fsInfo?.topBuyers ?? [];

    const resolvedMethodId = methodOverride ?? item.methodId;
    const resolvedSetupLabel = setupOverride ?? item.setupLabel;
    const decisionDashboard =
      item.decisionDashboard && !methodOverride && !setupOverride
        ? item.decisionDashboard
        : buildStockDecisionDashboard(
            {
              symbol: item.symbol,
              sector: item.sector,
              companyName: item.companyName,
              ltp: item.live.ltp,
              liveTurnoverCr: item.live.turnoverCr,
              liveVolume: item.live.volume,
              methodId: resolvedMethodId,
              setupLabel: resolvedSetupLabel,
              strategyMatches: item.strategyMatches,
              planEntry: item.plan.idealEntry,
              planStopLoss: item.plan.stopLoss,
              planTarget1: item.plan.target1,
            },
            dashboardCtx
          );

    return {
      ...item,
      methodId: methodOverride ?? item.methodId,
      methodLabel: methodOverride ? TRADE_DESK_METHOD_LABELS[methodOverride] : item.methodLabel,
      setupLabel: setupOverride ?? item.setupLabel,
      decisionDashboard,
      profitEdge: {
        breakevenExitPrice,
        feeHurdlePct,
        netT1Pct,
        netT2Pct,
        profitEfficiencyScore,
        scaleOut: {
          t1Shares,
          t2Shares,
          runnerShares,
          t1LockedNetProfitNpr: round2(t1SellPart.netProfit),
          t2NetProfitNpr: round2(t2SellPart.netProfit),
          totalScaledProfitAtT2Npr,
          trailingStopPrice,
          breakevenMoveNote: `Trim ${t1Shares} @ Rs ${item.plan.target1} (Rs ${Math.round(t1SellPart.netProfit).toLocaleString('en-US')} net), move SL to BE Rs ${breakevenExitPrice.toFixed(1)}, ride ${runnerShares} runner.`,
        },
        topBuyerBrokers,
      },
      plan: {
        ...item.plan,
        suggestedShares: shares,
        allocatedCapitalNpr: round2(buyCost.total),
        buyFeeNpr: round2(buyCost.fee),
        weightPct: deployBudgetNpr > 0 ? round2((buyCost.total / deployBudgetNpr) * 100) : 0,
        expectedProfitAtT1Npr: round2(sellT1.netProfit),
        maxRiskAtSlNpr: round2(Math.abs(Math.min(0, sellSl.netProfit))),
      },
    };
  };

  const singleScriptUnitCap = Math.max(15_000, deployBudgetNpr * (maxSingleStockPct / 100));

  // 1. Today's Actionable BUY Scripts across 1D..6D..1W..ND (Position + Momentum)
  const todaysTradingScripts = [...candidates]
    .filter(
      (c) =>
        (c.historyN.breakoutCleared ||
          (c.historyN.distToNHighPct ?? -99) >= -3.5 ||
          c.live.rvolN >= 1.15 ||
          c.live.directionalPressureScore >= 12 ||
          (c.trendSignals?.priceUpStreak ?? 0) >= 2 ||
          (c.trendSignals?.windowNetAccCr ?? 0) > 0.1 ||
          (c.phase2?.cai ?? 0) >= 56) &&
        c.live.changePct >= -0.6 &&
        c.live.closePosPct >= 46 &&
        c.historyN.avgNDayTurnoverCr >= Math.min(minAvgTurnCr, 0.2)
    )
    .sort(
      (a, b) =>
        b.confluenceScore - a.confluenceScore ||
        (b.trendSignals?.turnoverTrendPct ?? 0) - (a.trendSignals?.turnoverTrendPct ?? 0) ||
        b.live.rvolN - a.live.rvolN
    )
    .slice(0, 24)
    .map((c) => sizeScriptWithBudget(c, singleScriptUnitCap));

  // 2. Concentrated Volume Accumulation Playbook
  const scoreConcentratedVolume = (c: TradeDeskRecommendation): number => {
    const p2Score = c.phase2
      ? c.phase2.cai * 0.24 + c.phase2.breakoutReadiness * 0.14 + c.phase2.supplyAbsorption * 0.1
      : c.floorSheetEdge.nas !== null
        ? c.floorSheetEdge.nas * 0.35
        : 14;
    const uptrendBonus = c.technical.emaAligned ? 7 : c.technical.aboveEma20 ? 3.5 : 0;
    const fundBonus = c.fundamental.hasData ? clamp(c.fundamental.overallScore * 0.1, 0, 8) : 3;
    const volTurnScore = Math.min(20, c.live.rvolN * 6.5) + Math.min(12, c.live.turnoverCr * 1.4);
    const incBonus = (c.trendSignals?.turnoverIncrementalStreak ?? 0) >= 1 ? 3 : 0;
    return round2(c.confluenceScore * 0.45 + volTurnScore + p2Score + uptrendBonus + fundBonus + incBonus);
  };

  let concPool = candidates.filter(
    (c) =>
      c.live.rvolN >= 1.35 &&
      c.live.turnoverCr >= Math.max(0.5, minAvgTurnCr) &&
      c.technical.aboveEma20 &&
      c.live.changePct >= -0.25 &&
      c.live.closePosPct >= 52 &&
      (c.floorSheetEdge.nas === null || c.floorSheetEdge.nas >= 48) &&
      (c.phase2 ? c.phase2.cdi < 55 : true)
  );
  if (concPool.length < 2) {
    concPool = candidates.filter(
      (c) =>
        c.live.rvolN >= 1.1 &&
        c.live.turnoverCr >= 0.2 &&
        c.live.changePct >= -0.4 &&
        c.live.closePosPct >= 48 &&
        (c.phase2 ? c.phase2.cdi < 60 : true)
    );
  }

  const concTargetCount = deployBudgetNpr >= 350_000 ? 4 : 3;
  const topConcRaw = [...concPool]
    .sort((a, b) => scoreConcentratedVolume(b) - scoreConcentratedVolume(a))
    .slice(0, concTargetCount);

  const concWeights =
    topConcRaw.length === 1
      ? [0.5]
      : topConcRaw.length === 2
        ? [0.5, 0.45]
        : topConcRaw.length === 3
          ? [0.42, 0.33, 0.25]
          : [0.34, 0.26, 0.22, 0.18];

  const concCapLimit = clamp(Math.max(35, maxSingleStockPct), 30, 50) / 100;
  const concentratedVolumeBuys: TradeDeskRecommendation[] = topConcRaw
    .map((item, idx) => {
      const frac = Math.min(concCapLimit, concWeights[idx] ?? 0.25);
      const capBudget = deployBudgetNpr * frac;
      const sized = sizeScriptWithBudget(
        item,
        capBudget,
        'concentrated_volume',
        `Concentrated Volume (${item.live.rvolN.toFixed(1)}x RVOL · Rs ${item.live.turnoverCr.toFixed(2)} Cr)`
      );
      return sized.plan.suggestedShares > 0 ? sized : null;
    })
    .filter((x): x is TradeDeskRecommendation => x !== null);

  const concTotalAlloc = round2(
    concentratedVolumeBuys.reduce((s, p) => s + p.plan.allocatedCapitalNpr, 0)
  );
  const concNasVals = concentratedVolumeBuys
    .map((p) => p.floorSheetEdge.nas)
    .filter((v): v is number => v !== null);
  const concCaiVals = concentratedVolumeBuys
    .map((p) => p.phase2?.cai ?? null)
    .filter((v): v is number => v !== null);

  const concentratedSummary = {
    totalAllocatedNpr: concTotalAlloc,
    cashReserveNpr: round2(Math.max(0, deployBudgetNpr - concTotalAlloc)),
    stockCount: concentratedVolumeBuys.length,
    avgConfluenceScore:
      concentratedVolumeBuys.length > 0
        ? round2(
            concentratedVolumeBuys.reduce((s, p) => s + p.confluenceScore, 0) /
              concentratedVolumeBuys.length
          )
        : 0,
    avgRvolN:
      concentratedVolumeBuys.length > 0
        ? round2(
            concentratedVolumeBuys.reduce((s, p) => s + p.live.rvolN, 0) /
              concentratedVolumeBuys.length
          )
        : 0,
    avgNas:
      concNasVals.length > 0
        ? round2(concNasVals.reduce((a, b) => a + b, 0) / concNasVals.length)
        : null,
    avgCai:
      concCaiVals.length > 0
        ? round2(concCaiVals.reduce((a, b) => a + b, 0) / concCaiVals.length)
        : null,
    expectedProfitT1Npr: round2(
      concentratedVolumeBuys.reduce((s, p) => s + p.plan.expectedProfitAtT1Npr, 0)
    ),
    maxRiskSlNpr: round2(
      concentratedVolumeBuys.reduce((s, p) => s + p.plan.maxRiskAtSlNpr, 0)
    ),
  };

  // 3. Today's SELL / EXIT Scripts
  const todaysSellScripts = [...sellItems]
    .sort((a, b) => {
      const aHeld = a.isUserHolding || a.isPaperOpen ? 1 : 0;
      const bHeld = b.isUserHolding || b.isPaperOpen ? 1 : 0;
      if (aHeld !== bHeld) return bHeld - aHeld;
      if (b.sellScore !== a.sellScore) return b.sellScore - a.sellScore;
      return b.live.turnoverCr - a.live.turnoverCr;
    })
    .slice(0, 24);

  const heldSellAlertsCount = todaysSellScripts.filter(
    (s) => s.isUserHolding || s.isPaperOpen
  ).length;

  // 4. Smart Capital Deployer Basket
  const eligibleDeployer = candidates.filter((c) => {
    if (c.historyN.avgNDayTurnoverCr < minAvgTurnCr && c.live.turnoverCr < minAvgTurnCr) return false;
    if (deployGoal === 'undervalued') {
      return c.fundamental.hasData && (c.fundamental.marginOfSafetyPct ?? -99) >= 8;
    }
    if (deployGoal === 'blowup_qtr') {
      return (
        c.fundamental.comingQuarterDirection === 'Blow Up' ||
        c.fundamental.comingQuarterDirection === 'Moderate Upside'
      );
    }
    if (deployGoal === 'fd_yield') {
      return c.fundamental.hasData && (c.fundamental.fdSpreadPct ?? -99) >= 0;
    }
    if (deployGoal === 'breakout_momentum') {
      return (
        (c.historyN.breakoutCleared ||
          (c.historyN.distToNHighPct ?? -99) >= -3 ||
          c.live.rvolN >= 1.25) &&
        c.live.changePct >= 0
      );
    }
    return c.confluenceScore >= 38;
  });

  const sortedDeployer = [...eligibleDeployer].sort((a, b) => {
    if (deployGoal === 'undervalued') {
      const sa = (a.fundamental.marginOfSafetyPct ?? 0) * 0.6 + a.confluenceScore * 0.65;
      const sb = (b.fundamental.marginOfSafetyPct ?? 0) * 0.6 + b.confluenceScore * 0.65;
      return sb - sa;
    }
    if (deployGoal === 'blowup_qtr') {
      const sa = (a.fundamental.comingQuarterScore ?? 50) * 0.5 + a.confluenceScore * 0.7;
      const sb = (b.fundamental.comingQuarterScore ?? 50) * 0.5 + b.confluenceScore * 0.7;
      return sb - sa;
    }
    if (deployGoal === 'fd_yield') {
      const sa = (a.fundamental.fdSpreadPct ?? 0) * 3.5 + a.confluenceScore * 0.7;
      const sb = (b.fundamental.fdSpreadPct ?? 0) * 3.5 + b.confluenceScore * 0.7;
      return sb - sa;
    }
    if (deployGoal === 'breakout_momentum') {
      const sa = a.pillars.liveMomentumPts + a.pillars.breakoutVolumePts + a.confluenceScore * 0.5;
      const sb = b.pillars.liveMomentumPts + b.pillars.breakoutVolumePts + b.confluenceScore * 0.5;
      return sb - sa;
    }
    return b.confluenceScore - a.confluenceScore || b.fundamental.masterScore - a.fundamental.masterScore;
  });

  const targetCount = clamp(Math.ceil(100 / maxSingleStockPct), 3, 6);
  const picked: TradeDeskRecommendation[] = [];
  const secCount = new Map<string, number>();
  for (const item of sortedDeployer) {
    if (picked.length >= targetCount) break;
    const sc = secCount.get(item.sector) ?? 0;
    if (sc >= 2 && sortedDeployer.length > targetCount + 2) continue;
    picked.push(item);
    secCount.set(item.sector, sc + 1);
  }

  const rawWeights = picked.map((p, idx) => Math.max(1, picked.length - idx + p.confluenceScore / 50));
  const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;
  const maxFrac = maxSingleStockPct / 100;

  const smartDeployerBasket = picked
    .map((p, idx) => {
      const frac = Math.min(maxFrac, rawWeights[idx] / sumW);
      const cap = deployBudgetNpr * frac;
      const sized = sizeScriptWithBudget(p, cap, 'smart_deployer');
      return sized.plan.suggestedShares > 0 ? sized : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const totalAllocatedNpr = round2(
    smartDeployerBasket.reduce((s, p) => s + p.plan.allocatedCapitalNpr, 0)
  );
  const basketMosVals = smartDeployerBasket
    .map((p) => p.fundamental.marginOfSafetyPct)
    .filter((v): v is number => v !== null);
  const basketRrVals = smartDeployerBasket
    .map((p) => p.plan.netRr)
    .filter((v): v is number => v !== null);

  const byMethod = (id: Exclude<TradeDeskMethodId, 'manual' | 'concentrated_volume'>) =>
    [...candidates]
      .filter((c) => c.methodId === id)
      .sort((a, b) => b.confluenceScore - a.confluenceScore)
      .slice(0, 10)
      .map((c) => sizeScriptWithBudget(c, singleScriptUnitCap));

  const topSectors = (snap?.sectorRotations ?? []).slice(0, 4).map((sr) => ({
    sector: sr.sector,
    avgChangePct: sr.avgChangePct,
    turnoverSharePct: sr.currentSharePct,
    rotationPhase: sr.rotationPhase,
  }));

  // ===========================================================================
  // 5. STRICT >= 90% HIGH-CONVICTION BUY GATE & ALL 8 STRATEGY SCANNERS
  // ===========================================================================
  const highConvictionPool = candidates
    .filter(
      (c) =>
        c.confidencePct >= 90 &&
        marketGate.maxAllowedConfidencePct >= 90 &&
        c.live.changePct >= -0.25 &&
        c.live.closePosPct >= 55 &&
        (c.plan.netRr ?? 0) >= 1.8 &&
        (c.classicalVolumeBreakout?.triggered || (c.priceAction?.score ?? 0) >= 62)
    )
    .sort(
      (a, b) =>
        b.confidencePct - a.confidencePct ||
        b.confluenceScore - a.confluenceScore ||
        (b.plan.netRr ?? 0) - (a.plan.netRr ?? 0)
    );

  const highConviction90Plus = highConvictionPool
    .slice(0, 5)
    .map((c) => sizeScriptWithBudget(c, singleScriptUnitCap));

  const noHighConvictionReason: string | null =
    highConviction90Plus.length > 0
      ? null
      : marketGate.maxAllowedConfidencePct < 90
        ? `NO HIGH-CONVICTION BUY OPPORTUNITY — ${marketGate.gateSummary}. Macro confidence cap is ${marketGate.maxAllowedConfidencePct}%, so zero scripts qualify for >=90% allocation.`
        : `NO HIGH-CONVICTION BUY OPPORTUNITY — ${candidates.length} liquid stocks evaluated, but none satisfy the strict >=90% convergence across index trend, classical volume breakout / price action confirmation, Floor Sheet flow, and Net R:R >= 1.8R.`;

  const sizeConcentratedGroup = (
    list: TradeDeskRecommendation[],
    holdPeriod: string,
    maxCount = 5
  ): TradeDeskRecommendation[] => {
    const sliced = list.slice(0, clamp(maxCount, 1, 12));
    if (sliced.length === 0) return [];
    const n = sliced.length;
    const weights = sliced.map((_, i) => n - i + 0.5);
    const sumW = weights.reduce((a, b) => a + b, 0);
    return sliced
      .map((item, idx) => {
        const cap = deployBudgetNpr * Math.min(0.4, (weights[idx] ?? 1) / sumW);
        const sized = sizeScriptWithBudget({
          ...item,
          expectedHoldingPeriod: holdPeriod,
        }, cap);
        return sized.plan.suggestedShares > 0 ? sized : null;
      })
      .filter((x): x is TradeDeskRecommendation => x !== null);
  };

  const momentumScanner = candidates
    .filter(
      (c) =>
        (c.strategyMatches?.includes('momentum_trading') ||
          (c.live.rvolN >= 1.25 && c.live.changePct >= 0.4)) &&
        c.live.closePosPct >= 52
    )
    .sort(
      (a, b) =>
        b.confidencePct - a.confidencePct ||
        b.live.rvolN - a.live.rvolN ||
        b.pillars.liveMomentumPts - a.pillars.liveMomentumPts
    )
    .slice(0, 15)
    .map((c) => sizeScriptWithBudget({ ...c, expectedHoldingPeriod: '2–7 Sessions' }, singleScriptUnitCap));

  const positionalScanner = candidates
    .filter(
      (c) =>
        c.strategyMatches?.includes('positional_trading') ||
        (c.technical.aboveEma20 &&
          c.fundamental.masterScore >= 52 &&
          ((c.trendSignals?.windowNetAccCr ?? 0) > 0 || (c.floorSheetEdge.nas ?? 0) >= 52))
    )
    .sort(
      (a, b) =>
        b.confidencePct - a.confidencePct ||
        b.fundamental.masterScore - a.fundamental.masterScore ||
        (b.trendSignals?.windowNetAccCr ?? 0) - (a.trendSignals?.windowNetAccCr ?? 0)
    )
    .slice(0, 15)
    .map((c) => sizeScriptWithBudget({ ...c, expectedHoldingPeriod: '3–8 Weeks' }, singleScriptUnitCap));

  const priceActionScanner = candidates
    .filter(
      (c) =>
        c.strategyMatches?.includes('price_action_trading') ||
        (c.priceAction?.score ?? 0) >= 55
    )
    .sort(
      (a, b) =>
        (b.priceAction?.score ?? 0) - (a.priceAction?.score ?? 0) ||
        b.confidencePct - a.confidencePct ||
        (b.plan.netRr ?? 0) - (a.plan.netRr ?? 0)
    )
    .slice(0, 15)
    .map((c) => sizeScriptWithBudget({ ...c, expectedHoldingPeriod: '4–12 Sessions' }, singleScriptUnitCap));

  const swingScanner = candidates
    .filter(
      (c) =>
        c.strategyMatches?.includes('swing_trading') ||
        ((c.priceAction?.isBreakoutRetest ||
          c.priceAction?.isDemandZoneBounce ||
          c.classicalVolumeBreakout?.triggered ||
          c.technical.aboveEma20) &&
          (c.plan.netRr ?? 0) >= 1.9)
    )
    .sort(
      (a, b) =>
        (b.plan.netRr ?? 0) - (a.plan.netRr ?? 0) ||
        b.confidencePct - a.confidencePct ||
        (b.priceAction?.score ?? 0) - (a.priceAction?.score ?? 0)
    )
    .slice(0, 15)
    .map((c) => sizeScriptWithBudget({ ...c, expectedHoldingPeriod: '5–15 Sessions' }, singleScriptUnitCap));

  const todaysHcPriceActionScanner = candidates
    .filter(
      (c) =>
        c.confidencePct >= (marketGate.gateStatus === 'DEFENSIVE_HALT' ? 999 : 66) &&
        ((c.priceAction?.score ?? 0) >= 50 || Boolean(c.classicalVolumeBreakout?.triggered)) &&
        c.live.rvolN >= 1.1 &&
        c.live.changePct >= -0.3
    )
    .sort(
      (a, b) =>
        b.confidencePct - a.confidencePct ||
        (b.priceAction?.score ?? 0) - (a.priceAction?.score ?? 0) ||
        b.live.rvolN - a.live.rvolN
    )
    .slice(0, 12)
    .map((c) => sizeScriptWithBudget({ ...c, expectedHoldingPeriod: '2–10 Sessions' }, singleScriptUnitCap));

  // Consolidated + High-Volume Breakout + 2–3% Fresh Move + Win-Probability Ranker
  const scoreConsolidatedPositional = (c: TradeDeskRecommendation): number => {
    const winEdge = c.freshBreakoutEdge?.winProbabilityScore ?? 40;
    const rng = c.classicalVolumeBreakout?.consolidationRangePct;
    const isTightBase = (rng !== null && rng !== undefined && rng <= 15) || Boolean(c.historyN.vcpTightnessNote);
    const coilPts =
      rng !== null && rng !== undefined
        ? clamp((20 - rng) * 1.15, 0, 18)
        : c.historyN.vcpTightnessNote
          ? 13
          : 4;
    const sweetSpotBonus =
      c.freshBreakoutEdge?.sweetSpotBand === 'EXACT_2_3_PCT'
        ? 20
        : c.freshBreakoutEdge?.sweetSpotBand === 'NEAR_1_5_4_PCT'
          ? 11
          : (c.historyN.nDayMovePct ?? 0) > 8
            ? -8
            : 0;
    const volBoPts =
      (c.classicalVolumeBreakout?.triggered ? 20 : 0) +
      clamp(c.live.rvolN * 6, 0, 18) +
      (c.live.turnoverCr >= 0.35 ? 5 : 2);
    const secPts =
      c.sectorAlignmentTag === 'Leading Sector'
        ? 14
        : c.sectorAlignmentTag === 'Neutral Sector'
          ? 5
          : -6;
    const techPosPts =
      (c.technical.aboveEma20 ? 6 : 0) + (c.technical.emaAligned ? 5 : 0) + (isTightBase ? 4 : 0);
    const alphaPts =
      ((c.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) >= 1.5 ? 10 : 0) +
      ((c.freshBreakoutEdge?.upsideCaptureRatio ?? 1) >= 1.15 ? 7 : 0) +
      ((c.freshBreakoutEdge?.upDownVol20Ratio ?? 1) >= 1.2 ? 6 : 0) +
      ((c.freshBreakoutEdge?.consol35RangePct ?? 99) <= 24 &&
      (c.freshBreakoutEdge?.distFromConsol35AvgPct ?? 99) >= 1.5 &&
      (c.freshBreakoutEdge?.distFromConsol35AvgPct ?? 99) <= 4.2
        ? 10
        : 0);
    return round2(
      winEdge * 0.65 + coilPts + sweetSpotBonus + volBoPts + secPts + techPosPts + alphaPts + c.confidencePct * 0.2
    );
  };

  const strictFresh2To3Pool = [...candidates]
    .filter((c) => {
      const fe = c.freshBreakoutEdge;
      const has35ConsolSweet =
        fe?.consol35RangePct !== null &&
        fe?.consol35RangePct !== undefined &&
        fe.consol35RangePct <= 24 &&
        fe.distFromConsol35AvgPct !== null &&
        fe.distFromConsol35AvgPct !== undefined &&
        fe.distFromConsol35AvgPct >= 1.5 &&
        fe.distFromConsol35AvgPct <= 4.2;
      return (
        (Boolean(fe?.isConsolidated) || has35ConsolSweet) &&
        Boolean(fe?.isVolumeBreakout) &&
        (Boolean(fe?.isFresh2To3PctMove) || has35ConsolSweet) &&
        c.technical.aboveEma20 &&
        c.live.closePosPct >= 52 &&
        (c.plan.netRr ?? 0) >= 1.65
      );
    })
    .sort(
      (a, b) =>
        (b.freshBreakoutEdge?.sweetSpotBand === 'EXACT_2_3_PCT' ? 1 : 0) -
          (a.freshBreakoutEdge?.sweetSpotBand === 'EXACT_2_3_PCT' ? 1 : 0) ||
        (b.freshBreakoutEdge?.winProbabilityScore ?? 0) -
          (a.freshBreakoutEdge?.winProbabilityScore ?? 0) ||
        (b.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) -
          (a.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) ||
        b.confidencePct - a.confidencePct
    );

  const consolidatedBreakoutPool = [...candidates]
    .filter(
      (c) =>
        (c.classicalVolumeBreakout?.triggered ||
          ((c.classicalVolumeBreakout?.consolidationRangePct ?? 99) <= 18 && c.live.rvolN >= 1.25) ||
          (Boolean(c.historyN.vcpTightnessNote) && c.live.rvolN >= 1.15) ||
          (c.strategyMatches?.includes('positional_trading') && c.live.rvolN >= 1.15)) &&
        c.live.changePct >= -0.35 &&
        c.live.closePosPct >= 48 &&
        (c.plan.netRr ?? 0) >= 1.65 &&
        c.technical.aboveEma20
    )
    .sort(
      (a, b) =>
        scoreConsolidatedPositional(b) - scoreConsolidatedPositional(a) ||
        b.confidencePct - a.confidencePct
    );

  const focusedLimit = deployBudgetNpr >= 300_000 ? 5 : 4;
  // Prioritize strict fresh 2–3% consolidated breakouts first, then fill up to focusedLimit from tight-base breakouts
  const combinedFocusedMap = new Map<string, TradeDeskRecommendation>();
  for (const item of strictFresh2To3Pool) {
    if (combinedFocusedMap.size >= focusedLimit) break;
    combinedFocusedMap.set(item.symbol, item);
  }
  for (const item of consolidatedBreakoutPool) {
    if (combinedFocusedMap.size >= focusedLimit) break;
    if (!combinedFocusedMap.has(item.symbol)) {
      combinedFocusedMap.set(item.symbol, item);
    }
  }
  const focusedRaw =
    combinedFocusedMap.size >= 2
      ? Array.from(combinedFocusedMap.values())
      : [...positionalScanner]
          .sort(
            (a, b) =>
              scoreConsolidatedPositional(b) - scoreConsolidatedPositional(a) ||
              b.confidencePct - a.confidencePct
          )
          .slice(0, focusedLimit);

  const focusedPositionBreakouts = sizeConcentratedGroup(
    focusedRaw,
    '3–8 Weeks',
    focusedLimit
  );

  const fresh2To3Breakouts = sizeConcentratedGroup(
    strictFresh2To3Pool.slice(0, 5),
    '3–8 Weeks',
    5
  );

  // Precision Max-5 Sniper Pool:
  // Long Consolidation OR Support-Line Volume Breakout + Leading Sector + Large Broker Accumulation + LTP ~2–3% above Accumulation/Support Price
  const sniperTier1 = candidates.filter((c) => {
    const fe = c.freshBreakoutEdge;
    if (!fe) return false;
    const nearSupportSweet =
      Boolean(fe.isSupportLineBreakout) &&
      (fe.distFromSupportPct ?? 99) >= 1.0 &&
      (fe.distFromSupportPct ?? 99) <= 3.8;
    const isBottomStage2 =
      Boolean(fe.isBottomBaseBreakout) &&
      (fe.bottomBreakoutScore ?? 0) >= 65;
    return (
      (fe.isConsolidated || Boolean(fe.isSupportLineBreakout) || Boolean(fe.isBottomBaseBreakout)) &&
      fe.isVolumeBreakout &&
      fe.isLeadingSector &&
      fe.isLargeBrokerAccum &&
      (fe.isFresh2To3PctMove || nearSupportSweet || isBottomStage2) &&
      (c.technical.aboveEma20 || Boolean(fe.isSupportLineBreakout) || Boolean(fe.isTrendStart)) &&
      (c.plan.netRr ?? 0) >= 1.65
    );
  });
  const sniperTier2 = candidates.filter((c) => {
    const fe = c.freshBreakoutEdge;
    if (!fe) return false;
    const effDist = fe.distFromAccumPct ?? fe.distFromSupportPct ?? fe.nDayMovePct ?? 99;
    const bottomStage2Relaxed =
      Boolean(fe.isBottomBaseBreakout) && (fe.bottomBreakoutScore ?? 0) >= 60 && effDist <= 9.0;
    return (
      (fe.isConsolidated || Boolean(fe.isSupportLineBreakout) || Boolean(fe.isBottomBaseBreakout)) &&
      (fe.isVolumeBreakout || Boolean(fe.isBottomBaseBreakout)) &&
      c.sectorAlignmentTag !== 'Lagging Sector' &&
      (fe.isLargeBrokerAccum || (c.floorSheetEdge.nas ?? 0) >= 52 || bottomStage2Relaxed) &&
      ((effDist >= 0.4 && effDist <= 5.5) || bottomStage2Relaxed) &&
      (c.technical.aboveEma20 || Boolean(fe.isSupportLineBreakout) || Boolean(fe.isTrendStart)) &&
      (c.plan.netRr ?? 0) >= 1.65
    );
  });
  const sniperCombined = new Map<string, TradeDeskRecommendation>();
  const rankSniper = (a: TradeDeskRecommendation, b: TradeDeskRecommendation) =>
    (b.freshBreakoutEdge?.isAccum2To3PctZone ? 1 : 0) -
      (a.freshBreakoutEdge?.isAccum2To3PctZone ? 1 : 0) ||
    (b.freshBreakoutEdge?.isBottomBaseBreakout ? 1 : 0) -
      (a.freshBreakoutEdge?.isBottomBaseBreakout ? 1 : 0) ||
    (b.freshBreakoutEdge?.isLeadingSector ? 1 : 0) -
      (a.freshBreakoutEdge?.isLeadingSector ? 1 : 0) ||
    (b.freshBreakoutEdge?.winProbabilityScore ?? 0) -
      (a.freshBreakoutEdge?.winProbabilityScore ?? 0) ||
    (b.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) -
      (a.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) ||
    b.confidencePct - a.confidencePct;

  for (const item of [...sniperTier1].sort(rankSniper)) {
    if (sniperCombined.size >= 5) break;
    sniperCombined.set(item.symbol, item);
  }
  for (const item of [...sniperTier2].sort(rankSniper)) {
    if (sniperCombined.size >= 5) break;
    if (!sniperCombined.has(item.symbol)) sniperCombined.set(item.symbol, item);
  }
  for (const item of focusedPositionBreakouts) {
    if (sniperCombined.size >= 5) break;
    if (
      !sniperCombined.has(item.symbol) &&
      item.sectorAlignmentTag !== 'Lagging Sector' &&
      (item.freshBreakoutEdge?.isConsolidated ||
        item.freshBreakoutEdge?.isSupportLineBreakout ||
        item.freshBreakoutEdge?.isBottomBaseBreakout) &&
      item.freshBreakoutEdge?.isVolumeBreakout
    ) {
      sniperCombined.set(item.symbol, item);
    }
  }
  const precisionTop5Breakouts = sizeConcentratedGroup(
    Array.from(sniperCombined.values()).slice(0, 5),
    '3–8 Weeks',
    5
  );

  const supportLinePool = [...candidates]
    .filter((c) => {
      const fe = c.freshBreakoutEdge;
      const has35SupportBreak =
        fe?.consol35RangePct !== null &&
        fe?.consol35RangePct !== undefined &&
        fe.consol35RangePct <= 24 &&
        fe.distFromConsol35AvgPct !== null &&
        fe.distFromConsol35AvgPct !== undefined &&
        fe.distFromConsol35AvgPct >= 1.5 &&
        fe.distFromConsol35AvgPct <= 4.2 &&
        c.technical.aboveEma20;
      return (
        (Boolean(fe?.isSupportLineBreakout) || has35SupportBreak) &&
        Boolean(fe?.isVolumeBreakout) &&
        c.sectorAlignmentTag !== 'Lagging Sector' &&
        (c.plan.netRr ?? 0) >= 1.6
      );
    })
    .sort(rankSniper)
    .slice(0, 5);
  const supportLineTop5Breakouts = sizeConcentratedGroup(
    supportLinePool,
    '5–15 Sessions',
    5
  );

  const bottomBasePool = [...candidates]
    .filter((c) => {
      const fe = c.freshBreakoutEdge;
      return (
        Boolean(fe?.isBottomBaseBreakout) &&
        c.sectorAlignmentTag !== 'Lagging Sector' &&
        (c.plan.netRr ?? 0) >= 1.6
      );
    })
    .sort(
      (a, b) =>
        (b.freshBreakoutEdge?.bottomBreakoutScore ?? 0) -
          (a.freshBreakoutEdge?.bottomBreakoutScore ?? 0) ||
        rankSniper(a, b)
    )
    .slice(0, 5);
  const bottomBaseTop5Breakouts = sizeConcentratedGroup(
    bottomBasePool,
    '4–12 Weeks',
    5
  );

  const tripleLockPool = [...candidates]
    .filter((c) => {
      const tl = c.tripleLockEdge;
      return (
        tl !== undefined &&
        (tl.qualified || (tl.passedGates >= 4 && tl.stage2UptrendOk && tl.avgTurn20Cr >= 0.8))
      );
    })
    .sort(
      (a, b) =>
        (b.tripleLockEdge?.qualified ? 1 : 0) - (a.tripleLockEdge?.qualified ? 1 : 0) ||
        (b.tripleLockEdge?.passedGates ?? 0) - (a.tripleLockEdge?.passedGates ?? 0) ||
        (b.tripleLockEdge?.score ?? 0) - (a.tripleLockEdge?.score ?? 0) ||
        (b.tripleLockEdge?.rs20Pct ?? -99) - (a.tripleLockEdge?.rs20Pct ?? -99) ||
        b.confidencePct - a.confidencePct
    )
    .slice(0, 5);
  const tripleLockTop5Breakouts = sizeConcentratedGroup(
    tripleLockPool,
    '10–18 Sessions (50% @ T1 +4.5% -> BE +2%)',
    5
  );
  const winRateProof = getCachedWinRateBoostProof(params.marketStore, params.floorSheetStore);
  const winRateBoostSummary: TradeDeskResponse['winRateBoostSummary'] = {
    tripleLockQualifiedCount: candidates.filter((c) => c.tripleLockEdge?.qualified).length,
    sessionsAnalyzed: winRateProof.sessionsAnalyzed,
    baselineStrategyName: winRateProof.baselineStrategyName,
    baselineWinRatePct: winRateProof.baselineWinRatePct,
    baselineBeatNepsePct: winRateProof.baselineBeatNepsePct,
    tripleLockWinRatePct: winRateProof.tripleLockWinRatePct,
    tripleLockBeatNepsePct: winRateProof.tripleLockBeatNepsePct,
    tripleLockOosWinRatePct: winRateProof.tripleLockOosWinRatePct,
    tripleLockOosBeatNepsePct: winRateProof.tripleLockOosBeatNepsePct,
    tripleLockAvgNetReturnPct: winRateProof.tripleLockAvgNetReturnPct,
    tripleLockProfitFactor: winRateProof.tripleLockProfitFactor,
    tripleLockTrades: winRateProof.tripleLockTrades,
    winRateLiftPp: winRateProof.winRateLiftPp,
    ruleSummary: winRateProof.ruleSummary,
  };

  const focusedLeadingUsed = Array.from(
    new Set(
      focusedPositionBreakouts
        .filter((x) => x.sectorAlignmentTag === 'Leading Sector')
        .map((x) => x.sector)
    )
  );

  const focusedPositionSummary = {
    mode:
      marketGate.gateStatus === 'DEFENSIVE_HALT'
        ? ('DEFENSIVE_WATCHLIST' as const)
        : ('ACTIVE_BREAKOUT' as const),
    qualifiedCount: focusedPositionBreakouts.length,
    strict2To3Count: fresh2To3Breakouts.length,
    leadingSectorsUsed: focusedLeadingUsed,
    note:
      marketGate.gateStatus === 'DEFENSIVE_HALT'
        ? `NEPSE Index is ${marketGate.nepseIndexTrend} (${marketGate.breadthRatioPct.toFixed(0)}% breadth). ${fresh2To3Breakouts.length} strict 2–3% fresh consolidation breakout(s) found — treat as standby watchlist until index & turnover turn supportive.`
        : marketGate.gateStatus === 'SELECTIVE_CAUTION'
          ? `Selective NEPSE rotation — ${fresh2To3Breakouts.length} consolidated stock(s) in fresh ~2–3% ${lookbackDays}D expansion window; prioritize leading sectors (${focusedLeadingUsed.join(', ') || 'top rotating stocks'}).`
          : `Risk-On NEPSE trend open — ${fresh2To3Breakouts.length} strict 2–3% consolidated high-volume breakout(s) prioritized for highest win-rate positional entries.`,
  };

  const buildPatternRankedList = (
    category: 'accum_explosive' | 'downtrend_reversal',
    holdPeriod: string
  ): TradeDeskRecommendation[] => {
    const getPat = (c: TradeDeskRecommendation): BullishPatternCandidateRead | null =>
      category === 'accum_explosive'
        ? c.bullishPatterns?.accumExplosive ?? null
        : c.bullishPatterns?.downtrendReversal ?? null;

    const pool = candidates
      .filter((c) => {
        const p = getPat(c);
        return p !== null && p.scores.compositeScore >= 50 && p.stage !== 'Extended';
      })
      .sort((a, b) => {
        const pa = getPat(a)!;
        const pb = getPat(b)!;
        return (
          (pb.isTriggered ? 1 : 0) - (pa.isTriggered ? 1 : 0) ||
          (pb.isPreSurge ? 1 : 0) - (pa.isPreSurge ? 1 : 0) ||
          pb.scores.compositeScore - pa.scores.compositeScore ||
          (b.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) -
            (a.freshBreakoutEdge?.rsVsNepse20dPct ?? 0) ||
          pb.scores.breakoutPotential - pa.scores.breakoutPotential ||
          pb.scores.accumulationQuality - pa.scores.accumulationQuality ||
          b.confidencePct - a.confidencePct
        );
      })
      .slice(0, 8)
      .map((c) => {
        const p = getPat(c)!;
        return {
          ...c,
          setupLabel: `${p.patternTitle} · ${p.stage} (${p.scores.compositeScore.toFixed(0)}/100)`,
          plan: {
            ...c.plan,
            entryZoneLow: p.entryZoneLow,
            entryZoneHigh: p.entryZoneHigh,
            idealEntry: p.idealEntry,
            stopLoss: p.stopLoss,
            target1: p.target1,
            target2: p.target2,
            netRr: p.netRr,
          },
        };
      });

    return sizeConcentratedGroup(pool, holdPeriod, 8);
  };

  const accumToExplosiveBreakouts = buildPatternRankedList('accum_explosive', '3–8 Weeks');
  const downtrendReversalBreakouts = buildPatternRankedList('downtrend_reversal', '4–10 Weeks');

  const strategyScanners: Record<StrategyScannerId, TradeDeskRecommendation[]> = {
    momentum_trading: momentumScanner,
    positional_trading: positionalScanner,
    price_action_trading: priceActionScanner,
    swing_trading: swingScanner,
    todays_hc_price_action: todaysHcPriceActionScanner,
    accum_explosive: accumToExplosiveBreakouts,
    downtrend_reversal: downtrendReversalBreakouts,
    concentrated_price_action: sizeConcentratedGroup(
      marketGate.gateStatus === 'DEFENSIVE_HALT' ? [] : priceActionScanner.filter((x) => x.confidencePct >= 62),
      '5–14 Sessions',
      deployBudgetNpr >= 300_000 ? 5 : 3
    ),
    concentrated_positional: sizeConcentratedGroup(
      marketGate.gateStatus === 'DEFENSIVE_HALT'
        ? []
        : focusedRaw.filter((x) => x.confidencePct >= 60),
      '3–8 Weeks',
      deployBudgetNpr >= 300_000 ? 5 : 3
    ),
    concentrated_swing: sizeConcentratedGroup(
      marketGate.gateStatus === 'DEFENSIVE_HALT' ? [] : swingScanner.filter((x) => x.confidencePct >= 62),
      '5–15 Sessions',
      deployBudgetNpr >= 300_000 ? 5 : 3
    ),
  };

  // ===========================================================================
  // 5B. KNOWLEDGE-BASED ADAPTIVE + CUSTOM POSITIONAL TREND-CATCHING ENGINE
  // ===========================================================================
  const resolvePositionalAlgoConfig = (
    raw?: Partial<CustomPositionalAlgoConfig> | null
  ): {
    config: CustomPositionalAlgoConfig;
    presetLabel: string;
    adaptationNote: string;
  } => {
    const validPresetIds: PositionalAlgoPresetId[] = [
      'adaptive_pro',
      'consolidated_2_3',
      'stage2_momentum_trend',
      'stealth_smart_money',
      'vwap_ema_pullback',
      'custom',
    ];
    const presetId: PositionalAlgoPresetId =
      raw?.presetId && validPresetIds.includes(raw.presetId)
        ? raw.presetId
        : 'adaptive_pro';

    const validStops: PositionalStopStyle[] = ['support_swing', 'tight_atr', 'trailing_ema'];
    const stopStyle: PositionalStopStyle =
      raw?.stopStyle && validStops.includes(raw.stopStyle) ? raw.stopStyle : 'support_swing';

    if (presetId === 'consolidated_2_3') {
      return {
        presetLabel: 'Tight Consolidation + 2–3% Breakout',
        adaptationNote: `Scanning tight consolidation coils (<=14.5% range) with RVOL >= 1.35x and fresh ${lookbackDays}D anchor-to-LTP expansion near 2%–3%.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId,
          minRvol: 1.35,
          maxConsolidationRangePct: 14.5,
          nDayMoveMinPct: 1.2,
          nDayMoveMaxPct: 4.3,
          minNetRr: 1.65,
          requireAboveEma20: true,
          requireEmaAligned: false,
          requireLeadingOrNeutralSector: false,
          requireFloorSheetAccum: false,
          avoidOverboughtRsi72: true,
          stopStyle: 'tight_atr',
          targetRrMultiplier: 2.85,
          weights: {
            trendStructure: 18,
            volumeBreakout: 30,
            smartMoneyFlow: 20,
            sectorTailwind: 12,
            priceActionPullback: 12,
            fundamentalSafety: 8,
          },
        },
      };
    }

    if (presetId === 'stage2_momentum_trend') {
      return {
        presetLabel: 'Stage-2 Trend Rider',
        adaptationNote: `Riding active NEPSE uptrends: EMA20 > EMA50 alignment, higher-low staircase, leading/neutral sector tailwind, and strong turnover follow-through.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId,
          minRvol: 1.1,
          maxConsolidationRangePct: 26,
          nDayMoveMinPct: 0.5,
          nDayMoveMaxPct: 18.0,
          minNetRr: 1.75,
          requireAboveEma20: true,
          requireEmaAligned: true,
          requireLeadingOrNeutralSector: true,
          requireFloorSheetAccum: false,
          avoidOverboughtRsi72: true,
          stopStyle: 'trailing_ema',
          targetRrMultiplier: 3.1,
          weights: {
            trendStructure: 32,
            volumeBreakout: 22,
            smartMoneyFlow: 14,
            sectorTailwind: 20,
            priceActionPullback: 6,
            fundamentalSafety: 6,
          },
        },
      };
    }

    if (presetId === 'stealth_smart_money') {
      return {
        presetLabel: 'Smart-Money Stealth Accumulation',
        adaptationNote: `Following institutional Floor Sheet footprints (positive Net Acc / CAI >= 55 / NAS >= 54) while stocks coil quietly before markup.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId,
          minRvol: 0.85,
          maxConsolidationRangePct: 18,
          nDayMoveMinPct: -2.0,
          nDayMoveMaxPct: 7.0,
          minNetRr: 1.75,
          requireAboveEma20: true,
          requireEmaAligned: false,
          requireLeadingOrNeutralSector: false,
          requireFloorSheetAccum: true,
          avoidOverboughtRsi72: true,
          stopStyle: 'support_swing',
          targetRrMultiplier: 2.9,
          weights: {
            trendStructure: 18,
            volumeBreakout: 14,
            smartMoneyFlow: 36,
            sectorTailwind: 10,
            priceActionPullback: 12,
            fundamentalSafety: 10,
          },
        },
      };
    }

    if (presetId === 'vwap_ema_pullback') {
      return {
        presetLabel: 'Uptrend VWAP / EMA Pullback',
        adaptationNote: `Catching low-risk positional entries on pullbacks to Floor Sheet VWAP, EMA20, S/R breakout retests, or fresh Demand Zones with R:R >= 2.0R.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId,
          minRvol: 0.8,
          maxConsolidationRangePct: 22,
          nDayMoveMinPct: -3.0,
          nDayMoveMaxPct: 8.5,
          minNetRr: 2.0,
          requireAboveEma20: false,
          requireEmaAligned: true,
          requireLeadingOrNeutralSector: false,
          requireFloorSheetAccum: false,
          avoidOverboughtRsi72: true,
          stopStyle: 'support_swing',
          targetRrMultiplier: 3.0,
          weights: {
            trendStructure: 24,
            volumeBreakout: 10,
            smartMoneyFlow: 18,
            sectorTailwind: 10,
            priceActionPullback: 30,
            fundamentalSafety: 8,
          },
        },
      };
    }

    if (presetId === 'custom' && raw) {
      const nMin = clamp(Number(raw.nDayMoveMinPct ?? -2), -20, 25);
      const nMaxRaw = clamp(Number(raw.nDayMoveMaxPct ?? 12), -15, 60);
      const nMax = Math.max(nMin + 0.5, nMaxRaw);
      const rw = raw.weights ?? DEFAULT_CUSTOM_POSITIONAL_ALGO.weights;
      return {
        presetLabel: 'Custom Tuned Positional Algo',
        adaptationNote: `Custom trader rules active: RVOL >= ${clamp(Number(raw.minRvol ?? 1.1), 0.3, 5).toFixed(2)}x, base <= ${clamp(Number(raw.maxConsolidationRangePct ?? 18), 3, 45).toFixed(0)}%, ${lookbackDays}D move ${nMin.toFixed(1)}%..+${nMax.toFixed(1)}%, stop=${stopStyle.replace('_', ' ')}.`,
        config: {
          presetId: 'custom',
          minRvol: clamp(Number(raw.minRvol ?? 1.15), 0.3, 5),
          maxConsolidationRangePct: clamp(Number(raw.maxConsolidationRangePct ?? 18), 3, 45),
          nDayMoveMinPct: nMin,
          nDayMoveMaxPct: nMax,
          minNetRr: clamp(Number(raw.minNetRr ?? 1.7), 1.0, 5.0),
          requireAboveEma20: raw.requireAboveEma20 !== false,
          requireEmaAligned: Boolean(raw.requireEmaAligned),
          requireLeadingOrNeutralSector: Boolean(raw.requireLeadingOrNeutralSector),
          requireFloorSheetAccum: Boolean(raw.requireFloorSheetAccum),
          avoidOverboughtRsi72: raw.avoidOverboughtRsi72 !== false,
          stopStyle,
          targetRrMultiplier: clamp(Number(raw.targetRrMultiplier ?? 2.85), 1.8, 5.0),
          weights: {
            trendStructure: clamp(Number(rw.trendStructure ?? 24), 0, 100),
            volumeBreakout: clamp(Number(rw.volumeBreakout ?? 22), 0, 100),
            smartMoneyFlow: clamp(Number(rw.smartMoneyFlow ?? 20), 0, 100),
            sectorTailwind: clamp(Number(rw.sectorTailwind ?? 14), 0, 100),
            priceActionPullback: clamp(Number(rw.priceActionPullback ?? 12), 0, 100),
            fundamentalSafety: clamp(Number(rw.fundamentalSafety ?? 8), 0, 100),
          },
        },
      };
    }

    // Default: Pro Adaptive Trend-Catcher calibrated to live NEPSE Market Gate
    if (marketGate.gateStatus === 'RISK_ON_OPEN') {
      return {
        presetLabel: 'Pro Adaptive Trend-Catcher (Risk-On)',
        adaptationNote: `NEPSE is ${marketGate.nepseIndexTrend} (${marketGate.breadthRatioPct.toFixed(0)}% breadth) — automatically weighting Stage-2 uptrends, volume breakouts & leading sectors for maximum profit capture.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId: 'adaptive_pro',
          minRvol: 1.15,
          maxConsolidationRangePct: 22,
          nDayMoveMinPct: 0.0,
          nDayMoveMaxPct: 16.0,
          minNetRr: 1.75,
          requireAboveEma20: true,
          requireEmaAligned: false,
          requireLeadingOrNeutralSector: true,
          requireFloorSheetAccum: false,
          avoidOverboughtRsi72: true,
          stopStyle: 'trailing_ema',
          targetRrMultiplier: 3.0,
          weights: {
            trendStructure: 26,
            volumeBreakout: 24,
            smartMoneyFlow: 16,
            sectorTailwind: 18,
            priceActionPullback: 10,
            fundamentalSafety: 6,
          },
        },
      };
    }

    if (marketGate.gateStatus === 'DEFENSIVE_HALT') {
      return {
        presetLabel: 'Pro Adaptive Trend-Catcher (Defensive)',
        adaptationNote: `NEPSE is ${marketGate.nepseIndexTrend} (${marketGate.breadthRatioPct.toFixed(0)}% breadth) — shifting to relative-strength smart-money accumulation, tight coils & undervalued safety on standby watchlist.`,
        config: {
          ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
          presetId: 'adaptive_pro',
          minRvol: 0.9,
          maxConsolidationRangePct: 16,
          nDayMoveMinPct: -1.5,
          nDayMoveMaxPct: 8.5,
          minNetRr: 1.85,
          requireAboveEma20: true,
          requireEmaAligned: false,
          requireLeadingOrNeutralSector: false,
          requireFloorSheetAccum: false,
          avoidOverboughtRsi72: true,
          stopStyle: 'tight_atr',
          targetRrMultiplier: 2.85,
          weights: {
            trendStructure: 14,
            volumeBreakout: 14,
            smartMoneyFlow: 26,
            sectorTailwind: 18,
            priceActionPullback: 14,
            fundamentalSafety: 14,
          },
        },
      };
    }

    return {
      presetLabel: 'Pro Adaptive Trend-Catcher (Selective)',
      adaptationNote: `Selective NEPSE rotation — blending leading-sector relative strength, smart-money accumulation, and low-risk pullbacks/breakouts.`,
      config: {
        ...DEFAULT_CUSTOM_POSITIONAL_ALGO,
        presetId: 'adaptive_pro',
        minRvol: 1.05,
        maxConsolidationRangePct: 18,
        nDayMoveMinPct: -1.0,
        nDayMoveMaxPct: 11.0,
        minNetRr: 1.8,
        requireAboveEma20: true,
        requireEmaAligned: false,
        requireLeadingOrNeutralSector: true,
        requireFloorSheetAccum: false,
        avoidOverboughtRsi72: true,
        stopStyle: 'support_swing',
        targetRrMultiplier: 2.9,
        weights: {
          trendStructure: 20,
          volumeBreakout: 18,
          smartMoneyFlow: 22,
          sectorTailwind: 18,
          priceActionPullback: 14,
          fundamentalSafety: 8,
        },
      },
    };
  };

  const {
    config: activePosConfig,
    presetLabel: activePosPresetLabel,
    adaptationNote: activePosAdaptationNote,
  } = resolvePositionalAlgoConfig(params.positionalAlgoConfig);

  const recomputePlanWithRiskStyle = (
    item: TradeDeskRecommendation,
    stopStyle: PositionalStopStyle,
    targetRrMultiplier: number
  ): TradeDeskRecommendation => {
    const idealEntry = item.plan.idealEntry;
    const atrEst = item.technical.atr14 ?? round2(idealEntry * 0.022);
    let newStop = item.plan.stopLoss;
    if (stopStyle === 'tight_atr') {
      const tightRaw = idealEntry - Math.max(atrEst * 1.15, idealEntry * 0.025);
      newStop = roundToNepseTick(clamp(tightRaw, idealEntry * 0.92, idealEntry * 0.976));
    } else if (stopStyle === 'trailing_ema') {
      const emaAnchor =
        item.technical.ema20 && item.technical.ema20 < idealEntry * 0.992
          ? item.technical.ema20 * 0.985
          : idealEntry - atrEst * 1.45;
      newStop = roundToNepseTick(clamp(emaAnchor, idealEntry * 0.90, idealEntry * 0.972));
    }
    const riskPerShare = Math.max(0.5, idealEntry - newStop);
    const rrMult = clamp(targetRrMultiplier, 1.8, 5.0);
    const minT1 = idealEntry + riskPerShare * rrMult + idealEntry * 0.014;
    const resistT1 =
      item.technical.nearestResistance && item.technical.nearestResistance > idealEntry * 1.06
        ? item.technical.nearestResistance
        : minT1;
    const target1 = roundToNepseTick(Math.max(minT1, resistT1));
    const fairVal = item.fundamental.compositeFairValue;
    const rawT2 =
      fairVal && fairVal > target1 * 1.03
        ? Math.min(fairVal, idealEntry * 1.42)
        : Math.max(target1 * 1.08, idealEntry + riskPerShare * (rrMult * 1.48));
    const target2 = roundToNepseTick(rawT2);
    const netRr = computeAfterCostRr({
      entryPrice: idealEntry,
      stopLoss: newStop,
      targetPrice: target1,
    }).netRr;

    return {
      ...item,
      plan: {
        ...item.plan,
        stopLoss: newStop,
        target1,
        target2,
        netRr,
      },
    };
  };

  const evaluatePositionalTrendCandidate = (
    rawItem: TradeDeskRecommendation
  ): { item: TradeDeskRecommendation; passesFilters: boolean } => {
    const item = recomputePlanWithRiskStyle(
      rawItem,
      activePosConfig.stopStyle,
      activePosConfig.targetRrMultiplier
    );
    const rng = item.classicalVolumeBreakout?.consolidationRangePct ?? item.freshBreakoutEdge?.consolidationRangePct;
    const nMove = item.historyN.nDayMovePct ?? item.trendSignals?.windowReturnPct ?? null;
    const rsiVal = item.technical.rsi14;
    const hasAccum =
      (item.trendSignals?.windowNetAccCr ?? 0) > 0 ||
      (item.phase2?.cai ?? 0) >= 54 ||
      (item.floorSheetEdge.nas ?? 0) >= 54;

    const passesRvol = item.live.rvolN >= activePosConfig.minRvol;
    const passesBaseRange =
      rng === null || rng === undefined || rng <= activePosConfig.maxConsolidationRangePct;
    const passesNDayMove =
      nMove === null ||
      (nMove >= activePosConfig.nDayMoveMinPct && nMove <= activePosConfig.nDayMoveMaxPct);
    const passesNetRr = (item.plan.netRr ?? 0) >= activePosConfig.minNetRr;
    const passesEma20 = !activePosConfig.requireAboveEma20 || item.technical.aboveEma20;
    const passesEmaAligned = !activePosConfig.requireEmaAligned || item.technical.emaAligned;
    const passesSector =
      !activePosConfig.requireLeadingOrNeutralSector || item.sectorAlignmentTag !== 'Lagging Sector';
    const passesAccum = !activePosConfig.requireFloorSheetAccum || hasAccum;
    const passesRsi =
      !activePosConfig.avoidOverboughtRsi72 || rsiVal === null || rsiVal < 72;

    const passesFilters =
      passesRvol &&
      passesBaseRange &&
      passesNDayMove &&
      passesNetRr &&
      passesEma20 &&
      passesEmaAligned &&
      passesSector &&
      passesAccum &&
      passesRsi &&
      item.live.changePct >= -1.8 &&
      item.live.closePosPct >= 42;

    // 1. Trend Structure (0..100)
    const higherLowRatio =
      lookbackDays > 1
        ? clamp((item.trendSignals?.higherLowsCount ?? 0) / Math.max(2, Math.min(lookbackDays - 1, 14)), 0, 1)
        : 0.5;
    let trendSub = 0;
    if (item.technical.aboveEma20) trendSub += 22;
    if (item.technical.emaAligned) trendSub += 22;
    if (item.priceAction?.structureTrend === 'Bullish') trendSub += 18;
    else if (item.priceAction?.structureTrend === 'Ranging') trendSub += 8;
    trendSub += round2(higherLowRatio * 16);
    if (rsiVal !== null) {
      if (rsiVal >= 50 && rsiVal <= 68) trendSub += 12;
      else if (rsiVal >= 42 && rsiVal < 50) trendSub += 7;
    } else {
      trendSub += 6;
    }
    if ((item.technical.macdHist ?? 0) > 0) trendSub += 10;
    trendSub = clamp(trendSub, 0, 100);

    // 2. Volume & Breakout (0..100)
    let volSub = 0;
    volSub += clamp(item.live.rvolN * 14, 0, 32);
    if (item.classicalVolumeBreakout?.triggered) volSub += 24;
    else if (rng !== null && rng !== undefined && rng <= 12) volSub += 15;
    if (item.live.rtoN >= 1.3) volSub += 12;
    else if (item.live.rtoN >= 1.0) volSub += 6;
    if (item.live.closePosPct >= 68) volSub += 14;
    else if (item.live.closePosPct >= 54) volSub += 8;
    if (item.historyN.breakoutCleared) volSub += 12;
    if (item.live.turnoverCr >= 0.5) volSub += 6;
    volSub = clamp(volSub, 0, 100);

    // 3. Smart-Money Institutional Flow (0..100)
    let smartSub = 25;
    const netAcc = item.trendSignals?.windowNetAccCr ?? 0;
    const cai = item.phase2?.cai ?? 50;
    const cdi = item.phase2?.cdi ?? 40;
    const nas = item.floorSheetEdge.nas ?? 50;
    if (netAcc >= 0.5) smartSub += 30;
    else if (netAcc > 0) smartSub += 20;
    if (cai >= 58) smartSub += 22;
    else if (cai >= 53) smartSub += 12;
    if (nas >= 58) smartSub += 16;
    else if (nas >= 52) smartSub += 8;
    if (cdi < 50) smartSub += 7;
    else if (cdi >= 57) smartSub -= 25;
    smartSub = clamp(smartSub, 0, 100);

    // 4. Sector Tailwind & Relative Strength vs NEPSE (0..100)
    let secSub =
      item.sectorAlignmentTag === 'Leading Sector'
        ? 74
        : item.sectorAlignmentTag === 'Neutral Sector'
          ? 48
          : 15;
    if (item.sectorAlignmentTag === 'Leading Sector' && (item.trendSignals?.windowReturnPct ?? 0) > 1) {
      secSub += 14;
    }
    if ((item.live.changePct ?? 0) > nepseChg + 0.8) secSub += 12;
    secSub = clamp(secSub, 0, 100);

    // 5. Price Action, VWAP Pullback & Runway (0..100)
    let paSub = (item.priceAction?.score ?? 40) * 0.42;
    if (item.priceAction?.isBreakoutRetest) paSub += 18;
    if (item.priceAction?.isDemandZoneBounce) paSub += 18;
    const vwapSp = item.trendSignals?.vwapSpreadPct ?? item.live.vwapSpreadPct;
    if (vwapSp !== null && vwapSp >= -1.0 && vwapSp <= 2.2) paSub += 14;
    if (!item.priceAction?.supplyZone || item.priceAction.supplyZone.distPct >= 5.0) paSub += 8;
    paSub = clamp(round2(paSub), 0, 100);

    // 6. Fundamental Safety & Earnings Catalyst (0..100)
    let fundSub = 45;
    if (item.fundamental.hasData) {
      fundSub = clamp(item.fundamental.masterScore * 0.52, 0, 48);
      const mos = item.fundamental.marginOfSafetyPct ?? 0;
      if (mos >= 12) fundSub += 22;
      else if (mos >= 0) fundSub += 10;
      if (item.fundamental.comingQuarterDirection === 'Blow Up') fundSub += 18;
      else if (item.fundamental.comingQuarterDirection === 'Moderate Upside') fundSub += 10;
      if ((item.fundamental.roePct ?? 0) >= 14) fundSub += 8;
      if ((item.phase5Intel?.positiveNewsCount ?? 0) > (item.phase5Intel?.negativeNewsCount ?? 0)) {
        fundSub += 4;
      }
    }
    fundSub = clamp(round2(fundSub), 0, 100);

    const w = activePosConfig.weights;
    const wSum =
      w.trendStructure +
        w.volumeBreakout +
        w.smartMoneyFlow +
        w.sectorTailwind +
        w.priceActionPullback +
        w.fundamentalSafety || 1;

    const rawAlgoScore =
      (trendSub * w.trendStructure +
        volSub * w.volumeBreakout +
        smartSub * w.smartMoneyFlow +
        secSub * w.sectorTailwind +
        paSub * w.priceActionPullback +
        fundSub * w.fundamentalSafety) /
      wSum;

    // Slight bonus for exact 2-3% fresh coils when not chasing extended gains
    const sweetSpotBonus =
      item.freshBreakoutEdge?.sweetSpotBand === 'EXACT_2_3_PCT'
        ? 4.5
        : item.freshBreakoutEdge?.sweetSpotBand === 'NEAR_1_5_4_PCT'
          ? 2.0
          : 0;
    const positionalAlgoScore = round2(clamp(rawAlgoScore + sweetSpotBonus, 0, 96));

    // Classify Positional Playbook Tag
    let positionalPlaybookTag: PositionalTrendPlaybookTag = 'Stage-2 Trend Leader';
    if (activePosConfig.presetId === 'custom') {
      positionalPlaybookTag = 'Custom Strategy Match';
    } else if (
      item.freshBreakoutEdge?.isConsolidated &&
      item.freshBreakoutEdge?.isVolumeBreakout &&
      item.freshBreakoutEdge?.isFresh2To3PctMove
    ) {
      positionalPlaybookTag = 'Tight 2–3% Breakout';
    } else if (
      item.priceAction?.isBreakoutRetest ||
      item.priceAction?.isDemandZoneBounce ||
      (vwapSp !== null && vwapSp >= -1.2 && vwapSp <= 1.6 && item.technical.aboveEma20)
    ) {
      positionalPlaybookTag = 'Uptrend VWAP Pullback';
    } else if (hasAccum && (item.trendSignals?.trendArchetype === 'Stealth Accumulation' || cai >= 56)) {
      positionalPlaybookTag = 'Smart-Money Stealth Coil';
    } else if (
      item.fundamental.comingQuarterDirection === 'Blow Up' ||
      ((item.fundamental.marginOfSafetyPct ?? 0) >= 12 && item.technical.aboveEma20)
    ) {
      positionalPlaybookTag = 'Catalyst Trend Alpha';
    }

    const matchedAlgoCriteria: string[] = [];
    if (item.technical.emaAligned) matchedAlgoCriteria.push('EMA20 > EMA50 uptrend aligned');
    else if (item.technical.aboveEma20) matchedAlgoCriteria.push('Holding above EMA20 trend support');
    if (item.sectorAlignmentTag === 'Leading Sector') {
      matchedAlgoCriteria.push(`Leading sector rotation (${item.sector})`);
    }
    if (nMove !== null) {
      matchedAlgoCriteria.push(
        `${lookbackDays}D trend ${nMove >= 0 ? '+' : ''}${nMove.toFixed(1)}%${
          rng !== null && rng !== undefined ? ` inside ${rng.toFixed(1)}% base` : ''
        }`
      );
    }
    if (item.live.rvolN >= 1.35) {
      matchedAlgoCriteria.push(`Volume expansion ${item.live.rvolN.toFixed(2)}x RVOL`);
    }
    if (hasAccum) {
      matchedAlgoCriteria.push(
        `Institutional backing (${
          netAcc > 0 ? `Net +${netAcc.toFixed(2)} Cr` : `CAI ${cai.toFixed(0)} / NAS ${nas.toFixed(0)}`
        })`
      );
    }
    if (item.priceAction?.isBreakoutRetest || item.priceAction?.isDemandZoneBounce) {
      matchedAlgoCriteria.push(
        item.priceAction.isBreakoutRetest ? 'S/R Breakout Retest entry' : 'Demand Zone bounce'
      );
    }
    if ((item.fundamental.marginOfSafetyPct ?? 0) >= 10) {
      matchedAlgoCriteria.push(`+${item.fundamental.marginOfSafetyPct?.toFixed(0)}% Valuation Margin of Safety`);
    }

    return {
      passesFilters,
      item: {
        ...item,
        positionalAlgoScore,
        positionalPlaybookTag,
        matchedAlgoCriteria,
      },
    };
  };

  const evaluatedPositionalPool = candidates.map(evaluatePositionalTrendCandidate);
  const matchedPositionalRaw = evaluatedPositionalPool
    .filter((e) => e.passesFilters)
    .map((e) => e.item)
    .sort(
      (a, b) =>
        (b.positionalAlgoScore ?? 0) - (a.positionalAlgoScore ?? 0) ||
        b.confidencePct - a.confidencePct ||
        (b.plan.netRr ?? 0) - (a.plan.netRr ?? 0)
    );

  const posLimit = deployBudgetNpr >= 300_000 ? 6 : 5;
  const positionalTrendPicks = sizeConcentratedGroup(
    matchedPositionalRaw.slice(0, posLimit),
    '3–8 Weeks',
    posLimit
  );

  const playbookMix: Record<string, number> = {};
  for (const p of positionalTrendPicks) {
    const k = p.positionalPlaybookTag ?? 'Stage-2 Trend Leader';
    playbookMix[k] = (playbookMix[k] ?? 0) + 1;
  }

  const positionalAlgoSummary = {
    activePresetId: activePosConfig.presetId,
    presetLabel: activePosPresetLabel,
    appliedConfig: activePosConfig,
    marketTrendAdaptation: activePosAdaptationNote,
    qualifiedCount: positionalTrendPicks.length,
    avgAlgoScore:
      positionalTrendPicks.length > 0
        ? round2(
            positionalTrendPicks.reduce((acc, p) => acc + (p.positionalAlgoScore ?? 0), 0) /
              positionalTrendPicks.length
          )
        : 0,
    playbookMix,
  };

  // ===========================================================================
  // 6. PORTFOLIO HOLDING EVALUATOR (HOLD | BUY MORE | PARTIAL SELL | EXIT)
  // ===========================================================================
  const portfolioEvaluations: PortfolioHoldingEvaluation[] = [];
  const evalInputs: Array<{
    symbol: string;
    sourceType: 'holding' | 'paper';
    shares: number;
    entryPrice: number;
    stopLoss: number | null;
    targetPrice: number | null;
  }> = [
    ...Array.from(heldMap.values()).map((h) => ({
      symbol: h.symbol.trim().toUpperCase(),
      sourceType: 'holding' as const,
      shares: h.shares,
      entryPrice: h.buyPrice,
      stopLoss: h.stopLoss ?? null,
      targetPrice: h.targetPrice ?? null,
    })),
    ...Array.from(paperMap.values()).map((p) => ({
      symbol: p.symbol.trim().toUpperCase(),
      sourceType: 'paper' as const,
      shares: p.shares,
      entryPrice: p.entryPrice,
      stopLoss: p.stopLoss,
      targetPrice: p.targets[0] ?? null,
    })),
  ];

  for (const pos of evalInputs) {
    const ctx = evalCtxBySym.get(pos.symbol);
    if (!ctx) continue;

    const ltp = round2(ctx.ltp);
    const buyC = calcNepseBuyCost(pos.shares, pos.entryPrice);
    const sellNow = calcNepseSellProceeds(pos.shares, ltp, buyC.total, 0, 0.075);
    const netPnlPct = buyC.total > 0 ? round2((sellNow.netProfit / buyC.total) * 100) : 0;

    const secRot = sectorRotationMap.get(ctx.sector);
    const sectorRotationNote = secRot
      ? `${ctx.sector} (${secRot.rotationPhase}, ${secRot.avgChangePct >= 0 ? '+' : ''}${secRot.avgChangePct.toFixed(1)}%)`
      : ctx.sector;

    const indexTrendAlignment: PortfolioHoldingEvaluation['indexTrendAlignment'] =
      marketGate.gateStatus === 'RISK_ON_OPEN' && ctx.aboveEma20
        ? 'Aligned Bullish'
        : marketGate.gateStatus === 'DEFENSIVE_HALT' && !ctx.aboveEma20
          ? 'Counter-Trend Risk'
          : 'Neutral / Selective';

    const slBreached = pos.stopLoss !== null && pos.stopLoss > 0 && ltp <= pos.stopLoss;
    const targetHit = pos.targetPrice !== null && pos.targetPrice > 0 && ltp >= pos.targetPrice;
    const sellScore = ctx.sellItem?.sellScore ?? 0;

    let action: PortfolioHoldingAction = 'HOLD';
    let suggestedActionNote = 'Maintain position & honor trailing stop discipline.';
    let evalConfidence = 70;
    const reasons: string[] = [];

    if (
      slBreached ||
      sellScore >= 58 ||
      Boolean(ctx.p2Row?.dumpAlert.active) ||
      Boolean(ctx.master?.fundamentals.lockInOverhangFlag) ||
      ctx.master?.fundamentals.regulatoryStanding === 'Alert' ||
      ctx.master?.comingQuarterOutlook.direction === 'Blow Down' ||
      (marketGate.gateStatus === 'DEFENSIVE_HALT' && !ctx.aboveEma20 && ctx.priceAction.structureTrend === 'Bearish')
    ) {
      action = 'EXIT';
      evalConfidence = clamp(Math.max(76, sellScore + 14), 72, 96);
      suggestedActionNote = `Exit position near Rs ${ltp.toFixed(1)} — invalidation/distribution active.`;
      if (slBreached && pos.stopLoss) reasons.push(`Stop-loss breached (LTP Rs ${ltp.toFixed(1)} <= SL Rs ${pos.stopLoss.toFixed(1)}).`);
      if (ctx.sellItem?.sellReasons[0]) reasons.push(ctx.sellItem.sellReasons[0]);
      if (marketGate.gateStatus === 'DEFENSIVE_HALT') reasons.push(`NEPSE Gate DEFENSIVE (${marketGate.nepseIndexTrend}); avoid holding weak technical breakdowns.`);
    } else if (
      targetHit ||
      ctx.profitLock?.stance === 'BOOK 50% + TRAIL' ||
      sellScore >= 36 ||
      (ctx.rsi14 !== null && ctx.rsi14 >= 72 && netPnlPct >= 8) ||
      (ctx.priceAction.supplyZone && ctx.priceAction.supplyZone.distPct <= 1.2 && netPnlPct >= 6)
    ) {
      action = 'PARTIAL SELL';
      evalConfidence = clamp(74 + Math.round(sellScore * 0.25), 72, 92);
      const trailSl = ctx.profitLock?.suggestedTrailingStop ?? roundToNepseTick(ltp - 1.5 * ctx.atr14);
      suggestedActionNote = `Book 40–50% gains around Rs ${ltp.toFixed(1)} & trail remaining stop to Rs ${trailSl.toFixed(1)}.`;
      if (targetHit && pos.targetPrice) reasons.push(`Target Rs ${pos.targetPrice.toFixed(1)} achieved (+${netPnlPct.toFixed(1)}% net).`);
      if (ctx.profitLock?.rationale) reasons.push(ctx.profitLock.rationale);
      if (ctx.priceAction.supplyZone && ctx.priceAction.supplyZone.distPct <= 1.5) {
        reasons.push(`Price testing overhead ${ctx.priceAction.supplyZone.freshness} Supply Zone Rs ${ctx.priceAction.supplyZone.low.toFixed(0)}–${ctx.priceAction.supplyZone.high.toFixed(0)}.`);
      }
    } else if (
      ctx.candidate &&
      ctx.candidate.confidencePct >= 75 &&
      marketGate.gateStatus !== 'DEFENSIVE_HALT' &&
      (ctx.classicalVolumeBreakout.triggered || ctx.priceAction.isBreakoutRetest || ctx.priceAction.isDemandZoneBounce) &&
      netPnlPct >= -3.5
    ) {
      action = 'BUY MORE';
      evalConfidence = ctx.candidate.confidencePct;
      suggestedActionNote = `Scale in / Buy More inside Rs ${ctx.candidate.plan.entryZoneLow.toFixed(1)}–${ctx.candidate.plan.entryZoneHigh.toFixed(1)} (T1 Rs ${ctx.candidate.plan.target1.toFixed(1)}).`;
      reasons.push(`Active ${ctx.candidate.classicalVolumeBreakout?.triggered ? ctx.candidate.classicalVolumeBreakout.patternKind : ctx.candidate.priceAction?.summary} with ${ctx.candidate.confidencePct.toFixed(0)}% setup confidence.`);
      reasons.push(`Aligned with ${marketGate.nepseIndexTrend} & ${sectorRotationNote}.`);
    } else {
      action = 'HOLD';
      evalConfidence = marketGate.gateStatus === 'RISK_ON_OPEN' && ctx.aboveEma20 ? 82 : 68;
      const trailSl = ctx.profitLock?.suggestedTrailingStop ?? roundToNepseTick(Math.max(pos.stopLoss ?? 0, ctx.ema20 ?? ltp * 0.94));
      suggestedActionNote = `Hold position with protective SL at Rs ${trailSl.toFixed(1)}.`;
      reasons.push(`Structure ${ctx.priceAction.structureTrend} · ${ctx.aboveEma20 ? 'Above' : 'Below'} EMA20 (${ctx.rsi14 ? `RSI ${ctx.rsi14.toFixed(0)}` : 'Momentum steady'}).`);
      if (ctx.windowNetAccCr !== null && ctx.windowNetAccCr > 0) {
        reasons.push(`Floor Sheet Net Acc +${ctx.windowNetAccCr.toFixed(2)} Cr supports holding.`);
      }
    }

    if (reasons.length === 0) {
      reasons.push(`${marketGate.nepseIndexTrend} macro regime · ${sectorRotationNote}.`);
    }

    const matchedPattern =
      ctx.bullishPatterns.primaryPattern === 'accum_explosive'
        ? ctx.bullishPatterns.accumExplosive
        : ctx.bullishPatterns.primaryPattern === 'downtrend_reversal'
          ? ctx.bullishPatterns.downtrendReversal
          : null;

    portfolioEvaluations.push({
      symbol: pos.symbol,
      sourceType: pos.sourceType,
      shares: pos.shares,
      entryPrice: round2(pos.entryPrice),
      ltp,
      netPnlPct,
      action,
      confidencePct: round2(evalConfidence),
      indexTrendAlignment,
      sectorRotationNote,
      technicalVerdict: `${ctx.priceAction.structureTrend}${ctx.priceAction.lastBreak ? ` · ${ctx.priceAction.lastBreak}` : ''} · ${ctx.aboveEma20 ? '>EMA20' : '<EMA20'}`,
      suggestedActionNote,
      suggestedStopLoss:
        ctx.profitLock?.suggestedTrailingStop ??
        ctx.candidate?.plan.stopLoss ??
        pos.stopLoss,
      suggestedTarget:
        ctx.candidate?.plan.target1 ??
        pos.targetPrice,
      reasons,
      matchedPattern,
    });
  }

  const trendOverview = {
    lookbackDays,
    floorSheetSessionsUsed: floorSheetDatesUsed.length,
    floorSheetDatesUsed,
    momentumBuyCount: todaysTradingScripts.filter((c) => c.trendSignals?.tradingStyle === 'MOMENTUM').length,
    positionBuyCount: todaysTradingScripts.filter((c) => c.trendSignals?.tradingStyle === 'POSITION').length,
    bothBuyCount: todaysTradingScripts.filter((c) => c.trendSignals?.tradingStyle === 'BOTH').length,
    stealthAccumCount: todaysTradingScripts.filter((c) => c.trendSignals?.trendArchetype === 'Stealth Accumulation').length,
    momentumSellCount: todaysSellScripts.filter((c) => c.trendSignals?.tradingStyle === 'MOMENTUM').length,
    positionSellCount: todaysSellScripts.filter((c) => c.trendSignals?.tradingStyle === 'POSITION').length,
    bothSellCount: todaysSellScripts.filter((c) => c.trendSignals?.tradingStyle === 'BOTH').length,
  };

  const limitations: string[] = [];
  if (!snap || snap.summary.dataMode === 'HISTORICAL_EOD') {
    limitations.push(
      `Market is currently using ${snap?.summary.dataMode ?? 'EOD'} quotes (${tradingDate}); intraday VWAP/RVOL signals refresh automatically once live NEPSE ticks arrive.`
    );
  }
  if (floorMap.size === 0) {
    limitations.push('No floor sheet snapshot loaded for this date; Floor Sheet VWAP uses session/EOD VWAP fallback and broker Net Acc is omitted.');
  }

  const sortedProfitLocks = [...profitLockAdvisories].sort(
    (a, b) => b.unrealizedNetPnlPct - a.unrealizedNetPnlPct
  );

  const topProfitRec = [...todaysTradingScripts].sort(
    (a, b) => (b.profitEdge?.profitEfficiencyScore ?? 0) - (a.profitEdge?.profitEfficiencyScore ?? 0)
  )[0] ?? null;

  const netT1Vals = todaysTradingScripts
    .map((s) => s.profitEdge?.netT1Pct)
    .filter((v): v is number => v !== undefined && Number.isFinite(v));

  const alphaHighlights = {
    vcpCoilCount: todaysTradingScripts.filter(
      (s) => s.historyN.vcpTightnessNote !== null || s.phase2?.earlyBreakoutStage === 'Breakout Ready'
    ).length,
    vwapPullbackCount: todaysTradingScripts.filter((s) => {
      const sp = s.trendSignals?.vwapSpreadPct ?? s.live.vwapSpreadPct;
      return sp !== null && sp >= -0.9 && sp <= 1.6 && s.technical.aboveEma20;
    }).length,
    catalystBlowUpCount: todaysTradingScripts.filter(
      (s) =>
        s.fundamental.comingQuarterDirection === 'Blow Up' ||
        Boolean(s.phase5Intel?.corporateActionNote)
    ).length,
    topProfitEdgeSymbol: topProfitRec?.symbol ?? null,
    topProfitEfficiencyScore: topProfitRec?.profitEdge?.profitEfficiencyScore ?? null,
    avgNetT1Pct:
      netT1Vals.length > 0
        ? round2(netT1Vals.reduce((a, b) => a + b, 0) / netT1Vals.length)
        : null,
  };

  return {
    generatedAt: new Date().toISOString(),
    tradingDate,
    dataMode: snap?.summary.dataMode ?? 'HISTORICAL_EOD',
    lookbackDays,
    deployBudgetNpr,
    deployGoal,
    marketRegime: {
      label: regimeLabel,
      nepseIndexValue: snap?.summary.nepseIndex?.currentValue ?? null,
      nepseChangePct: snap?.summary.nepseIndex?.perChange ?? null,
      advancers: adv,
      decliners: dec,
      unchanged: snap?.summary.unchanged ?? 0,
      totalTurnoverCr: round2(marketGate.dailyMarketTurnoverCr),
      topSectors,
    },
    marketGate,
    trendOverview,
    highConviction90Plus,
    noHighConvictionReason,
    todaysTradingScripts,
    concentratedVolumeBuys,
    concentratedSummary,
    strategyScanners,
    focusedPositionBreakouts,
    fresh2To3Breakouts,
    precisionTop5Breakouts,
    supportLineTop5Breakouts,
    bottomBaseTop5Breakouts,
    tripleLockTop5Breakouts,
    winRateBoostSummary,
    accumToExplosiveBreakouts,
    downtrendReversalBreakouts,
    positionalTrendPicks,
    positionalAlgoSummary,
    focusedPositionSummary,
    todaysSellScripts,
    heldSellAlertsCount,
    profitLockAdvisories: sortedProfitLocks,
    portfolioEvaluations,
    alphaHighlights,
    smartDeployerBasket,
    deployerSummary: {
      totalAllocatedNpr,
      cashReserveNpr: round2(Math.max(0, deployBudgetNpr - totalAllocatedNpr)),
      avgConfluenceScore:
        smartDeployerBasket.length > 0
          ? round2(
              smartDeployerBasket.reduce((s, p) => s + p.confluenceScore, 0) /
                smartDeployerBasket.length
            )
          : 0,
      avgNetRr:
        basketRrVals.length > 0
          ? round2(basketRrVals.reduce((a, b) => a + b, 0) / basketRrVals.length)
          : null,
      avgMosPct:
        basketMosVals.length > 0
          ? round2(basketMosVals.reduce((a, b) => a + b, 0) / basketMosVals.length)
          : null,
      expectedBasketProfitT1Npr: round2(
        smartDeployerBasket.reduce((s, p) => s + p.plan.expectedProfitAtT1Npr, 0)
      ),
      maxBasketRiskSlNpr: round2(
        smartDeployerBasket.reduce((s, p) => s + p.plan.maxRiskAtSlNpr, 0)
      ),
      sectorsCount: new Set(smartDeployerBasket.map((p) => p.sector)).size,
    },
    methodBreakdowns: {
      breakout_momentum: byMethod('breakout_momentum'),
      concentrated_volume: concentratedVolumeBuys,
      smart_deployer: smartDeployerBasket,
      fundamental_breakout: byMethod('fundamental_breakout'),
      pullback_vwap: byMethod('pullback_vwap'),
      qtr_blowup_live: byMethod('qtr_blowup_live'),
    },
    limitations,
  };
}
