import type { BrokerClassificationConfig } from '../../src/types/floorSheet.ts';
import type {
  BrokerFingerprintProfile,
  BrokerRotationTimelinePoint,
  BrokerStockPreference,
  MarketWidePhase2Intelligence,
  MarketWideSectorRotationRow,
  Phase2DetectionConfig,
} from '../../src/types/phase2.ts';
import type { MarketStore } from '../marketStore.ts';
import { loadOrderedFloorSheetSessions } from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';
import {
  buildPhase2StockUniverse,
  sanitizePhase2Config,
} from './phase2ConfigAndMetrics.ts';

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export const BROKER_CLIENT_DISCLAIMER =
  'Floor sheet fingerprints measure public NEPSE broker-code activity only and never infer or claim knowledge of underlying client identities or actual beneficial holdings.';

export function buildBrokerFingerprints(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  targetDate?: string;
  brokerId?: string;
  brokerConfig?: Partial<BrokerClassificationConfig>;
  maxSessions?: number;
}): {
  tradingDate: string | null;
  availableDates: string[];
  sessionsAnalyzed: number;
  profiles: BrokerFingerprintProfile[];
} {
  const loaded = loadOrderedFloorSheetSessions({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    targetDate: params.targetDate,
    maxSessions: params.maxSessions ?? 20,
    brokerConfig: params.brokerConfig,
  });

  if (!loaded || loaded.sessions.length === 0) {
    return {
      tradingDate: null,
      availableDates: params.floorSheetStore.getAvailableDates(),
      sessionsAnalyzed: 0,
      profiles: [],
    };
  }

  const totalSessions = loaded.sessions.length;
  const cleanFilterId = params.brokerId
    ? params.brokerId.trim().replace(/^0+/, '') || params.brokerId.trim()
    : null;

  const allDatesInMarket = params.marketStore.getDates();

  interface BrokerSessionRec {
    date: string;
    buyVal: number;
    sellVal: number;
    netVal: number;
    turnover: number;
    isAccum: boolean;
    isDist: boolean;
    topBoughtSym: string | null;
    topSoldSym: string | null;
  }

  const perBrokerSessions = new Map<string, BrokerSessionRec[]>();
  const perBrokerStocks = new Map<
    string,
    Map<
      string,
      {
        sessions: number;
        buyValue: number;
        sellValue: number;
        netBuySessions: number;
        netSellSessions: number;
      }
    >
  >();

  for (const sess of loaded.sessions) {
    const rowById = new Map(sess.brokers.map((b) => [b.brokerId, b]));

    for (const acc of sess.brokerPositions) {
      const bId = acc.brokerId;
      if (cleanFilterId && bId !== cleanFilterId) continue;

      const row = rowById.get(bId);
      const netVal = acc.buyValue - acc.sellValue;
      const turnover = acc.buyValue + acc.sellValue;
      const isAccum =
        row !== undefined
          ? row.classification === 'Strong Accumulation' ||
            row.classification === 'Moderate Accumulation'
          : turnover > 0 && netVal / turnover >= 0.08;
      const isDist =
        row !== undefined
          ? row.classification === 'Strong Distribution' ||
            row.classification === 'Moderate Distribution'
          : turnover > 0 && netVal / turnover <= -0.08;

      let topBoughtSym: string | null = null;
      let maxBuyNet = 0;
      let topSoldSym: string | null = null;
      let minSellNet = 0;

      let symMap = perBrokerStocks.get(bId);
      if (!symMap) {
        symMap = new Map();
        perBrokerStocks.set(bId, symMap);
      }

      for (const st of acc.positions) {
        const sym = st.symbol;
        const symNet = st.buyValue - st.sellValue;
        const cur = symMap.get(sym) ?? {
          sessions: 0,
          buyValue: 0,
          sellValue: 0,
          netBuySessions: 0,
          netSellSessions: 0,
        };
        cur.sessions += 1;
        cur.buyValue += st.buyValue;
        cur.sellValue += st.sellValue;
        if (symNet > 50_000) cur.netBuySessions += 1;
        else if (symNet < -50_000) cur.netSellSessions += 1;
        symMap.set(sym, cur);

        if (symNet > maxBuyNet) {
          maxBuyNet = symNet;
          topBoughtSym = sym;
        }
        if (symNet < minSellNet) {
          minSellNet = symNet;
          topSoldSym = sym;
        }
      }

      const arr = perBrokerSessions.get(bId) ?? [];
      arr.push({
        date: sess.tradingDate,
        buyVal: acc.buyValue,
        sellVal: acc.sellValue,
        netVal,
        turnover,
        isAccum,
        isDist,
        topBoughtSym,
        topSoldSym,
      });
      perBrokerSessions.set(bId, arr);
    }
  }

  // Batch-load recent window from SQLite for causal forward 5D return lookups
  const marketWindow = params.marketStore.repo.getRecentWindowPrices(
    loaded.targetDate,
    Math.max(40, totalSessions + 15),
    false
  );
  const priceBySymDate = new Map<string, Map<string, number>>();
  for (const [sym, rows] of marketWindow.bySymbol.entries()) {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.date, r.close);
    priceBySymDate.set(sym, m);
  }

  // Forward 5D return lookup helper strictly from MarketStore dates <= targetDate
  const forward5dReturn = (symbol: string, entryDate: string): number | null => {
    const idx = allDatesInMarket.indexOf(entryDate);
    if (idx === -1 || idx + 5 >= allDatesInMarket.length) return null;
    const exitDate = allDatesInMarket[idx + 5];
    if (exitDate > loaded.targetDate) return null;
    const symMap = priceBySymDate.get(symbol);
    const entryClose = symMap?.get(entryDate);
    const exitClose = symMap?.get(exitDate);
    if (entryClose !== undefined && exitClose !== undefined) {
      if (entryClose <= 0 || exitClose <= 0) return null;
      return round2(((exitClose - entryClose) / entryClose) * 100);
    }
    const hist = params.marketStore.getSymbolHistory(symbol, exitDate, 10);
    const entryRow = hist.find((r) => r.date === entryDate);
    const exitRow = hist.find((r) => r.date === exitDate);
    if (!entryRow || !exitRow || entryRow.close <= 0 || exitRow.close <= 0) return null;
    return round2(((exitRow.close - entryRow.close) / entryRow.close) * 100);
  };

  const profiles: BrokerFingerprintProfile[] = [];

  for (const [bId, recs] of perBrokerSessions.entries()) {
    const sessionsObserved = recs.length;
    if (sessionsObserved === 0) continue;

    const accumCount = recs.filter((r) => r.isAccum).length;
    const distCount = recs.filter((r) => r.isDist).length;
    const accumFreqPct = round1((accumCount / sessionsObserved) * 100);
    const distFreqPct = round1((distCount / sessionsObserved) * 100);
    const participationConsistencyPct = round1((sessionsObserved / totalSessions) * 100);
    const avgTurnover = round2(recs.reduce((s, r) => s + r.turnover, 0) / sessionsObserved);

    const split = Math.max(1, Math.floor(sessionsObserved / 2));
    const prior = sessionsObserved >= 2 ? recs.slice(0, sessionsObserved - split) : [];
    const recent = recs.slice(sessionsObserved - split);

    const netFlowPrior = round2(prior.reduce((s, r) => s + r.netVal, 0));
    const netFlowRecent = round2(recent.reduce((s, r) => s + r.netVal, 0));
    const netFlowDelta = round2(netFlowRecent - netFlowPrior);

    const priorNetRatio =
      prior.reduce((s, r) => s + r.turnover, 0) > 0
        ? netFlowPrior / prior.reduce((s, r) => s + r.turnover, 0)
        : 0;
    const recentNetRatio =
      recent.reduce((s, r) => s + r.turnover, 0) > 0
        ? netFlowRecent / recent.reduce((s, r) => s + r.turnover, 0)
        : 0;

    let transitionType: BrokerFingerprintProfile['transitionType'] = 'Balanced';
    if (prior.length > 0 && priorNetRatio <= -0.06 && recentNetRatio >= 0.06) {
      transitionType = 'Seller -> Buyer';
    } else if (prior.length > 0 && priorNetRatio >= 0.06 && recentNetRatio <= -0.06) {
      transitionType = 'Buyer -> Seller';
    } else if (accumFreqPct >= 55 && netFlowRecent > 0) {
      transitionType = 'Steady Accumulator';
    } else if (distFreqPct >= 55 && netFlowRecent < 0) {
      transitionType = 'Steady Distributor';
    }

    const ratioSwing = Math.abs(recentNetRatio - priorNetRatio);
    const flipBonus =
      transitionType === 'Seller -> Buyer' || transitionType === 'Buyer -> Seller' ? 35 : 0;
    const sizeWeight = clip(Math.log10(Math.max(avgTurnover / 500_000, 1)) * 12, 0, 25);
    const brokerRotationIndex =
      sessionsObserved >= 2
        ? round1(clip(flipBonus + ratioSwing * 90 + sizeWeight, 0, 100))
        : round1(clip(Math.abs(recentNetRatio) * 65, 0, 60));

    // Stock preferences + repeat symbols
    const symMap = perBrokerStocks.get(bId) ?? new Map();
    const stockPreferences: BrokerStockPreference[] = Array.from(symMap.entries())
      .map(([symbol, st]) => {
        const netValue = round2(st.buyValue - st.sellValue);
        const tot = st.buyValue + st.sellValue;
        const ratio = tot > 0 ? netValue / tot : 0;
        const bias: BrokerStockPreference['bias'] =
          ratio >= 0.12 ? 'Accumulating' : ratio <= -0.12 ? 'Distributing' : 'Two-Way';
        return {
          symbol,
          sessionsPresent: st.sessions,
          totalBuyValue: round2(st.buyValue),
          totalSellValue: round2(st.sellValue),
          netValue,
          bias,
        };
      })
      .sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue))
      .slice(0, 10);

    const repeatBuyingSymbols = Array.from(symMap.entries())
      .filter(([, st]) => st.netBuySessions >= 2)
      .sort((a, b) => b[1].netBuySessions - a[1].netBuySessions || (b[1].buyValue - b[1].sellValue) - (a[1].buyValue - a[1].sellValue))
      .slice(0, 6)
      .map(([sym]) => sym);

    const repeatSellingSymbols = Array.from(symMap.entries())
      .filter(([, st]) => st.netSellSessions >= 2)
      .sort((a, b) => b[1].netSellSessions - a[1].netSellSessions || (a[1].buyValue - a[1].sellValue) - (b[1].buyValue - b[1].sellValue))
      .slice(0, 6)
      .map(([sym]) => sym);

    // Causal forward outcomes for sessions where broker had top bought / sold conviction
    const buyOutcomes: number[] = [];
    const sellOutcomes: number[] = [];
    for (const r of recs) {
      if (r.isAccum && r.topBoughtSym) {
        const ret = forward5dReturn(r.topBoughtSym, r.date);
        if (ret !== null) buyOutcomes.push(ret);
      }
      if (r.isDist && r.topSoldSym) {
        const ret = forward5dReturn(r.topSoldSym, r.date);
        if (ret !== null) sellOutcomes.push(ret);
      }
    }

    const timeline: BrokerRotationTimelinePoint[] = recs.map((r) => {
      const ratio = r.turnover > 0 ? round1((r.netVal / r.turnover) * 100) : 0;
      const role: BrokerRotationTimelinePoint['role'] =
        ratio >= 6 ? 'Net Buyer' : ratio <= -6 ? 'Net Seller' : 'Neutral';
      return {
        date: r.date,
        netValue: round2(r.netVal),
        totalTurnover: round2(r.turnover),
        netRatioPct: ratio,
        role,
      };
    });

    profiles.push({
      brokerId: bId,
      sessionsObserved,
      accumFreqPct,
      distFreqPct,
      participationConsistencyPct,
      avgTurnover,
      netFlowRecent,
      netFlowPrior,
      netFlowDelta,
      brokerRotationIndex,
      transitionType,
      stockPreferences,
      repeatBuyingSymbols,
      repeatSellingSymbols,
      historicalOutcomes: {
        buyBiasSampleCount: buyOutcomes.length,
        buyBiasAvg5dReturnPct:
          buyOutcomes.length > 0
            ? round2(buyOutcomes.reduce((a, b) => a + b, 0) / buyOutcomes.length)
            : null,
        sellBiasSampleCount: sellOutcomes.length,
        sellBiasAvg5dReturnPct:
          sellOutcomes.length > 0
            ? round2(sellOutcomes.reduce((a, b) => a + b, 0) / sellOutcomes.length)
            : null,
      },
      timeline,
      clientDisclaimer: BROKER_CLIENT_DISCLAIMER,
    });
  }

  profiles.sort(
    (a, b) =>
      b.brokerRotationIndex - a.brokerRotationIndex ||
      Math.abs(b.netFlowDelta) - Math.abs(a.netFlowDelta)
  );

  return {
    tradingDate: loaded.targetDate,
    availableDates: loaded.availableDates,
    sessionsAnalyzed: totalSessions,
    profiles,
  };
}

export function buildMarketWidePhase2Intelligence(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  targetDate?: string;
  configOverrides?: Partial<Phase2DetectionConfig>;
}): MarketWidePhase2Intelligence {
  const availableDates = params.floorSheetStore.getAvailableDates();
  const universe = buildPhase2StockUniverse({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    date: params.targetDate,
    configOverrides: params.configOverrides,
  });

  const observableEvidenceNotice =
    'Derived strictly from observable NEPSE broker-code floor sheet contracts and EOD price/volume archives. No assumptions are made about institutional, promoter, or retail client identities.';

  if (!universe) {
    return {
      tradingDate: null,
      availableDates,
      sessionsEvaluated: 0,
      marketBreadth: {
        accumulatingCount: 0,
        distributingCount: 0,
        neutralCount: 0,
        advancers: 0,
        decliners: 0,
        marketBuyerConcentrationAvgPct: 0,
        marketSellerConcentrationAvgPct: 0,
      },
      stocksAccumulating: [],
      stocksDistributing: [],
      sectorFlow: [],
      emergingLeadership: [],
      weakeningLeadership: [],
      rotationNarrative:
        'No archived floor sheet sessions exist yet under data/floorsheet/. Sync or import official NEPSE floor sheets to track market-wide accumulation and sector broker rotation.',
      observableEvidenceNotice,
    };
  }

  const cfg = sanitizePhase2Config(params.configOverrides);
  const stocksAccumulating = universe.stocks
    .filter(
      (s) => s.metrics12.continuousAccumIndex >= 56 && s.totalValue >= cfg.minTurnoverNpr
    )
    .sort((a, b) => b.metrics12.continuousAccumIndex - a.metrics12.continuousAccumIndex)
    .slice(0, 25);

  const stocksDistributing = universe.stocks
    .filter(
      (s) =>
        (s.metrics12.continuousDistIndex >= 56 || s.dumpAlert.active) &&
        s.totalValue >= cfg.minTurnoverNpr
    )
    .sort((a, b) => b.metrics12.dumpProbabilityScore - a.metrics12.dumpProbabilityScore)
    .slice(0, 25);

  let accumulatingCount = 0;
  let distributingCount = 0;
  let neutralCount = 0;
  let advancers = 0;
  let decliners = 0;
  let sumBuyConc = 0;
  let sumSellConc = 0;

  for (const s of universe.stocks) {
    if (s.metrics12.continuousAccumIndex >= 56 && s.metrics12.continuousDistIndex < 56) {
      accumulatingCount++;
    } else if (s.metrics12.continuousDistIndex >= 56 && s.metrics12.continuousAccumIndex < 56) {
      distributingCount++;
    } else {
      neutralCount++;
    }
    if ((s.changePct ?? 0) > 0) advancers++;
    else if ((s.changePct ?? 0) < 0) decliners++;
    sumBuyConc += s.sessionSummary.concentration.top5BuyerPct;
    sumSellConc += s.sessionSummary.concentration.top5SellerPct;
  }

  const totalCount = universe.stocks.length || 1;
  const marketBuyerConcentrationAvgPct = round1(sumBuyConc / totalCount);
  const marketSellerConcentrationAvgPct = round1(sumSellConc / totalCount);

  // Sector aggregation + broker rotation overlay
  const sectorMap = new Map<
    string,
    {
      rows: typeof universe.stocks;
      totalTurnover: number;
      netTop5Flow: number;
      accumCount: number;
      distCount: number;
    }
  >();

  for (const s of universe.stocks) {
    const sec = s.sector || 'Other';
    const cur = sectorMap.get(sec) ?? {
      rows: [],
      totalTurnover: 0,
      netTop5Flow: 0,
      accumCount: 0,
      distCount: 0,
    };
    cur.rows.push(s);
    cur.totalTurnover += s.totalValue;
    cur.netTop5Flow += s.sessionSummary.netTop5FlowValue;
    if (s.metrics12.continuousAccumIndex >= 56) cur.accumCount++;
    if (s.metrics12.continuousDistIndex >= 56 || s.dumpAlert.active) cur.distCount++;
    sectorMap.set(sec, cur);
  }

  const brokerProfiles = buildBrokerFingerprints({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    targetDate: universe.tradingDate,
    maxSessions: 15,
  }).profiles;
  const rotatingBrokersCountGlobal = brokerProfiles.filter(
    (b) => b.transitionType === 'Seller -> Buyer' || b.transitionType === 'Buyer -> Seller'
  ).length;

  const sectorFlow: MarketWideSectorRotationRow[] = Array.from(sectorMap.entries())
    .map(([sector, d]) => {
      const n = d.rows.length || 1;
      const leader = [...d.rows].sort(
        (a, b) => b.metrics12.opportunityQualityScore - a.metrics12.opportunityQualityScore
      )[0];
      const rotatingInSector = d.rows.filter(
        (r) => r.metrics12.brokerRotationIndex >= 55
      ).length;
      return {
        sector,
        stocksTraded: d.rows.length,
        accumulatingStocks: d.accumCount,
        distributingStocks: d.distCount,
        totalTurnover: round2(d.totalTurnover),
        netTop5Flow: round2(d.netTop5Flow),
        avgContinuousAccum: round1(
          d.rows.reduce((s, r) => s + r.metrics12.continuousAccumIndex, 0) / n
        ),
        avgContinuousDist: round1(
          d.rows.reduce((s, r) => s + r.metrics12.continuousDistIndex, 0) / n
        ),
        avgBrokerRotation: round1(
          d.rows.reduce((s, r) => s + r.metrics12.brokerRotationIndex, 0) / n
        ),
        rotatingBrokersCount: rotatingInSector,
        leaderSymbol: leader?.symbol ?? '',
      };
    })
    .sort((a, b) => b.netTop5Flow - a.netTop5Flow);

  const emergingLeadership = universe.stocks
    .filter(
      (s) =>
        s.totalValue >= cfg.minTurnoverNpr &&
        (s.earlyBreakoutStage === 'Breakout Ready' ||
          s.earlyBreakoutStage === 'Confirmed Accumulation' ||
          (s.metrics12.accumAcceleration >= 12 && s.metrics12.continuousAccumIndex >= 55))
    )
    .sort((a, b) => b.metrics12.breakoutReadinessScore - a.metrics12.breakoutReadinessScore)
    .slice(0, 10);

  const weakeningLeadership = universe.stocks
    .filter(
      (s) =>
        s.totalValue >= cfg.minTurnoverNpr &&
        (s.dumpAlert.active ||
          s.metrics12.distDivergence >= 58 ||
          s.metrics12.accumAcceleration <= -15)
    )
    .sort((a, b) => b.metrics12.dumpProbabilityScore - a.metrics12.dumpProbabilityScore)
    .slice(0, 10);

  const topInflowSector = sectorFlow[0];
  const topOutflowSector = [...sectorFlow].sort((a, b) => a.netTop5Flow - b.netTop5Flow)[0];

  const rotationNarrative = [
    `Across ${universe.sessionsAnalyzed} archived session(s) through ${universe.tradingDate}: ${accumulatingCount} scrips show continuous accumulation bias vs ${distributingCount} under distribution pressure.`,
    topInflowSector
      ? `Net leading-broker flow concentrates positively in ${topInflowSector.sector} (Rs ${(topInflowSector.netTop5Flow / 1e5).toFixed(1)}L net top-5 flow; avg CAI ${topInflowSector.avgContinuousAccum.toFixed(1)}).`
      : '',
    topOutflowSector && topOutflowSector.netTop5Flow < 0
      ? `Greatest top-broker distribution appears in ${topOutflowSector.sector} (Rs ${(topOutflowSector.netTop5Flow / 1e5).toFixed(1)}L net top-5 flow; avg CDI ${topOutflowSector.avgContinuousDist.toFixed(1)}).`
      : '',
    rotatingBrokersCountGlobal > 0
      ? `${rotatingBrokersCountGlobal} active broker codes reversed net side across the multi-session window.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    tradingDate: universe.tradingDate,
    availableDates: universe.availableDates,
    sessionsEvaluated: universe.sessionsAnalyzed,
    marketBreadth: {
      accumulatingCount,
      distributingCount,
      neutralCount,
      advancers,
      decliners,
      marketBuyerConcentrationAvgPct,
      marketSellerConcentrationAvgPct,
    },
    stocksAccumulating,
    stocksDistributing,
    sectorFlow,
    emergingLeadership,
    weakeningLeadership,
    rotationNarrative,
    observableEvidenceNotice,
  };
}
