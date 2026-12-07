import {
  DEFAULT_BROKER_CLASSIFICATION_CONFIG,
  type BrokerClassificationConfig,
  type BrokerClassificationTier,
  type BrokerIntelligenceRow,
  type BrokerListResponse,
  type BrokerProfileResponse,
  type BrokerSessionHistoryPoint,
  type BrokerStockPosition,
  type FloorSheetContract,
  type FloorSheetDashboardResponse,
  type FloorSheetSessionFile,
  type FloorSheetUnusualAlert,
  type MetricFormulaDoc,
  type SectorBrokerFlowRow,
  type StockBrokerParticipant,
  type StockConcentrationMetrics,
  type StockFloorSheetDetailResponse,
  type StockFloorSheetHistoryPoint,
  type StockFloorSheetMetrics10,
  type StockFloorSheetSummaryRow,
  type StockFloorSheetTradeSizeProxy,
  type StockRepeatedBrokerParticipation,
} from '../../src/types/floorSheet.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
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

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function getFloorSheetMetricFormulas(): MetricFormulaDoc[] {
  return [
    {
      key: 'bnf',
      code: 'BNF',
      name: 'Broker Net Flow',
      range: 'NPR (Normalized -100 to +100)',
      formula: 'Raw BNF = Top5BuyerValue - Top5SellerValue; BNF_norm = clamp((Raw BNF / TotalValue) * 200, -100, +100)',
      interpretation:
        'Positive BNF indicates concentrated buying from top buyer brokers is absorbing more distributed selling; negative BNF signals concentrated top-broker selling pressure.',
      caveats:
        'Total buys equal total sells on every double-entry contract, so BNF measures asymmetry among leading brokers rather than external capital inflow.',
    },
    {
      key: 'nas',
      code: 'NAS',
      name: 'Net Accumulation Score',
      range: '0 to 100',
      formula: 'clamp(50 + 0.35 * BSI + 0.15 * (LargeBlockBuyPct - 35) + PriceResilienceAdj, 0, 100)',
      interpretation:
        'Scores >= 65 indicate concentrated buyer absorption backed by large-ticket flow and constructive price behavior; scores <= 35 indicate distribution.',
      caveats: 'Single-day spikes should be cross-checked with APS across multiple sessions.',
    },
    {
      key: 'bsi',
      code: 'BSI',
      name: 'Buyer-Seller Imbalance',
      range: '-100 to +100',
      formula: 'clamp((Top5BuyerPct - Top5SellerPct) * 1.4 + ((SellBrokers - BuyBrokers) / (BuyBrokers + SellBrokers)) * 45, -100, +100)',
      interpretation:
        'Positive BSI captures institutional-style footprint where fewer concentrated buyers absorb supply from many scattered selling brokers.',
      caveats: 'Extremely illiquid stocks with < 4 active brokers can swing sharply.',
    },
    {
      key: 'bci',
      code: 'BCI',
      name: 'Broker Concentration Index',
      range: '0 to 100',
      formula: 'clamp(0.55 * (max(BuyerHHI, SellerHHI) / 100) + 0.45 * max(Top5BuyerPct, Top5SellerPct), 0, 100)',
      interpretation:
        'Measures structural dominance on either side of the floor sheet. High BCI (> 60) means a few brokers dominate order flow.',
      caveats: 'Does not distinguish accumulation vs distribution on its own — pair with BSI and DRS.',
    },
    {
      key: 'smap',
      code: 'SMAP',
      name: 'Smart Money Activity Proxy',
      range: '0 to 100',
      formula: 'clamp(0.45 * LargeBlockValuePct + 0.30 * LargeBlockBuySharePct + 0.25 * clamp(Top3BuyerPct, 0, 100), 0, 100)',
      interpretation:
        'Trade-size and broker-concentration proxy identifying elevated large-ticket blocks paired with buyer concentration.',
      caveats:
        'Explicitly a trade-size proxy ONLY. Public NEPSE floor sheets show broker IDs, not beneficial client or institutional identities.',
    },
    {
      key: 'aps',
      code: 'APS',
      name: 'Accumulation Persistence Score',
      range: '0 to 100 (or N/A if < 2 sessions)',
      formula: 'Weighted consistency across up to 5 recent sessions: 60 * Share(NAS >= 55 && BSI > 4) + 40 * AvgScaledNAS',
      interpretation:
        'Rewards steady multi-day accumulation rather than isolated one-day spikes. Null until at least 2 floor-sheet sessions exist.',
      caveats: 'Requires multi-day floor sheet archive for meaningful reading.',
    },
    {
      key: 'vwbf',
      code: 'VWBF',
      name: 'Volume-Weighted Broker Flow',
      range: '-100 to +100',
      formula: 'clamp(BNF_norm * clamp(SessionVolume / Avg20DVolume, 0.5, 1.8), -100, +100)',
      interpretation:
        'Amplifies BNF when session volume meaningfully exceeds 20-day average volume and dampens thin-volume noise.',
      caveats: 'Uses 1.0x neutral volume multiplier when < 3 EOD sessions exist in MarketStore.',
    },
    {
      key: 'uas',
      code: 'UAS',
      name: 'Unusual Activity Score',
      range: '0 to 100',
      formula: 'Composite of TurnoverRTO_Component + HHI_Concentration + TopSingleContractShare + RepeatedBrokerDominance',
      interpretation:
        'Flags abnormal broker participation, block trades, or sudden concentration spikes regardless of bullish/bearish direction.',
      caveats: 'Direction-agnostic activity alert — inspect Top 5 Buyers vs Top 5 Sellers before acting.',
    },
    {
      key: 'drs',
      code: 'DRS',
      name: 'Distribution Risk Score',
      range: '0 to 100',
      formula: 'clamp(50 - 0.35 * BSI + 0.25 * (Top5SellerPct - 35) + WeakCloseAndChurnPenalty, 0, 100)',
      interpretation:
        'Values >= 65 warn of concentrated top-broker selling, heavy upper-wick / weak close rejection, or churn.',
      caveats: 'In strong uptrends, profit-taking blocks can temporarily raise DRS.',
    },
    {
      key: 'pvbc',
      code: 'PVBC',
      name: 'Price-Volume-Broker Confirmation',
      range: '0 to 100',
      formula: 'Alignment score across PriceChangeSign/Magnitude, VolumeRatio20D, and BSI/NAS agreement',
      interpretation:
        'High PVBC (>= 65) means price direction, volume participation, and broker accumulation are mutually confirming; low PVBC indicates divergence.',
      caveats: 'Divergence (low PVBC) with high NAS can reflect stealth absorption before breakout, or unconfirmed rally if BSI < 0 while price rises.',
    },
    {
      key: 'HHI',
      code: 'HHI',
      name: 'Buyer & Seller Herfindahl-Hirschman Index',
      range: '0 to 10,000',
      formula: 'HHI = sum((BrokerSharePct)^2) across all active buyers (or sellers)',
      interpretation:
        'HHI < 1,000 indicates fragmented competitive flow; 1,000–2,000 moderate concentration; > 2,500 highly concentrated flow.',
      caveats: 'Always interpret alongside total traded value to separate genuine block conviction from thin-liquidity concentration.',
    },
  ];
}

export function sanitizeBrokerConfig(
  overrides?: Partial<BrokerClassificationConfig>
): BrokerClassificationConfig {
  const num = (v: unknown, fallback: number, min = 0) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  const d = DEFAULT_BROKER_CLASSIFICATION_CONFIG;
  return {
    minNetValueStrongAccum: num(overrides?.minNetValueStrongAccum, d.minNetValueStrongAccum, 0),
    minNetRatioStrongAccum: clip(num(overrides?.minNetRatioStrongAccum, d.minNetRatioStrongAccum, 0.01), 0.01, 0.99),
    minNetValueModerateAccum: num(overrides?.minNetValueModerateAccum, d.minNetValueModerateAccum, 0),
    minNetRatioModerateAccum: clip(num(overrides?.minNetRatioModerateAccum, d.minNetRatioModerateAccum, 0.01), 0.01, 0.99),
    minNetValueModerateDist: num(overrides?.minNetValueModerateDist, d.minNetValueModerateDist, 0),
    minNetRatioModerateDist: clip(num(overrides?.minNetRatioModerateDist, d.minNetRatioModerateDist, 0.01), 0.01, 0.99),
    minNetValueStrongDist: num(overrides?.minNetValueStrongDist, d.minNetValueStrongDist, 0),
    minNetRatioStrongDist: clip(num(overrides?.minNetRatioStrongDist, d.minNetRatioStrongDist, 0.01), 0.01, 0.99),
    minTotalTurnoverForClassification: num(
      overrides?.minTotalTurnoverForClassification,
      d.minTotalTurnoverForClassification,
      0
    ),
  };
}

export function classifyBrokerActivity(params: {
  netValue: number;
  netAccumulationRatio: number;
  totalTurnover: number;
  txCount: number;
  config: BrokerClassificationConfig;
}): { classification: BrokerClassificationTier; rationale: string } {
  const { netValue, netAccumulationRatio, totalTurnover, txCount, config } = params;

  // CRITICAL RULE: Never classify based on transaction count alone — require both turnover floor, net NPR value, and net ratio!
  if (totalTurnover < config.minTotalTurnoverForClassification) {
    return {
      classification: 'Neutral / Hold',
      rationale: `Total turnover Rs ${(totalTurnover / 1e5).toFixed(2)}L is below minimum classification threshold Rs ${(config.minTotalTurnoverForClassification / 1e5).toFixed(2)}L (${txCount} tx; tx count alone is never sufficient).`,
    };
  }

  const netPct = (netAccumulationRatio * 100).toFixed(1);
  const netLakhs = (netValue / 1e5).toFixed(2);

  if (
    netValue >= config.minNetValueStrongAccum &&
    netAccumulationRatio >= config.minNetRatioStrongAccum
  ) {
    return {
      classification: 'Strong Accumulation',
      rationale: `Net buy Rs +${netLakhs}L (+${netPct}% net ratio) exceeds Strong Accumulation thresholds (Rs ${(config.minNetValueStrongAccum / 1e5).toFixed(1)}L & ${(config.minNetRatioStrongAccum * 100).toFixed(0)}%).`,
    };
  }

  if (
    netValue >= config.minNetValueModerateAccum &&
    netAccumulationRatio >= config.minNetRatioModerateAccum
  ) {
    return {
      classification: 'Moderate Accumulation',
      rationale: `Net buy Rs +${netLakhs}L (+${netPct}% net ratio) meets Moderate Accumulation thresholds (Rs ${(config.minNetValueModerateAccum / 1e5).toFixed(1)}L & ${(config.minNetRatioModerateAccum * 100).toFixed(0)}%).`,
    };
  }

  if (
    netValue <= -config.minNetValueStrongDist &&
    netAccumulationRatio <= -config.minNetRatioStrongDist
  ) {
    return {
      classification: 'Strong Distribution',
      rationale: `Net sell Rs ${netLakhs}L (${netPct}% net ratio) breaches Strong Distribution thresholds (Rs -${(config.minNetValueStrongDist / 1e5).toFixed(1)}L & -${(config.minNetRatioStrongDist * 100).toFixed(0)}%).`,
    };
  }

  if (
    netValue <= -config.minNetValueModerateDist &&
    netAccumulationRatio <= -config.minNetRatioModerateDist
  ) {
    return {
      classification: 'Moderate Distribution',
      rationale: `Net sell Rs ${netLakhs}L (${netPct}% net ratio) meets Moderate Distribution thresholds (Rs -${(config.minNetValueModerateDist / 1e5).toFixed(1)}L & -${(config.minNetRatioModerateDist * 100).toFixed(0)}%).`,
    };
  }

  return {
    classification: 'Neutral / Hold',
    rationale: `Balanced two-way order flow: Net Rs ${netValue >= 0 ? '+' : ''}${netLakhs}L (${netPct}% ratio across Rs ${(totalTurnover / 1e5).toFixed(1)}L turnover).`,
  };
}

interface BrokerAcc {
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  selfMatchTxCount: number;
  selfMatchQty: number;
  selfMatchValue: number;
  dates: Set<string>;
  txIds: Set<string>;
  stocks: Map<
    string,
    {
      buyQty: number;
      buyValue: number;
      sellQty: number;
      sellValue: number;
      txIds: Set<string>;
    }
  >;
}

export function buildBrokerMapForSession(contracts: FloorSheetContract[]): Map<string, BrokerAcc> {
  const map = new Map<string, BrokerAcc>();
  const ensureBroker = (id: string): BrokerAcc => {
    let b = map.get(id);
    if (!b) {
      b = {
        buyQty: 0,
        buyValue: 0,
        sellQty: 0,
        sellValue: 0,
        selfMatchTxCount: 0,
        selfMatchQty: 0,
        selfMatchValue: 0,
        dates: new Set(),
        txIds: new Set(),
        stocks: new Map(),
      };
      map.set(id, b);
    }
    return b;
  };
  const ensureStock = (b: BrokerAcc, symbol: string) => {
    let s = b.stocks.get(symbol);
    if (!s) {
      s = { buyQty: 0, buyValue: 0, sellQty: 0, sellValue: 0, txIds: new Set() };
      b.stocks.set(symbol, s);
    }
    return s;
  };

  for (const c of contracts) {
    const uniqTxId = `${c.tradingDate}:${c.contractId}`;
    const buyB = ensureBroker(c.buyerBrokerId);
    buyB.buyQty += c.quantity;
    buyB.buyValue += c.amount;
    buyB.dates.add(c.tradingDate);
    buyB.txIds.add(uniqTxId);
    const buyS = ensureStock(buyB, c.symbol);
    buyS.buyQty += c.quantity;
    buyS.buyValue += c.amount;
    buyS.txIds.add(uniqTxId);

    const sellB = ensureBroker(c.sellerBrokerId);
    sellB.sellQty += c.quantity;
    sellB.sellValue += c.amount;
    sellB.dates.add(c.tradingDate);
    sellB.txIds.add(uniqTxId);
    const sellS = ensureStock(sellB, c.symbol);
    sellS.sellQty += c.quantity;
    sellS.sellValue += c.amount;
    sellS.txIds.add(uniqTxId);

    if (c.buyerBrokerId === c.sellerBrokerId) {
      buyB.selfMatchTxCount += 1;
      buyB.selfMatchQty += c.quantity;
      buyB.selfMatchValue += c.amount;
    }
  }
  return map;
}

export function computeBrokersForSession(
  session: FloorSheetSessionFile,
  prevSession: FloorSheetSessionFile | null,
  config: BrokerClassificationConfig,
  options?: { sessionCount?: number }
): BrokerIntelligenceRow[] {
  const sessionCount = Math.max(1, options?.sessionCount ?? 1);
  const curMap = buildBrokerMapForSession(session.contracts);
  const prevMap = prevSession ? buildBrokerMapForSession(prevSession.contracts) : null;

  const rows: BrokerIntelligenceRow[] = [];
  for (const [brokerId, acc] of curMap.entries()) {
    const totalTurnover = round2(acc.buyValue + acc.sellValue);
    const netQty = acc.buyQty - acc.sellQty;
    const netValue = round2(acc.buyValue - acc.sellValue);
    const txCount = acc.txIds.size;
    const avgTxSize = txCount > 0 ? round2(totalTurnover / txCount) : 0;
    const buySellRatio = acc.sellValue > 0 ? round2(acc.buyValue / acc.sellValue) : null;
    const netAccumulationRatio = totalTurnover > 0 ? round4(netValue / totalTurnover) : 0;

    const { classification, rationale } = classifyBrokerActivity({
      netValue: sessionCount > 1 ? netValue / sessionCount : netValue,
      netAccumulationRatio,
      totalTurnover: sessionCount > 1 ? totalTurnover / sessionCount : totalTurnover,
      txCount,
      config,
    });

    const positions: BrokerStockPosition[] = [];
    for (const [symbol, s] of acc.stocks.entries()) {
      const sTurn = s.buyValue + s.sellValue;
      const sNetVal = round2(s.buyValue - s.sellValue);
      positions.push({
        symbol,
        buyQty: s.buyQty,
        buyValue: round2(s.buyValue),
        sellQty: s.sellQty,
        sellValue: round2(s.sellValue),
        netQty: s.buyQty - s.sellQty,
        netValue: sNetVal,
        txCount: s.txIds.size,
        avgBuyPrice: s.buyQty > 0 ? round2(s.buyValue / s.buyQty) : null,
        avgSellPrice: s.sellQty > 0 ? round2(s.sellValue / s.sellQty) : null,
        netImbalancePct: sTurn > 0 ? round2((sNetVal / sTurn) * 100) : null,
      });
    }

    const topBoughtStocks = [...positions]
      .filter((p) => p.buyValue > 0)
      .sort((a, b) => b.netValue - a.netValue || b.buyValue - a.buyValue)
      .slice(0, 5);
    const topSoldStocks = [...positions]
      .filter((p) => p.sellValue > 0)
      .sort((a, b) => a.netValue - b.netValue || b.sellValue - a.sellValue)
      .slice(0, 5);

    const prevAcc = prevMap?.get(brokerId);
    const prevSessionNetValue = prevAcc ? round2(prevAcc.buyValue - prevAcc.sellValue) : null;
    const prevTurnover = prevAcc ? prevAcc.buyValue + prevAcc.sellValue : null;
    const netValueDeltaVsPrev =
      prevSessionNetValue !== null ? round2(netValue - prevSessionNetValue) : null;
    const activityShiftPct =
      prevTurnover !== null && prevTurnover > 0
        ? round2(((totalTurnover - prevTurnover) / prevTurnover) * 100)
        : null;

    const matchedTurnoverPct =
      totalTurnover > 0
        ? round2(((2 * Math.min(acc.buyValue, acc.sellValue)) / totalTurnover) * 100)
        : 0;

    rows.push({
      brokerId,
      tradingDate: session.validation.tradingDate,
      buyQty: acc.buyQty,
      buyValue: round2(acc.buyValue),
      sellQty: acc.sellQty,
      sellValue: round2(acc.sellValue),
      netQty,
      netValue,
      totalTurnover,
      txCount,
      securitiesTradedCount: acc.stocks.size,
      avgTxSize,
      buySellRatio,
      netAccumulationRatio,
      classification,
      classificationRationale:
        sessionCount > 1
          ? `${sessionCount}d daily avg vs thresholds — ${rationale}`
          : rationale,
      topBoughtStocks,
      topSoldStocks,
      prevSessionNetValue,
      netValueDeltaVsPrev,
      activityShiftPct,
      matchingStats: {
        selfMatchTxCount: acc.selfMatchTxCount,
        selfMatchQty: acc.selfMatchQty,
        selfMatchValue: round2(acc.selfMatchValue),
        matchedTurnoverPct,
        sessionsActive: acc.dates.size || 1,
      },
    });
  }

  return rows.sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue));
}

export function computeSingleSessionStockSummaries(params: {
  session: FloorSheetSessionFile;
  prevSessionMetricsBySymbol?: Map<string, { top5BuyerPct: number; buyerHHI: number }>;
  priorSessionsBySymbol?: Map<string, Array<{ nas: number; bsi: number }>>;
  store: MarketStore;
  symbolFilter?: string;
  sessionCount?: number;
  sessionDayCountsBySymbol?: Map<string, { sessionsActive: number; netAccumDays: number; netDistDays: number }>;
}): {
  rows: StockFloorSheetSummaryRow[];
  largeContractsBySymbol: Map<string, FloorSheetContract[]>;
  repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
} {
  const { session, prevSessionMetricsBySymbol, priorSessionsBySymbol, store } = params;
  const sessionCount = Math.max(1, params.sessionCount ?? 1);
  const tradingDate = session.validation.tradingDate;
  const targetSym = params.symbolFilter?.trim().toUpperCase() || null;

  // Group contracts by symbol
  const bySymbol = new Map<string, FloorSheetContract[]>();
  for (const c of session.contracts) {
    if (targetSym && c.symbol !== targetSym) continue;
    let arr = bySymbol.get(c.symbol);
    if (!arr) {
      arr = [];
      bySymbol.set(c.symbol, arr);
    }
    arr.push(c);
  }

  // Price map from MarketStore for this date or latest available EOD prior to/at date
  const dayRows = store.hasDate(tradingDate)
    ? store.getDayPrices(tradingDate, false)
    : [];
  const dayPriceMap = new Map(dayRows.map((r) => [r.symbol.toUpperCase(), r]));

  const rows: StockFloorSheetSummaryRow[] = [];
  const largeContractsBySymbol = new Map<string, FloorSheetContract[]>();
  const repeatedBrokersBySymbol = new Map<string, StockRepeatedBrokerParticipation[]>();

  for (const [symbol, contracts] of bySymbol.entries()) {
    let totalQty = 0;
    let totalValue = 0;
    let selfCrossCount = 0;
    let selfMatchQty = 0;
    let selfMatchValue = 0;
    let maxContractValue = 0;
    const buyMap = new Map<string, { qty: number; value: number; txCount: number }>();
    const sellMap = new Map<string, { qty: number; value: number; txCount: number }>();
    const selfMatchByBroker = new Map<string, { txCount: number; qty: number; value: number }>();
    const allBrokersSide = new Map<
      string,
      { buyTx: number; sellTx: number; buyVal: number; sellVal: number }
    >();

    for (const c of contracts) {
      totalQty += c.quantity;
      totalValue += c.amount;
      if (c.amount > maxContractValue) maxContractValue = c.amount;
      if (c.buyerBrokerId === c.sellerBrokerId) {
        selfCrossCount++;
        selfMatchQty += c.quantity;
        selfMatchValue += c.amount;
        const sm = selfMatchByBroker.get(c.buyerBrokerId) ?? { txCount: 0, qty: 0, value: 0 };
        sm.txCount += 1;
        sm.qty += c.quantity;
        sm.value += c.amount;
        selfMatchByBroker.set(c.buyerBrokerId, sm);
      }

      const b = buyMap.get(c.buyerBrokerId) ?? { qty: 0, value: 0, txCount: 0 };
      b.qty += c.quantity;
      b.value += c.amount;
      b.txCount += 1;
      buyMap.set(c.buyerBrokerId, b);

      const s = sellMap.get(c.sellerBrokerId) ?? { qty: 0, value: 0, txCount: 0 };
      s.qty += c.quantity;
      s.value += c.amount;
      s.txCount += 1;
      sellMap.set(c.sellerBrokerId, s);

      const bb = allBrokersSide.get(c.buyerBrokerId) ?? {
        buyTx: 0,
        sellTx: 0,
        buyVal: 0,
        sellVal: 0,
      };
      bb.buyTx += 1;
      bb.buyVal += c.amount;
      allBrokersSide.set(c.buyerBrokerId, bb);

      const sb = allBrokersSide.get(c.sellerBrokerId) ?? {
        buyTx: 0,
        sellTx: 0,
        buyVal: 0,
        sellVal: 0,
      };
      sb.sellTx += 1;
      sb.sellVal += c.amount;
      allBrokersSide.set(c.sellerBrokerId, sb);
    }

    const txCount = contracts.length;
    if (totalValue <= 0 || txCount === 0) continue;

    // Trade-size thresholds
    const avgTradeSizeNpr = totalValue / txCount;
    const largeBlockThresholdNpr = Math.max(250_000, round2(avgTradeSizeNpr * 2.5));
    let largeBlockValue = 0;
    let largeBlockBuyTop3Value = 0;
    let smallTicketValue = 0;

    const buySorted = Array.from(buyMap.entries())
      .map(([brokerId, d]) => {
        const netVal = d.value - (sellMap.get(brokerId)?.value ?? 0);
        return {
          brokerId,
          qty: d.qty,
          value: round2(d.value),
          sharePct: round2((d.value / totalValue) * 100),
          txCount: d.txCount,
          avgRate: d.qty > 0 ? round2(d.value / d.qty) : 0,
          netValue: round2(netVal),
        } satisfies StockBrokerParticipant;
      })
      .sort((a, b) => b.value - a.value);

    const sellSorted = Array.from(sellMap.entries())
      .map(([brokerId, d]) => {
        const netVal = (buyMap.get(brokerId)?.value ?? 0) - d.value;
        return {
          brokerId,
          qty: d.qty,
          value: round2(d.value),
          sharePct: round2((d.value / totalValue) * 100),
          txCount: d.txCount,
          avgRate: d.qty > 0 ? round2(d.value / d.qty) : 0,
          netValue: round2(netVal),
        } satisfies StockBrokerParticipant;
      })
      .sort((a, b) => b.value - a.value);

    const top3BuyBrokerIds = new Set(buySorted.slice(0, 3).map((b) => b.brokerId));
    for (const c of contracts) {
      if (c.amount >= largeBlockThresholdNpr) {
        largeBlockValue += c.amount;
        if (top3BuyBrokerIds.has(c.buyerBrokerId)) {
          largeBlockBuyTop3Value += c.amount;
        }
      }
      if (c.amount < 50_000) {
        smallTicketValue += c.amount;
      }
    }

    const top3BuyerPct = round2(buySorted.slice(0, 3).reduce((s, b) => s + b.sharePct, 0));
    const top5BuyerPct = round2(buySorted.slice(0, 5).reduce((s, b) => s + b.sharePct, 0));
    const top10BuyerPct = round2(buySorted.slice(0, 10).reduce((s, b) => s + b.sharePct, 0));

    const top3SellerPct = round2(sellSorted.slice(0, 3).reduce((s, b) => s + b.sharePct, 0));
    const top5SellerPct = round2(sellSorted.slice(0, 5).reduce((s, b) => s + b.sharePct, 0));
    const top10SellerPct = round2(sellSorted.slice(0, 10).reduce((s, b) => s + b.sharePct, 0));

    const buyerHHI = Math.round(buySorted.reduce((s, b) => s + b.sharePct * b.sharePct, 0));
    const sellerHHI = Math.round(sellSorted.reduce((s, b) => s + b.sharePct * b.sharePct, 0));

    const top5BuyerValue = buySorted.slice(0, 5).reduce((s, b) => s + b.value, 0);
    const top5SellerValue = sellSorted.slice(0, 5).reduce((s, b) => s + b.value, 0);
    const netTop5FlowValue = round2(top5BuyerValue - top5SellerValue);
    const netBuyingConcentrationPct = round2((netTop5FlowValue / totalValue) * 100);

    let grossAccumulatingBrokersValue = 0;
    let grossDistributingBrokersValue = 0;
    let twoWayChurnValue = 0;
    const repeatedList: StockRepeatedBrokerParticipation[] = [];
    for (const [brokerId, info] of allBrokersSide.entries()) {
      const netVal = info.buyVal - info.sellVal;
      if (netVal > 0) grossAccumulatingBrokersValue += netVal;
      else if (netVal < 0) grossDistributingBrokersValue += Math.abs(netVal);
      twoWayChurnValue += Math.min(info.buyVal, info.sellVal);

      const totBrokerTx = info.buyTx + info.sellTx;
      const shareOfStockPct = round2(((info.buyVal + info.sellVal) / (2 * totalValue)) * 100);
      if (totBrokerTx >= 3 || shareOfStockPct >= 15) {
        repeatedList.push({
          brokerId,
          side:
            info.buyVal > info.sellVal * 1.5
              ? 'Buy'
              : info.sellVal > info.buyVal * 1.5
                ? 'Sell'
                : 'Both',
          txCount: totBrokerTx,
          shareOfStockPct,
          netValue: round2(netVal),
          buyValue: round2(info.buyVal),
          sellValue: round2(info.sellVal),
        });
      }
    }
    repeatedList.sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue));

    const topMatchingBrokers = Array.from(selfMatchByBroker.entries())
      .map(([brokerId, d]) => ({
        brokerId,
        txCount: d.txCount,
        qty: d.qty,
        value: round2(d.value),
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    const prevConc = prevSessionMetricsBySymbol?.get(symbol);
    const deltaTop5BuyerPctVsPrev = prevConc
      ? round2(top5BuyerPct - prevConc.top5BuyerPct)
      : null;
    const deltaBuyerHhiVsPrev = prevConc ? buyerHHI - prevConc.buyerHHI : null;

    let concentrationFlag: StockConcentrationMetrics['concentrationFlag'] = 'Balanced';
    if (top5BuyerPct >= 62 && top5SellerPct >= 62) {
      concentrationFlag = 'Elevated Bilateral Concentration';
    } else if (top5BuyerPct - top5SellerPct >= 14 || (buyerHHI >= 2200 && buyerHHI > sellerHHI * 1.3)) {
      concentrationFlag = 'High Buyer Concentration';
    } else if (top5SellerPct - top5BuyerPct >= 14 || (sellerHHI >= 2200 && sellerHHI > buyerHHI * 1.3)) {
      concentrationFlag = 'High Seller Concentration';
    }

    // Historical MarketStore context (volume, close, changePct, turnover baseline)
    const symHist = store
      .getSymbolHistory(symbol)
      .filter((r) => r.date <= tradingDate);
    const priceRow = dayPriceMap.get(symbol) ?? symHist[symHist.length - 1] ?? null;
    const ltp = priceRow ? round2(priceRow.ltp || priceRow.close) : contracts[contracts.length - 1].rate;
    const changePct = priceRow?.diff_pct ?? null;
    const companyName = priceRow?.name || symbol;
    const sector = getNepseSector(symbol, companyName);

    const prior20 = symHist.filter((r) => r.date < tradingDate).slice(-20);
    const avgVol20 =
      prior20.length >= 3
        ? prior20.reduce((s, r) => s + r.volume, 0) / prior20.length
        : null;
    const avgTurnover20 =
      prior20.length >= 3
        ? prior20.reduce((s, r) => s + r.turnover, 0) / prior20.length
        : null;
    const volMult20 = avgVol20 && avgVol20 > 0 ? totalQty / (avgVol20 * sessionCount) : 1.0;
    const rtoMult20 = avgTurnover20 && avgTurnover20 > 0 ? totalValue / (avgTurnover20 * sessionCount) : 1.0;

    // 10 Documented Metrics
    const activeBuyBrokers = buyMap.size;
    const activeSellBrokers = sellMap.size;
    const brokerCountDispersion =
      activeBuyBrokers + activeSellBrokers > 0
        ? (activeSellBrokers - activeBuyBrokers) / (activeBuyBrokers + activeSellBrokers)
        : 0;

    const bnf = netTop5FlowValue;
    const bnfNormalized = round2(clip((bnf / totalValue) * 200, -100, 100));
    const bsi = round2(
      clip((top5BuyerPct - top5SellerPct) * 1.4 + brokerCountDispersion * 45, -100, 100)
    );
    const bci = round2(
      clip(
        0.55 * (Math.max(buyerHHI, sellerHHI) / 100) +
          0.45 * Math.max(top5BuyerPct, top5SellerPct),
        0,
        100
      )
    );

    const largeBlockValuePct = round2((largeBlockValue / totalValue) * 100);
    const smallTicketValuePct = round2((smallTicketValue / totalValue) * 100);
    const largeBuyerConcentrationPct = round2(
      largeBlockValue > 0 ? (largeBlockBuyTop3Value / largeBlockValue) * 100 : top3BuyerPct
    );

    const smap = round2(
      clip(
        0.45 * largeBlockValuePct +
          0.30 * largeBuyerConcentrationPct +
          0.25 * clip(top3BuyerPct, 0, 100),
        0,
        100
      )
    );

    const priceResilienceAdj =
      changePct === null
        ? 0
        : changePct >= 1.5
          ? 7
          : changePct >= 0
            ? 3
            : changePct <= -2.5
              ? -8
              : -3;
    const nas = round2(
      clip(50 + 0.35 * bsi + 0.15 * (largeBlockValuePct - 35) + priceResilienceAdj, 0, 100)
    );

    const priorSymPts = priorSessionsBySymbol?.get(symbol) ?? [];
    let aps: number | null = null;
    if (priorSymPts.length >= 1) {
      const windowPts = [...priorSymPts.slice(-4), { nas, bsi }];
      const posFrac =
        windowPts.filter((p) => p.nas >= 55 && p.bsi > 4).length / windowPts.length;
      const avgScaledNas =
        windowPts.reduce((s, p) => s + clip(p.nas, 0, 100), 0) / windowPts.length;
      aps = round2(clip(posFrac * 60 + avgScaledNas * 0.4, 0, 100));
    }

    const vwbf = round2(clip(bnfNormalized * clip(volMult20, 0.5, 1.8), -100, 100));

    const rtoScore = clip((rtoMult20 - 1) * 28, 0, 35);
    const hhiAnomaly = clip((Math.max(buyerHHI, sellerHHI) - 1200) / 80, 0, 25);
    const singleContractSharePct = (maxContractValue / totalValue) * 100;
    const blockAnomaly = clip(singleContractSharePct * 1.5, 0, 25);
    const repMaxShare = repeatedList[0]?.shareOfStockPct ?? 0;
    const repAnomaly = clip((repMaxShare - 15) * 0.6, 0, 15);
    const uas = round2(clip(rtoScore + hhiAnomaly + blockAnomaly + repAnomaly, 0, 100));

    const closePosPct =
      priceRow && priceRow.high > priceRow.low
        ? ((priceRow.close - priceRow.low) / (priceRow.high - priceRow.low)) * 100
        : 50;
    const weakCloseAndChurnPenalty =
      (closePosPct < 35 ? 10 : 0) +
      (changePct !== null && changePct < -1.5 ? 8 : 0) +
      (volMult20 >= 1.5 && changePct !== null && changePct <= 0 ? 7 : 0);
    const drs = round2(
      clip(
        50 - 0.35 * bsi + 0.25 * (top5SellerPct - 35) + weakCloseAndChurnPenalty,
        0,
        100
      )
    );

    // PVBC: Price-Volume-Broker Confirmation
    let pvbcBase = 50;
    if (changePct !== null) {
      if (changePct > 0.5 && bsi > 8 && volMult20 >= 1.1) {
        pvbcBase = 72 + clip(bsi * 0.2, 0, 16) + clip((volMult20 - 1) * 12, 0, 12);
      } else if (changePct < -0.5 && bsi < -8 && volMult20 >= 1.1) {
        // Price drop confirmed by seller concentration (bearish confirmation) -> low bullish confirmation score
        pvbcBase = 24 - clip(Math.abs(bsi) * 0.15, 0, 14);
      } else if (changePct <= 0.3 && bsi > 15) {
        // Stealth absorption divergence
        pvbcBase = 58 + clip(bsi * 0.12, 0, 12);
      } else if (changePct > 1.5 && bsi < -8) {
        // Unconfirmed price spike into broker selling
        pvbcBase = 32;
      } else {
        pvbcBase = 50 + bsi * 0.2;
      }
    } else {
      pvbcBase = 50 + bsi * 0.22;
    }
    const pvbc = round2(clip(pvbcBase, 0, 100));

    const unusualFlags: string[] = [];
    if (top5BuyerPct >= 65) unusualFlags.push(`High Buyer Conc. (${top5BuyerPct.toFixed(0)}%)`);
    if (top5SellerPct >= 65) unusualFlags.push(`High Seller Conc. (${top5SellerPct.toFixed(0)}%)`);
    if (singleContractSharePct >= 12 && maxContractValue >= 500_000) {
      unusualFlags.push(`Large Single Block (${singleContractSharePct.toFixed(1)}% of stock turnover)`);
    }
    if (selfCrossCount >= 3 || selfCrossCount / txCount >= 0.15) {
      unusualFlags.push(`Same-Broker Match (${selfCrossCount} tx)`);
    }
    if (repeatedList.some((r) => r.shareOfStockPct >= 25)) {
      const topRep = repeatedList.find((r) => r.shareOfStockPct >= 25)!;
      unusualFlags.push(`Broker ${topRep.brokerId} ${topRep.shareOfStockPct.toFixed(0)}% Share`);
    }
    if (uas >= 65) unusualFlags.push(`High UAS (${uas.toFixed(0)}/100)`);
    if (drs >= 70) unusualFlags.push(`Elevated DRS (${drs.toFixed(0)}/100)`);

    const liqTag =
      totalValue >= 20_000_000
        ? 'High liquidity'
        : totalValue >= 3_000_000
          ? 'Moderate liquidity'
          : 'Thin liquidity — concentration can overstate conviction';
    const contextualInterpretation = `${concentrationFlag}: Top 5 Buyers hold ${top5BuyerPct.toFixed(1)}% (HHI ${buyerHHI}) vs Top 5 Sellers ${top5SellerPct.toFixed(1)}% (HHI ${sellerHHI}). ${liqTag}${changePct !== null ? `; EOD ${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : ''}.`;

    const proxyLabel: StockFloorSheetTradeSizeProxy['proxyLabel'] =
      largeBlockValuePct >= 50
        ? 'Large-Ticket / Block Dominant'
        : smallTicketValuePct >= 50
          ? 'Small-Ticket / Retail Dominant'
          : 'Mixed Size Flow';

    const dayCounts = params.sessionDayCountsBySymbol?.get(symbol) ?? {
      sessionsActive: 1,
      netAccumDays: nas >= 55 && bsi > 4 ? 1 : 0,
      netDistDays: drs >= 55 && bsi < -4 ? 1 : 0,
    };

    rows.push({
      symbol,
      companyName,
      sector,
      tradingDate,
      ltp,
      changePct,
      totalQty,
      totalValue: round2(totalValue),
      txCount,
      activeBuyBrokers,
      activeSellBrokers,
      netTop5FlowValue,
      grossAccumulatingBrokersValue: round2(grossAccumulatingBrokersValue),
      grossDistributingBrokersValue: round2(grossDistributingBrokersValue),
      topBuyBrokers: buySorted.slice(0, 5),
      topSellBrokers: sellSorted.slice(0, 5),
      tradeSizeProxy: {
        largeBlockThresholdNpr,
        largeBlockValuePct,
        smallTicketValuePct,
        avgTradeSizeNpr: round2(avgTradeSizeNpr),
        largeBuyerConcentrationPct,
        proxyLabel,
        disclaimer:
          'Trade-size & broker-concentration proxy only; NEPSE public floor sheets do not reveal underlying client or institutional identity.',
      },
      concentration: {
        top3BuyerPct,
        top5BuyerPct,
        top10BuyerPct,
        top3SellerPct,
        top5SellerPct,
        top10SellerPct,
        buyerHHI,
        sellerHHI,
        netBuyingConcentrationPct,
        deltaTop5BuyerPctVsPrev,
        deltaBuyerHhiVsPrev,
        concentrationFlag,
        contextualInterpretation,
      },
      metrics: {
        bnf,
        bnfNormalized,
        nas,
        bsi,
        bci,
        smap,
        aps,
        vwbf,
        uas,
        drs,
        pvbc,
      },
      unusualFlags,
      matchingStats: {
        selfMatchTxCount: selfCrossCount,
        selfMatchQty,
        selfMatchValue: round2(selfMatchValue),
        selfMatchPct: totalValue > 0 ? round2((selfMatchValue / totalValue) * 100) : 0,
        twoWayChurnValue: round2(twoWayChurnValue),
        twoWayChurnPct: totalValue > 0 ? round2((twoWayChurnValue / totalValue) * 100) : 0,
        topMatchingBrokers,
        sessionsActive: dayCounts.sessionsActive,
        netAccumDays: dayCounts.netAccumDays,
        netDistDays: dayCounts.netDistDays,
      },
    });

    largeContractsBySymbol.set(
      symbol,
      [...contracts].sort((a, b) => b.amount - a.amount).slice(0, 20)
    );
    repeatedBrokersBySymbol.set(symbol, repeatedList.slice(0, 12));
  }

  rows.sort((a, b) => b.totalValue - a.totalValue);
  return { rows, largeContractsBySymbol, repeatedBrokersBySymbol };
}

export interface ComputedFloorSheetContext {
  tradingDate: string;
  availableDates: string[];
  session: FloorSheetSessionFile;
  brokers: BrokerIntelligenceRow[];
  stocks: StockFloorSheetSummaryRow[];
  largeContractsBySymbol: Map<string, FloorSheetContract[]>;
  repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
  historicalBySymbol: Map<string, StockFloorSheetHistoryPoint[]>;
  classificationConfig: BrokerClassificationConfig;
}

export function buildFloorSheetSessionContext(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  date?: string;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): ComputedFloorSheetContext | null {
  const availableDates = params.floorSheetStore.getAvailableDates();
  if (availableDates.length === 0) return null;

  const targetDate =
    params.date && availableDates.includes(params.date)
      ? params.date
      : availableDates[availableDates.length - 1];

  const targetIdx = availableDates.indexOf(targetDate);
  const windowDates = availableDates.slice(Math.max(0, targetIdx - 5), targetIdx + 1);
  const classificationConfig = sanitizeBrokerConfig(params.brokerConfig);

  const priorSessionsBySymbol = new Map<string, Array<{ nas: number; bsi: number }>>();
  const historicalBySymbol = new Map<string, StockFloorSheetHistoryPoint[]>();
  let prevMetricsBySymbol: Map<string, { top5BuyerPct: number; buyerHHI: number }> | undefined;
  let prevSessionFile: FloorSheetSessionFile | null = null;
  let targetResult: ReturnType<typeof computeSingleSessionStockSummaries> | null = null;
  let targetSessionFile: FloorSheetSessionFile | null = null;

  for (const d of windowDates) {
    const sess = params.floorSheetStore.loadSession(d);
    if (!sess) continue;

    const computed = computeSingleSessionStockSummaries({
      session: sess,
      prevSessionMetricsBySymbol: prevMetricsBySymbol,
      priorSessionsBySymbol,
      store: params.marketStore,
    });

    const nextPrevMap = new Map<string, { top5BuyerPct: number; buyerHHI: number }>();
    for (const r of computed.rows) {
      nextPrevMap.set(r.symbol, {
        top5BuyerPct: r.concentration.top5BuyerPct,
        buyerHHI: r.concentration.buyerHHI,
      });

      const arr = priorSessionsBySymbol.get(r.symbol) ?? [];
      arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
      priorSessionsBySymbol.set(r.symbol, arr);

      const histArr = historicalBySymbol.get(r.symbol) ?? [];
      histArr.push({
        date: d,
        totalQty: r.totalQty,
        totalValue: r.totalValue,
        txCount: r.txCount,
        close: r.ltp,
        changePct: r.changePct,
        nas: r.metrics.nas,
        bsi: r.metrics.bsi,
        bci: r.metrics.bci,
        drs: r.metrics.drs,
        top5BuyerPct: r.concentration.top5BuyerPct,
        top5SellerPct: r.concentration.top5SellerPct,
        netTop5FlowValue: r.netTop5FlowValue,
      });
      historicalBySymbol.set(r.symbol, histArr);
    }

    if (d === targetDate) {
      targetResult = computed;
      targetSessionFile = sess;
    } else {
      prevSessionFile = sess;
    }
    prevMetricsBySymbol = nextPrevMap;
  }

  if (!targetResult || !targetSessionFile) return null;

  const brokers = computeBrokersForSession(
    targetSessionFile,
    prevSessionFile,
    classificationConfig
  );

  return {
    tradingDate: targetDate,
    availableDates,
    session: targetSessionFile,
    brokers,
    stocks: targetResult.rows,
    largeContractsBySymbol: targetResult.largeContractsBySymbol,
    repeatedBrokersBySymbol: targetResult.repeatedBrokersBySymbol,
    historicalBySymbol,
    classificationConfig,
  };
}

export function buildFloorSheetDashboard(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  date?: string;
  days?: number;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): FloorSheetDashboardResponse {
  const availableDates = params.floorSheetStore.getAvailableDates();
  const classificationConfig = sanitizeBrokerConfig(params.brokerConfig);
  const requestedDays =
    typeof params.days === 'number' && Number.isFinite(params.days)
      ? Math.max(1, Math.min(250, Math.round(params.days)))
      : 1;

  let ctx: ComputedFloorSheetContext | null = null;
  let historicalWindow: FloorSheetDashboardResponse['historicalWindow'] | undefined;

  if (requestedDays > 1 && availableDates.length > 0) {
    const targetDate =
      params.date && availableDates.includes(params.date)
        ? params.date
        : availableDates[availableDates.length - 1];
    const targetIdx = availableDates.indexOf(targetDate);
    const windowDates = availableDates.slice(Math.max(0, targetIdx - requestedDays + 1), targetIdx + 1);
    const preContextStart = Math.max(0, targetIdx - requestedDays + 1 - 5);
    const preContextDates = availableDates.slice(preContextStart, Math.max(0, targetIdx - requestedDays + 1));

    const priorSessionsBySymbol = new Map<string, Array<{ nas: number; bsi: number }>>();
    let prevMetricsBySymbol: Map<string, { top5BuyerPct: number; buyerHHI: number }> | undefined;

    for (const d of preContextDates) {
      const preSess = params.floorSheetStore.loadSession(d);
      if (!preSess) continue;
      const preComp = computeSingleSessionStockSummaries({
        session: preSess,
        prevSessionMetricsBySymbol: prevMetricsBySymbol,
        priorSessionsBySymbol,
        store: params.marketStore,
      });
      const nextMap = new Map<string, { top5BuyerPct: number; buyerHHI: number }>();
      for (const r of preComp.rows) {
        nextMap.set(r.symbol, {
          top5BuyerPct: r.concentration.top5BuyerPct,
          buyerHHI: r.concentration.buyerHHI,
        });
        const arr = priorSessionsBySymbol.get(r.symbol) ?? [];
        arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
        priorSessionsBySymbol.set(r.symbol, arr);
      }
      prevMetricsBySymbol = nextMap;
    }

    const combinedContracts: FloorSheetContract[] = [];
    const loadedSessions: FloorSheetSessionFile[] = [];
    const sessionDayCountsBySymbol = new Map<
      string,
      { sessionsActive: number; netAccumDays: number; netDistDays: number }
    >();
    let totalRaw = 0;
    let totalDup = 0;
    let totalRej = 0;
    let totalMissing = 0;
    const loadedDates: string[] = [];

    for (const d of windowDates) {
      const sess = params.floorSheetStore.loadSession(d);
      if (!sess) continue;
      loadedSessions.push(sess);
      loadedDates.push(d);
      totalRaw += sess.validation.rawRowCount;
      totalDup += sess.validation.duplicateContractCount;
      totalRej += sess.validation.rejectedRowCount;
      totalMissing += sess.validation.missingFieldsCount;
      for (const c of sess.contracts) {
        combinedContracts.push(c);
      }

      const dayComp = computeSingleSessionStockSummaries({
        session: sess,
        prevSessionMetricsBySymbol: prevMetricsBySymbol,
        priorSessionsBySymbol,
        store: params.marketStore,
      });
      const nextMap = new Map<string, { top5BuyerPct: number; buyerHHI: number }>();
      for (const r of dayComp.rows) {
        nextMap.set(r.symbol, {
          top5BuyerPct: r.concentration.top5BuyerPct,
          buyerHHI: r.concentration.buyerHHI,
        });
        const arr = priorSessionsBySymbol.get(r.symbol) ?? [];
        arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
        priorSessionsBySymbol.set(r.symbol, arr);

        const cnt = sessionDayCountsBySymbol.get(r.symbol) ?? {
          sessionsActive: 0,
          netAccumDays: 0,
          netDistDays: 0,
        };
        cnt.sessionsActive += 1;
        if (r.metrics.nas >= 55 && r.metrics.bsi > 4) cnt.netAccumDays += 1;
        if (r.metrics.drs >= 55 && r.metrics.bsi < -4) cnt.netDistDays += 1;
        sessionDayCountsBySymbol.set(r.symbol, cnt);
      }
      prevMetricsBySymbol = nextMap;
    }

    if (loadedSessions.length === 1) {
      ctx = buildFloorSheetSessionContext({ ...params, date: loadedDates[0] });
    } else if (loadedSessions.length > 1) {
      const latestSess = loadedSessions[loadedSessions.length - 1];
      const totalVol = combinedContracts.reduce((s, c) => s + c.quantity, 0);
      const totalTurn = round2(combinedContracts.reduce((s, c) => s + c.amount, 0));
      const aggBuyBrokers = new Set(combinedContracts.map((c) => c.buyerBrokerId));
      const aggSellBrokers = new Set(combinedContracts.map((c) => c.sellerBrokerId));
      const aggSymbols = new Set(combinedContracts.map((c) => c.symbol));
      const aggSession: FloorSheetSessionFile = {
        version: 1,
        validation: {
          tradingDate: targetDate,
          collectedAt: latestSess.validation.collectedAt,
          source: latestSess.validation.source,
          sourceUrl: latestSess.validation.sourceUrl,
          rawRowCount: totalRaw,
          validRowCount: combinedContracts.length,
          duplicateContractCount: totalDup,
          rejectedRowCount: totalRej,
          missingFieldsCount: totalMissing,
          missingFieldsNotes: [
            `Aggregated across ${loadedDates.length} trading days (${loadedDates[0]} to ${loadedDates[loadedDates.length - 1]}).`,
          ],
          status: loadedSessions.every((s) => s.validation.status === 'Complete') ? 'Complete' : 'Partial',
          totalVolume: totalVol,
          totalTurnover: totalTurn,
          totalTransactions: combinedContracts.length,
          uniqueSymbols: aggSymbols.size,
          uniqueBuyBrokers: aggBuyBrokers.size,
          uniqueSellBrokers: aggSellBrokers.size,
        },
        contracts: combinedContracts,
      };

      const aggStocks = computeSingleSessionStockSummaries({
        session: aggSession,
        priorSessionsBySymbol,
        store: params.marketStore,
        sessionCount: loadedDates.length,
        sessionDayCountsBySymbol,
      });

      const aggBrokers = computeBrokersForSession(aggSession, null, classificationConfig, {
        sessionCount: loadedDates.length,
      });

      ctx = {
        tradingDate: targetDate,
        availableDates,
        session: aggSession,
        brokers: aggBrokers,
        stocks: aggStocks.rows,
        largeContractsBySymbol: aggStocks.largeContractsBySymbol,
        repeatedBrokersBySymbol: aggStocks.repeatedBrokersBySymbol,
        historicalBySymbol: new Map(),
        classificationConfig,
      };
    }

    if (ctx) {
      const totalMatchingValue = round2(
        ctx.stocks.reduce((s, x) => s + (x.matchingStats?.selfMatchValue ?? 0), 0)
      );
      const totalMatchingQty = ctx.stocks.reduce(
        (s, x) => s + (x.matchingStats?.selfMatchQty ?? 0),
        0
      );
      const totalMatchingTransactions = ctx.stocks.reduce(
        (s, x) => s + (x.matchingStats?.selfMatchTxCount ?? 0),
        0
      );
      const totTurn = ctx.session.validation.totalTurnover;
      historicalWindow = {
        enabled: true,
        requestedDays,
        actualDays: loadedDates.length,
        startDate: loadedDates[0] ?? ctx.tradingDate,
        endDate: ctx.tradingDate,
        dates: loadedDates,
        totalMatchingValue,
        totalMatchingQty,
        totalMatchingTransactions,
        matchingSharePct: totTurn > 0 ? round2((totalMatchingValue / totTurn) * 100) : 0,
      };
    }
  } else {
    ctx = buildFloorSheetSessionContext(params);
    if (ctx) {
      const totalMatchingValue = round2(
        ctx.stocks.reduce((s, x) => s + (x.matchingStats?.selfMatchValue ?? 0), 0)
      );
      const totalMatchingQty = ctx.stocks.reduce(
        (s, x) => s + (x.matchingStats?.selfMatchQty ?? 0),
        0
      );
      const totalMatchingTransactions = ctx.stocks.reduce(
        (s, x) => s + (x.matchingStats?.selfMatchTxCount ?? 0),
        0
      );
      const totTurn = ctx.session.validation.totalTurnover;
      historicalWindow = {
        enabled: false,
        requestedDays: 1,
        actualDays: 1,
        startDate: ctx.tradingDate,
        endDate: ctx.tradingDate,
        dates: [ctx.tradingDate],
        totalMatchingValue,
        totalMatchingQty,
        totalMatchingTransactions,
        matchingSharePct: totTurn > 0 ? round2((totalMatchingValue / totTurn) * 100) : 0,
      };
    }
  }

  if (!ctx) {
    return {
      tradingDate: null,
      availableDates,
      validation: null,
      classificationConfig,
      marketSummary: {
        totalTurnover: 0,
        totalQty: 0,
        totalTransactions: 0,
        activeStocks: 0,
        activeBrokers: 0,
        strongAccumBrokers: 0,
        strongDistBrokers: 0,
        netTop5FlowValue: 0,
        medianNas: 0,
        medianDrs: 0,
      },
      topAccumulatedStocks: [],
      topDistributedStocks: [],
      topBrokersAccumulating: [],
      topBrokersDistributing: [],
      topBrokersMatching: [],
      unusualActivityAlerts: [],
      sectorBrokerFlow: [],
      allStocks: [],
      dataAvailabilityNote:
        'No floor sheet snapshots archived under data/floorsheet/ yet. Run Sync Official Floor Sheet or import a NEPSE floor sheet CSV/JSON export to initialize broker analytics.',
    };
  }

  const strongAccumBrokers = ctx.brokers.filter(
    (b) => b.classification === 'Strong Accumulation'
  ).length;
  const strongDistBrokers = ctx.brokers.filter(
    (b) => b.classification === 'Strong Distribution'
  ).length;

  const minTurnoverFloor = historicalWindow ? 500_000 * historicalWindow.actualDays : 500_000;
  const topAccumulatedStocks = [...ctx.stocks]
    .filter((s) => s.totalValue >= minTurnoverFloor)
    .sort((a, b) => b.metrics.nas - a.metrics.nas || b.netTop5FlowValue - a.netTop5FlowValue)
    .slice(0, 12);

  const topDistributedStocks = [...ctx.stocks]
    .filter((s) => s.totalValue >= minTurnoverFloor)
    .sort((a, b) => b.metrics.drs - a.metrics.drs || a.netTop5FlowValue - b.netTop5FlowValue)
    .slice(0, 12);

  const topBrokersAccumulating = [...ctx.brokers]
    .filter((b) => b.netValue > 0)
    .sort((a, b) => b.netValue - a.netValue)
    .slice(0, 12);

  const topBrokersDistributing = [...ctx.brokers]
    .filter((b) => b.netValue < 0)
    .sort((a, b) => a.netValue - b.netValue)
    .slice(0, 12);

  const topBrokersMatching = [...ctx.brokers]
    .filter(
      (b) =>
        (b.matchingStats?.selfMatchValue ?? 0) > 0 ||
        ((b.matchingStats?.matchedTurnoverPct ?? 0) >= 25 && b.totalTurnover >= 500_000)
    )
    .sort(
      (a, b) =>
        (b.matchingStats?.selfMatchValue ?? 0) - (a.matchingStats?.selfMatchValue ?? 0) ||
        (b.matchingStats?.matchedTurnoverPct ?? 0) - (a.matchingStats?.matchedTurnoverPct ?? 0)
    )
    .slice(0, 15);

  const unusualActivityAlerts: FloorSheetUnusualAlert[] = [];
  for (const s of ctx.stocks) {
    if (s.totalValue < 300_000 || s.unusualFlags.length === 0) continue;
    if (s.metrics.uas >= 62) {
      unusualActivityAlerts.push({
        id: `uas-${s.symbol}`,
        symbol: s.symbol,
        companyName: s.companyName,
        kind: 'High Unusual Activity',
        severity: s.metrics.uas >= 75 ? 'High' : 'Moderate',
        headline: `${s.symbol}: UAS ${s.metrics.uas.toFixed(0)}/100 · NAS ${s.metrics.nas.toFixed(0)} · DRS ${s.metrics.drs.toFixed(0)}`,
        detail: s.unusualFlags.join(' · '),
      });
    } else if (s.concentration.top5BuyerPct >= 68 || s.concentration.top5SellerPct >= 68) {
      unusualActivityAlerts.push({
        id: `conc-${s.symbol}`,
        symbol: s.symbol,
        companyName: s.companyName,
        kind: 'Concentration Spike',
        severity: Math.max(s.concentration.top5BuyerPct, s.concentration.top5SellerPct) >= 80 ? 'High' : 'Moderate',
        headline: `${s.symbol}: ${s.concentration.concentrationFlag}`,
        detail: s.concentration.contextualInterpretation,
      });
    }
  }
  unusualActivityAlerts.sort((a, b) => (a.severity === 'High' ? -1 : 1) - (b.severity === 'High' ? -1 : 1));

  // Sector broker flow aggregation
  const sectorMap = new Map<
    string,
    {
      stocks: StockFloorSheetSummaryRow[];
      totalValue: number;
      totalQty: number;
      txCount: number;
      netTop5FlowValue: number;
    }
  >();
  for (const s of ctx.stocks) {
    const sec = s.sector || 'Other';
    const cur = sectorMap.get(sec) ?? {
      stocks: [],
      totalValue: 0,
      totalQty: 0,
      txCount: 0,
      netTop5FlowValue: 0,
    };
    cur.stocks.push(s);
    cur.totalValue += s.totalValue;
    cur.totalQty += s.totalQty;
    cur.txCount += s.txCount;
    cur.netTop5FlowValue += s.netTop5FlowValue;
    sectorMap.set(sec, cur);
  }
  const sectorBrokerFlow: SectorBrokerFlowRow[] = Array.from(sectorMap.entries())
    .map(([sector, d]) => {
      const n = d.stocks.length || 1;
      const leader = [...d.stocks].sort((a, b) => b.totalValue - a.totalValue)[0];
      return {
        sector,
        stocksTraded: d.stocks.length,
        totalValue: round2(d.totalValue),
        totalQty: d.totalQty,
        txCount: d.txCount,
        netTop5FlowValue: round2(d.netTop5FlowValue),
        avgNas: round1(d.stocks.reduce((s, x) => s + x.metrics.nas, 0) / n),
        avgBsi: round1(d.stocks.reduce((s, x) => s + x.metrics.bsi, 0) / n),
        avgDrs: round1(d.stocks.reduce((s, x) => s + x.metrics.drs, 0) / n),
        leaderSymbol: leader?.symbol || '',
      };
    })
    .sort((a, b) => b.totalValue - a.totalValue);

  return {
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    validation: ctx.session.validation,
    classificationConfig,
    marketSummary: {
      totalTurnover: ctx.session.validation.totalTurnover,
      totalQty: ctx.session.validation.totalVolume,
      totalTransactions: ctx.session.validation.totalTransactions,
      activeStocks: ctx.stocks.length,
      activeBrokers: ctx.brokers.length,
      strongAccumBrokers,
      strongDistBrokers,
      netTop5FlowValue: round2(ctx.stocks.reduce((s, x) => s + x.netTop5FlowValue, 0)),
      medianNas: round1(median(ctx.stocks.map((s) => s.metrics.nas))),
      medianDrs: round1(median(ctx.stocks.map((s) => s.metrics.drs))),
    },
    topAccumulatedStocks,
    topDistributedStocks,
    topBrokersAccumulating,
    topBrokersDistributing,
    topBrokersMatching,
    unusualActivityAlerts: unusualActivityAlerts.slice(0, 20),
    sectorBrokerFlow,
    allStocks: ctx.stocks,
    ...(historicalWindow ? { historicalWindow } : {}),
    dataAvailabilityNote:
      availableDates.length === 1
        ? 'Single floor sheet session archived so far — multi-session Accumulation Persistence Score (APS) and session-over-session deltas will activate after the 2nd trading day is collected.'
        : historicalWindow && historicalWindow.requestedDays > historicalWindow.actualDays
          ? `Showing all ${historicalWindow.actualDays} archived trading session(s) (${historicalWindow.startDate} → ${historicalWindow.endDate}) out of ${historicalWindow.requestedDays} requested.`
          : null,
  };
}

export function buildBrokerListResponse(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  date?: string;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): BrokerListResponse {
  const availableDates = params.floorSheetStore.getAvailableDates();
  const classificationConfig = sanitizeBrokerConfig(params.brokerConfig);
  const ctx = buildFloorSheetSessionContext(params);

  const tierCounts: Record<BrokerClassificationTier, number> = {
    'Strong Accumulation': 0,
    'Moderate Accumulation': 0,
    'Neutral / Hold': 0,
    'Moderate Distribution': 0,
    'Strong Distribution': 0,
  };

  if (!ctx) {
    return {
      tradingDate: null,
      availableDates,
      validation: null,
      classificationConfig,
      tierCounts,
      brokers: [],
    };
  }

  for (const b of ctx.brokers) {
    tierCounts[b.classification]++;
  }

  return {
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    validation: ctx.session.validation,
    classificationConfig,
    tierCounts,
    brokers: ctx.brokers,
  };
}

export function buildBrokerProfileResponse(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  brokerId: string;
  date?: string;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): BrokerProfileResponse | null {
  const cleanId = params.brokerId.trim().replace(/^0+/, '') || params.brokerId.trim();
  const ctx = buildFloorSheetSessionContext(params);
  if (!ctx) return null;

  const current = ctx.brokers.find((b) => b.brokerId === cleanId);
  if (!current) return null;

  const targetIdx = ctx.availableDates.indexOf(ctx.tradingDate);
  // Load ALL archived sessions up to targetDate forever (no 14-day cap)
  const histDates = ctx.availableDates.slice(0, targetIdx + 1);
  const history: BrokerSessionHistoryPoint[] = [];

  for (const d of histDates) {
    const sess = params.floorSheetStore.loadSession(d);
    if (!sess) continue;
    let buyQty = 0;
    let buyValue = 0;
    let sellQty = 0;
    let sellValue = 0;
    const txIds = new Set<string>();
    const syms = new Set<string>();

    for (const c of sess.contracts) {
      if (c.buyerBrokerId === cleanId) {
        buyQty += c.quantity;
        buyValue += c.amount;
        txIds.add(c.contractId);
        syms.add(c.symbol);
      }
      if (c.sellerBrokerId === cleanId) {
        sellQty += c.quantity;
        sellValue += c.amount;
        txIds.add(c.contractId);
        syms.add(c.symbol);
      }
    }

    const txCount = txIds.size;
    if (txCount === 0) continue;
    const totalTurnover = round2(buyValue + sellValue);
    const netValue = round2(buyValue - sellValue);
    const netAccumulationRatio = totalTurnover > 0 ? round4(netValue / totalTurnover) : 0;
    const { classification } = classifyBrokerActivity({
      netValue,
      netAccumulationRatio,
      totalTurnover,
      txCount,
      config: ctx.classificationConfig,
    });

    history.push({
      date: d,
      buyQty,
      buyValue: round2(buyValue),
      sellQty,
      sellValue: round2(sellValue),
      netQty: buyQty - sellQty,
      netValue,
      txCount,
      securitiesTradedCount: syms.size,
      classification,
    });
  }

  // Recompute full positions for target session for this broker
  const brokerMap = buildBrokerMapForSession(ctx.session.contracts);
  const acc = brokerMap.get(cleanId);
  const positions: BrokerStockPosition[] = [];
  if (acc) {
    for (const [symbol, s] of acc.stocks.entries()) {
      const turn = s.buyValue + s.sellValue;
      const netVal = round2(s.buyValue - s.sellValue);
      positions.push({
        symbol,
        buyQty: s.buyQty,
        buyValue: round2(s.buyValue),
        sellQty: s.sellQty,
        sellValue: round2(s.sellValue),
        netQty: s.buyQty - s.sellQty,
        netValue: netVal,
        txCount: s.txIds.size,
        avgBuyPrice: s.buyQty > 0 ? round2(s.buyValue / s.buyQty) : null,
        avgSellPrice: s.sellQty > 0 ? round2(s.sellValue / s.sellQty) : null,
        netImbalancePct: turn > 0 ? round2((netVal / turn) * 100) : null,
      });
    }
    positions.sort((a, b) => Math.abs(b.netValue) - Math.abs(a.netValue));
  }

  return {
    brokerId: cleanId,
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    classificationConfig: ctx.classificationConfig,
    current,
    positions,
    history,
  };
}

export function buildStockFloorSheetDetail(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  symbol: string;
  date?: string;
}): StockFloorSheetDetailResponse | null {
  const sym = params.symbol.trim().toUpperCase();
  const ctx = buildFloorSheetSessionContext(params);
  if (!ctx) return null;

  const stock = ctx.stocks.find((s) => s.symbol === sym);
  if (!stock) return null;

  // Build full multi-day / all-time historical trend for this symbol from all archived sessions forever
  const targetIdx = ctx.availableDates.indexOf(ctx.tradingDate);
  const allDatesUpToTarget = ctx.availableDates.slice(0, targetIdx + 1);
  const historicalTrends: StockFloorSheetHistoryPoint[] = [];
  const priorSessionsBySymbol = new Map<string, Array<{ nas: number; bsi: number }>>();
  let prevMetricsBySymbol: Map<string, { top5BuyerPct: number; buyerHHI: number }> | undefined;

  for (const d of allDatesUpToTarget) {
    const sess = params.floorSheetStore.loadSession(d);
    if (!sess) continue;
    const computed = computeSingleSessionStockSummaries({
      session: sess,
      prevSessionMetricsBySymbol: prevMetricsBySymbol,
      priorSessionsBySymbol,
      store: params.marketStore,
      symbolFilter: sym,
    });
    const r = computed.rows[0];
    if (!r) continue;
    prevMetricsBySymbol = new Map([
      [sym, { top5BuyerPct: r.concentration.top5BuyerPct, buyerHHI: r.concentration.buyerHHI }],
    ]);
    const arr = priorSessionsBySymbol.get(sym) ?? [];
    arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
    priorSessionsBySymbol.set(sym, arr);

    historicalTrends.push({
      date: d,
      totalQty: r.totalQty,
      totalValue: r.totalValue,
      txCount: r.txCount,
      close: r.ltp,
      changePct: r.changePct,
      nas: r.metrics.nas,
      bsi: r.metrics.bsi,
      bci: r.metrics.bci,
      drs: r.metrics.drs,
      top5BuyerPct: r.concentration.top5BuyerPct,
      top5SellerPct: r.concentration.top5SellerPct,
      netTop5FlowValue: r.netTop5FlowValue,
    });
  }

  return {
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    validation: ctx.session.validation,
    stock,
    historicalTrends,
    largeContracts: ctx.largeContractsBySymbol.get(sym) ?? [],
    repeatedParticipationBrokers: ctx.repeatedBrokersBySymbol.get(sym) ?? [],
  };
}

export interface OrderedFloorSheetSessionData {
  tradingDate: string;
  session: FloorSheetSessionFile;
  stocks: StockFloorSheetSummaryRow[];
  stockBySymbol: Map<string, StockFloorSheetSummaryRow>;
  brokers: BrokerIntelligenceRow[];
  repeatedBrokersBySymbol: Map<string, StockRepeatedBrokerParticipation[]>;
}

/**
 * Loads up to `maxSessions` ordered trading sessions ending at `targetDate` (inclusive),
 * counting strictly trading sessions archived in FloorSheetStore (never calendar days),
 * and preserving causal prior-session APS & delta context.
 */
export function loadOrderedFloorSheetSessions(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  targetDate?: string;
  maxSessions?: number;
  brokerConfig?: Partial<BrokerClassificationConfig>;
}): {
  targetDate: string;
  availableDates: string[];
  classificationConfig: BrokerClassificationConfig;
  sessions: OrderedFloorSheetSessionData[];
} | null {
  const availableDates = params.floorSheetStore.getAvailableDates();
  if (availableDates.length === 0) return null;

  const targetDate =
    params.targetDate && availableDates.includes(params.targetDate)
      ? params.targetDate
      : availableDates[availableDates.length - 1];

  const targetIdx = availableDates.indexOf(targetDate);
  const maxSessions = Math.max(1, Math.min(250, params.maxSessions ?? 25));
  const sliceDates = availableDates.slice(Math.max(0, targetIdx - maxSessions + 1), targetIdx + 1);
  const classificationConfig = sanitizeBrokerConfig(params.brokerConfig);

  const priorSessionsBySymbol = new Map<string, Array<{ nas: number; bsi: number }>>();
  let prevMetricsBySymbol: Map<string, { top5BuyerPct: number; buyerHHI: number }> | undefined;
  let prevSessionFile: FloorSheetSessionFile | null = null;
  const sessions: OrderedFloorSheetSessionData[] = [];

  for (const d of sliceDates) {
    const sess = params.floorSheetStore.loadSession(d);
    if (!sess) continue;

    const computed = computeSingleSessionStockSummaries({
      session: sess,
      prevSessionMetricsBySymbol: prevMetricsBySymbol,
      priorSessionsBySymbol,
      store: params.marketStore,
    });

    const brokers = computeBrokersForSession(sess, prevSessionFile, classificationConfig);
    const nextPrevMap = new Map<string, { top5BuyerPct: number; buyerHHI: number }>();
    const stockBySymbol = new Map<string, StockFloorSheetSummaryRow>();

    for (const r of computed.rows) {
      stockBySymbol.set(r.symbol, r);
      nextPrevMap.set(r.symbol, {
        top5BuyerPct: r.concentration.top5BuyerPct,
        buyerHHI: r.concentration.buyerHHI,
      });
      const arr = priorSessionsBySymbol.get(r.symbol) ?? [];
      arr.push({ nas: r.metrics.nas, bsi: r.metrics.bsi });
      priorSessionsBySymbol.set(r.symbol, arr);
    }

    sessions.push({
      tradingDate: d,
      session: sess,
      stocks: computed.rows,
      stockBySymbol,
      brokers,
      repeatedBrokersBySymbol: computed.repeatedBrokersBySymbol,
    });

    prevMetricsBySymbol = nextPrevMap;
    prevSessionFile = sess;
  }

  if (sessions.length === 0) return null;
  return {
    targetDate,
    availableDates,
    classificationConfig,
    sessions,
  };
}

