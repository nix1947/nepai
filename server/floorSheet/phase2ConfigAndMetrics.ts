import type { PriceRow } from '../../src/types/market.ts';
import type { StockFloorSheetSummaryRow } from '../../src/types/floorSheet.ts';
import {
  DEFAULT_PHASE2_CONFIG,
  PHASE2_WINDOW_SIZES,
  type AbsorptionAssessment,
  type DumpAlertInfo,
  type EarlyBreakoutStage,
  type Phase2DetectionConfig,
  type Phase2MetricFormulaDoc,
  type Phase2StockAnalysisRow,
  type Phase2StockMetrics12,
  type Phase2WindowSize,
  type RadarCategoryTag,
  type WindowFlowSummary,
} from '../../src/types/phase2.ts';
import type { MarketStore } from '../marketStore.ts';
import {
  loadOrderedFloorSheetSessions,
  type OrderedFloorSheetSessionData,
} from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function sanitizePhase2Config(
  overrides?: Partial<Phase2DetectionConfig>
): Phase2DetectionConfig {
  const num = (v: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? clip(n, min, max) : fallback;
  };
  const d = DEFAULT_PHASE2_CONFIG;
  return {
    accumMinNas: num(overrides?.accumMinNas, d.accumMinNas, 30, 95),
    accumMinBsi: num(overrides?.accumMinBsi, d.accumMinBsi, -50, 90),
    distMinDrs: num(overrides?.distMinDrs, d.distMinDrs, 30, 95),
    distMaxBsi: num(overrides?.distMaxBsi, d.distMaxBsi, -90, 50),
    sidewaysMaxAbsReturnPct: num(overrides?.sidewaysMaxAbsReturnPct, d.sidewaysMaxAbsReturnPct, 0.2, 15),
    risingMinReturnPct: num(overrides?.risingMinReturnPct, d.risingMinReturnPct, 0.2, 25),
    minTurnoverNpr: num(overrides?.minTurnoverNpr, d.minTurnoverNpr, 0, 100_000_000),
    unusualBuyConcPct: num(overrides?.unusualBuyConcPct, d.unusualBuyConcPct, 35, 100),
    unusualSellConcPct: num(overrides?.unusualSellConcPct, d.unusualSellConcPct, 35, 100),
    alertMinConsecAccum: Math.round(num(overrides?.alertMinConsecAccum, d.alertMinConsecAccum, 2, 20)),
    alertMinConsecDist: Math.round(num(overrides?.alertMinConsecDist, d.alertMinConsecDist, 2, 20)),
    alertMinBreakoutReadiness: num(overrides?.alertMinBreakoutReadiness, d.alertMinBreakoutReadiness, 30, 95),
    alertMinAbsorptionIndex: num(overrides?.alertMinAbsorptionIndex, d.alertMinAbsorptionIndex, 30, 95),
    alertMinExhaustionIndex: num(overrides?.alertMinExhaustionIndex, d.alertMinExhaustionIndex, 30, 95),
    alertMinBrokerRotationIndex: num(overrides?.alertMinBrokerRotationIndex, d.alertMinBrokerRotationIndex, 30, 95),
  };
}

export function getPhase2MetricFormulas(): Phase2MetricFormulaDoc[] {
  return [
    {
      key: 'continuousAccumIndex',
      code: 'CAI',
      name: 'Continuous Accumulation Index',
      range: '0 to 100',
      formula: '0.45 * Window5AvgNAS + 0.25 * (Streak / 5 * 100) + 0.15 * RepeatBuyBrokerScore + 0.15 * PositiveFlowShare',
      interpretation: 'Measures multi-session persistent buying intensity by leading buyers across trading sessions.',
      caveats: 'Single-session archives cap streak contribution until multiple trading days are collected.',
    },
    {
      key: 'continuousDistIndex',
      code: 'CDI',
      name: 'Continuous Distribution Index',
      range: '0 to 100',
      formula: '0.45 * Window5AvgDRS + 0.25 * (DistStreak / 5 * 100) + 0.15 * RepeatSellBrokerScore + 0.15 * NegativeFlowShare',
      interpretation: 'Quantifies sustained multi-session top-broker distribution and overhead selling pressure.',
      caveats: 'Healthy profit-booking after sharp rallies can lift CDI transiently.',
    },
    {
      key: 'brokerRotationIndex',
      code: 'BRI',
      name: 'Broker Rotation Index',
      range: '0 to 100',
      formula: 'Weighted flip rate of brokers reversing net direction (Seller↔Buyer) scaled by turnover & flow delta',
      interpretation: 'Highlights aggressive regime shifts where former sellers turn aggressive buyers (or vice versa).',
      caveats: 'Reflects observable broker-code transitions only; never reveals underlying client changes.',
    },
    {
      key: 'accumAcceleration',
      code: 'AACC',
      name: 'Accumulation Acceleration',
      range: '-100 to +100',
      formula: 'clamp((RecentHalfAvgNAS - PriorHalfAvgNAS) * 2.2 + NormalizedNetFlowDelta * 35, -100, +100)',
      interpretation: 'Positive values show buying pressure accelerating in recent trading sessions vs the prior half-window.',
      caveats: 'Equals 0 when fewer than 2 trading sessions exist for the scrip.',
    },
    {
      key: 'sellerExhaustionIndex',
      code: 'SEI',
      name: 'Seller Exhaustion Index',
      range: '0 to 100',
      formula: '0.35 * SellingParticipationDrop + 0.35 * PriceResilienceScore + 0.30 * SubsequentAbsorptionConfirm',
      interpretation: 'High scores appear when active selling brokers thin out while price stops making lower lows.',
      caveats: 'Low turnover stocks can show artificial calm; confirm against minTurnoverNpr.',
    },
    {
      key: 'supplyAbsorptionIndex',
      code: 'SAI',
      name: 'Supply Absorption Index',
      range: '0 to 100',
      formula: '0.35 * SellingIntensity + 0.35 * PriceResilience + 0.30 * BuyerConcentrationResponse - ManipulationPenalty',
      interpretation: 'Detects heavy supply absorbed cleanly by concentrated buyers without proportionate price breakdown.',
      caveats: 'Flagged & penalized if same-broker self-crosses or thin turnover distort apparent absorption.',
    },
    {
      key: 'brokerConsistencyScore',
      code: 'BCS',
      name: 'Broker Consistency Score',
      range: '0 to 100',
      formula: 'Share of multi-session top-5 buyers active in >= 50% of sessions without side-flipping',
      interpretation: 'High consistency (> 65) indicates patient multi-day positioning rather than single-day chasing.',
      caveats: 'Multi-session metric; scales conservatively on 1-session archives.',
    },
    {
      key: 'accumDivergence',
      code: 'ADIV',
      name: 'Accumulation Divergence',
      range: '0 to 100',
      formula: 'Rewards high NAS & positive net broker flow while multi-day price return stays sideways or mildly red',
      interpretation: 'Spots stealth accumulation taking place before price breaks out of a tight range.',
      caveats: 'Sideways ranges can persist if broad market regime stays bearish.',
    },
    {
      key: 'distDivergence',
      code: 'DDIV',
      name: 'Distribution Divergence',
      range: '0 to 100',
      formula: 'Rewards rising price accompanied by high DRS, negative BSI, or deteriorating buyer breadth',
      interpretation: 'Early warning that price strength is masking quiet broker-level distribution.',
      caveats: 'Avoid short-term extrapolation during thin holiday rallies without multi-session DRS confirmation.',
    },
    {
      key: 'breakoutReadinessScore',
      code: 'BRS',
      name: 'Breakout Readiness Score',
      range: '0 to 100',
      formula: '0.30 * CAI + 0.25 * RangeCompressionAndResistanceProximity + 0.25 * FlowAcceleration + 0.20 * VolumeTrigger',
      interpretation: 'Ranks accumulation setups coiling near 20-session resistance with supportive broker flow.',
      caveats: 'Pre-breakout signals carry fakeout risk until price clears resistance with volume.',
    },
    {
      key: 'dumpProbabilityScore',
      code: 'DPS',
      name: 'Dump Probability Score',
      range: '0 to 100',
      formula: '0.35 * CDI + 0.25 * DDIV + 0.20 * SellerConcentrationPressure + 0.20 * SupportBreakdownAndBuyerExit',
      interpretation: 'Probabilistic risk gauge aggregating persistent selling, buyer-to-seller flips, and support stress.',
      caveats: 'Not a guarantee of downward crash; always validate against EOD support levels.',
    },
    {
      key: 'opportunityQualityScore',
      code: 'OQS',
      name: 'Opportunity Quality Score',
      range: '0 to 100',
      formula: 'Weighted non-redundant blend of CAI, BRS, SAI, BCS, ADIV minus CDI/DPS/Illiquidity penalties',
      interpretation: 'Overall Phase 2 ranking balancing accumulation quality, technical readiness, and structural risk.',
      caveats: 'Designed for candidate discovery and triage; pair with Pattern DNA & Risk Checks before execution.',
    },
  ];
}

interface StockSessionPoint {
  date: string;
  summary: StockFloorSheetSummaryRow;
  eodRow: PriceRow | null;
  selfCrossRatio: number;
  brokerNetByBroker: Map<string, number>;
  brokerTurnByBroker: Map<string, number>;
}

function buildWindowFlowSummary(params: {
  points: StockSessionPoint[];
  windowSize: Phase2WindowSize;
  config: Phase2DetectionConfig;
}): WindowFlowSummary {
  const { points, windowSize, config } = params;
  const slice = points.slice(-windowSize);
  const n = slice.length;

  if (n === 0) {
    return {
      windowSessions: windowSize,
      sessionsAvailable: 0,
      cumNetTop5Flow: 0,
      avgNas: 50,
      avgDrs: 50,
      avgBsi: 0,
      avgTurnover: 0,
      priceReturnPct: null,
      accumStreakSessions: 0,
      distStreakSessions: 0,
      accumAcceleration: 0,
      distAcceleration: 0,
      repeatedBrokerCount: 0,
      buyerParticipationDelta: null,
      sellerParticipationDelta: null,
      accumDespiteSideways: false,
      distDespiteRisingPrice: false,
    };
  }

  let cumNetTop5Flow = 0;
  let sumNas = 0;
  let sumDrs = 0;
  let sumBsi = 0;
  let sumTurn = 0;
  const buyerAppearances = new Map<string, number>();

  for (const pt of slice) {
    const s = pt.summary;
    cumNetTop5Flow += s.netTop5FlowValue;
    sumNas += s.metrics.nas;
    sumDrs += s.metrics.drs;
    sumBsi += s.metrics.bsi;
    sumTurn += s.totalValue;
    for (const tb of s.topBuyBrokers) {
      buyerAppearances.set(tb.brokerId, (buyerAppearances.get(tb.brokerId) ?? 0) + 1);
    }
  }

  const avgNas = round1(sumNas / n);
  const avgDrs = round1(sumDrs / n);
  const avgBsi = round1(sumBsi / n);
  const avgTurnover = round2(sumTurn / n);

  // Price return purely across trading sessions present in slice
  const firstRef =
    slice[0].eodRow?.prev_close && slice[0].eodRow.prev_close > 0
      ? slice[0].eodRow.prev_close
      : slice[0].eodRow?.close ?? slice[0].summary.ltp;
  const lastPrice = slice[n - 1].eodRow?.close ?? slice[n - 1].summary.ltp;
  const priceReturnPct =
    firstRef && firstRef > 0 && lastPrice && lastPrice > 0
      ? round2(((lastPrice - firstRef) / firstRef) * 100)
      : null;

  // Consecutive sessions streaks from newest backwards
  let accumStreakSessions = 0;
  for (let i = n - 1; i >= 0; i--) {
    const m = slice[i].summary.metrics;
    if (m.nas >= config.accumMinNas && m.bsi >= config.accumMinBsi) {
      accumStreakSessions++;
    } else {
      break;
    }
  }

  let distStreakSessions = 0;
  for (let i = n - 1; i >= 0; i--) {
    const m = slice[i].summary.metrics;
    if (m.drs >= config.distMinDrs && m.bsi <= config.distMaxBsi) {
      distStreakSessions++;
    } else {
      break;
    }
  }

  // Half-window comparison for acceleration & participation delta
  let accumAcceleration = 0;
  let distAcceleration = 0;
  let buyerParticipationDelta: number | null = null;
  let sellerParticipationDelta: number | null = null;

  if (n >= 2) {
    const split = Math.max(1, Math.floor(n / 2));
    const prior = slice.slice(0, n - split);
    const recent = slice.slice(n - split);

    const priorNas = mean(prior.map((p) => p.summary.metrics.nas));
    const recentNas = mean(recent.map((p) => p.summary.metrics.nas));
    const priorDrs = mean(prior.map((p) => p.summary.metrics.drs));
    const recentDrs = mean(recent.map((p) => p.summary.metrics.drs));
    const priorFlow = mean(prior.map((p) => p.summary.netTop5FlowValue / Math.max(p.summary.totalValue, 1)));
    const recentFlow = mean(recent.map((p) => p.summary.netTop5FlowValue / Math.max(p.summary.totalValue, 1)));

    accumAcceleration = round1(
      clip((recentNas - priorNas) * 2.2 + (recentFlow - priorFlow) * 35, -100, 100)
    );
    distAcceleration = round1(
      clip((recentDrs - priorDrs) * 2.2 + (priorFlow - recentFlow) * 35, -100, 100)
    );
    buyerParticipationDelta = round1(
      mean(recent.map((p) => p.summary.activeBuyBrokers)) -
        mean(prior.map((p) => p.summary.activeBuyBrokers))
    );
    sellerParticipationDelta = round1(
      mean(recent.map((p) => p.summary.activeSellBrokers)) -
        mean(prior.map((p) => p.summary.activeSellBrokers))
    );
  }

  const repeatMin = Math.max(2, Math.ceil(n * 0.5));
  const repeatedBrokerCount = Array.from(buyerAppearances.values()).filter((c) => c >= repeatMin).length;

  const accumDespiteSideways =
    avgNas >= config.accumMinNas &&
    cumNetTop5Flow > 0 &&
    priceReturnPct !== null &&
    Math.abs(priceReturnPct) <= config.sidewaysMaxAbsReturnPct;

  const distDespiteRisingPrice =
    avgDrs >= config.distMinDrs &&
    priceReturnPct !== null &&
    priceReturnPct >= config.risingMinReturnPct;

  return {
    windowSessions: windowSize,
    sessionsAvailable: n,
    cumNetTop5Flow: round2(cumNetTop5Flow),
    avgNas,
    avgDrs,
    avgBsi,
    avgTurnover,
    priceReturnPct,
    accumStreakSessions,
    distStreakSessions,
    accumAcceleration,
    distAcceleration,
    repeatedBrokerCount,
    buyerParticipationDelta,
    sellerParticipationDelta,
    accumDespiteSideways,
    distDespiteRisingPrice,
  };
}

export interface Phase2ComputedUniverse {
  tradingDate: string;
  availableDates: string[];
  sessionsAnalyzed: number;
  sessions: OrderedFloorSheetSessionData[];
  config: Phase2DetectionConfig;
  stocks: Phase2StockAnalysisRow[];
  stockBySymbol: Map<string, Phase2StockAnalysisRow>;
}

const phase2UniverseMemoByStore = new WeakMap<
  FloorSheetStore,
  Map<string, Phase2ComputedUniverse | null>
>();

export function buildPhase2StockUniverse(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  date?: string;
  configOverrides?: Partial<Phase2DetectionConfig>;
}): Phase2ComputedUniverse | null {
  const config = sanitizePhase2Config(params.configOverrides);
  const availDates = params.floorSheetStore.getAvailableDates();
  const marketDates = params.marketStore.getDates();
  const marketLatest = marketDates.length > 0 ? marketDates[marketDates.length - 1] : '';
  const memoKey = `${params.floorSheetStore.cacheVersion}|${availDates.join(',')}|${marketDates.length}|${marketLatest}|${params.date ?? ''}|${JSON.stringify(config)}`;

  let storeMap = phase2UniverseMemoByStore.get(params.floorSheetStore);
  if (!storeMap) {
    storeMap = new Map();
    phase2UniverseMemoByStore.set(params.floorSheetStore, storeMap);
  }
  if (storeMap.has(memoKey)) {
    return storeMap.get(memoKey) ?? null;
  }

  const loaded = loadOrderedFloorSheetSessions({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    targetDate: params.date,
    maxSessions: 20,
  });
  if (!loaded || loaded.sessions.length === 0) {
    if (storeMap.size >= 8) storeMap.clear();
    storeMap.set(memoKey, null);
    return null;
  }

  const latestSession = loaded.sessions[loaded.sessions.length - 1];
  const tradingDate = latestSession.tradingDate;

  // Batch-load recent 45 EOD sessions in ONE SQLite pass for all symbols & dates
  const marketWindow = params.marketStore.repo.getRecentWindowPrices(tradingDate, 45, false);
  const eodMapByDate = new Map<string, Map<string, PriceRow>>();
  for (const [d, rows] of marketWindow.byDate.entries()) {
    eodMapByDate.set(d, new Map(rows.map((r) => [r.symbol.toUpperCase(), r])));
  }

  // Collect per-symbol timeline up to 20 sessions using precomputed brokerPositions (zero raw contracts)
  const pointsBySymbol = new Map<string, StockSessionPoint[]>();
  for (const sess of loaded.sessions) {
    const eodMap = eodMapByDate.get(sess.tradingDate) ?? new Map<string, PriceRow>();

    const brokerNetBySym = new Map<string, Map<string, number>>();
    const brokerTurnBySym = new Map<string, Map<string, number>>();
    for (const b of sess.brokerPositions) {
      for (const p of b.positions) {
        let netM = brokerNetBySym.get(p.symbol);
        if (!netM) {
          netM = new Map();
          brokerNetBySym.set(p.symbol, netM);
        }
        netM.set(b.brokerId, p.netValue);

        let turnM = brokerTurnBySym.get(p.symbol);
        if (!turnM) {
          turnM = new Map();
          brokerTurnBySym.set(p.symbol, turnM);
        }
        turnM.set(b.brokerId, p.buyValue + p.sellValue);
      }
    }

    for (const row of sess.stocks) {
      const scCount = row.matchingStats?.selfMatchTxCount ?? 0;
      const totCount = row.txCount;
      const arr = pointsBySymbol.get(row.symbol) ?? [];
      arr.push({
        date: sess.tradingDate,
        summary: row,
        eodRow: eodMap.get(row.symbol) ?? null,
        selfCrossRatio: totCount > 0 ? scCount / totCount : 0,
        brokerNetByBroker: brokerNetBySym.get(row.symbol) ?? new Map(),
        brokerTurnByBroker: brokerTurnBySym.get(row.symbol) ?? new Map(),
      });
      pointsBySymbol.set(row.symbol, arr);
    }
  }

  const analyzed: Phase2StockAnalysisRow[] = [];
  const stockBySymbol = new Map<string, Phase2StockAnalysisRow>();

  for (const latestSummary of latestSession.stocks) {
    const symbol = latestSummary.symbol;
    const pts = pointsBySymbol.get(symbol) ?? [];
    if (pts.length === 0) continue;

    const windows = {} as Record<Phase2WindowSize, WindowFlowSummary>;
    for (const w of PHASE2_WINDOW_SIZES) {
      windows[w] = buildWindowFlowSummary({ points: pts, windowSize: w, config });
    }

    const w2 = windows[2];
    const w3 = windows[3];
    const w5 = windows[5];
    const w10 = windows[10];

    const eodHist = (marketWindow.bySymbol.get(symbol) ?? []).slice(-30);
    const latestEod = eodHist[eodHist.length - 1] ?? null;
    const ltp = latestSummary.ltp ?? latestEod?.ltp ?? latestEod?.close ?? null;
    const changePct = latestSummary.changePct ?? latestEod?.diff_pct ?? null;

    const prevEodSlice = eodHist.length >= 2 ? eodHist.slice(0, -1).slice(-20) : eodHist;
    const resistanceLevel =
      prevEodSlice.length >= 3 ? round2(Math.max(...prevEodSlice.map((r) => r.high))) : null;
    const supportLevel =
      prevEodSlice.length >= 3 ? round2(Math.min(...prevEodSlice.map((r) => r.low))) : null;

    const distToResistancePct =
      resistanceLevel && resistanceLevel > 0 && ltp && ltp > 0
        ? round2(((resistanceLevel - ltp) / resistanceLevel) * 100)
        : null;

    const avgVol20 =
      prevEodSlice.length >= 3 ? mean(prevEodSlice.map((r) => r.volume)) : latestSummary.totalQty;
    const volRatio20d = avgVol20 > 0 ? latestSummary.totalQty / avgVol20 : 1;

    // Volatility compression factor (recent 3d vs 20d avg range)
    const rangePcts = prevEodSlice.map((r) =>
      r.close > 0 ? ((r.high - r.low) / r.close) * 100 : 2
    );
    const avgRange20 = rangePcts.length > 0 ? mean(rangePcts) : 2.5;
    const recentRange3 = rangePcts.slice(-3).length > 0 ? mean(rangePcts.slice(-3)) : avgRange20;
    const compressionScore = clip((1 - recentRange3 / Math.max(avgRange20, 0.5)) * 120 + 40, 0, 100);

    // Module 2 stock-level Broker Rotation & Consistency across sessions
    let stockBrokerRotationIndex = 20;
    let flippedBuyToSellCount = 0;
    let flippedSellToBuyCount = 0;
    let brokerConsistencyScore = 40;

    if (pts.length >= 2) {
      const split = Math.max(1, Math.floor(pts.length / 2));
      const priorPts = pts.slice(0, pts.length - split);
      const recentPts = pts.slice(pts.length - split);

      const priorBrokerNet = new Map<string, number>();
      const recentBrokerNet = new Map<string, number>();
      const brokerPresence = new Map<string, { buySessions: number; sellSessions: number }>();

      for (const p of priorPts) {
        for (const [b, v] of p.brokerNetByBroker.entries()) {
          priorBrokerNet.set(b, (priorBrokerNet.get(b) ?? 0) + v);
        }
      }
      for (const p of recentPts) {
        for (const [b, v] of p.brokerNetByBroker.entries()) {
          recentBrokerNet.set(b, (recentBrokerNet.get(b) ?? 0) + v);
        }
      }
      for (const p of pts) {
        for (const [b, v] of p.brokerNetByBroker.entries()) {
          const cur = brokerPresence.get(b) ?? { buySessions: 0, sellSessions: 0 };
          if (v > 50_000) cur.buySessions++;
          else if (v < -50_000) cur.sellSessions++;
          brokerPresence.set(b, cur);
        }
      }

      const allBrokers = new Set([...priorBrokerNet.keys(), ...recentBrokerNet.keys()]);
      let rotationFlowSum = 0;
      for (const b of allBrokers) {
        const pv = priorBrokerNet.get(b) ?? 0;
        const rv = recentBrokerNet.get(b) ?? 0;
        if (pv < -150_000 && rv > 150_000) {
          flippedSellToBuyCount++;
          rotationFlowSum += rv - pv;
        } else if (pv > 150_000 && rv < -150_000) {
          flippedBuyToSellCount++;
          rotationFlowSum += pv - rv;
        }
      }

      const normRotFlow =
        latestSummary.totalValue > 0 ? rotationFlowSum / (latestSummary.totalValue * Math.max(1, split)) : 0;
      stockBrokerRotationIndex = round1(
        clip((flippedSellToBuyCount + flippedBuyToSellCount) * 14 + normRotFlow * 32, 0, 100)
      );

      const consistentBuyers = Array.from(brokerPresence.values()).filter(
        (x) => x.buySessions >= Math.max(2, Math.ceil(pts.length * 0.5)) && x.sellSessions <= 1
      ).length;
      const top5BuyerConsistency = latestSummary.topBuyBrokers.filter((tb) => {
        const pres = brokerPresence.get(tb.brokerId);
        return pres && pres.buySessions >= Math.max(2, Math.ceil(pts.length * 0.5));
      }).length;
      brokerConsistencyScore = round1(
        clip((consistentBuyers / 4) * 55 + (top5BuyerConsistency / 5) * 45, 0, 100)
      );
    } else {
      // Single session conservative baseline
      brokerConsistencyScore = round1(clip(latestSummary.metrics.nas * 0.6, 0, 75));
      stockBrokerRotationIndex = round1(clip(Math.abs(latestSummary.metrics.bsi) * 0.35, 0, 55));
    }

    // 1. continuousAccumIndex (0..100)
    const positiveSessShare =
      (pts.slice(-5).filter((p) => p.summary.metrics.nas >= config.accumMinNas).length /
        Math.max(1, Math.min(pts.length, 5))) *
      100;
    const streakBoost = clip((w5.accumStreakSessions / 5) * 100, 0, 100);
    const repeatBuyerScore = clip((w5.repeatedBrokerCount / 4) * 100, 0, 100);
    const continuousAccumIndex = round1(
      clip(
        0.45 * w5.avgNas + 0.25 * streakBoost + 0.15 * repeatBuyerScore + 0.15 * positiveSessShare,
        0,
        100
      )
    );

    // 2. continuousDistIndex (0..100)
    const distSessShare =
      (pts.slice(-5).filter((p) => p.summary.metrics.drs >= config.distMinDrs).length /
        Math.max(1, Math.min(pts.length, 5))) *
      100;
    const distStreakBoost = clip((w5.distStreakSessions / 5) * 100, 0, 100);
    const negFlowShare =
      latestSummary.totalValue > 0 && w5.cumNetTop5Flow < 0
        ? clip((-w5.cumNetTop5Flow / Math.max(w5.avgTurnover * Math.min(pts.length, 5), 1)) * 200, 0, 100)
        : 0;
    const continuousDistIndex = round1(
      clip(
        0.45 * w5.avgDrs + 0.25 * distStreakBoost + 0.15 * distSessShare + 0.15 * negFlowShare,
        0,
        100
      )
    );

    // 4. accumAcceleration (-100..+100)
    const accumAcceleration = w5.accumAcceleration;

    // 5. Supply Absorption & Seller Exhaustion (Module 5)
    const latestPt = pts[pts.length - 1];
    const closePos =
      latestEod && latestEod.high > latestEod.low
        ? clip(((latestEod.close - latestEod.low) / (latestEod.high - latestEod.low)) * 100, 0, 100)
        : changePct !== null
          ? clip(50 + changePct * 6, 0, 100)
          : 50;

    // Selling intensity: high turnover + heavy gross seller value
    const sellingIntensity = round1(
      clip(
        (volRatio20d >= 1.2 ? 40 : volRatio20d * 30) +
          (latestSummary.activeSellBrokers >= 6 ? 30 : latestSummary.activeSellBrokers * 5) +
          (latestSummary.grossDistributingBrokersValue > 0 ? 30 : 10),
        0,
        100
      )
    );
    const buyingParticipation = round1(
      clip(latestSummary.concentration.top5BuyerPct * 0.7 + (latestSummary.metrics.bsi > 0 ? latestSummary.metrics.bsi * 0.45 : 0), 0, 100)
    );
    const priceResilience = round1(
      clip(
        (changePct !== null && changePct >= -1.2 ? 45 + clip(changePct * 5, -15, 25) : 15) +
          closePos * 0.4,
        0,
        100
      )
    );

    // Check manipulation / illiquidity guard explicitly
    const selfCrossHigh = latestPt.selfCrossRatio >= 0.15;
    const illiquid = latestSummary.totalValue < config.minTurnoverNpr;
    const extremeNarrowBook =
      latestSummary.activeBuyBrokers <= 2 && latestSummary.concentration.top5BuyerPct >= 92;
    const manipulationOrIlliquidityRisk = selfCrossHigh || illiquid || extremeNarrowBook;

    const rawAbsorption =
      0.35 * sellingIntensity + 0.35 * priceResilience + 0.3 * buyingParticipation;
    const supplyAbsorptionIndex = round1(
      clip(
        (changePct !== null && changePct < -3.0 ? rawAbsorption * 0.55 : rawAbsorption) -
          (manipulationOrIlliquidityRisk ? 35 : 0),
        0,
        100
      )
    );

    const decliningSellingParticipation =
      (w5.sellerParticipationDelta !== null && w5.sellerParticipationDelta < -1) ||
      (pts.length >= 2 &&
        pts[pts.length - 1].summary.concentration.top5SellerPct <
          pts[pts.length - 2].summary.concentration.top5SellerPct - 4);
    const subsequentPriceConfirmed =
      (changePct !== null && changePct > 0.3 && closePos >= 58) ||
      (pts.length >= 2 &&
        pts[pts.length - 2].summary.metrics.drs >= 58 &&
        (changePct ?? 0) >= 0);

    const sellerDropScore =
      w5.sellerParticipationDelta !== null
        ? clip(-w5.sellerParticipationDelta * 12 + 30, 0, 100)
        : decliningSellingParticipation
          ? 65
          : 25;
    const sellerExhaustionIndex = round1(
      clip(
        (0.35 * sellerDropScore +
          0.35 * priceResilience +
          0.3 * (subsequentPriceConfirmed ? 82 : 35)) -
          (manipulationOrIlliquidityRisk ? 28 : 0),
        0,
        100
      )
    );

    const absorptionNotes: string[] = [];
    if (manipulationOrIlliquidityRisk) {
      if (illiquid) absorptionNotes.push(`Thin turnover Rs ${(latestSummary.totalValue / 1e5).toFixed(2)}L (< Rs ${(config.minTurnoverNpr / 1e5).toFixed(1)}L floor) can exaggerate absorption ratios.`);
      if (selfCrossHigh) absorptionNotes.push(`High same-broker self-crosses (${Math.round(latestPt.selfCrossRatio * 100)}% of contracts) warn against relying on absorption as genuine external demand.`);
      if (extremeNarrowBook) absorptionNotes.push(`Only ${latestSummary.activeBuyBrokers} buying broker(s) present — illiquidity/concentration risk.`);
    } else if (supplyAbsorptionIndex >= 62) {
      absorptionNotes.push(
        `Heavy supply (${latestSummary.activeSellBrokers} selling brokers) absorbed cleanly with ${priceResilience.toFixed(0)}/100 price resilience and Top 5 Buyer share ${latestSummary.concentration.top5BuyerPct.toFixed(1)}%.`
      );
    }

    const genuineAbsorption =
      !manipulationOrIlliquidityRisk &&
      supplyAbsorptionIndex >= config.alertMinAbsorptionIndex &&
      priceResilience >= 55 &&
      latestSummary.metrics.bsi >= 4;

    const absorption: AbsorptionAssessment = {
      active: supplyAbsorptionIndex >= config.alertMinAbsorptionIndex || sellerExhaustionIndex >= config.alertMinExhaustionIndex,
      genuineAbsorption,
      manipulationOrIlliquidityRisk,
      sellingIntensity,
      buyingParticipation,
      priceResilience,
      sellerConcentrationPct: latestSummary.concentration.top5SellerPct,
      decliningSellingParticipation,
      subsequentPriceConfirmed,
      notes: absorptionNotes,
    };

    // 8. accumDivergence & 9. distDivergence
    const ret5 = w5.priceReturnPct ?? changePct ?? 0;
    const accumDivergence = round1(
      w5.avgNas >= 54 && w5.cumNetTop5Flow > 0 && ret5 <= config.sidewaysMaxAbsReturnPct
        ? clip(
            (w5.avgNas - 45) * 1.4 +
              clip((config.sidewaysMaxAbsReturnPct - ret5) * 8, 0, 35) +
              (w5.accumDespiteSideways ? 18 : 0),
            0,
            100
          )
        : clip((w5.avgNas - 50) * 0.6, 0, 35)
    );

    const distDivergence = round1(
      (w5.avgDrs >= 54 || w5.avgBsi <= -6) && ret5 >= 0.8
        ? clip(
            (w5.avgDrs - 45) * 1.3 +
              clip(ret5 * 6, 0, 30) +
              (w5.distDespiteRisingPrice ? 20 : 0) +
              (w5.buyerParticipationDelta !== null && w5.buyerParticipationDelta < 0 ? 12 : 0),
            0,
            100
          )
        : clip((w5.avgDrs - 50) * 0.6, 0, 35)
    );

    // 10. breakoutReadinessScore (0..100)
    const resistanceProxScore =
      distToResistancePct === null
        ? 45
        : distToResistancePct <= 0 && distToResistancePct >= -4
          ? 92 // fresh breakout above resistance
          : distToResistancePct > 0 && distToResistancePct <= 4
            ? 88 - distToResistancePct * 5
            : distToResistancePct > 4 && distToResistancePct <= 10
              ? 65 - (distToResistancePct - 4) * 5
              : 25;
    const volTriggerScore = clip(volRatio20d * 42, 10, 100);
    const accelPosScore = clip(50 + accumAcceleration * 0.6, 0, 100);

    const breakoutReadinessScore = round1(
      clip(
        0.3 * continuousAccumIndex +
          0.25 * (0.6 * resistanceProxScore + 0.4 * compressionScore) +
          0.25 * accelPosScore +
          0.2 * volTriggerScore -
          (manipulationOrIlliquidityRisk ? 18 : 0),
        0,
        100
      )
    );

    // Module 4: Dump & Distribution Detector (all 8 criteria)
    const dumpReasons: string[] = [];
    const dumpEvidence: string[] = [];

    if (w5.distStreakSessions >= 2 || w5.avgDrs >= config.distMinDrs) {
      dumpReasons.push('Persistent net selling');
      dumpEvidence.push(`${w5.distStreakSessions} session dist streak; 5S avg DRS ${w5.avgDrs.toFixed(1)}`);
    }
    const topSellRep = latestSummary.topSellBrokers[0];
    if (
      latestSummary.concentration.top5SellerPct >= config.unusualSellConcPct ||
      (topSellRep && topSellRep.sharePct >= 25)
    ) {
      dumpReasons.push('Large concentrated/repeated selling');
      dumpEvidence.push(
        `Top 5 Sellers ${latestSummary.concentration.top5SellerPct.toFixed(1)}% (Top seller #${topSellRep?.brokerId ?? '—'} at ${topSellRep?.sharePct.toFixed(1) ?? 0}%)`
      );
    }
    if (
      latestSummary.concentration.sellerHHI >= 1800 ||
      (pts.length >= 2 &&
        latestSummary.concentration.top5SellerPct -
          pts[pts.length - 2].summary.concentration.top5SellerPct >=
          10)
    ) {
      dumpReasons.push('Increasing distribution concentration');
      dumpEvidence.push(`Seller HHI ${latestSummary.concentration.sellerHHI}`);
    }
    if (flippedBuyToSellCount >= 1) {
      dumpReasons.push('Previously active buyers becoming sellers');
      dumpEvidence.push(`${flippedBuyToSellCount} broker(s) flipped Buyer → Seller on ${symbol}`);
    }
    if (w5.distDespiteRisingPrice || distDivergence >= 62) {
      dumpReasons.push('Rising price with negative broker flow');
      dumpEvidence.push(`Return ${ret5 >= 0 ? '+' : ''}${ret5.toFixed(1)}% vs negative BSI ${w5.avgBsi.toFixed(1)}`);
    }
    if (volRatio20d >= 1.35 && closePos <= 35 && (changePct ?? 0) <= 0.5 && latestSummary.metrics.bsi <= 0) {
      dumpReasons.push('Weak price response despite heavy turnover');
      dumpEvidence.push(`Volume ${volRatio20d.toFixed(1)}x avg but closed in lower ${closePos.toFixed(0)}% of day range`);
    }
    if (supportLevel && ltp && ltp <= supportLevel * 1.01 && (changePct ?? 0) < -1.0 && latestSummary.metrics.drs >= 58) {
      dumpReasons.push('Support breakdown with increasing selling');
      dumpEvidence.push(`LTP Rs ${ltp.toFixed(1)} testing/breaking 20D support Rs ${supportLevel.toFixed(1)}`);
    }
    if (w5.buyerParticipationDelta !== null && w5.buyerParticipationDelta <= -2.5 && latestSummary.metrics.bsi <= -12) {
      dumpReasons.push('Sudden deterioration in buyer broker participation');
      dumpEvidence.push(`Active buying brokers dropped ${w5.buyerParticipationDelta.toFixed(1)}`);
    }

    const dumpScoreBoost = clip(dumpReasons.length * 10, 0, 40);
    const dumpProbabilityScore = round1(
      clip(
        0.35 * continuousDistIndex +
          0.25 * distDivergence +
          0.2 * latestSummary.concentration.top5SellerPct +
          0.2 * clip(dumpScoreBoost * 2.4, 0, 100),
        0,
        100
      )
    );

    const dumpSeverity: DumpAlertInfo['severity'] =
      dumpReasons.length >= 4 || dumpProbabilityScore >= 75
        ? 'Critical'
        : dumpReasons.length >= 3 || dumpProbabilityScore >= 64
          ? 'High'
          : dumpReasons.length >= 2 && dumpProbabilityScore >= 52
            ? 'Moderate'
            : 'None';

    const dumpAlert: DumpAlertInfo = {
      active: dumpSeverity !== 'None',
      severity: dumpSeverity,
      reasons: dumpReasons,
      evidence: dumpEvidence,
    };

    // Module 3: Early Accumulation & Breakout Stage
    let earlyBreakoutStage: EarlyBreakoutStage = 'None';
    let earlyEntryRiskNote: string | null = null;
    if (
      breakoutReadinessScore >= config.alertMinBreakoutReadiness &&
      continuousAccumIndex >= 58 &&
      (distToResistancePct === null || distToResistancePct <= 5.5) &&
      !dumpAlert.active
    ) {
      earlyBreakoutStage = 'Breakout Ready';
      if (distToResistancePct !== null && distToResistancePct > 0.2) {
        earlyEntryRiskNote = `Pre-breakout proximity (${distToResistancePct.toFixed(1)}% below Rs ${resistanceLevel?.toFixed(1)}): overhead supply rejection risk remains until close clears resistance on >= 1.3x volume.`;
      }
    } else if (
      (w5.accumStreakSessions >= 2 || continuousAccumIndex >= 58) &&
      latestSummary.metrics.pvbc >= 55 &&
      !dumpAlert.active
    ) {
      earlyBreakoutStage = 'Confirmed Accumulation';
    } else if (
      (continuousAccumIndex >= 50 || supplyAbsorptionIndex >= 58) &&
      latestSummary.metrics.bsi >= 4 &&
      !dumpAlert.active
    ) {
      earlyBreakoutStage = 'Early Accumulation';
      earlyEntryRiskNote =
        'Early-entry risk: accumulation is still building beneath resistance without breakout confirmation yet; false-start drawdowns can occur if broker flow stalls.';
    }

    // 12. opportunityQualityScore (0..100) — non-redundant composite minus distribution & illiquidity risk
    const liqBonus =
      latestSummary.totalValue >= 20_000_000
        ? 100
        : latestSummary.totalValue >= config.minTurnoverNpr
          ? 70
          : 25;
    const rawOpp =
      0.24 * continuousAccumIndex +
      0.22 * breakoutReadinessScore +
      0.18 * supplyAbsorptionIndex +
      0.16 * brokerConsistencyScore +
      0.1 * accumDivergence +
      0.1 * liqBonus -
      0.22 * Math.max(0, continuousDistIndex - 45) -
      0.15 * Math.max(0, dumpProbabilityScore - 50) -
      (manipulationOrIlliquidityRisk ? 20 : 0);
    const opportunityQualityScore = round1(clip(rawOpp, 0, 100));

    const metrics12: Phase2StockMetrics12 = {
      continuousAccumIndex,
      continuousDistIndex,
      brokerRotationIndex: stockBrokerRotationIndex,
      accumAcceleration,
      sellerExhaustionIndex,
      supplyAbsorptionIndex,
      brokerConsistencyScore,
      accumDivergence,
      distDivergence,
      breakoutReadinessScore,
      dumpProbabilityScore,
      opportunityQualityScore,
    };

    // Classify Radar categories
    const matchedCategories: RadarCategoryTag[] = [];
    if (continuousAccumIndex >= 58 && latestSummary.totalValue >= config.minTurnoverNpr) {
      matchedCategories.push('Top Accumulation');
    }
    if (continuousDistIndex >= 58 || dumpAlert.active) {
      matchedCategories.push('Top Distribution Risk');
    }
    if (w5.accumStreakSessions >= 2 || (w3.avgNas >= config.accumMinNas && w3.cumNetTop5Flow > 0)) {
      matchedCategories.push('Continuous Buying');
    }
    if (w5.distStreakSessions >= 2 || (w3.avgDrs >= config.distMinDrs && w3.cumNetTop5Flow < 0)) {
      matchedCategories.push('Continuous Selling');
    }
    if (stockBrokerRotationIndex >= config.alertMinBrokerRotationIndex || flippedSellToBuyCount >= 1) {
      matchedCategories.push('Broker Rotation');
    }
    if (earlyBreakoutStage === 'Breakout Ready' || earlyBreakoutStage === 'Confirmed Accumulation') {
      matchedCategories.push('Early Breakout');
    }
    if (genuineAbsorption || supplyAbsorptionIndex >= config.alertMinAbsorptionIndex) {
      matchedCategories.push('Supply Absorption');
    }
    if (sellerExhaustionIndex >= config.alertMinExhaustionIndex) {
      matchedCategories.push('Seller Exhaustion');
    }
    if (
      latestSummary.metrics.uas >= 62 ||
      latestSummary.concentration.top5BuyerPct >= config.unusualBuyConcPct ||
      latestSummary.concentration.top5SellerPct >= config.unusualSellConcPct
    ) {
      matchedCategories.push('Unusual Activity');
    }

    // Also include Pattern Match placeholder updated if Pattern DNA batch detects matches; also check w10 reference gracefully
    void w2;
    void w10;

    const row: Phase2StockAnalysisRow = {
      symbol,
      companyName: latestSummary.companyName,
      sector: latestSummary.sector,
      tradingDate,
      ltp,
      changePct,
      totalValue: latestSummary.totalValue,
      totalQty: latestSummary.totalQty,
      txCount: latestSummary.txCount,
      sessionSummary: latestSummary,
      metrics12,
      windows,
      accumStreakSessions: w20StreakSafe(windows[20], windows[5], 'accum'),
      distStreakSessions: w20StreakSafe(windows[20], windows[5], 'dist'),
      earlyBreakoutStage,
      earlyEntryRiskNote,
      resistanceLevel,
      supportLevel,
      distToResistancePct,
      dumpAlert,
      absorption,
      matchedCategories,
      patternMatchCount: 0,
      patternMedian5dPct: null,
    };

    analyzed.push(row);
    stockBySymbol.set(symbol, row);
  }

  analyzed.sort(
    (a, b) =>
      b.metrics12.opportunityQualityScore - a.metrics12.opportunityQualityScore ||
      b.totalValue - a.totalValue
  );

  const out: Phase2ComputedUniverse = {
    tradingDate,
    availableDates: loaded.availableDates,
    sessionsAnalyzed: loaded.sessions.length,
    sessions: loaded.sessions,
    config,
    stocks: analyzed,
    stockBySymbol,
  };
  if (storeMap.size >= 8) storeMap.clear();
  storeMap.set(memoKey, out);
  return out;
}

function w20StreakSafe(
  w20: WindowFlowSummary,
  w5: WindowFlowSummary,
  kind: 'accum' | 'dist'
): number {
  return kind === 'accum'
    ? Math.max(w20.accumStreakSessions, w5.accumStreakSessions)
    : Math.max(w20.distStreakSessions, w5.distStreakSessions);
}
