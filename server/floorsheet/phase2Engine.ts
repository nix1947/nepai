import type {
  BrokerSummaryRow,
  FloorSheetContract,
  StockBrokerParticipant,
  StockFloorSheetSummary,
} from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type {
  AbsorptionClassification,
  BreakoutCandidateAnalysis,
  BreakoutStage,
  BrokerFingerprint,
  BrokerRotationResponse,
  BrokerRotationTransition,
  DumpDistributionAlert,
  DumpSeverity,
  MultiSessionStockTracking,
  MultiSessionWindowSize,
  Phase2AdvancedMetrics,
  Phase2Config,
  Phase2MetricFormulaDoc,
  Phase2RadarResponse,
  SessionWindowAggregate,
  SupplyAbsorptionAnalysis,
} from '../../src/types/phase2.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { FloorSheetStore } from './floorsheetStore.ts';
import {
  computeAllStocksFloorsheet,
  computeBrokerSummaries,
} from './metricsEngine.ts';
import { computeRsi14 } from './radarAndSignals.ts';

export const DEFAULT_PHASE2_CONFIG: Phase2Config = {
  windowSizes: [2, 3, 5, 7, 10, 15, 20],
  accumBnfThreshold: 8,
  distBnfThreshold: -8,
  strongAccumNasThreshold: 58,
  strongDistDrsThreshold: 60,
  repeatBrokerMinSessions: 2,
  minTurnoverNpr: 1_000_000,
  breakoutProximityPct: 5.0,
  unusualConcentrationBciThreshold: 62,
  sidewaysMaxAbsMovePct: 3.5,
  risingPriceMinPct: 1.5,
};

export const PHASE2_METRIC_FORMULAS: Phase2MetricFormulaDoc[] = [
  {
    code: 'cai',
    name: 'Continuous Accumulation Index (CAI)',
    scale: '0 to 100',
    formula:
      '0.35 * streakScore + 0.30 * positiveSessionShare(5d/10d) + 0.20 * norm(avgBnf) + 0.15 * repeatBuyerDepth',
    interpretation:
      'Measures persistent multi-session net broker buying across trading sessions (never calendar days). >= 65 indicates sustained institutional-style accumulation.',
  },
  {
    code: 'cdi',
    name: 'Continuous Distribution Index (CDI)',
    scale: '0 to 100',
    formula:
      '0.35 * distStreakScore + 0.30 * negativeSessionShare + 0.20 * norm(-avgBnf) + 0.15 * repeatSellerPressure',
    interpretation:
      'Measures sustained multi-session net selling by top broker desks. >= 65 warns of active supply distribution.',
  },
  {
    code: 'bri',
    name: 'Broker Rotation Index (BRI)',
    scale: '0 to 100',
    formula:
      '0.50 * top3BuyerTurnoverShift% + 0.30 * abs(buyerTop5DeltaPct) * 2 + 0.20 * netFlowFlipIntensity',
    interpretation:
      'Captures how sharply the dominant buying or selling broker cohorts rotated compared with prior trading sessions.',
  },
  {
    code: 'aa',
    name: 'Accumulation Acceleration (AA)',
    scale: '0 to 100 (50 neutral)',
    formula:
      '50 + clip((recentSubWindowDailyNetFlow - priorSubWindowDailyNetFlow) / max(1, avgDailyTurnover) * 140, -50, 50)',
    interpretation:
      '> 62 signals accelerating net inflow momentum; < 38 signals slowing buying or emerging distribution flip.',
  },
  {
    code: 'sei',
    name: 'Seller Exhaustion Index (SEI)',
    scale: '0 to 100',
    formula:
      '0.35 * sellerParticipationDropScore + 0.30 * sellerConcentrationDecay + 0.20 * volumeDryupStability + 0.15 * vwapDefense',
    interpretation:
      'Identifies waning active seller participation and fading supply pressure after an overhang.',
  },
  {
    code: 'sai',
    name: 'Supply Absorption Index (SAI)',
    scale: '0 to 100',
    formula:
      '0.35 * sellingIntensity + 0.35 * priceResilienceVsVwap + 0.30 * buyerAbsorptionFollowThrough',
    interpretation:
      'Measures heavy selling volume absorbed cleanly without proportionate price breakdown.',
  },
  {
    code: 'bcs',
    name: 'Broker Consistency Score (BCS)',
    scale: '0 to 100',
    formula:
      '100 * clip((maxRepeatBuyerPositiveSessions / trackedSessions) * 0.65 + repeatBuyBreadth * 0.35, 0, 1)',
    interpretation:
      'Evaluates whether the same buying broker desks return repeatedly across sessions rather than one-off isolated prints.',
  },
  {
    code: 'accumDiv',
    name: 'Accumulation Divergence',
    scale: '0 to 100',
    formula:
      '0.50 * norm(BNF) + 0.30 * priceCompressionScore + 0.20 * (CAI - abs(periodPriceChg%) * 4)',
    interpretation:
      'High values highlight quiet net accumulation occurring while price stays flat or slightly soft.',
  },
  {
    code: 'distDiv',
    name: 'Distribution Divergence',
    scale: '0 to 100',
    formula:
      '0.45 * norm(-BNF) + 0.30 * risingPriceDivergence + 0.25 * DRS',
    interpretation:
      'High values warn that net broker flow is negative even though price appears strong or rising.',
  },
  {
    code: 'brs',
    name: 'Breakout Readiness Score (BRS)',
    scale: '0 to 100',
    formula:
      '0.28 * CAI + 0.22 * resistanceProximityScore + 0.20 * rangeCompression + 0.15 * volExpansionConfirm + 0.15 * rsiMomentumScore',
    interpretation:
      'Ranks consolidation setups with persistent net buying near overhead resistance prior to breakout confirmation.',
  },
  {
    code: 'dps',
    name: 'Dump Probability Score (DPS)',
    scale: '0 to 100',
    formula:
      '0.30 * CDI + 0.25 * DRS + 0.20 * buyerToSellerFlipScore + 0.15 * distDiv + 0.10 * supportBreakdownPressure',
    interpretation:
      'Composite supply-dumping risk metric combining persistent selling, flipped buyers, and weak structural support.',
  },
  {
    code: 'oqs',
    name: 'Opportunity Quality Score (OQS)',
    scale: '0 to 100',
    formula:
      '0.28 * CAI + 0.20 * BRS + 0.18 * SAI + 0.14 * BCS + 0.10 * PVBC + 0.10 * (100 - DPS)',
    interpretation:
      'Overall balanced risk-adjusted setup quality weighing accumulation persistence, absorption, consistency, and low dump risk.',
  },
];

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

export interface CompactStockSessionSnapshot {
  date: string;
  summary: StockFloorSheetSummary;
  participants: StockBrokerParticipant[];
  priceRow: PriceRow | null;
}

interface DaySessionCacheEntry {
  date: string;
  contractsCount: number;
  brokers: BrokerSummaryRow[];
  stocks: StockFloorSheetSummary[];
  stockMap: Map<string, CompactStockSessionSnapshot>;
}

const sessionCache = new Map<string, DaySessionCacheEntry>();

function buildParticipantsFromContracts(
  contracts: FloorSheetContract[]
): Map<string, StockBrokerParticipant[]> {
  const bySym = new Map<string, Map<string, { name: string; buyQ: number; buyV: number; sellQ: number; sellV: number; tx: number }>>();
  const symTotal = new Map<string, number>();

  for (const c of contracts) {
    symTotal.set(c.symbol, (symTotal.get(c.symbol) ?? 0) + c.amount);
    let m = bySym.get(c.symbol);
    if (!m) {
      m = new Map();
      bySym.set(c.symbol, m);
    }
    const b = m.get(c.buyerBrokerId) ?? {
      name: c.buyerBrokerName,
      buyQ: 0,
      buyV: 0,
      sellQ: 0,
      sellV: 0,
      tx: 0,
    };
    b.buyQ += c.quantity;
    b.buyV += c.amount;
    b.tx += 1;
    m.set(c.buyerBrokerId, b);

    const s = m.get(c.sellerBrokerId) ?? {
      name: c.sellerBrokerName,
      buyQ: 0,
      buyV: 0,
      sellQ: 0,
      sellV: 0,
      tx: 0,
    };
    s.sellQ += c.quantity;
    s.sellV += c.amount;
    if (c.sellerBrokerId !== c.buyerBrokerId) s.tx += 1;
    m.set(c.sellerBrokerId, s);
  }

  const out = new Map<string, StockBrokerParticipant[]>();
  for (const [sym, bm] of bySym.entries()) {
    const tot = Math.max(1, symTotal.get(sym) ?? 1);
    const list: StockBrokerParticipant[] = [];
    for (const [brokerId, agg] of bm.entries()) {
      list.push({
        brokerId,
        brokerName: agg.name,
        buyQty: agg.buyQ,
        buyValue: round2(agg.buyV),
        sellQty: agg.sellQ,
        sellValue: round2(agg.sellV),
        netQty: agg.buyQ - agg.sellQ,
        netValue: round2(agg.buyV - agg.sellV),
        txCount: agg.tx,
        buySharePct: round2((agg.buyV / tot) * 100),
        sellSharePct: round2((agg.sellV / tot) * 100),
      });
    }
    out.set(sym, list);
  }
  return out;
}

export function clearPhase2SessionCache(): void {
  sessionCache.clear();
}

export function loadCompactSessionDay(opts: {
  date: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly: boolean;
}): DaySessionCacheEntry | null {
  const { date, marketStore, floorStore, equityOnly } = opts;
  const fsDay = floorStore.loadDay(date);
  if (!fsDay) return null;

  const cacheKey = `${floorStore.baseDir}::${date}::${equityOnly}::${fsDay.contracts.length}`;
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;

  const { stocks } = computeAllStocksFloorsheet({
    date,
    contracts: fsDay.contracts,
    marketStore,
    floorStore,
    equityOnly,
  });
  const brokers = computeBrokerSummaries(fsDay.contracts);
  const participantsBySym = buildParticipantsFromContracts(fsDay.contracts);
  const priceBySym = new Map(
    marketStore.getDayPrices(date, false).map((r) => [r.symbol, r])
  );

  const stockMap = new Map<string, CompactStockSessionSnapshot>();
  for (const s of stocks) {
    stockMap.set(s.symbol, {
      date,
      summary: s,
      participants: participantsBySym.get(s.symbol) ?? [],
      priceRow: priceBySym.get(s.symbol) ?? null,
    });
  }

  const entry: DaySessionCacheEntry = {
    date,
    contractsCount: fsDay.contracts.length,
    brokers,
    stocks,
    stockMap,
  };
  sessionCache.set(cacheKey, entry);
  if (sessionCache.size > 48) {
    const oldest = sessionCache.keys().next().value;
    if (oldest) sessionCache.delete(oldest);
  }
  return entry;
}

function computeWindowAggregate(opts: {
  windowSize: MultiSessionWindowSize;
  snapshots: CompactStockSessionSnapshot[];
  priceHistory: PriceRow[];
  config: Phase2Config;
}): SessionWindowAggregate {
  const { windowSize, snapshots, priceHistory, config } = opts;
  const slice = snapshots.slice(-windowSize);
  const n = slice.length;
  if (n === 0) {
    return {
      windowSessions: windowSize,
      sessionsAvailable: 0,
      isCompleteWindow: false,
      startDate: null,
      endDate: null,
      positiveFlowSessions: 0,
      negativeFlowSessions: 0,
      cumulativeNetBuyValue: 0,
      cumulativeNetSellAbsValue: 0,
      cumulativeNetFlowValue: 0,
      cumulativeTurnoverValue: 0,
      avgBnf: 0,
      avgNas: 50,
      avgDrs: 50,
      accumAccelerationValue: 0,
      distAccelerationValue: 0,
      repeatBuyBrokersCount: 0,
      repeatSellBrokersCount: 0,
      topRepeatBuyers: [],
      topRepeatSellers: [],
      buyerCountChangePct: null,
      sellerCountChangePct: null,
      periodPriceChangePct: null,
      volumeConfirmRatio: null,
      accumDespiteSideways: false,
      distDespiteRisingPrice: false,
    };
  }

  let posCount = 0;
  let negCount = 0;
  let cumNetBuy = 0;
  let cumNetSellAbs = 0;
  let cumTurnover = 0;
  let bnfSum = 0;
  let nasSum = 0;
  let drsSum = 0;

  const brokerAgg = new Map<
    string,
    { active: number; netPosSessions: number; netNegSessions: number; cumNet: number }
  >();

  const dailyNetFlows: number[] = [];

  for (const snap of slice) {
    const { metrics, netBrokerAccumulationValue, totalValue } = snap.summary;
    if (metrics.bnf >= config.accumBnfThreshold) posCount++;
    if (metrics.bnf <= config.distBnfThreshold) negCount++;
    if (netBrokerAccumulationValue > 0) cumNetBuy += netBrokerAccumulationValue;
    else cumNetSellAbs += Math.abs(netBrokerAccumulationValue);
    cumTurnover += totalValue;
    bnfSum += metrics.bnf;
    nasSum += metrics.nas;
    drsSum += metrics.drs;
    dailyNetFlows.push(netBrokerAccumulationValue);

    for (const p of snap.participants) {
      const rec = brokerAgg.get(p.brokerId) ?? {
        active: 0,
        netPosSessions: 0,
        netNegSessions: 0,
        cumNet: 0,
      };
      rec.active += 1;
      if (p.netValue > 50_000) rec.netPosSessions += 1;
      else if (p.netValue < -50_000) rec.netNegSessions += 1;
      rec.cumNet += p.netValue;
      brokerAgg.set(p.brokerId, rec);
    }
  }

  const split = Math.max(1, Math.floor(n / 2));
  const priorDaily = dailyNetFlows.slice(0, split);
  const recentDaily = dailyNetFlows.slice(split);
  const avgPriorFlow = priorDaily.length > 0 ? mean(priorDaily) : 0;
  const avgRecentFlow = recentDaily.length > 0 ? mean(recentDaily) : avgPriorFlow;
  const accumAccel = n >= 2 ? round2(avgRecentFlow - avgPriorFlow) : 0;
  const distAccel = n >= 2 ? round2(avgPriorFlow - avgRecentFlow) : 0;

  const minRepeatReq = Math.min(n, Math.max(2, config.repeatBrokerMinSessions));
  const topRepeatBuyers = Array.from(brokerAgg.entries())
    .filter(([, r]) => r.netPosSessions >= (n === 1 ? 1 : minRepeatReq) && r.cumNet > 0)
    .map(([brokerId, r]) => ({
      brokerId,
      sessionsActive: r.active,
      sessionsNetPositive: r.netPosSessions,
      cumulativeNetValue: round2(r.cumNet),
    }))
    .sort((a, b) => b.cumulativeNetValue - a.cumulativeNetValue)
    .slice(0, 5);

  const topRepeatSellers = Array.from(brokerAgg.entries())
    .filter(([, r]) => r.netNegSessions >= (n === 1 ? 1 : minRepeatReq) && r.cumNet < 0)
    .map(([brokerId, r]) => ({
      brokerId,
      sessionsActive: r.active,
      sessionsNetNegative: r.netNegSessions,
      cumulativeNetValue: round2(r.cumNet),
    }))
    .sort((a, b) => a.cumulativeNetValue - b.cumulativeNetValue)
    .slice(0, 5);

  let buyerCountChangePct: number | null = null;
  let sellerCountChangePct: number | null = null;
  if (n >= 2) {
    const firstBuyers = mean(slice.slice(0, split).map((x) => x.summary.activeBuyingBrokers));
    const recentBuyers = mean(slice.slice(split).map((x) => x.summary.activeBuyingBrokers));
    const firstSellers = mean(slice.slice(0, split).map((x) => x.summary.activeSellingBrokers));
    const recentSellers = mean(slice.slice(split).map((x) => x.summary.activeSellingBrokers));
    if (firstBuyers > 0) buyerCountChangePct = round1(((recentBuyers - firstBuyers) / firstBuyers) * 100);
    if (firstSellers > 0) sellerCountChangePct = round1(((recentSellers - firstSellers) / firstSellers) * 100);
  }

  // Price & volume confirmation over trading sessions
  const startDate = slice[0].date;
  const endDate = slice[n - 1].date;
  const relevantBars = priceHistory.filter((b) => b.date >= startDate && b.date <= endDate);
  const firstBar = relevantBars[0] ?? slice[0].priceRow;
  const lastBar = relevantBars[relevantBars.length - 1] ?? slice[n - 1].priceRow;
  const basePx = firstBar?.prev_close || firstBar?.open || firstBar?.close || null;
  const endPx = lastBar?.close ?? slice[n - 1].summary.closePrice ?? null;
  const periodPriceChangePct =
    basePx && basePx > 0 && endPx && endPx > 0
      ? round2(((endPx - basePx) / basePx) * 100)
      : slice[n - 1].summary.diffPct;

  const avg20Vol =
    priceHistory.length > 0
      ? mean(priceHistory.slice(-20).map((h) => h.volume))
      : slice[n - 1].summary.totalQty;
  const winAvgVol = mean(slice.map((s) => s.summary.totalQty));
  const volumeConfirmRatio = avg20Vol > 0 ? round2(winAvgVol / avg20Vol) : null;

  const avgBnf = round2(bnfSum / n);
  const avgNas = round2(nasSum / n);
  const avgDrs = round2(drsSum / n);

  const accumDespiteSideways =
    avgBnf >= config.accumBnfThreshold &&
    avgNas >= 56 &&
    periodPriceChangePct !== null &&
    Math.abs(periodPriceChangePct) <= config.sidewaysMaxAbsMovePct;

  const distDespiteRisingPrice =
    avgBnf <= config.distBnfThreshold &&
    avgDrs >= 56 &&
    periodPriceChangePct !== null &&
    periodPriceChangePct >= config.risingPriceMinPct;

  return {
    windowSessions: windowSize,
    sessionsAvailable: n,
    isCompleteWindow: n >= windowSize,
    startDate,
    endDate,
    positiveFlowSessions: posCount,
    negativeFlowSessions: negCount,
    cumulativeNetBuyValue: round2(cumNetBuy),
    cumulativeNetSellAbsValue: round2(cumNetSellAbs),
    cumulativeNetFlowValue: round2(cumNetBuy - cumNetSellAbs),
    cumulativeTurnoverValue: round2(cumTurnover),
    avgBnf,
    avgNas,
    avgDrs,
    accumAccelerationValue: accumAccel,
    distAccelerationValue: distAccel,
    repeatBuyBrokersCount: topRepeatBuyers.length,
    repeatSellBrokersCount: topRepeatSellers.length,
    topRepeatBuyers,
    topRepeatSellers,
    buyerCountChangePct,
    sellerCountChangePct,
    periodPriceChangePct,
    volumeConfirmRatio,
    accumDespiteSideways,
    distDespiteRisingPrice,
  };
}

/**
 * Module 5: Supply Absorption & Seller Exhaustion
 * Differentiates genuine passive absorption from thin-liquidity or manipulative churn.
 */
function analyzeSupplyAbsorption(opts: {
  latest: CompactStockSessionSnapshot;
  win5: SessionWindowAggregate;
  priorSnapshot: CompactStockSessionSnapshot | null;
  priceHistory: PriceRow[];
  config: Phase2Config;
}): { absorption: SupplyAbsorptionAnalysis; sai: number; sei: number } {
  const { latest, win5, priorSnapshot, priceHistory, config } = opts;
  const st = latest.summary;
  const close = st.closePrice ?? st.avgRate;
  const bar = latest.priceRow;

  const sellingIntensityScore = round1(
    clip(
      0.5 * st.concentration.sellerTop5Pct +
        0.5 * Math.min(100, (st.concentration.sellerHHI / 4500) * 100),
      0,
      100
    )
  );
  const buyingParticipationScore = round1(
    clip(0.55 * st.metrics.nas + 0.45 * clip(st.metrics.bnf + 50, 0, 100), 0, 100)
  );

  const vwap = st.vwap ?? bar?.vwap ?? close;
  const vwapRes = vwap > 0 ? ((close - vwap) / vwap) * 100 : 0;
  const dayChg = st.diffPct ?? 0;
  const intradayRangePct =
    bar && bar.low > 0 ? ((bar.close - bar.low) / Math.max(0.01, bar.high - bar.low)) * 100 : 55;
  const priceResilienceScore = round1(
    clip(45 + dayChg * 5 + vwapRes * 14 + (intradayRangePct - 50) * 0.25, 0, 100)
  );

  // Seller exhaustion: declining active sellers + fading seller top-5 concentration + quietening volume without breakdown
  const sellerTrend =
    priorSnapshot && priorSnapshot.summary.activeSellingBrokers > 0
      ? round1(
          ((st.activeSellingBrokers - priorSnapshot.summary.activeSellingBrokers) /
            priorSnapshot.summary.activeSellingBrokers) *
            100
        )
      : win5.sellerCountChangePct;
  const sellerDropScore =
    sellerTrend !== null ? clip(50 - sellerTrend * 1.4, 0, 100) : 50;
  const sellerConcDecay =
    st.concentration.sellerTop5DeltaPct !== null
      ? clip(50 - st.concentration.sellerTop5DeltaPct * 2, 0, 100)
      : 50;
  const priorBars = priceHistory.slice(-10, -1);
  const avgVol = priorBars.length > 0 ? mean(priorBars.map((p) => p.volume)) : st.totalQty;
  const volRatio = avgVol > 0 ? st.totalQty / avgVol : 1;
  const volDryupStability =
    dayChg >= -1.2 && volRatio >= 0.4 && volRatio <= 1.25
      ? clip(75 - Math.abs(dayChg) * 15, 25, 95)
      : clip(45 + (dayChg > 0 ? 15 : -15), 10, 85);

  const sei = round1(
    clip(
      0.35 * sellerDropScore +
        0.3 * sellerConcDecay +
        0.2 * volDryupStability +
        0.15 * priceResilienceScore,
      0,
      100
    )
  );

  // Genuine absorption vs thin-float churn: require sufficient turnover (>= 2.5x min), >= 4 active brokers on both sides, and positive close resilience
  const highSellingPressure =
    st.concentration.sellerTop5Pct >= 42 ||
    (priorSnapshot ? priorSnapshot.summary.metrics.bnf <= -6 : false);
  const saiRaw =
    0.35 * sellingIntensityScore +
    0.35 * priceResilienceScore +
    0.3 * buyingParticipationScore;
  const isThinOrChurn =
    st.totalValue < config.minTurnoverNpr * 2.5 ||
    st.activeBuyingBrokers < 4 ||
    st.activeSellingBrokers < 4 ||
    st.metrics.bci > 84;
  const sai = round1(clip(isThinOrChurn ? saiRaw * 0.72 : saiRaw, 0, 100));

  const subsequentPriceConfirmed =
    dayChg >= 0.25 && vwapRes >= 0 && st.metrics.bnf >= 6;

  let classification: AbsorptionClassification = 'Mixed Two-Way';
  if (isThinOrChurn && st.metrics.bci >= 68) {
    classification = 'Thin Liquidity / Churn Risk';
  } else if (sai >= 62 && (highSellingPressure || st.metrics.bnf >= 12) && priceResilienceScore >= 52) {
    classification = 'Genuine Absorption';
  }

  const rationale =
    classification === 'Genuine Absorption'
      ? `Seller Top-5 (${st.concentration.sellerTop5Pct.toFixed(1)}%) and supply pressure were absorbed with ${priceResilienceScore.toFixed(0)}/100 price resilience (VWAP delta ${vwapRes >= 0 ? '+' : ''}${vwapRes.toFixed(2)}%) across ${st.activeBuyingBrokers} buying desks.`
      : classification === 'Thin Liquidity / Churn Risk'
        ? `Turnover (Rs ${(st.totalValue / 1e5).toFixed(1)}L) or concentrated desk participation (BCI ${st.metrics.bci.toFixed(0)}) suggests thin liquidity or circular churn rather than broad institutional absorption.`
        : `Two-way balanced flow with moderate supply resilience (${priceResilienceScore.toFixed(0)}/100); awaiting clearer buyer follow-through.`;

  return {
    absorption: {
      symbol: st.symbol,
      classification,
      supplyAbsorptionIndex: sai,
      sellerExhaustionIndex: sei,
      sellingIntensityScore,
      buyingParticipationScore,
      priceResilienceScore,
      sellerConcentrationPct: st.concentration.sellerTop5Pct,
      sellerParticipationTrendPct: sellerTrend,
      subsequentPriceConfirmed,
      rationale,
    },
    sai,
    sei,
  };
}

/**
 * Module 3: Early Accumulation & Breakout Readiness Scanner
 */
function analyzeBreakoutCandidate(opts: {
  latest: CompactStockSessionSnapshot;
  win5: SessionWindowAggregate;
  win10: SessionWindowAggregate;
  cai: number;
  sei: number;
  priceHistory: PriceRow[];
  config: Phase2Config;
}): { breakout: BreakoutCandidateAnalysis | null; brs: number } {
  const { latest, win5, win10, cai, sei, priceHistory, config } = opts;
  const st = latest.summary;
  const close = st.closePrice ?? st.avgRate;
  const closes = priceHistory.map((p) => p.close).filter((c) => c > 0);
  const rsi14 = computeRsi14(closes);

  const prior20 = priceHistory.filter((p) => p.date < latest.date).slice(-20);
  const prior10 = prior20.slice(-10);
  const resistancePrice =
    prior20.length >= 4
      ? round2(Math.max(...prior20.map((p) => p.high || p.close)))
      : round2(close * 1.05);
  const resistanceDistancePct =
    close > 0 ? round2(((resistancePrice - close) / close) * 100) : null;

  // Volatility / price consolidation compression
  const hi10 = prior10.length > 0 ? Math.max(...prior10.map((p) => p.high || p.close)) : close;
  const lo10 = prior10.length > 0 ? Math.min(...prior10.map((p) => p.low || p.close)) : close;
  const priceCompressionPct = lo10 > 0 ? round2(((hi10 - lo10) / lo10) * 100) : null;
  const compressionScore =
    priceCompressionPct !== null ? clip(100 - priceCompressionPct * 4.2, 15, 95) : 50;

  // Volume contraction then expansion check
  const prev5AvgVol =
    prior10.length >= 6 ? mean(prior10.slice(0, Math.floor(prior10.length / 2)).map((p) => p.volume)) : st.totalQty;
  const midVol =
    prior10.length >= 6 ? mean(prior10.slice(Math.floor(prior10.length / 2)).map((p) => p.volume)) : st.totalQty;
  const volExpansionConfirm = prev5AvgVol > 0 ? st.totalQty / prev5AvgVol : 1;
  const volumeContractionThenExpansion =
    prior10.length >= 6 && midVol <= prev5AvgVol * 0.95 && st.totalQty >= midVol * 1.25;

  const resistanceProximityScore =
    resistanceDistancePct !== null
      ? resistanceDistancePct >= -1.5 && resistanceDistancePct <= config.breakoutProximityPct
        ? clip(95 - Math.abs(resistanceDistancePct) * 8, 45, 98)
        : resistanceDistancePct > config.breakoutProximityPct
          ? clip(70 - resistanceDistancePct * 2.5, 15, 70)
          : 55
      : 50;

  const volScore = clip(volExpansionConfirm * 38 + (volumeContractionThenExpansion ? 18 : 0), 10, 100);
  const rsiScore =
    rsi14 !== null
      ? rsi14 >= 50 && rsi14 <= 69
        ? 85
        : rsi14 > 69
          ? 52
          : rsi14 >= 42
            ? 62
            : 30
      : 55;

  const brs = round1(
    clip(
      0.28 * cai +
        0.22 * resistanceProximityScore +
        0.2 * compressionScore +
        0.15 * volScore +
        0.15 * rsiScore,
      0,
      100
    )
  );

  if (brs < 52 || st.metrics.drs >= 62 || st.metrics.bnf < 2) {
    return { breakout: null, brs };
  }

  let stage: BreakoutStage = 'Early Base';
  const nearRes = resistanceDistancePct !== null && resistanceDistancePct <= config.breakoutProximityPct;
  const breakingOut = resistanceDistancePct !== null && resistanceDistancePct <= 0.5 && (st.diffPct ?? 0) >= 1.5;

  if ((st.diffPct ?? 0) >= 5.5 && resistanceDistancePct !== null && resistanceDistancePct < -3) {
    stage = 'Extended';
  } else if (breakingOut || (nearRes && cai >= 60 && volExpansionConfirm >= 1.2)) {
    stage = 'Breakout Ready';
  } else if (cai >= 58 && st.metrics.bnf >= 10) {
    stage = 'Confirmed Accumulation';
  }

  const earlyEntryRiskFlag = stage === 'Early Base';
  const earlyEntryRiskNote = earlyEntryRiskFlag
    ? 'Early-stage base alert prior to price breakout confirmation: higher false-start & capital tie-up risk if overhead resistance rejects.'
    : stage === 'Extended'
      ? 'Price already extended above recent 20d range; avoid chasing without pullback.'
      : 'Supported by multi-session broker inflow and range structure, though breakout still requires session volume follow-through.';

  const sellerDeclinePct =
    win10.sellerCountChangePct !== null ? round1(-win10.sellerCountChangePct) : null;

  const confirmingMetrics: string[] = [
    `BRS ${brs.toFixed(0)}/100 · CAI ${cai.toFixed(0)}/100 · SEI ${sei.toFixed(0)}/100`,
    `BNF +${st.metrics.bnf.toFixed(1)} · NAS ${st.metrics.nas.toFixed(0)}/100`,
  ];
  if (resistanceDistancePct !== null) {
    confirmingMetrics.push(
      `20d resistance Rs ${resistancePrice.toFixed(1)} (${resistanceDistancePct >= 0 ? `${resistanceDistancePct.toFixed(2)}% below` : `${Math.abs(resistanceDistancePct).toFixed(2)}% above`})`
    );
  }
  if (priceCompressionPct !== null) {
    confirmingMetrics.push(`10d range compression ${priceCompressionPct.toFixed(1)}%`);
  }
  if (volumeContractionThenExpansion) {
    confirmingMetrics.push('Volume dry-up followed by fresh expansion surge');
  }

  return {
    breakout: {
      symbol: st.symbol,
      securityName: st.securityName,
      sector: st.sector,
      stage,
      breakoutReadinessScore: brs,
      earlyEntryRiskFlag,
      earlyEntryRiskNote,
      persistenceScore: cai,
      buyerParticipationChangePct: win5.buyerCountChangePct,
      sellerPressureDeclinePct: sellerDeclinePct,
      priceCompressionPct,
      volumeContractionThenExpansion,
      rsi14,
      resistancePrice,
      resistanceDistancePct,
      confirmingMetrics,
    },
    brs,
  };
}

/**
 * Module 4: Dump and Distribution Detection
 */
function analyzeDumpRisk(opts: {
  latest: CompactStockSessionSnapshot;
  win5: SessionWindowAggregate;
  priorSnapshots: CompactStockSessionSnapshot[];
  consecutiveDistSessions: number;
  cdi: number;
  distDiv: number;
  priceHistory: PriceRow[];
  config: Phase2Config;
}): { dumpAlert: DumpDistributionAlert | null; dps: number } {
  const {
    latest,
    win5,
    priorSnapshots,
    consecutiveDistSessions,
    cdi,
    distDiv,
    priceHistory,
    config,
  } = opts;
  const st = latest.summary;
  const close = st.closePrice ?? st.avgRate;

  // Detect prior net-buying brokers who flipped into net sellers today
  const flippedBrokers: string[] = [];
  let flippedSellValue = 0;
  if (priorSnapshots.length > 0) {
    const priorNetByBroker = new Map<string, number>();
    for (const pSnap of priorSnapshots.slice(-5)) {
      for (const p of pSnap.participants) {
        priorNetByBroker.set(p.brokerId, (priorNetByBroker.get(p.brokerId) ?? 0) + p.netValue);
      }
    }
    for (const p of latest.participants) {
      const prevNet = priorNetByBroker.get(p.brokerId) ?? 0;
      if (prevNet >= 1_500_000 && p.netValue <= -1_000_000) {
        flippedBrokers.push(p.brokerId);
        flippedSellValue += Math.abs(p.netValue);
      }
    }
  }

  const prior20 = priceHistory.filter((p) => p.date < latest.date).slice(-20);
  const support20 =
    prior20.length >= 5 ? Math.min(...prior20.map((p) => p.low || p.close)) : close * 0.94;
  const supportBreakdown = close < support20 * 0.995 && st.metrics.bnf < -5;
  const buyerDropSevere =
    win5.buyerCountChangePct !== null && win5.buyerCountChangePct <= -20;

  const flippedSharePct = st.totalValue > 0 ? (flippedSellValue / st.totalValue) * 100 : 0;
  const flipScore = clip(flippedBrokers.length * 35 + flippedSharePct * 0.75, 0, 100);
  const supportScore = supportBreakdown ? 85 : close <= support20 * 1.015 ? 45 : 15;

  const dps = round1(
    clip(
      0.3 * cdi +
        0.25 * st.metrics.drs +
        0.2 * flipScore +
        0.15 * distDiv +
        0.1 * supportScore,
      0,
      100
    )
  );

  const triggers: string[] = [];
  if (consecutiveDistSessions >= 3) {
    triggers.push(`${consecutiveDistSessions} consecutive net-distribution sessions`);
  }
  if (st.concentration.sellerTop5Pct >= 58 && st.metrics.bnf <= config.distBnfThreshold) {
    triggers.push(`Elevated Top-5 seller concentration (${st.concentration.sellerTop5Pct.toFixed(1)}%)`);
  }
  if (flippedBrokers.length > 0) {
    triggers.push(
      `Prior net buyers flipped to sellers: ${flippedBrokers.map((id) => `#${id}`).join(', ')}`
    );
  }
  if (win5.distDespiteRisingPrice) {
    triggers.push(
      `Distribution divergence: price +${win5.periodPriceChangePct?.toFixed(1) ?? 0}% with negative avg BNF ${win5.avgBnf.toFixed(1)}`
    );
  }
  if ((st.diffPct ?? 0) <= 0.3 && st.sizeTiers.blockBuyValue >= 3_000_000 && st.metrics.drs >= 60) {
    triggers.push('Weak price response despite heavy large-print buying (overhead supply wall)');
  }
  if (supportBreakdown) {
    triggers.push(`Support breakdown below 20d floor Rs ${support20.toFixed(1)} on negative flow`);
  }
  if (buyerDropSevere) {
    triggers.push(`Active buying brokers dropped ${win5.buyerCountChangePct?.toFixed(0)}%`);
  }

  if (triggers.length === 0 || dps < 55) {
    return { dumpAlert: null, dps };
  }

  const severity: DumpSeverity =
    dps >= 76 || (consecutiveDistSessions >= 5 && flippedBrokers.length >= 1)
      ? 'critical'
      : dps >= 64
        ? 'high'
        : 'medium';

  return {
    dumpAlert: {
      symbol: st.symbol,
      securityName: st.securityName,
      sector: st.sector,
      severity,
      dumpProbabilityScore: dps,
      consecutiveDistSessions,
      flippedBuyerToSellerBrokers: flippedBrokers,
      triggers,
      evidence: [
        `DPS ${dps.toFixed(0)}/100 · CDI ${cdi.toFixed(0)}/100 · DRS ${st.metrics.drs.toFixed(0)}/100`,
        `BNF ${st.metrics.bnf.toFixed(1)} · Seller Top-5 ${st.concentration.sellerTop5Pct.toFixed(1)}% vs Buyer Top-5 ${st.concentration.buyerTop5Pct.toFixed(1)}%`,
      ],
      invalidationCondition: `Sustained close above VWAP with BNF flipping > +10 and Seller Top-5 dropping below Buyer Top-5.`,
    },
    dps,
  };
}

/**
 * Computes all Multi-Session Stock Tracking + Modules 1, 3, 4, 5, 6 for a target date.
 */
export function buildPhase2StockUniverse(opts: {
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly?: boolean;
  config?: Partial<Phase2Config>;
}): {
  date: string;
  availableDates: string[];
  floorsheetDates: string[];
  config: Phase2Config;
  allStocks: MultiSessionStockTracking[];
} | null {
  const cfg: Phase2Config = { ...DEFAULT_PHASE2_CONFIG, ...(opts.config ?? {}) };
  const allFsDates = opts.floorStore.getAvailableDates();
  if (allFsDates.length === 0) return null;

  const targetDate =
    opts.date && allFsDates.includes(opts.date)
      ? opts.date
      : allFsDates[allFsDates.length - 1];

  const equityOnly = opts.equityOnly !== false;
  const tradingDatesUpToTarget = allFsDates.filter((d) => d <= targetDate);
  const windowLookback = tradingDatesUpToTarget.slice(-20);

  const dayEntries: DaySessionCacheEntry[] = [];
  for (const d of windowLookback) {
    const loaded = loadCompactSessionDay({
      date: d,
      marketStore: opts.marketStore,
      floorStore: opts.floorStore,
      equityOnly,
    });
    if (loaded) dayEntries.push(loaded);
  }
  if (dayEntries.length === 0) return null;

  const latestDay = dayEntries[dayEntries.length - 1];
  const allStocks: MultiSessionStockTracking[] = [];

  for (const latestSummary of latestDay.stocks) {
    const sym = latestSummary.symbol;
    const snapshots: CompactStockSessionSnapshot[] = [];
    for (const de of dayEntries) {
      const snap = de.stockMap.get(sym);
      if (snap) snapshots.push(snap);
    }
    const latestSnap = snapshots[snapshots.length - 1];
    if (!latestSnap) continue;

    // Consecutive accumulation & distribution streaks strictly across trading sessions (never calendar days)
    let consecutiveAccum = 0;
    for (let i = snapshots.length - 1; i >= 0; i--) {
      if (snapshots[i].summary.metrics.bnf >= cfg.accumBnfThreshold) consecutiveAccum++;
      else break;
    }
    let consecutiveDist = 0;
    for (let i = snapshots.length - 1; i >= 0; i--) {
      if (snapshots[i].summary.metrics.bnf <= cfg.distBnfThreshold) consecutiveDist++;
      else break;
    }

    const priceHistory = opts.marketStore.getSymbolHistory(sym, targetDate, 40);
    const windows: Partial<Record<MultiSessionWindowSize, SessionWindowAggregate>> = {};
    for (const w of cfg.windowSizes) {
      windows[w] = computeWindowAggregate({
        windowSize: w,
        snapshots,
        priceHistory,
        config: cfg,
      });
    }

    const win2 = windows[2]!;
    const win5 = windows[5]!;
    const win10 = windows[10]!;
    const priorSnap = snapshots.length >= 2 ? snapshots[snapshots.length - 2] : null;

    // Module 6 Metric Calculations (all normalized 0..100)
    const streakScore = clip(consecutiveAccum * 22, 0, 100);
    const posShare =
      win5.sessionsAvailable > 0
        ? (win5.positiveFlowSessions / win5.sessionsAvailable) * 100
        : latestSummary.metrics.bnf > 0
          ? 70
          : 30;
    const avgBnfNorm = clip((win5.avgBnf + 100) / 2, 0, 100);
    const repeatBuyerDepth = clip(win5.repeatBuyBrokersCount * 22, 0, 100);
    const cai = round1(
      clip(
        0.35 * streakScore + 0.3 * posShare + 0.2 * avgBnfNorm + 0.15 * repeatBuyerDepth,
        0,
        100
      )
    );

    const distStreakScore = clip(consecutiveDist * 22, 0, 100);
    const negShare =
      win5.sessionsAvailable > 0
        ? (win5.negativeFlowSessions / win5.sessionsAvailable) * 100
        : latestSummary.metrics.bnf < 0
          ? 70
          : 30;
    const negBnfNorm = clip((-win5.avgBnf + 100) / 2, 0, 100);
    const repeatSellerDepth = clip(win5.repeatSellBrokersCount * 22, 0, 100);
    const cdi = round1(
      clip(
        0.35 * distStreakScore +
          0.3 * negShare +
          0.2 * negBnfNorm +
          0.15 * repeatSellerDepth,
        0,
        100
      )
    );

    // Broker Rotation Index (stock-level BRI [0, 100])
    let top3ShiftScore = 30;
    if (priorSnap) {
      const prevTop3 = new Set(priorSnap.summary.top5Buyers.slice(0, 3).map((b) => b.brokerId));
      const currTop3 = latestSummary.top5Buyers.slice(0, 3).map((b) => b.brokerId);
      const retained = currTop3.filter((id) => prevTop3.has(id)).length;
      top3ShiftScore = ((3 - retained) / 3) * 100;
    }
    const top5DeltaAbs = Math.abs(latestSummary.concentration.buyerTop5DeltaPct ?? 0);
    const bnfFlipMag = priorSnap
      ? Math.abs(latestSummary.metrics.bnf - priorSnap.summary.metrics.bnf)
      : Math.abs(latestSummary.metrics.bnf) * 0.4;
    const bri = round1(
      clip(
        0.5 * top3ShiftScore +
          0.3 * clip(top5DeltaAbs * 2.5, 0, 100) +
          0.2 * clip(bnfFlipMag * 1.8, 0, 100),
        0,
        100
      )
    );

    // Accumulation Acceleration [0, 100] (50 = neutral)
    const avgDailyTurn =
      win5.sessionsAvailable > 0
        ? Math.max(1, win5.cumulativeTurnoverValue / win5.sessionsAvailable)
        : Math.max(1, latestSummary.totalValue);
    const aa = round1(
      clip(50 + (win5.accumAccelerationValue / avgDailyTurn) * 140, 0, 100)
    );

    // Broker Consistency Score [0, 100]
    const bestRepeatPos = win10.topRepeatBuyers[0]?.sessionsNetPositive ?? 0;
    const denomSess = Math.max(1, win10.sessionsAvailable);
    const bcs = round1(
      clip(
        0.65 * (bestRepeatPos / denomSess) * 100 +
          0.35 * clip(win10.repeatBuyBrokersCount * 22, 0, 100),
        0,
        100
      )
    );

    // Supply Absorption & Seller Exhaustion (Module 5)
    const { absorption, sai, sei } = analyzeSupplyAbsorption({
      latest: latestSnap,
      win5,
      priorSnapshot: priorSnap,
      priceHistory,
      config: cfg,
    });

    // Accumulation Divergence & Distribution Divergence
    const absPeriodMove = Math.abs(win5.periodPriceChangePct ?? latestSummary.diffPct ?? 0);
    const priceCompressionBonus = clip(100 - absPeriodMove * 12, 0, 100);
    const accumDiv = round1(
      clip(
        0.5 * clip((latestSummary.metrics.bnf + 50), 0, 100) +
          0.3 * priceCompressionBonus +
          0.2 * clip(cai - absPeriodMove * 4, 0, 100),
        0,
        100
      )
    );

    const periodRise = Math.max(0, win5.periodPriceChangePct ?? latestSummary.diffPct ?? 0);
    const distDiv = round1(
      clip(
        0.45 * clip(-latestSummary.metrics.bnf + 50, 0, 100) +
          0.3 * clip(periodRise * 12, 0, 100) +
          0.25 * latestSummary.metrics.drs,
        0,
        100
      )
    );

    // Breakout Readiness (Module 3)
    const { breakout, brs } = analyzeBreakoutCandidate({
      latest: latestSnap,
      win5,
      win10,
      cai,
      sei,
      priceHistory,
      config: cfg,
    });

    // Dump Probability (Module 4)
    const { dumpAlert, dps } = analyzeDumpRisk({
      latest: latestSnap,
      win5,
      priorSnapshots: snapshots.slice(0, -1),
      consecutiveDistSessions: consecutiveDist,
      cdi,
      distDiv,
      priceHistory,
      config: cfg,
    });

    // Opportunity Quality Score [0, 100]
    const oqs = round1(
      clip(
        0.28 * cai +
          0.2 * brs +
          0.18 * sai +
          0.14 * bcs +
          0.1 * latestSummary.metrics.pvbc +
          0.1 * (100 - dps),
        0,
        100
      )
    );

    const phase2Metrics: Phase2AdvancedMetrics = {
      cai,
      cdi,
      bri,
      aa,
      sei,
      sai,
      bcs,
      accumDiv,
      distDiv,
      brs,
      dps,
      oqs,
    };

    allStocks.push({
      symbol: sym,
      securityName: latestSummary.securityName,
      sector: latestSummary.sector,
      date: targetDate,
      closePrice: latestSummary.closePrice,
      diffPct: latestSummary.diffPct,
      totalValue: latestSummary.totalValue,
      marketCapCr: latestSummary.marketCapCr ?? null,
      marketCapTier: latestSummary.marketCapTier ?? null,
      sessionsAnalyzed: snapshots.length,
      floorsheetHistoryCoverage: tradingDatesUpToTarget.length,
      consecutiveAccumSessions: consecutiveAccum,
      consecutiveDistSessions: consecutiveDist,
      accumDespiteSideways: win2.accumDespiteSideways || win5.accumDespiteSideways,
      distDespiteRisingPrice: win2.distDespiteRisingPrice || win5.distDespiteRisingPrice,
      dataBasis: tradingDatesUpToTarget.length >= 5 ? 'floorsheet_exact' : 'hybrid_partial',
      baseMetrics: latestSummary.metrics,
      phase2Metrics,
      windows,
      breakout,
      dumpAlert,
      absorption,
    });
  }

  return {
    date: targetDate,
    availableDates: allFsDates,
    floorsheetDates: allFsDates,
    config: cfg,
    allStocks,
  };
}

/**
 * Module 7 Payload Builder (Trade Opportunity Radar)
 */
export function buildPhase2RadarResponse(opts: {
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly?: boolean;
  config?: Partial<Phase2Config>;
  alertsCount?: number;
}): Phase2RadarResponse | null {
  const universe = buildPhase2StockUniverse(opts);
  if (!universe) return null;

  const liquid = universe.allStocks.filter(
    (s) => s.totalValue >= universe.config.minTurnoverNpr
  );

  const topAccumulation = [...liquid]
    .sort((a, b) => b.phase2Metrics.oqs - a.phase2Metrics.oqs)
    .slice(0, 20);

  const topDistributionRisks = [...liquid]
    .filter((s) => s.dumpAlert !== null || s.phase2Metrics.dps >= 54)
    .sort((a, b) => b.phase2Metrics.dps - a.phase2Metrics.dps)
    .slice(0, 20);

  const continuousBuying = [...liquid]
    .filter((s) => s.consecutiveAccumSessions >= 1 && s.phase2Metrics.cai >= 52)
    .sort((a, b) => {
      if (b.consecutiveAccumSessions !== a.consecutiveAccumSessions) {
        return b.consecutiveAccumSessions - a.consecutiveAccumSessions;
      }
      return b.phase2Metrics.cai - a.phase2Metrics.cai;
    })
    .slice(0, 20);

  const continuousSelling = [...liquid]
    .filter((s) => s.consecutiveDistSessions >= 1 && s.phase2Metrics.cdi >= 52)
    .sort((a, b) => {
      if (b.consecutiveDistSessions !== a.consecutiveDistSessions) {
        return b.consecutiveDistSessions - a.consecutiveDistSessions;
      }
      return b.phase2Metrics.cdi - a.phase2Metrics.cdi;
    })
    .slice(0, 20);

  const brokerRotationLeaders = [...liquid]
    .sort((a, b) => b.phase2Metrics.bri - a.phase2Metrics.bri)
    .slice(0, 20);

  const earlyBreakoutCandidates = [...liquid]
    .filter((s) => s.breakout !== null)
    .sort((a, b) => b.phase2Metrics.brs - a.phase2Metrics.brs)
    .slice(0, 20);

  const supplyAbsorptionCandidates = [...liquid]
    .filter((s) => s.absorption.classification !== 'Thin Liquidity / Churn Risk')
    .sort((a, b) => b.phase2Metrics.sai - a.phase2Metrics.sai)
    .slice(0, 20);

  const sellerExhaustionCandidates = [...liquid]
    .sort((a, b) => b.phase2Metrics.sei - a.phase2Metrics.sei)
    .slice(0, 20);

  const unusualActivityStocks = [...liquid]
    .sort((a, b) => b.baseMetrics.uas - a.baseMetrics.uas)
    .slice(0, 20);

  return {
    date: universe.date,
    availableDates: universe.availableDates,
    floorsheetDates: universe.floorsheetDates,
    sessionsTracked: Math.min(20, universe.floorsheetDates.filter((d) => d <= universe.date).length),
    config: universe.config,
    formulas: PHASE2_METRIC_FORMULAS,
    topAccumulation,
    topDistributionRisks,
    continuousBuying,
    continuousSelling,
    brokerRotationLeaders,
    earlyBreakoutCandidates,
    supplyAbsorptionCandidates,
    sellerExhaustionCandidates,
    unusualActivityStocks,
    allStocks: [...liquid].sort((a, b) => b.phase2Metrics.oqs - a.phase2Metrics.oqs),
    alertsCount: opts.alertsCount ?? 0,
  };
}

/**
 * Module 2: Historical Broker Behaviour, Fingerprints & Rotation Analysis
 */
export function buildBrokerRotationAnalysis(opts: {
  date?: string;
  floorStore: FloorSheetStore;
}): BrokerRotationResponse | null {
  const allDates = opts.floorStore.getAvailableDates();
  if (allDates.length === 0) return null;

  const targetDate =
    opts.date && allDates.includes(opts.date) ? opts.date : allDates[allDates.length - 1];
  const sessionDates = allDates.filter((d) => d <= targetDate).slice(-20);

  interface BrokerAcc {
    brokerId: string;
    brokerName: string;
    sessionsActive: number;
    accumSessions: number;
    distSessions: number;
    repeatBuyDays: number;
    repeatSellDays: number;
    cumNetValue: number;
    stockMap: Map<string, { sessions: number; netValue: number }>;
    sectorMap: Map<string, { turnover: number; netValue: number }>;
    timeline: Array<{ date: string; netValue: number; turnover: number; classification: string }>;
  }

  const map = new Map<string, BrokerAcc>();

  for (const d of sessionDates) {
    const fsDay = opts.floorStore.loadDay(d);
    if (!fsDay) continue;
    const brokers = computeBrokerSummaries(fsDay.contracts);

    for (const b of brokers) {
      const acc: BrokerAcc = map.get(b.brokerId) ?? {
        brokerId: b.brokerId,
        brokerName: b.brokerName,
        sessionsActive: 0,
        accumSessions: 0,
        distSessions: 0,
        repeatBuyDays: 0,
        repeatSellDays: 0,
        cumNetValue: 0,
        stockMap: new Map(),
        sectorMap: new Map(),
        timeline: [],
      };
      acc.brokerName = b.brokerName || acc.brokerName;
      acc.sessionsActive += 1;
      if (b.classification.includes('Accumulation')) acc.accumSessions += 1;
      if (b.classification.includes('Distribution')) acc.distSessions += 1;
      if (b.netValue > 500_000) acc.repeatBuyDays += 1;
      if (b.netValue < -500_000) acc.repeatSellDays += 1;
      acc.cumNetValue += b.netValue;
      acc.timeline.push({
        date: d,
        netValue: round2(b.netValue),
        turnover: round2(b.totalTurnover),
        classification: b.classification,
      });

      const mergedStocks = [...b.topBoughtStocks, ...b.topSoldStocks];
      const seenSymsThisDay = new Set<string>();
      for (const st of mergedStocks) {
        if (seenSymsThisDay.has(st.symbol)) continue;
        seenSymsThisDay.add(st.symbol);
        const sRec = acc.stockMap.get(st.symbol) ?? { sessions: 0, netValue: 0 };
        sRec.sessions += 1;
        sRec.netValue += st.netValue;
        acc.stockMap.set(st.symbol, sRec);

        const sec = getNepseSector(st.symbol, st.symbol);
        const secRec = acc.sectorMap.get(sec) ?? { turnover: 0, netValue: 0 };
        secRec.turnover += st.buyValue + st.sellValue;
        secRec.netValue += st.netValue;
        acc.sectorMap.set(sec, secRec);
      }

      map.set(b.brokerId, acc);
    }
  }

  const sessionsObserved = sessionDates.length;
  const fingerprints: BrokerFingerprint[] = [];
  const transitions: BrokerRotationTransition[] = [];

  for (const acc of map.values()) {
    const timeline = acc.timeline;
    const latest = timeline[timeline.length - 1];
    const prior = timeline.length >= 2 ? timeline[timeline.length - 2] : null;
    const recent3dNetValue = round2(
      timeline.slice(-3).reduce((s, t) => s + t.netValue, 0)
    );
    const priorNetValue = round2(
      timeline.slice(0, -1).reduce((s, t) => s + t.netValue, 0)
    );
    const prevSingleNet = prior?.netValue ?? 0;
    const currSingleNet = latest?.netValue ?? 0;
    const netFlowVelocityDelta = round2(currSingleNet - prevSingleNet);

    const avgTurn =
      timeline.length > 0
        ? mean(timeline.map((t) => t.turnover))
        : 1;
    const flipMag = avgTurn > 0 ? Math.abs(netFlowVelocityDelta) / avgTurn : 0;
    const signChanged =
      prior && ((prevSingleNet > 1_000_000 && currSingleNet < -1_000_000) || (prevSingleNet < -1_000_000 && currSingleNet > 1_000_000));
    const brokerRotationIndex = round1(
      clip(flipMag * 55 + (signChanged ? 30 : 0), 0, 100)
    );

    const preferredStocks = Array.from(acc.stockMap.entries())
      .map(([symbol, r]) => ({
        symbol,
        sessionsTraded: r.sessions,
        cumulativeNetValue: round2(r.netValue),
      }))
      .sort((a, b) => Math.abs(b.cumulativeNetValue) - Math.abs(a.cumulativeNetValue))
      .slice(0, 6);

    const preferredSectors = Array.from(acc.sectorMap.entries())
      .map(([sector, r]) => ({
        sector,
        cumulativeTurnover: round2(r.turnover),
        cumulativeNetValue: round2(r.netValue),
      }))
      .sort((a, b) => b.cumulativeTurnover - a.cumulativeTurnover)
      .slice(0, 5);

    if (prior) {
      if (prevSingleNet >= 2_500_000 && currSingleNet <= -2_000_000) {
        transitions.push({
          brokerId: acc.brokerId,
          brokerName: acc.brokerName,
          transitionType: 'buyer_to_seller',
          priorNetValue: round2(prevSingleNet),
          currentNetValue: round2(currSingleNet),
          deltaNetValue: netFlowVelocityDelta,
          topImpactedSymbols: preferredStocks.slice(0, 3).map((s) => s.symbol),
          note: `Broker #${acc.brokerId} flipped from +Rs ${(prevSingleNet / 1e5).toFixed(1)}L net buyer to -Rs ${(Math.abs(currSingleNet) / 1e5).toFixed(1)}L net seller.`,
        });
      } else if (prevSingleNet <= -2_500_000 && currSingleNet >= 2_000_000) {
        transitions.push({
          brokerId: acc.brokerId,
          brokerName: acc.brokerName,
          transitionType: 'seller_to_buyer',
          priorNetValue: round2(prevSingleNet),
          currentNetValue: round2(currSingleNet),
          deltaNetValue: netFlowVelocityDelta,
          topImpactedSymbols: preferredStocks.slice(0, 3).map((s) => s.symbol),
          note: `Broker #${acc.brokerId} rotated from -Rs ${(Math.abs(prevSingleNet) / 1e5).toFixed(1)}L net seller to +Rs ${(currSingleNet / 1e5).toFixed(1)}L net buyer.`,
        });
      } else if (Math.abs(prevSingleNet) < 800_000 && currSingleNet >= 5_000_000) {
        transitions.push({
          brokerId: acc.brokerId,
          brokerName: acc.brokerName,
          transitionType: 'silent_to_dominant_buyer',
          priorNetValue: round2(prevSingleNet),
          currentNetValue: round2(currSingleNet),
          deltaNetValue: netFlowVelocityDelta,
          topImpactedSymbols: preferredStocks.slice(0, 3).map((s) => s.symbol),
          note: `Broker #${acc.brokerId} stepped up from neutral to +Rs ${(currSingleNet / 1e5).toFixed(1)}L net buyer.`,
        });
      }
    }

    fingerprints.push({
      brokerId: acc.brokerId,
      brokerName: acc.brokerName,
      sessionsObserved,
      sessionsActive: acc.sessionsActive,
      participationConsistencyPct: round1((acc.sessionsActive / Math.max(1, sessionsObserved)) * 100),
      accumulationFrequencyPct: round1((acc.accumSessions / Math.max(1, acc.sessionsActive)) * 100),
      distributionFrequencyPct: round1((acc.distSessions / Math.max(1, acc.sessionsActive)) * 100),
      repeatBuyingSessions: acc.repeatBuyDays,
      repeatSellingSessions: acc.repeatSellDays,
      cumulativeNetValue: round2(acc.cumNetValue),
      recent3dNetValue,
      priorNetValue,
      netFlowVelocityDelta,
      currentRegime: latest?.classification ?? 'Neutral / Hold',
      previousRegime: prior?.classification ?? null,
      brokerRotationIndex,
      preferredStocks,
      preferredSectors,
      participationTimeline: timeline,
      clientIdentityDisclaimer:
        'Floor sheet broker IDs aggregate all retail and institutional client orders executed through that licensed broker house; broker identity never proves underlying client identity or actual beneficial holdings.',
    });
  }

  fingerprints.sort((a, b) => Math.abs(b.cumulativeNetValue) - Math.abs(a.cumulativeNetValue));
  transitions.sort((a, b) => Math.abs(b.deltaNetValue) - Math.abs(a.deltaNetValue));

  const marketRotationIndex =
    fingerprints.length > 0
      ? round1(mean(fingerprints.slice(0, 20).map((f) => f.brokerRotationIndex)))
      : 0;

  return {
    date: targetDate,
    availableFloorSheetDates: allDates,
    sessionsTracked: sessionsObserved,
    marketRotationIndex,
    fingerprints: fingerprints.slice(0, 60),
    transitions: transitions.slice(0, 30),
    clientIdentityDisclaimer:
      'Observable broker-desk transaction patterns only; never claims knowledge of a broker’s underlying clients or actual holdings.',
  };
}
