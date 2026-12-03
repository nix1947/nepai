import type {
  AdvancedFloorSheetMetrics,
  BrokerClassification,
  BrokerClassificationThresholds,
  BrokerLeaderboardResponse,
  BrokerStockShare,
  BrokerSummaryRow,
  FloorSheetCollectionMetadata,
  FloorSheetContract,
  FloorSheetDashboardResponse,
  MetricFormulaDoc,
  StockBrokerParticipant,
  StockConcentrationMetrics,
  StockFloorSheetDetailResponse,
  StockFloorSheetSummary,
  StockSizeTierBreakdown,
  UnusualActivityFlag,
} from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { MarketStore, SymbolMarketCapInfo } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { FloorSheetStore } from './floorsheetStore.ts';

export const DEFAULT_BROKER_THRESHOLDS: BrokerClassificationThresholds = {
  minTurnoverForStrongNpr: 5_000_000, // NPR 50 lakh total turnover
  minNetValueForStrongNpr: 1_500_000, // NPR 15 lakh net buy/sell
  minSecuritiesForStrong: 2,
  strongAccumNetPct: 20, // +20% net/total turnover
  strongAccumBuySellRatio: 1.5,
  modAccumNetPct: 7,
  modAccumBuySellRatio: 1.15,
  modDistNetPct: -7,
  modDistBuySellRatio: 0.87,
  strongDistNetPct: -20,
  strongDistBuySellRatio: 0.67,
};

export const FLOOR_SHEET_METRIC_FORMULAS: MetricFormulaDoc[] = [
  {
    code: 'bnf',
    name: 'Broker Net Flow (BNF)',
    scale: '-100 to +100',
    formula: 'clamp(0.55 * HHI_NetFlowContrast * min(1, 1.4 * NetInventory/Turnover) + 0.675 * (TopK_NetBuy - TopK_NetSell)/Turnover * 100, -100, 100)',
    interpretation:
      'Scale-invariant directional flow imbalance combining net-inventory concentration contrast across all net buyers vs net sellers and adaptive Top-K net flow skew.',
  },
  {
    code: 'nas',
    name: 'Net Accumulation Score (NAS)',
    scale: '0 to 100',
    formula: '0.45 * clamp((BNF + 100)/2, 0, 100) + 0.30 * clamp(50 + (BuyerTop5Pct - SellerTop5Pct), 0, 100) + 0.25 * BlockNetShareScore',
    interpretation:
      'Composite accumulation conviction combining net broker inflow, focused-buyer vs diffuse-seller asymmetry, and large-ticket net flow.',
  },
  {
    code: 'bsi',
    name: 'Buyer-Seller Imbalance (BSI)',
    scale: '-100 to +100',
    formula: '50 * ((ActiveSellers - ActiveBuyers) / max(1, ActiveBuyers + ActiveSellers)) + 50 * ((BuyerTop5Pct - SellerTop5Pct) / 100)',
    interpretation:
      'Positive when fewer, concentrated buyers absorb shares from many dispersed sellers; negative when concentrated sellers distribute into broad retail demand.',
  },
  {
    code: 'bci',
    name: 'Broker Concentration Index (BCI)',
    scale: '0 to 100',
    formula: '0.60 * (max(BuyerHHI, SellerHHI) / 100) + 0.40 * max(BuyerTop5Pct, SellerTop5Pct)',
    interpretation:
      'Captures single-side execution dominance (0 = ultra-fragmented, 100 = single-broker monopoly). High BCI requires price/liquidity context before labeling bullish or bearish.',
  },
  {
    code: 'smap',
    name: 'Smart Money Activity Proxy (SMAP)',
    scale: '0 to 100',
    formula: '0.40 * BlockBuyShareScore + 0.35 * PositiveBNFScore + 0.25 * LowImpactVwapControlScore',
    interpretation:
      'Statistical proxy from ticket sizes (>= NPR 2L/10L), net-accumulating broker concentration, and VWAP discipline. Does NOT prove institutional/insider identity.',
  },
  {
    code: 'aps',
    name: 'Accumulation Persistence Score (APS)',
    scale: '0 to 100 (or null if < 2 sessions)',
    formula: '100 * weightedMean_k(0.6 * I(BNF_k > 8) + 0.4 * clamp((NAS_k - 40)/40, 0, 1)) across up to 10 sessions',
    interpretation:
      'Tracks multi-session consistency of net broker accumulation across historical floor sheet snapshots (recency-weighted).',
  },
  {
    code: 'vwbf',
    name: 'Volume-Weighted Broker Flow (VWBF)',
    scale: '-100 to +100',
    formula: 'BNF * clamp(log10(1 + Turnover / AvgDailyTurnover20d) / log10(4), 0.35, 1.35)',
    interpretation:
      'Scales Broker Net Flow by relative liquidity expansion so high-turnover accumulation outweighs illiquid low-volume noise.',
  },
  {
    code: 'uas',
    name: 'Unusual Activity Score (UAS)',
    scale: '0 to 100',
    formula: '0.35 * TurnoverShockScore + 0.25 * BlockOutlierShareScore + 0.20 * RepeatSweepScore + 0.20 * HhiSpikeScore',
    interpretation:
      'Detects abnormal large prints, turnover surges vs 20-day baseline, repeated directional broker sweeps, and sudden concentration spikes.',
  },
  {
    code: 'drs',
    name: 'Distribution Risk Score (DRS)',
    scale: '0 to 100',
    formula: '0.40 * clamp((-BNF + 100)/2, 0, 100) + 0.30 * SellerDominanceScore + 0.30 * PriceWeaknessOrVwapFadeScore',
    interpretation:
      'Elevated when top sellers dominate supply, net broker flow turns negative, or price fades below VWAP into retail buying.',
  },
  {
    code: 'pvbc',
    name: 'Price-Volume-Broker Confirmation (PVBC)',
    scale: '0 to 100',
    formula: 'Evaluates sign & magnitude alignment across daily Price Return, Volume Ratio (vs 20d avg), VWAP position, and BNF/NAS',
    interpretation:
      'High (>= 65) indicates price/volume action is confirmed by net broker accumulation; low (< 40) flags divergence or distribution under the surface.',
  },
];

const BLOCK_TRADE_MIN_NPR = 1_000_000;
const MID_TRADE_MIN_NPR = 200_000;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clip(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mean(vals: number[]): number {
  if (vals.length === 0) return 0;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/**
 * Classifies a broker using multi-factor capital flow & ratio thresholds.
 * Explicitly never classifies by transaction count alone.
 */
export function classifyBroker(
  params: {
    buyValue: number;
    sellValue: number;
    netValue: number;
    totalTurnover: number;
    buySellRatio: number | null;
    netAccumulationPct: number;
    securitiesTraded: number;
  },
  thresholds: BrokerClassificationThresholds = DEFAULT_BROKER_THRESHOLDS
): { classification: BrokerClassification; reason: string } {
  const {
    buyValue,
    sellValue,
    netValue,
    totalTurnover,
    buySellRatio,
    netAccumulationPct,
    securitiesTraded,
  } = params;

  const meetsStrongSize =
    totalTurnover >= thresholds.minTurnoverForStrongNpr &&
    Math.abs(netValue) >= thresholds.minNetValueForStrongNpr &&
    securitiesTraded >= thresholds.minSecuritiesForStrong;

  const effectiveRatio = buySellRatio ?? (buyValue > 0 ? 99 : sellValue > 0 ? 0 : 1);

  if (
    meetsStrongSize &&
    netAccumulationPct >= thresholds.strongAccumNetPct &&
    effectiveRatio >= thresholds.strongAccumBuySellRatio
  ) {
    return {
      classification: 'Strong Accumulation',
      reason: `Net buyer (+${netAccumulationPct.toFixed(1)}% of broker flow, ${
        buySellRatio !== null ? `${buySellRatio.toFixed(2)}x` : 'buy-only'
      } B/S ratio) across ${securitiesTraded} scripts.`,
    };
  }

  if (
    netValue > 0 &&
    netAccumulationPct >= thresholds.modAccumNetPct &&
    effectiveRatio >= thresholds.modAccumBuySellRatio
  ) {
    return {
      classification: 'Moderate Accumulation',
      reason: `Positive net accumulation (+${netAccumulationPct.toFixed(1)}% flow tilt, ${
        buySellRatio !== null ? `${buySellRatio.toFixed(2)}x` : 'buy-only'
      } B/S ratio).`,
    };
  }

  if (
    meetsStrongSize &&
    netAccumulationPct <= thresholds.strongDistNetPct &&
    effectiveRatio <= thresholds.strongDistBuySellRatio
  ) {
    return {
      classification: 'Strong Distribution',
      reason: `Heavy net seller (${netAccumulationPct.toFixed(1)}% flow tilt, ${
        buySellRatio !== null ? `${buySellRatio.toFixed(2)}x` : '0.00x'
      } B/S ratio) across ${securitiesTraded} scripts.`,
    };
  }

  if (
    netValue < 0 &&
    netAccumulationPct <= thresholds.modDistNetPct &&
    effectiveRatio <= thresholds.modDistBuySellRatio
  ) {
    return {
      classification: 'Moderate Distribution',
      reason: `Net supply tilt (${netAccumulationPct.toFixed(1)}% flow tilt, ${
        buySellRatio !== null ? `${buySellRatio.toFixed(2)}x` : '0.00x'
      } B/S ratio).`,
    };
  }

  return {
    classification: 'Neutral / Hold',
    reason: `Balanced two-way turnover (${netAccumulationPct >= 0 ? '+' : ''}${netAccumulationPct.toFixed(1)}% net tilt).`,
  };
}

export function computeHhiFromShares(shares: number[], total: number): number {
  if (total <= 0 || shares.length === 0) return 0;
  let sumSq = 0;
  for (const s of shares) {
    if (s <= 0) continue;
    const p = s / total;
    sumSq += p * p;
  }
  return round1(sumSq * 10_000);
}

export function computeTopKSharePct(sortedValuesDesc: number[], total: number, k: number): number {
  if (total <= 0 || sortedValuesDesc.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < Math.min(k, sortedValuesDesc.length); i++) {
    sum += sortedValuesDesc[i];
  }
  return round2((sum / total) * 100);
}

/**
 * Computes full broker-level intelligence from raw floor sheet contracts,
 * optionally comparing against previous day broker rows.
 */
export function computeBrokerSummaries(
  contracts: FloorSheetContract[],
  prevBrokers?: Map<string, BrokerSummaryRow>,
  thresholds: BrokerClassificationThresholds = DEFAULT_BROKER_THRESHOLDS
): BrokerSummaryRow[] {
  interface StockMapEntry {
    symbol: string;
    buyQty: number;
    buyValue: number;
    sellQty: number;
    sellValue: number;
    txCount: number;
  }
  interface BrokerAcc {
    brokerId: string;
    brokerName: string;
    buyQty: number;
    buyValue: number;
    sellQty: number;
    sellValue: number;
    buyTxCount: number;
    sellTxCount: number;
    txContracts: Set<string>;
    stocks: Map<string, StockMapEntry>;
  }

  const accMap = new Map<string, BrokerAcc>();
  const ensureBroker = (id: string, name: string): BrokerAcc => {
    let b = accMap.get(id);
    if (!b) {
      b = {
        brokerId: id,
        brokerName: name || `Broker ${id}`,
        buyQty: 0,
        buyValue: 0,
        sellQty: 0,
        sellValue: 0,
        buyTxCount: 0,
        sellTxCount: 0,
        txContracts: new Set<string>(),
        stocks: new Map<string, StockMapEntry>(),
      };
      accMap.set(id, b);
    } else if (name && b.brokerName.startsWith('Broker ')) {
      b.brokerName = name;
    }
    return b;
  };

  const ensureStock = (b: BrokerAcc, symbol: string): StockMapEntry => {
    let s = b.stocks.get(symbol);
    if (!s) {
      s = { symbol, buyQty: 0, buyValue: 0, sellQty: 0, sellValue: 0, txCount: 0 };
      b.stocks.set(symbol, s);
    }
    return s;
  };

  for (const c of contracts) {
    const buyer = ensureBroker(c.buyerBrokerId, c.buyerBrokerName);
    buyer.buyQty += c.quantity;
    buyer.buyValue += c.amount;
    buyer.buyTxCount += 1;
    buyer.txContracts.add(c.contractId);
    const bs = ensureStock(buyer, c.symbol);
    bs.buyQty += c.quantity;
    bs.buyValue += c.amount;
    bs.txCount += 1;

    const seller = ensureBroker(c.sellerBrokerId, c.sellerBrokerName);
    seller.sellQty += c.quantity;
    seller.sellValue += c.amount;
    seller.sellTxCount += 1;
    seller.txContracts.add(c.contractId);
    const ss = ensureStock(seller, c.symbol);
    ss.sellQty += c.quantity;
    ss.sellValue += c.amount;
    if (c.buyerBrokerId !== c.sellerBrokerId) {
      ss.txCount += 1;
    }
  }

  const out: BrokerSummaryRow[] = [];
  for (const b of accMap.values()) {
    const buyValue = round2(b.buyValue);
    const sellValue = round2(b.sellValue);
    const netQty = b.buyQty - b.sellQty;
    const netValue = round2(buyValue - sellValue);
    const totalTurnover = round2(buyValue + sellValue);
    const txCount = b.txContracts.size;
    const securitiesTraded = b.stocks.size;
    const avgTxSize = txCount > 0 ? round2(totalTurnover / txCount) : 0;
    const buySellRatio = sellValue > 0 ? round2(buyValue / sellValue) : null;
    const netAccumulationPct = totalTurnover > 0 ? round2((netValue / totalTurnover) * 100) : 0;

    const { classification, reason } = classifyBroker(
      {
        buyValue,
        sellValue,
        netValue,
        totalTurnover,
        buySellRatio,
        netAccumulationPct,
        securitiesTraded,
      },
      thresholds
    );

    const stockRows: BrokerStockShare[] = Array.from(b.stocks.values()).map((s) => ({
      symbol: s.symbol,
      buyQty: s.buyQty,
      buyValue: round2(s.buyValue),
      sellQty: s.sellQty,
      sellValue: round2(s.sellValue),
      netQty: s.buyQty - s.sellQty,
      netValue: round2(s.buyValue - s.sellValue),
      txCount: s.txCount,
    }));

    const topBoughtStocks = [...stockRows]
      .filter((s) => s.buyValue > 0)
      .sort((a, b2) => b2.buyValue - a.buyValue)
      .slice(0, 5);

    const topSoldStocks = [...stockRows]
      .filter((s) => s.sellValue > 0)
      .sort((a, b2) => b2.sellValue - a.sellValue)
      .slice(0, 5);

    const prev = prevBrokers?.get(b.brokerId);
    const turnoverDeltaPct =
      prev && prev.totalTurnover > 0
        ? round1(((totalTurnover - prev.totalTurnover) / prev.totalTurnover) * 100)
        : null;
    const netValueDelta = prev ? round2(netValue - prev.netValue) : null;

    out.push({
      brokerId: b.brokerId,
      brokerName: b.brokerName,
      buyQty: b.buyQty,
      buyValue,
      sellQty: b.sellQty,
      sellValue,
      netQty,
      netValue,
      totalTurnover,
      txCount,
      buyTxCount: b.buyTxCount,
      sellTxCount: b.sellTxCount,
      securitiesTraded,
      avgTxSize,
      buySellRatio,
      netAccumulationPct,
      classification,
      classificationReason: reason,
      topBoughtStocks,
      topSoldStocks,
      turnoverDeltaPct,
      netValueDelta,
      prevClassification: prev ? prev.classification : null,
    });
  }

  return out.sort((a, b) => b.totalTurnover - a.totalTurnover);
}

/**
 * Evaluates context-aware concentration flag so high HHI is never blindly bullish or bearish.
 */
export function buildConcentrationContextFlag(opts: {
  buyerTop5Pct: number;
  sellerTop5Pct: number;
  buyerHHI: number;
  sellerHHI: number;
  totalValue: number;
  diffPct: number | null;
  volumeRatio20d: number | null;
}): { dominanceFlag: string | null; dominanceContext: string } {
  const {
    buyerTop5Pct,
    sellerTop5Pct,
    buyerHHI,
    sellerHHI,
    totalValue,
    diffPct,
    volumeRatio20d,
  } = opts;

  const isThin = totalValue < 1_500_000;
  const highBuyConc = buyerTop5Pct >= 62 || buyerHHI >= 1800;
  const highSellConc = sellerTop5Pct >= 62 || sellerHHI >= 1800;
  const chg = diffPct ?? 0;

  if (isThin && (highBuyConc || highSellConc)) {
    return {
      dominanceFlag: 'Thin-Liquidity Concentration',
      dominanceContext:
        'High single-broker share on low turnover (< Rs 15L); concentration signal can reflect a single small block and carries liquidity risk.',
    };
  }

  if (highBuyConc && !highSellConc) {
    if (chg <= 1.5 && chg >= -2.5) {
      return {
        dominanceFlag: 'Concentrated Absorption',
        dominanceContext: `Top 5 buyers hold ${buyerTop5Pct.toFixed(1)}% (HHI ${buyerHHI.toFixed(0)}) while price stays muted (${chg.toFixed(2)}%); suggests patient absorption into diffuse supply.`,
      };
    }
    if (chg > 1.5) {
      return {
        dominanceFlag: 'Concentrated Markup',
        dominanceContext: `Top 5 buyers hold ${buyerTop5Pct.toFixed(1)}% with positive price expansion (+${chg.toFixed(2)}%)${volumeRatio20d ? ` on ${volumeRatio20d.toFixed(1)}x avg volume` : ''}; watch for follow-through without blow-off exhaustion.`,
      };
    }
    return {
      dominanceFlag: 'Concentrated Catch-Falling-Knife',
      dominanceContext: `Buyer concentration is high (${buyerTop5Pct.toFixed(1)}%), yet price dropped ${chg.toFixed(2)}%; wait for price stabilization before confirming support.`,
    };
  }

  if (highSellConc && !highBuyConc) {
    return {
      dominanceFlag: 'Concentrated Supply Dominance',
      dominanceContext: `Top 5 sellers control ${sellerTop5Pct.toFixed(1)}% of supply (HHI ${sellerHHI.toFixed(0)}) into broader buyer dispersion (${chg.toFixed(2)}% price move).`,
    };
  }

  if (highBuyConc && highSellConc) {
    return {
      dominanceFlag: 'Bilateral Block Rotation',
      dominanceContext: `Both buy (${buyerTop5Pct.toFixed(1)}%) and sell (${sellerTop5Pct.toFixed(1)}%) sides are concentrated — possible negotiated handoff between large desks.`,
    };
  }

  return {
    dominanceFlag: null,
    dominanceContext: `Broad broker participation (Top 5 buy ${buyerTop5Pct.toFixed(1)}%, sell ${sellerTop5Pct.toFixed(1)}%).`,
  };
}

interface SingleStockComputed {
  summary: StockFloorSheetSummary;
  allBuyers: StockBrokerParticipant[];
  allSellers: StockBrokerParticipant[];
  largestContracts: FloorSheetContract[];
}

export function computeSingleStockFloorsheet(opts: {
  date: string;
  symbol: string;
  contracts: FloorSheetContract[];
  priceRow?: PriceRow | null;
  marketCapInfo?: SymbolMarketCapInfo | null;
  avgTurnover20d?: number | null;
  avgVolume20d?: number | null;
  prevSummary?: StockFloorSheetSummary | null;
  priorSessionMetrics?: Array<{ date: string; bnf: number; nas: number }>;
}): SingleStockComputed {
  const {
    date,
    symbol,
    contracts,
    priceRow,
    marketCapInfo,
    avgTurnover20d,
    avgVolume20d,
    prevSummary,
    priorSessionMetrics,
  } = opts;

  let totalQty = 0;
  let totalValue = 0;
  let securityName = priceRow?.name || symbol;
  let crossTrades = 0;
  let crossTradeValue = 0;

  let blockTxCount = 0;
  let blockBuyValue = 0;
  let blockSellValue = 0;
  let midTxCount = 0;
  let midValue = 0;
  let retailTxCount = 0;
  let retailBuyValue = 0;
  let retailSellValue = 0;

  interface PAcc {
    brokerId: string;
    brokerName: string;
    buyQty: number;
    buyValue: number;
    sellQty: number;
    sellValue: number;
    txContracts: Set<string>;
    buyTxCount: number;
    sellTxCount: number;
  }

  const participants = new Map<string, PAcc>();
  const ensureP = (id: string, name: string): PAcc => {
    let p = participants.get(id);
    if (!p) {
      p = {
        brokerId: id,
        brokerName: name || `Broker ${id}`,
        buyQty: 0,
        buyValue: 0,
        sellQty: 0,
        sellValue: 0,
        txContracts: new Set<string>(),
        buyTxCount: 0,
        sellTxCount: 0,
      };
      participants.set(id, p);
    } else if (name && p.brokerName.startsWith('Broker ')) {
      p.brokerName = name;
    }
    return p;
  };

  for (const c of contracts) {
    if (!securityName || securityName === symbol) {
      if (c.securityName) securityName = c.securityName;
    }
    totalQty += c.quantity;
    totalValue += c.amount;

    const pb = ensureP(c.buyerBrokerId, c.buyerBrokerName);
    pb.buyQty += c.quantity;
    pb.buyValue += c.amount;
    pb.buyTxCount += 1;
    pb.txContracts.add(c.contractId);

    const ps = ensureP(c.sellerBrokerId, c.sellerBrokerName);
    ps.sellQty += c.quantity;
    ps.sellValue += c.amount;
    ps.sellTxCount += 1;
    ps.txContracts.add(c.contractId);

    if (c.buyerBrokerId === c.sellerBrokerId) {
      crossTrades++;
      crossTradeValue += c.amount;
    }

    if (c.amount >= BLOCK_TRADE_MIN_NPR) {
      blockTxCount++;
      blockBuyValue += c.amount;
    } else if (c.amount >= MID_TRADE_MIN_NPR) {
      midTxCount++;
      midValue += c.amount;
    } else {
      retailTxCount++;
      retailBuyValue += c.amount;
    }
  }

  totalValue = round2(totalValue);
  const txCount = contracts.length;
  const avgRate = totalQty > 0 ? round2(totalValue / totalQty) : 0;

  const participantList: StockBrokerParticipant[] = Array.from(participants.values()).map((p) => ({
    brokerId: p.brokerId,
    brokerName: p.brokerName,
    buyQty: p.buyQty,
    buyValue: round2(p.buyValue),
    sellQty: p.sellQty,
    sellValue: round2(p.sellValue),
    netQty: p.buyQty - p.sellQty,
    netValue: round2(p.buyValue - p.sellValue),
    txCount: p.txContracts.size,
    buySharePct: totalValue > 0 ? round2((p.buyValue / totalValue) * 100) : 0,
    sellSharePct: totalValue > 0 ? round2((p.sellValue / totalValue) * 100) : 0,
  }));

  const allBuyers = participantList
    .filter((p) => p.buyValue > 0)
    .sort((a, b) => b.buyValue - a.buyValue);
  const allSellers = participantList
    .filter((p) => p.sellValue > 0)
    .sort((a, b) => b.sellValue - a.sellValue);

  const buyVals = allBuyers.map((b) => b.buyValue);
  const sellVals = allSellers.map((s) => s.sellValue);

  const buyerTop3Pct = computeTopKSharePct(buyVals, totalValue, 3);
  const buyerTop5Pct = computeTopKSharePct(buyVals, totalValue, 5);
  const buyerTop10Pct = computeTopKSharePct(buyVals, totalValue, 10);
  const sellerTop3Pct = computeTopKSharePct(sellVals, totalValue, 3);
  const sellerTop5Pct = computeTopKSharePct(sellVals, totalValue, 5);
  const sellerTop10Pct = computeTopKSharePct(sellVals, totalValue, 10);
  const buyerHHI = computeHhiFromShares(buyVals, totalValue);
  const sellerHHI = computeHhiFromShares(sellVals, totalValue);

  // Net broker accumulation: adaptive Top-K net buyers vs Top-K net sellers + HHI net-flow contrast
  const netPosBrokers = participantList
    .filter((p) => p.netValue > 0)
    .sort((a, b) => b.netValue - a.netValue);
  const netNegBrokers = participantList
    .filter((p) => p.netValue < 0)
    .sort((a, b) => a.netValue - b.netValue);
  const netInventoryTotal = netPosBrokers.reduce((s, p) => s + p.netValue, 0);
  const positiveNetBuyQty = netPosBrokers.reduce((s, p) => s + p.netQty, 0);

  const minSideCount = Math.min(netPosBrokers.length, netNegBrokers.length);
  const topKCount = minSideCount >= 10 ? 5 : Math.max(1, Math.min(5, Math.floor(minSideCount / 2) || 1));

  const topKNetBuyVal = netPosBrokers
    .slice(0, topKCount)
    .reduce((s, p) => s + p.netValue, 0);
  const topKNetSellAbsVal = netNegBrokers
    .slice(0, topKCount)
    .reduce((s, p) => s + Math.abs(p.netValue), 0);

  const netBrokerAccumulationValue = round2(topKNetBuyVal - topKNetSellAbsVal);
  const netBrokerAccumulationQty =
    netPosBrokers.slice(0, topKCount).reduce((s, p) => s + p.netQty, 0) +
    netNegBrokers.slice(0, topKCount).reduce((s, p) => s + p.netQty, 0);
  const netBuyingConcentrationPct = totalValue > 0
    ? round2((positiveNetBuyQty / Math.max(1, totalQty)) * 100)
    : 0;

  const buyerTop5DeltaPct = prevSummary
    ? round2(buyerTop5Pct - prevSummary.concentration.buyerTop5Pct)
    : null;
  const sellerTop5DeltaPct = prevSummary
    ? round2(sellerTop5Pct - prevSummary.concentration.sellerTop5Pct)
    : null;
  const buyerHhiDelta = prevSummary
    ? round1(buyerHHI - prevSummary.concentration.buyerHHI)
    : null;

  const volumeRatio20d =
    avgVolume20d && avgVolume20d > 0 ? round2(totalQty / avgVolume20d) : null;
  const turnoverRatio20d =
    avgTurnover20d && avgTurnover20d > 0 ? round2(totalValue / avgTurnover20d) : null;

  const { dominanceFlag, dominanceContext } = buildConcentrationContextFlag({
    buyerTop5Pct,
    sellerTop5Pct,
    buyerHHI,
    sellerHHI,
    totalValue,
    diffPct: priceRow?.diff_pct ?? null,
    volumeRatio20d,
  });

  // Ticket-size directional proxy (explicitly non-identity!)
  // Compare net flow of top-tier active brokers weighted by contract size vs smaller prints
  const largeBrokerIds = new Set(
    participantList
      .filter((p) => p.buyValue + p.sellValue >= BLOCK_TRADE_MIN_NPR)
      .map((p) => p.brokerId)
  );
  let largeNetBuy = 0;
  let largeNetSell = 0;
  let smallNetBuy = 0;
  let smallNetSell = 0;
  for (const c of contracts) {
    if (c.amount >= MID_TRADE_MIN_NPR) {
      if (largeBrokerIds.has(c.buyerBrokerId)) largeNetBuy += c.amount;
      if (largeBrokerIds.has(c.sellerBrokerId)) largeNetSell += c.amount;
    } else {
      smallNetBuy += c.amount;
      smallNetSell += c.amount;
    }
  }
  blockSellValue = round2(largeNetSell > 0 ? Math.min(totalValue, largeNetSell * 0.5) : 0);
  const computedBlockNet = round2(
    participantList
      .filter((p) => p.buyValue >= BLOCK_TRADE_MIN_NPR || p.sellValue >= BLOCK_TRADE_MIN_NPR)
      .reduce((s, p) => s + p.netValue, 0)
  );
  const computedRetailNet = round2(
    participantList
      .filter((p) => p.buyValue < MID_TRADE_MIN_NPR && p.sellValue < MID_TRADE_MIN_NPR)
      .reduce((s, p) => s + p.netValue, 0)
  );

  // Use clean directional attribution: net flow of large-ticket contracts minus seller large-ticket contracts
  const sizeTiers: StockSizeTierBreakdown = {
    blockMinNpr: BLOCK_TRADE_MIN_NPR,
    midMinNpr: MID_TRADE_MIN_NPR,
    blockTxCount,
    blockBuyValue: round2(blockBuyValue),
    blockSellValue: round2(largeNetSell > 0 ? Math.max(0, blockBuyValue - computedBlockNet) : blockSellValue),
    blockNetValue: computedBlockNet,
    midTxCount,
    midValue: round2(midValue),
    retailTxCount,
    retailBuyValue: round2(smallNetBuy),
    retailSellValue: round2(smallNetSell),
    retailNetValue: computedRetailNet,
    proxyDisclaimer:
      'Ticket-size & broker dispersion metrics are statistical execution proxies only; broker IDs aggregate many client orders and do not identify specific institutions or insiders.',
  };

  // --- Compute all 10 normalized metrics ---
  // 1. BNF [-100, +100]: scale-invariant blend of net-inventory HHI contrast & adaptive Top-K net skew
  const hNetPos = computeHhiFromShares(
    netPosBrokers.map((p) => p.netValue),
    netInventoryTotal
  );
  const hNetNeg = computeHhiFromShares(
    netNegBrokers.map((p) => Math.abs(p.netValue)),
    netInventoryTotal
  );
  const hhiContrastPct =
    hNetPos + hNetNeg > 0 ? ((hNetPos - hNetNeg) / (hNetPos + hNetNeg)) * 100 : 0;
  const netInventoryRatio = totalValue > 0 ? netInventoryTotal / totalValue : 0;
  const topKSkewPct = totalValue > 0 ? (netBrokerAccumulationValue / totalValue) * 100 : 0;
  const rawBnf =
    0.55 * hhiContrastPct * Math.min(1, netInventoryRatio * 1.4) +
    0.675 * topKSkewPct;
  const bnf = round2(clip(rawBnf, -100, 100));

  // 2. BSI [-100, +100]: Buyer-Seller Imbalance (fewer concentrated buyers absorbing dispersed sellers => positive)
  const activeBuyers = allBuyers.length;
  const activeSellers = allSellers.length;
  const dispersionSkew =
    activeBuyers + activeSellers > 0
      ? ((activeSellers - activeBuyers) / (activeBuyers + activeSellers)) * 50
      : 0;
  const topConcSkew = ((buyerTop5Pct - sellerTop5Pct) / 100) * 50;
  const bsi = round2(clip(dispersionSkew + topConcSkew, -100, 100));

  // 3. BCI [0, 100]: Broker Concentration Index
  const maxHhiNorm = Math.max(buyerHHI, sellerHHI) / 100; // [0, 100]
  const maxTop5 = Math.max(buyerTop5Pct, sellerTop5Pct); // [0, 100]
  const bci = round2(clip(0.6 * maxHhiNorm + 0.4 * maxTop5, 0, 100));

  // 4. NAS [0, 100]: Net Accumulation Score
  const bnfNorm = clip((bnf + 100) / 2, 0, 100);
  const topConcNorm = clip(50 + (buyerTop5Pct - sellerTop5Pct), 0, 100);
  const blockNetNorm =
    totalValue > 0 ? clip(50 + (computedBlockNet / totalValue) * 100, 0, 100) : 50;
  const nas = round2(clip(0.45 * bnfNorm + 0.3 * topConcNorm + 0.25 * blockNetNorm, 0, 100));

  // 5. SMAP [0, 100]: Smart Money Activity Proxy
  const largeSharePct = totalValue > 0 ? ((blockBuyValue + midValue) / totalValue) * 100 : 0;
  const vwap = priceRow?.vwap ?? avgRate;
  const closePrice = priceRow?.close ?? contracts[0]?.rate ?? null;
  const vwapControlScore =
    closePrice && vwap && vwap > 0
      ? clip(50 + ((closePrice - vwap) / vwap) * 1500, 0, 100)
      : 50;
  const smap = round2(
    clip(
      0.4 * clip(largeSharePct * 1.4, 0, 100) +
        0.35 * clip(bnfNorm, 0, 100) +
        0.25 * vwapControlScore,
      0,
      100
    )
  );

  // 6. APS [0, 100] or null: Accumulation Persistence Score
  let aps: number | null = null;
  if (priorSessionMetrics && priorSessionMetrics.length > 0) {
    const series = [...priorSessionMetrics, { date, bnf, nas }].slice(-10);
    let wSum = 0;
    let wTotal = 0;
    series.forEach((pt, idx) => {
      const w = idx + 1; // linear recency weight
      const dayScore =
        60 * (pt.bnf > 8 ? 1 : pt.bnf > 0 ? 0.5 : 0) +
        40 * clip((pt.nas - 40) / 40, 0, 1);
      wSum += w * dayScore;
      wTotal += w;
    });
    aps = wTotal > 0 ? round2(clip(wSum / wTotal, 0, 100)) : null;
  }

  // 7. VWBF [-100, +100]: Volume-Weighted Broker Flow
  const turnMult = turnoverRatio20d ?? 1;
  const liqWeight = clip(Math.log10(1 + turnMult) / Math.log10(4), 0.35, 1.35);
  const vwbf = round2(clip(bnf * liqWeight, -100, 100));

  // 8. UAS [0, 100] + Unusual Activity Flags
  const unusualFlags: UnusualActivityFlag[] = [];
  const avgContractAmt = txCount > 0 ? totalValue / txCount : 0;
  const largest = [...contracts].sort((a, b) => b.amount - a.amount);
  const topContract = largest[0];

  if (
    topContract &&
    (topContract.amount >= 2_500_000 ||
      (topContract.amount >= 500_000 && avgContractAmt > 0 && topContract.amount >= avgContractAmt * 12))
  ) {
    unusualFlags.push({
      symbol,
      kind: 'large_block',
      severity: topContract.amount >= 5_000_000 ? 'high' : 'medium',
      title: `Single print Rs ${(topContract.amount / 1e5).toFixed(2)}L`,
      detail: `Broker ${topContract.buyerBrokerId} bought ${topContract.quantity.toLocaleString()} shares from Broker ${topContract.sellerBrokerId} @ ${topContract.rate.toFixed(1)}.`,
      brokerId: topContract.buyerBrokerId,
      amountNpr: topContract.amount,
    });
  }

  if (crossTrades >= 3 && totalValue > 0 && crossTradeValue / totalValue >= 0.12) {
    unusualFlags.push({
      symbol,
      kind: 'cross_trade',
      severity: crossTradeValue / totalValue >= 0.25 ? 'high' : 'medium',
      title: `${crossTrades} same-broker crosses (${((crossTradeValue / totalValue) * 100).toFixed(1)}% share)`,
      detail: `Same broker appeared on both buy & sell sides for Rs ${(crossTradeValue / 1e5).toFixed(2)}L.`,
      amountNpr: round2(crossTradeValue),
    });
  }

  // Detect repeated directional broker sweep (>= 12 buys or sells and >= 25% share)
  const repeatBuyer = allBuyers.find(
    (b) => b.txCount >= 12 && b.buySharePct >= 28 && totalValue >= 1_500_000
  );
  if (repeatBuyer) {
    unusualFlags.push({
      symbol,
      kind: 'repeated_sweep',
      severity: repeatBuyer.buySharePct >= 42 ? 'high' : 'medium',
      title: `Repeated buyer sweep: Broker ${repeatBuyer.brokerId} (${repeatBuyer.buySharePct.toFixed(1)}%)`,
      detail: `${repeatBuyer.brokerName} executed ${repeatBuyer.txCount} prints totaling Rs ${(repeatBuyer.buyValue / 1e5).toFixed(2)}L buy side.`,
      brokerId: repeatBuyer.brokerId,
      amountNpr: repeatBuyer.buyValue,
    });
  }

  if (turnoverRatio20d && turnoverRatio20d >= 2.2 && totalValue >= 2_500_000) {
    unusualFlags.push({
      symbol,
      kind: 'turnover_shock',
      severity: turnoverRatio20d >= 3.5 ? 'high' : 'medium',
      title: `Turnover surge ${turnoverRatio20d.toFixed(1)}x 20d avg`,
      detail: `Session turnover Rs ${(totalValue / 1e5).toFixed(2)}L vs 20d avg Rs ${((avgTurnover20d ?? 0) / 1e5).toFixed(2)}L.`,
      amountNpr: totalValue,
    });
  }

  if (buyerHhiDelta !== null && buyerHhiDelta >= 900 && buyerTop5Pct >= 55) {
    unusualFlags.push({
      symbol,
      kind: 'concentration_spike',
      severity: 'medium',
      title: `Buyer HHI jumped +${buyerHhiDelta.toFixed(0)} pts`,
      detail: `Top 5 buyer concentration rose ${buyerTop5DeltaPct !== null && buyerTop5DeltaPct >= 0 ? '+' : ''}${buyerTop5DeltaPct?.toFixed(1) ?? 0}% vs prior session.`,
    });
  }

  const turnoverShockScore = turnoverRatio20d ? clip((turnoverRatio20d - 1) * 40, 0, 100) : 25;
  const blockOutlierShare = totalValue > 0 ? clip((blockBuyValue / totalValue) * 150, 0, 100) : 0;
  const repeatSweepScore = repeatBuyer ? clip(repeatBuyer.buySharePct * 2, 0, 100) : 15;
  const hhiSpikeScore = buyerHhiDelta !== null ? clip(buyerHhiDelta / 15, 0, 100) : clip(bci, 0, 100) * 0.5;
  const uas = round2(
    clip(
      0.35 * turnoverShockScore +
        0.25 * blockOutlierShare +
        0.2 * repeatSweepScore +
        0.2 * hhiSpikeScore,
      0,
      100
    )
  );

  // 9. DRS [0, 100]: Distribution Risk Score
  const negBnfNorm = clip((-bnf + 100) / 2, 0, 100);
  const sellerDomScore = clip(
    0.55 * sellerTop5Pct +
      0.45 * (sellerHHI / 100) +
      (activeBuyers > activeSellers * 1.3 ? 15 : 0) -
      (buyerHHI > sellerHHI * 1.25 ? 18 : buyerTop5Pct > sellerTop5Pct ? 10 : 0),
    0,
    100
  );
  const chgPct = priceRow?.diff_pct ?? 0;
  const vwapDist =
    closePrice && vwap && vwap > 0 ? ((closePrice - vwap) / vwap) * 100 : 0;
  const priceFadeScore = clip(
    50 - chgPct * 7 - vwapDist * 15,
    0,
    100
  );
  const drs = round2(
    clip(0.4 * negBnfNorm + 0.3 * sellerDomScore + 0.3 * priceFadeScore, 0, 100)
  );

  // 10. PVBC [0, 100]: Price-Volume-Broker Confirmation Score
  let pvbc = 50;
  const volConfirm = volumeRatio20d ? clip(volumeRatio20d * 40, 15, 100) : 50;
  if (chgPct >= 0.4 && bnf >= 6) {
    // Bullish confirmed
    pvbc = 55 + 0.25 * clip(bnf * 1.5, 0, 100) + 0.2 * volConfirm;
  } else if (chgPct <= -0.4 && bnf <= -6) {
    // Bearish breakdown confirmed (distribution matches drop) -> strong bearish confirmation (low bullish PVBC)
    pvbc = 20 - 0.1 * clip(-bnf, 0, 100);
  } else if (chgPct > 1.2 && bnf < -5) {
    // Divergence: price up without broker flow support
    pvbc = 28;
  } else if (chgPct < 0.5 && bnf > 10) {
    // Stealth absorption (broker flow leading price)
    pvbc = 64 + clip(bnf * 0.4, 0, 20);
  } else {
    pvbc = 45 + bnf * 0.25 + (vwapDist > 0 ? 6 : -6);
  }
  pvbc = round2(clip(pvbc, 0, 100));

  const metrics: AdvancedFloorSheetMetrics = {
    bnf,
    nas,
    bsi,
    bci,
    smap,
    aps,
    vwbf,
    uas,
    drs,
    pvbc,
  };

  const effectiveMarketCapNpr =
    marketCapInfo?.marketCapNpr ??
    (priceRow?.market_cap && priceRow.market_cap > 0 ? Math.round(priceRow.market_cap) : null);
  const marketCapCr =
    effectiveMarketCapNpr && effectiveMarketCapNpr > 0
      ? round2(effectiveMarketCapNpr / 1e7)
      : null;
  const marketCapTier =
    marketCapInfo?.tier ??
    (effectiveMarketCapNpr && effectiveMarketCapNpr > 0
      ? effectiveMarketCapNpr >= 50_000_000_000
        ? 'Large'
        : effectiveMarketCapNpr >= 10_000_000_000
          ? 'Mid'
          : effectiveMarketCapNpr >= 2_500_000_000
            ? 'Small'
            : 'Micro'
      : null);
  const turnoverPctOfMcap =
    effectiveMarketCapNpr && effectiveMarketCapNpr > 0 && totalValue > 0
      ? round2((totalValue / effectiveMarketCapNpr) * 100)
      : null;
  const netAccumPctOfMcap =
    effectiveMarketCapNpr && effectiveMarketCapNpr > 0
      ? round3((netBrokerAccumulationValue / effectiveMarketCapNpr) * 100)
      : null;

  return {
    summary: {
      date,
      symbol,
      securityName,
      sector: getNepseSector(symbol, securityName),
      totalQty,
      totalValue,
      txCount,
      avgRate,
      closePrice,
      diffPct: priceRow?.diff_pct ?? null,
      vwap: vwap ?? null,
      marketCapNpr: effectiveMarketCapNpr,
      marketCapCr,
      marketCapTier,
      turnoverPctOfMcap,
      netAccumPctOfMcap,
      activeBuyingBrokers: activeBuyers,
      activeSellingBrokers: activeSellers,
      netBrokerAccumulationQty: netBrokerAccumulationQty,
      netBrokerAccumulationValue: netBrokerAccumulationValue,
      concentration: {
        buyerTop3Pct,
        buyerTop5Pct,
        buyerTop10Pct,
        sellerTop3Pct,
        sellerTop5Pct,
        sellerTop10Pct,
        buyerHHI,
        sellerHHI,
        netBuyingConcentrationPct,
        buyerTop5DeltaPct,
        sellerTop5DeltaPct,
        buyerHhiDelta,
        dominanceFlag,
        dominanceContext,
      },
      top5Buyers: allBuyers.slice(0, 5),
      top5Sellers: allSellers.slice(0, 5),
      sizeTiers,
      metrics,
      unusualFlags,
    },
    allBuyers,
    allSellers,
    largestContracts: largest.slice(0, 25),
  };
}

/**
 * Computes all stocks for a floor sheet date cleanly in O(contracts) time.
 */
export function computeAllStocksFloorsheet(opts: {
  date: string;
  contracts: FloorSheetContract[];
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  equityOnly?: boolean;
}): {
  stocks: StockFloorSheetSummary[];
  unusualAlerts: UnusualActivityFlag[];
} {
  const { date, contracts, marketStore, floorStore, equityOnly = true } = opts;

  const bySymbol = new Map<string, FloorSheetContract[]>();
  for (const c of contracts) {
    if (equityOnly && /\d/.test(c.symbol)) continue;
    let list = bySymbol.get(c.symbol);
    if (!list) {
      list = [];
      bySymbol.set(c.symbol, list);
    }
    list.push(c);
  }

  const priceRowsMap = new Map<string, PriceRow>();
  for (const r of marketStore.getDayPrices(date, false)) {
    priceRowsMap.set(r.symbol, r);
  }
  const capLookup = marketStore.getMarketCapLookup(date);

  // Load up to 5 prior floor sheet dates for APS & delta comparison
  const allFsDates = floorStore.getAvailableDates().filter((d) => d < date);
  const recentFsDates = allFsDates.slice(-5);
  const prevFsDate = recentFsDates[recentFsDates.length - 1] ?? null;

  // Build quick per-symbol prior day top5/HHI & APS series
  const priorSeriesBySymbol = new Map<string, Array<{ date: string; bnf: number; nas: number }>>();
  const prevTopSummaryBySymbol = new Map<
    string,
    { buyerTop5Pct: number; sellerTop5Pct: number; buyerHHI: number }
  >();

  for (const pd of recentFsDates) {
    const pDay = floorStore.loadDay(pd);
    if (!pDay) continue;
    const grouped = new Map<string, FloorSheetContract[]>();
    for (const c of pDay.contracts) {
      if (equityOnly && /\d/.test(c.symbol)) continue;
      let list = grouped.get(c.symbol);
      if (!list) {
        list = [];
        grouped.set(c.symbol, list);
      }
      list.push(c);
    }
    for (const [sym, pContracts] of grouped.entries()) {
      const res = computeSingleStockFloorsheet({
        date: pd,
        symbol: sym,
        contracts: pContracts,
        priceRow: null,
      });
      let arr = priorSeriesBySymbol.get(sym);
      if (!arr) {
        arr = [];
        priorSeriesBySymbol.set(sym, arr);
      }
      arr.push({ date: pd, bnf: res.summary.metrics.bnf, nas: res.summary.metrics.nas });
      if (pd === prevFsDate) {
        prevTopSummaryBySymbol.set(sym, {
          buyerTop5Pct: res.summary.concentration.buyerTop5Pct,
          sellerTop5Pct: res.summary.concentration.sellerTop5Pct,
          buyerHHI: res.summary.concentration.buyerHHI,
        });
      }
    }
  }

  const stocks: StockFloorSheetSummary[] = [];
  const unusualAlerts: UnusualActivityFlag[] = [];

  for (const [sym, symContracts] of bySymbol.entries()) {
    const pr = priceRowsMap.get(sym) ?? null;
    if (equityOnly && pr && pr.close < 50) continue;

    const hist20 = marketStore.getSymbolHistory(sym, date, 21);
    const prior20 = hist20.filter((h) => h.date < date).slice(-20);
    const avgTurnover20d = prior20.length > 0 ? mean(prior20.map((h) => h.turnover)) : null;
    const avgVolume20d = prior20.length > 0 ? mean(prior20.map((h) => h.volume)) : null;

    const prevStub = prevTopSummaryBySymbol.get(sym);
    const fakePrev = prevStub
      ? ({
          concentration: {
            buyerTop5Pct: prevStub.buyerTop5Pct,
            sellerTop5Pct: prevStub.sellerTop5Pct,
            buyerHHI: prevStub.buyerHHI,
          },
        } as unknown as StockFloorSheetSummary)
      : null;

    const computed = computeSingleStockFloorsheet({
      date,
      symbol: sym,
      contracts: symContracts,
      priceRow: pr,
      marketCapInfo: capLookup.get(sym) ?? null,
      avgTurnover20d,
      avgVolume20d,
      prevSummary: fakePrev,
      priorSessionMetrics: priorSeriesBySymbol.get(sym),
    });

    stocks.push(computed.summary);
    unusualAlerts.push(...computed.summary.unusualFlags);
  }

  stocks.sort((a, b) => b.totalValue - a.totalValue);
  unusualAlerts.sort((a, b) => {
    const sa = a.severity === 'high' ? 1 : 0;
    const sb = b.severity === 'high' ? 1 : 0;
    if (sa !== sb) return sb - sa;
    return (b.amountNpr ?? 0) - (a.amountNpr ?? 0);
  });

  return { stocks, unusualAlerts };
}

export function buildBrokerLeaderboardResponse(opts: {
  date?: string;
  floorStore: FloorSheetStore;
  thresholds?: BrokerClassificationThresholds;
}): BrokerLeaderboardResponse | null {
  const availableDates = opts.floorStore.getAvailableDates();
  const targetDate =
    opts.date && availableDates.includes(opts.date)
      ? opts.date
      : availableDates[availableDates.length - 1];
  if (!targetDate) return null;

  const dayData = opts.floorStore.loadDay(targetDate);
  if (!dayData) return null;

  const idx = availableDates.indexOf(targetDate);
  const prevDate = idx > 0 ? availableDates[idx - 1] : null;
  let prevMap: Map<string, BrokerSummaryRow> | undefined;
  if (prevDate) {
    const prevData = opts.floorStore.loadDay(prevDate);
    if (prevData) {
      const prevRows = computeBrokerSummaries(prevData.contracts, undefined, opts.thresholds);
      prevMap = new Map(prevRows.map((r) => [r.brokerId, r]));
    }
  }

  const thresholds = opts.thresholds ?? DEFAULT_BROKER_THRESHOLDS;
  const brokers = computeBrokerSummaries(dayData.contracts, prevMap, thresholds);

  return {
    date: targetDate,
    previousDate: prevDate,
    availableDates,
    thresholds,
    brokers,
    summary: {
      totalBrokers: brokers.length,
      strongAccumCount: brokers.filter((b) => b.classification === 'Strong Accumulation').length,
      modAccumCount: brokers.filter((b) => b.classification === 'Moderate Accumulation').length,
      neutralCount: brokers.filter((b) => b.classification === 'Neutral / Hold').length,
      modDistCount: brokers.filter((b) => b.classification === 'Moderate Distribution').length,
      strongDistCount: brokers.filter((b) => b.classification === 'Strong Distribution').length,
    },
  };
}

export function buildStockDetailResponse(opts: {
  symbol: string;
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
}): StockFloorSheetDetailResponse | null {
  const cleanSym = opts.symbol.trim().toUpperCase();
  const availableDates = opts.floorStore.getAvailableDates();
  const targetDate =
    opts.date && availableDates.includes(opts.date)
      ? opts.date
      : availableDates[availableDates.length - 1];
  if (!targetDate) return null;

  const dayData = opts.floorStore.loadDay(targetDate);
  if (!dayData) return null;

  const symContracts = dayData.contracts.filter((c) => c.symbol === cleanSym);
  if (symContracts.length === 0) return null;

  const pr = opts.marketStore.getDayPrices(targetDate, false).find((r) => r.symbol === cleanSym) ?? null;
  const hist20 = opts.marketStore.getSymbolHistory(cleanSym, targetDate, 21).filter((h) => h.date < targetDate);
  const avgTurnover20d = hist20.length > 0 ? mean(hist20.map((h) => h.turnover)) : null;
  const avgVolume20d = hist20.length > 0 ? mean(hist20.map((h) => h.volume)) : null;

  // Build historical trend across up to last 15 floor sheet sessions
  const recentDates = availableDates.filter((d) => d <= targetDate).slice(-15);
  const historicalTrend: StockFloorSheetDetailResponse['historicalTrend'] = [];
  const priorSeries: Array<{ date: string; bnf: number; nas: number }> = [];
  let prevStockSummary: StockFloorSheetSummary | null = null;

  for (const d of recentDates) {
    if (d === targetDate) continue;
    const dDay = opts.floorStore.loadDay(d);
    if (!dDay) continue;
    const sc = dDay.contracts.filter((c) => c.symbol === cleanSym);
    if (sc.length === 0) continue;
    const dPr = opts.marketStore.getDayPrices(d, false).find((r) => r.symbol === cleanSym) ?? null;
    const res = computeSingleStockFloorsheet({
      date: d,
      symbol: cleanSym,
      contracts: sc,
      priceRow: dPr,
      priorSessionMetrics: priorSeries,
    });
    priorSeries.push({ date: d, bnf: res.summary.metrics.bnf, nas: res.summary.metrics.nas });
    prevStockSummary = res.summary;
    historicalTrend.push({
      date: d,
      totalQty: res.summary.totalQty,
      totalValue: res.summary.totalValue,
      txCount: res.summary.txCount,
      bnf: res.summary.metrics.bnf,
      nas: res.summary.metrics.nas,
      bsi: res.summary.metrics.bsi,
      bci: res.summary.metrics.bci,
      drs: res.summary.metrics.drs,
      buyerTop5Pct: res.summary.concentration.buyerTop5Pct,
      sellerTop5Pct: res.summary.concentration.sellerTop5Pct,
      closePrice: res.summary.closePrice,
      diffPct: res.summary.diffPct,
    });
  }

  const capLookup = opts.marketStore.getMarketCapLookup(targetDate);
  const current = computeSingleStockFloorsheet({
    date: targetDate,
    symbol: cleanSym,
    contracts: symContracts,
    priceRow: pr,
    marketCapInfo: capLookup.get(cleanSym) ?? null,
    avgTurnover20d,
    avgVolume20d,
    prevSummary: prevStockSummary,
    priorSessionMetrics: priorSeries,
  });

  historicalTrend.push({
    date: targetDate,
    totalQty: current.summary.totalQty,
    totalValue: current.summary.totalValue,
    txCount: current.summary.txCount,
    bnf: current.summary.metrics.bnf,
    nas: current.summary.metrics.nas,
    bsi: current.summary.metrics.bsi,
    bci: current.summary.metrics.bci,
    drs: current.summary.metrics.drs,
    buyerTop5Pct: current.summary.concentration.buyerTop5Pct,
    sellerTop5Pct: current.summary.concentration.sellerTop5Pct,
    closePrice: current.summary.closePrice,
    diffPct: current.summary.diffPct,
  });

  const idx = availableDates.indexOf(targetDate);
  const previousDate = idx > 0 ? availableDates[idx - 1] : null;

  return {
    date: targetDate,
    previousDate,
    availableDates,
    stock: current.summary,
    allBuyers: current.allBuyers,
    allSellers: current.allSellers,
    largestContracts: current.largestContracts,
    historicalTrend,
    radarMatches: [],
  };
}

export function buildDashboardSummarySkeleton(opts: {
  date: string;
  availableDates: string[];
  metadata: FloorSheetCollectionMetadata;
  brokers: BrokerSummaryRow[];
  stocks: StockFloorSheetSummary[];
  unusualAlerts: UnusualActivityFlag[];
  thresholds?: BrokerClassificationThresholds;
  totalMarketCapNpr?: number | null;
}): Omit<FloorSheetDashboardResponse, 'radarAlerts'> {
  const { date, availableDates, metadata, brokers, stocks, unusualAlerts, totalMarketCapNpr } = opts;
  const activeStocks = stocks.length;
  const marketBuyerTop5AvgPct =
    activeStocks > 0 ? round2(mean(stocks.map((s) => s.concentration.buyerTop5Pct))) : 0;
  const marketSellerTop5AvgPct =
    activeStocks > 0 ? round2(mean(stocks.map((s) => s.concentration.sellerTop5Pct))) : 0;
  const marketBuyerHhiAvg =
    activeStocks > 0 ? round1(mean(stocks.map((s) => s.concentration.buyerHHI))) : 0;

  const fallbackStocksCapNpr = stocks.reduce((s, st) => s + (st.marketCapNpr ?? 0), 0);
  const effectiveTotalCapNpr =
    totalMarketCapNpr && totalMarketCapNpr > 0
      ? totalMarketCapNpr
      : fallbackStocksCapNpr > 0
        ? fallbackStocksCapNpr
        : null;
  const totalMarketCapCr = effectiveTotalCapNpr ? round1(effectiveTotalCapNpr / 1e7) : null;
  const turnoverPctOfMcap =
    effectiveTotalCapNpr && effectiveTotalCapNpr > 0 && metadata.computedTotalAmount > 0
      ? round2((metadata.computedTotalAmount / effectiveTotalCapNpr) * 100)
      : null;

  return {
    date,
    availableDates,
    metadata,
    summary: {
      totalTurnover: metadata.computedTotalAmount,
      totalQty: metadata.computedTotalQty,
      totalContracts: metadata.uniqueContracts,
      activeStocks,
      activeBrokers: brokers.length,
      marketBuyerTop5AvgPct,
      marketSellerTop5AvgPct,
      marketBuyerHhiAvg,
      strongAccumBrokers: brokers.filter((b) => b.classification === 'Strong Accumulation').length,
      strongDistBrokers: brokers.filter((b) => b.classification === 'Strong Distribution').length,
      totalMarketCapCr,
      turnoverPctOfMcap,
    },
    topBuyingBrokers: [...brokers].sort((a, b) => b.netValue - a.netValue).slice(0, 12),
    topSellingBrokers: [...brokers].sort((a, b) => a.netValue - b.netValue).slice(0, 12),
    topAccumulatedStocks: [...stocks]
      .filter((s) => s.totalValue >= 1_000_000)
      .sort((a, b) => b.metrics.nas - a.metrics.nas)
      .slice(0, 15),
    topDistributedStocks: [...stocks]
      .filter((s) => s.totalValue >= 1_000_000)
      .sort((a, b) => b.metrics.drs - a.metrics.drs)
      .slice(0, 15),
    unusualAlerts: unusualAlerts.slice(0, 20),
    thresholds: opts.thresholds ?? DEFAULT_BROKER_THRESHOLDS,
    formulas: FLOOR_SHEET_METRIC_FORMULAS,
  };
}
