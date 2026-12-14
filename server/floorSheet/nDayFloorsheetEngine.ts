import type { StockFloorSheetSummaryRow } from '../../src/types/floorSheet.ts';
import type { MasterScreenerResponse } from '../../src/types/fundamental.ts';
import type {
  BrokerIntelligentInsight,
  CapitalStructureMetrics,
  NDayBrokerSummary,
  NDayFloorsheetResponse,
  NDayFloorsheetSymbolIntel,
  SymbolBrokerAccumRow,
} from '../../src/types/tradeDeskIntel.ts';
import type { MarketStore } from '../marketStore.ts';
import {
  loadCapitalAndFundamentalMetadata,
  normalizeBrokerKey,
  type ResolvedSymbolMetadata,
} from './capitalMetadataLoader.ts';
import { ensureSessionComputedSummaries } from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function emptyCapitalStructure(): CapitalStructureMetrics {
  return {
    paidUpCapitalNpr: null,
    paidUpShares: null,
    floatedShares: null,
    promoterHoldingPct: null,
    publicHoldingPct: null,
    lockedHoldingPct: null,
    lockInEndDate: null,
    capitalSource: 'Unverified',
    floatSource: 'Unverified',
    isEstimatedFloat: false,
    verifiedTopBrokers1Y: [],
  };
}

export interface NDayFloorsheetUniverseResult {
  response: NDayFloorsheetResponse;
  bySymbol: Map<string, NDayFloorsheetSymbolIntel>;
}

const PROVENANCE_NOTE =
  'Estimated N-Day Accumulation represents cumulative secondary-market matched broker flow over the selected floorsheet dates; prior inventory, off-market demat/DP transfers, and promoter holdings are unknown. Paid-up capital, public float, and 1Y Top Brokers are sourced separately from verified financial statements & corporate disclosures.';

export function buildNDayFloorsheetUniverse(params: {
  floorSheetStore: FloorSheetStore;
  marketStore?: MarketStore;
  masterScreener?: MasterScreenerResponse | null;
  windowDays?: number;
  endDate?: string;
}): NDayFloorsheetUniverseResult {
  const requestedWindowDays = clamp(Math.round(params.windowDays ?? 20), 1, 90);
  const allFsDates = params.floorSheetStore.getAvailableDates();
  const eligibleDates = params.endDate
    ? allFsDates.filter((d) => d <= params.endDate!)
    : allFsDates;
  const datesUsed = eligibleDates.slice(-requestedWindowDays);
  const sessionsAnalyzed = datesUsed.length;

  const dataCoverageNote =
    sessionsAnalyzed === 0
      ? `No archived floorsheet sessions available yet for the requested ${requestedWindowDays}D window.`
      : sessionsAnalyzed < requestedWindowDays
        ? `Analyzed all ${sessionsAnalyzed} archived floorsheet session(s) available (${datesUsed[0]} to ${datesUsed[datesUsed.length - 1]}) out of requested ${requestedWindowDays}D window. Missing sessions are never fabricated.`
        : `Full ${sessionsAnalyzed}D floorsheet coverage analyzed (${datesUsed[0]} to ${datesUsed[datesUsed.length - 1]}).`;

  if (sessionsAnalyzed === 0) {
    return {
      response: {
        generatedAt: new Date().toISOString(),
        requestedWindowDays,
        sessionsAnalyzed: 0,
        datesUsed: [],
        dataCoverageNote,
        provenanceNote: PROVENANCE_NOTE,
        summaryStats: {
          symbolsAnalyzed: 0,
          withFundamentalData: 0,
          withoutFundamentalData: 0,
          withVerifiedFloat: 0,
          unusualAccumulationCount: 0,
          smartMoneyCount: 0,
          distributionAlertCount: 0,
          breakoutCandidateCount: 0,
        },
        marketInsights: [],
        symbols: [],
        topAccumulation: [],
        stealthDistributionAlerts: [],
        topBrokers: [],
      },
      bySymbol: new Map(),
    };
  }

  if (params.marketStore) {
    ensureSessionComputedSummaries({
      floorSheetStore: params.floorSheetStore,
      marketStore: params.marketStore,
      dates: datesUsed,
    });
  }

  const summariesByDate = params.floorSheetStore.repo.getStockSummariesForDates(datesUsed);
  const brokerRowsByDate = params.floorSheetStore.repo.getBrokerSummariesForDates(datesUsed);
  const contractFlows = params.floorSheetStore.repo.getSymbolBrokerFlowsForDates(datesUsed);
  const capitalMetaBySym: Map<string, ResolvedSymbolMetadata> = loadCapitalAndFundamentalMetadata(
    params.floorSheetStore.db,
    params.masterScreener ?? null
  );

  // Build per-symbol multi-session accumulator
  const symSessions = new Map<string, Array<{ date: string; row: StockFloorSheetSummaryRow }>>();
  for (const d of datesUsed) {
    const bucket = summariesByDate.get(d);
    if (!bucket) continue;
    for (const row of bucket.rows) {
      const sym = row.symbol.toUpperCase();
      let arr = symSessions.get(sym);
      if (!arr) {
        arr = [];
        symSessions.set(sym, arr);
      }
      arr.push({ date: d, row });
    }
  }

  // Latest close and earlier close from MarketStore for price drift across datesUsed
  const priceSeriesBySym = new Map<string, Map<string, number>>();
  if (params.marketStore) {
    const firstDate = datesUsed[0];
    const lastDate = datesUsed[datesUsed.length - 1];
    for (const d of [firstDate, lastDate]) {
      for (const p of params.marketStore.getDayPrices(d, false)) {
        const sym = p.symbol.toUpperCase();
        let m = priceSeriesBySym.get(sym);
        if (!m) {
          m = new Map();
          priceSeriesBySym.set(sym, m);
        }
        m.set(d, p.close);
      }
    }
  }

  const symbols: NDayFloorsheetSymbolIntel[] = [];
  const bySymbol = new Map<string, NDayFloorsheetSymbolIntel>();
  const midpoint = Math.max(1, Math.floor(datesUsed.length / 2));

  // Pre-build market-wide broker symbol net flows when contract ledger is present
  const contractBrokerSymbols = new Map<
    string,
    Array<{ symbol: string; netQty: number; netValue: number; buyDays: number }>
  >();
  if (contractFlows.hasContractData) {
    for (const [symbol, bMap] of contractFlows.bySymbol.entries()) {
      for (const [brokerId, agg] of bMap.entries()) {
        if (agg.netQty === 0 && agg.netValue === 0) continue;
        let arr = contractBrokerSymbols.get(brokerId);
        if (!arr) {
          arr = [];
          contractBrokerSymbols.set(brokerId, arr);
        }
        arr.push({
          symbol,
          netQty: agg.netQty,
          netValue: agg.netValue,
          buyDays: agg.buyDays,
        });
      }
    }
  }

  for (const [symbol, entries] of symSessions.entries()) {
    entries.sort((a, b) => a.date.localeCompare(b.date));
    const latest = entries[entries.length - 1].row;
    const earliest = entries[0].row;
    const sessionsPresent = entries.length;
    const symMeta = capitalMetaBySym.get(symbol);
    const capitalStructure = symMeta?.capitalStructure ?? emptyCapitalStructure();
    const paidUpShares = capitalStructure.paidUpShares;
    const floatedShares = capitalStructure.floatedShares;

    const verified1YMap = new Map<string, string>();
    for (const vb of capitalStructure.verifiedTopBrokers1Y) {
      verified1YMap.set(normalizeBrokerKey(vb.brokerId), vb.unitsLabel);
    }

    let totalTurnover = 0;
    let totalVolume = 0;
    let nasSum = 0;
    let drsSum = 0;
    let bsiSum = 0;
    let netTop5Sum = 0;
    let top3BuySum = 0;
    let top5BuySum = 0;
    let top3SellSum = 0;
    let recentBuyWeightedVal = 0;
    let recentBuyWeightedQty = 0;
    let priorBuyWeightedVal = 0;
    let priorBuyWeightedQty = 0;

    // Fallback summary accumulators (used for price-shift tracking and when contract rows are absent)
    const fallbackBrokerMap = new Map<
      string,
      {
        buyDays: number;
        sellDays: number;
        netBuyDays: number;
        buyQty: number;
        sellQty: number;
        buyValue: number;
        sellValue: number;
        netValue: number;
        netQty: number;
      }
    >();

    const ensureFallbackBroker = (brokerId: string) => {
      let cur = fallbackBrokerMap.get(brokerId);
      if (!cur) {
        cur = {
          buyDays: 0,
          sellDays: 0,
          netBuyDays: 0,
          buyQty: 0,
          sellQty: 0,
          buyValue: 0,
          sellValue: 0,
          netValue: 0,
          netQty: 0,
        };
        fallbackBrokerMap.set(brokerId, cur);
      }
      return cur;
    };

    for (let i = 0; i < entries.length; i++) {
      const { date, row } = entries[i];
      totalTurnover += row.totalValue;
      totalVolume += row.totalQty;
      nasSum += row.metrics.nas;
      drsSum += row.metrics.drs;
      bsiSum += row.metrics.bsi;
      netTop5Sum += row.netTop5FlowValue;
      top3BuySum += row.concentration.top3BuyerPct;
      top5BuySum += row.concentration.top5BuyerPct;
      top3SellSum += row.concentration.top3SellerPct;

      const isRecentHalf = date >= datesUsed[midpoint];

      for (const b of row.topBuyBrokers || []) {
        const acc = ensureFallbackBroker(b.brokerId);
        acc.buyDays += 1;
        if (b.netValue > 0) acc.netBuyDays += 1;
        acc.buyValue += b.value;
        acc.buyQty += b.qty;
        acc.netValue += b.netValue;
        const px = b.avgRate > 0 ? b.avgRate : (row.ltp ?? 0);
        acc.netQty += px > 0 ? Math.round(b.netValue / px) : Math.max(0, b.qty);

        if (isRecentHalf) {
          recentBuyWeightedVal += b.value;
          recentBuyWeightedQty += b.qty;
        } else {
          priorBuyWeightedVal += b.value;
          priorBuyWeightedQty += b.qty;
        }
      }

      for (const s of row.topSellBrokers || []) {
        const acc = ensureFallbackBroker(s.brokerId);
        acc.sellDays += 1;
        acc.sellValue += s.value;
        acc.sellQty += s.qty;
        // Avoid double counting net if the same broker appeared in topBuyBrokers on the same day
        const boughtSameDay = (row.topBuyBrokers || []).some((b) => b.brokerId === s.brokerId);
        if (!boughtSameDay) {
          acc.netValue += s.netValue;
          const px = s.avgRate > 0 ? s.avgRate : (row.ltp ?? 0);
          acc.netQty += px > 0 ? Math.round(s.netValue / px) : -Math.max(0, s.qty);
        }
      }
    }

    const avgNas = round2(nasSum / sessionsPresent);
    const avgDrs = round2(drsSum / sessionsPresent);
    const avgBsi = round2(bsiSum / sessionsPresent);
    const totalTurnoverCr = round2(totalTurnover / 1e7);
    const avgDailyTurnoverCr = round2(totalTurnoverCr / sessionsPresent);
    const netTop5FlowCr = round2(netTop5Sum / 1e7);
    const top3BuyerConcentrationPct = round2(top3BuySum / sessionsPresent);
    const top5BuyerConcentrationPct = round2(top5BuySum / sessionsPresent);
    const top3SellerConcentrationPct = round2(top3SellSum / sessionsPresent);

    const symContracts = contractFlows.bySymbol.get(symbol);
    const useFullContractLedger = Boolean(contractFlows.hasContractData && symContracts && symContracts.size > 0);
    const brokerDataMode: NDayFloorsheetSymbolIntel['brokerDataMode'] = useFullContractLedger
      ? 'Full Contract Ledger'
      : 'Daily Top-5 Summary Fallback';

    const fullLedgerRows: SymbolBrokerAccumRow[] = [];
    if (useFullContractLedger && symContracts) {
      for (const agg of symContracts.values()) {
        const netShares = agg.netQty;
        const pctPaid =
          paidUpShares && paidUpShares > 0 ? round3((netShares / paidUpShares) * 100) : null;
        const pctFloat =
          floatedShares && floatedShares > 0 ? round3((netShares / floatedShares) * 100) : null;
        fullLedgerRows.push({
          brokerId: agg.brokerId,
          buyQty: agg.buyQty,
          sellQty: agg.sellQty,
          netQty: agg.netQty,
          buyValueCr: round2(agg.buyValue / 1e7),
          sellValueCr: round2(agg.sellValue / 1e7),
          netValueCr: round2(agg.netValue / 1e7),
          buyDays: agg.buyDays,
          sellDays: agg.sellDays,
          netBuyDays: agg.netBuyDays,
          avgBuyRate: agg.buyQty > 0 ? round2(agg.buyValue / agg.buyQty) : 0,
          avgSellRate: agg.sellQty > 0 ? round2(agg.sellValue / agg.sellQty) : 0,
          sharePct: totalTurnover > 0 ? round2((Math.max(agg.buyValue, agg.sellValue) / totalTurnover) * 100) : 0,
          pctOfPaidUpShares: pctPaid,
          pctOfFloatedShares: pctFloat,
          isEstimatedFlow: true,
          verified1YMatchLabel: verified1YMap.get(normalizeBrokerKey(agg.brokerId)) ?? null,
        });
      }
    } else {
      for (const [brokerId, fb] of fallbackBrokerMap.entries()) {
        const netShares = fb.netQty || fb.buyQty - fb.sellQty;
        const pctPaid =
          paidUpShares && paidUpShares > 0 ? round3((netShares / paidUpShares) * 100) : null;
        const pctFloat =
          floatedShares && floatedShares > 0 ? round3((netShares / floatedShares) * 100) : null;
        fullLedgerRows.push({
          brokerId,
          buyQty: fb.buyQty,
          sellQty: fb.sellQty,
          netQty: netShares,
          buyValueCr: round2(fb.buyValue / 1e7),
          sellValueCr: round2(fb.sellValue / 1e7),
          netValueCr: round2(fb.netValue / 1e7),
          buyDays: fb.buyDays,
          sellDays: fb.sellDays,
          netBuyDays: fb.netBuyDays,
          avgBuyRate: fb.buyQty > 0 ? round2(fb.buyValue / fb.buyQty) : 0,
          avgSellRate: fb.sellQty > 0 ? round2(fb.sellValue / fb.sellQty) : 0,
          sharePct: totalTurnover > 0 ? round2((Math.max(fb.buyValue, fb.sellValue) / totalTurnover) * 100) : 0,
          pctOfPaidUpShares: pctPaid,
          pctOfFloatedShares: pctFloat,
          isEstimatedFlow: true,
          verified1YMatchLabel: verified1YMap.get(normalizeBrokerKey(brokerId)) ?? null,
        });
      }
    }

    const netAccumulatingBrokers = fullLedgerRows
      .filter((b) => b.netQty > 0)
      .sort((a, b) => b.netQty - a.netQty || b.netValueCr - a.netValueCr);
    const netDistributingBrokers = fullLedgerRows
      .filter((b) => b.netQty < 0)
      .sort((a, b) => a.netQty - b.netQty || a.netValueCr - b.netValueCr);

    const brokerNetLedger = netAccumulatingBrokers.slice(0, 10);
    const topDistributingBrokers = netDistributingBrokers.slice(0, 8);

    const topAccumBrokers = brokerNetLedger.slice(0, 5);
    const topAccumTotalNetShares = topAccumBrokers.reduce((acc, b) => acc + b.netQty, 0);
    const topAccumTotalNetValueCr = round2(
      topAccumBrokers.reduce((acc, b) => acc + b.netValueCr, 0)
    );
    const topAccumPctOfPaidUp =
      paidUpShares && paidUpShares > 0 && topAccumTotalNetShares > 0
        ? round3((topAccumTotalNetShares / paidUpShares) * 100)
        : null;
    const topAccumPctOfFloat =
      floatedShares && floatedShares > 0 && topAccumTotalNetShares > 0
        ? round3((topAccumTotalNetShares / floatedShares) * 100)
        : null;

    const leadAccumBroker = brokerNetLedger[0] ?? null;
    const leadAccumBrokerId = leadAccumBroker?.brokerId ?? null;
    const leadAccumBrokerNetShares = leadAccumBroker?.netQty ?? 0;
    const leadAccumBrokerPctOfPaidUp = leadAccumBroker?.pctOfPaidUpShares ?? null;
    const leadAccumBrokerPctOfFloat = leadAccumBroker?.pctOfFloatedShares ?? null;

    const repeatedBuyers = fullLedgerRows
      .filter((b) => b.netQty > 0 || b.buyDays >= Math.min(2, sessionsPresent))
      .sort((a, b) => b.netValueCr - a.netValueCr || b.buyDays - a.buyDays)
      .slice(0, 6)
      .map((b) => ({
        brokerId: b.brokerId,
        buyDays: b.buyDays,
        netBuyDays: b.netBuyDays,
        buyQty: b.buyQty,
        sellQty: b.sellQty,
        netQty: b.netQty,
        totalBuyValueCr: b.buyValueCr,
        netValueCr: b.netValueCr,
        avgBuyRate: b.avgBuyRate,
        sharePct: b.sharePct,
        pctOfPaidUpShares: b.pctOfPaidUpShares,
        pctOfFloatedShares: b.pctOfFloatedShares,
      }));

    const topSellers = netDistributingBrokers.slice(0, 5).map((s) => ({
      brokerId: s.brokerId,
      sellDays: s.sellDays,
      buyQty: s.buyQty,
      sellQty: s.sellQty,
      netQty: s.netQty,
      netValueCr: s.netValueCr,
      avgSellRate: s.avgSellRate,
      sharePct: s.sharePct,
      pctOfPaidUpShares: s.pctOfPaidUpShares,
      pctOfFloatedShares: s.pctOfFloatedShares,
    }));

    const avgBuyPriceRecent =
      recentBuyWeightedQty > 0 ? round2(recentBuyWeightedVal / recentBuyWeightedQty) : null;
    const avgBuyPricePrior =
      priorBuyWeightedQty > 0 ? round2(priorBuyWeightedVal / priorBuyWeightedQty) : null;
    const avgBuyPriceShiftPct =
      avgBuyPriceRecent !== null && avgBuyPricePrior !== null && avgBuyPricePrior > 0
        ? round2(((avgBuyPriceRecent - avgBuyPricePrior) / avgBuyPricePrior) * 100)
        : null;

    const firstPx = priceSeriesBySym.get(symbol)?.get(datesUsed[0]) ?? earliest.ltp ?? null;
    const lastPx = priceSeriesBySym.get(symbol)?.get(datesUsed[datesUsed.length - 1]) ?? latest.ltp ?? null;
    const priceChangeWindowPct =
      firstPx !== null && lastPx !== null && firstPx > 0 && lastPx > 0
        ? round2(((lastPx - firstPx) / firstPx) * 100)
        : latest.changePct;

    let netAccumValSum = 0;
    let netAccumQtySum = 0;
    for (const b of repeatedBuyers) {
      if (b.netValueCr > 0 && b.avgBuyRate > 0) {
        const val = b.totalBuyValueCr * 1e7;
        netAccumValSum += val;
        netAccumQtySum += val / b.avgBuyRate;
      }
    }
    const windowFsVwap = totalVolume > 0 ? round2(totalTurnover / totalVolume) : null;
    const brokerAccumWap =
      netAccumQtySum > 0 ? round2(netAccumValSum / netAccumQtySum) : windowFsVwap;
    const brokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | null =
      netAccumQtySum > 0 ? 'Broker Accum Avg' : windowFsVwap !== null ? 'Floorsheet VWAP' : null;
    const refLtp = lastPx ?? latest.ltp ?? 0;
    const distFromAccumPricePct =
      brokerAccumWap !== null && brokerAccumWap > 0 && refLtp > 0
        ? round2(((refLtp - brokerAccumWap) / brokerAccumWap) * 100)
        : null;

    const repeatedNetBuyersCount = repeatedBuyers.filter(
      (b) => b.netBuyDays >= Math.min(2, sessionsPresent) && b.netValueCr > 0
    ).length;
    const unusualBrokerParticipation =
      top3BuyerConcentrationPct >= 46 ||
      repeatedNetBuyersCount >= 2 ||
      (leadAccumBrokerPctOfFloat !== null && leadAccumBrokerPctOfFloat >= 0.45);
    const preBreakoutAccumulation =
      avgNas >= 15 &&
      netTop5FlowCr > 0 &&
      (priceChangeWindowPct === null || (priceChangeWindowPct >= -2.5 && priceChangeWindowPct <= 5.5));
    const stealthDistributionWarning =
      (priceChangeWindowPct !== null && priceChangeWindowPct >= 1.5 && (avgNas <= -10 || avgDrs >= 58)) ||
      (latest.metrics.nas <= -18 && latest.concentration.top3SellerPct >= 48);

    const floatBoost =
      topAccumPctOfFloat !== null
        ? Math.min(8, topAccumPctOfFloat * 4)
        : 0;

    const accumulationScore = clamp(
      Math.round(
        40 +
          avgNas * 0.62 +
          (top3BuyerConcentrationPct - top3SellerConcentrationPct) * 0.42 +
          Math.min(16, repeatedNetBuyersCount * 5.5) +
          (netTop5FlowCr > 0 ? Math.min(12, netTop5FlowCr * 2.4) : Math.max(-15, netTop5FlowCr * 2.4)) +
          floatBoost
      ),
      0,
      100
    );

    const distributionScore = clamp(
      Math.round(
        25 +
          Math.max(0, -avgNas) * 0.65 +
          avgDrs * 0.35 +
          Math.max(0, top3SellerConcentrationPct - top3BuyerConcentrationPct) * 0.55 +
          (stealthDistributionWarning ? 15 : 0)
      ),
      0,
      100
    );

    let patternLabel: NDayFloorsheetSymbolIntel['patternLabel'] = 'Balanced / Low Conviction';
    if (stealthDistributionWarning) {
      patternLabel = 'Stealth Distribution Despite Rising Price';
    } else if (preBreakoutAccumulation) {
      patternLabel = 'Pre-Breakout Absorption';
    } else if (accumulationScore >= 65 && avgNas >= 12) {
      patternLabel = 'Consistent Institutional Accumulation';
    } else if (avgDailyTurnoverCr >= 0.4 && Math.abs(avgNas) < 12) {
      patternLabel = 'Active Two-Way Churn';
    }

    const hasFundamentalData = symMeta?.hasFundamentalData ?? false;
    const fundamentalSnapshot = symMeta?.fundamentalSnapshot;

    // Generate structured Intelligent Insights per symbol
    const intelligentInsights: BrokerIntelligentInsight[] = [];
    if (
      (leadAccumBrokerPctOfFloat !== null && leadAccumBrokerPctOfFloat >= 0.35) ||
      (top3BuyerConcentrationPct >= 48 && netTop5FlowCr > 0.25)
    ) {
      const floatBit =
        leadAccumBrokerPctOfFloat !== null
          ? ` (${leadAccumBrokerPctOfFloat.toFixed(2)}% of public float · ${leadAccumBrokerPctOfPaidUp?.toFixed(2) ?? '—'}% paid-up)`
          : '';
      intelligentInsights.push({
        category: 'Unusual Accumulation',
        severity: 'positive',
        title: leadAccumBroker
          ? `Concentrated Accumulation Led by Broker #${leadAccumBroker.brokerId}`
          : 'High Buyer Broker Concentration',
        detail: `${
          leadAccumBroker
            ? `Broker #${leadAccumBroker.brokerId} net-bought +${leadAccumBroker.netQty.toLocaleString()} shares${floatBit} across ${leadAccumBroker.netBuyDays}/${sessionsPresent}d.`
            : ''
        } Top-3 buy concentration averages ${top3BuyerConcentrationPct.toFixed(1)}% vs Top-3 sell ${top3SellerConcentrationPct.toFixed(1)}%.`.trim(),
      });
    }

    const topSeller = topDistributingBrokers[0];
    if (
      stealthDistributionWarning ||
      distributionScore >= 62 ||
      (topSeller && topSeller.pctOfFloatedShares !== null && topSeller.pctOfFloatedShares <= -0.35)
    ) {
      const dumpPct =
        topSeller?.pctOfFloatedShares !== null && topSeller?.pctOfFloatedShares !== undefined
          ? ` (${Math.abs(topSeller.pctOfFloatedShares).toFixed(2)}% of float)`
          : '';
      intelligentInsights.push({
        category: 'Distribution Pattern',
        severity: 'warning',
        title: stealthDistributionWarning
          ? 'Stealth Distribution While Price Elevated'
          : 'Persistent Broker Supply / Distribution',
        detail: `${
          topSeller
            ? `Broker #${topSeller.brokerId} net-sold ${Math.abs(topSeller.netQty).toLocaleString()} shares${dumpPct}. `
            : ''
        }Avg NAS ${avgNas.toFixed(1)}, DRS ${avgDrs.toFixed(1)}, Top-3 sell share ${top3SellerConcentrationPct.toFixed(1)}%.`,
      });
    }

    const repeatSmartBrokers = brokerNetLedger.filter(
      (b) => b.netBuyDays >= Math.min(3, sessionsPresent) && b.netQty > 0
    );
    const verified1YAligned = brokerNetLedger.filter((b) => Boolean(b.verified1YMatchLabel));
    if (repeatSmartBrokers.length >= 2 || verified1YAligned.length > 0 || (avgBuyPriceShiftPct ?? 0) > 1.2) {
      const alignText =
        verified1YAligned.length > 0
          ? ` Verified 1Y holder overlap: ${verified1YAligned.map((b) => `#${b.brokerId} (${b.verified1YMatchLabel})`).join(', ')}.`
          : '';
      intelligentInsights.push({
        category: 'Smart-Money Activity',
        severity: 'positive',
        title:
          verified1YAligned.length > 0
            ? 'Smart-Money Conviction + 1Y Core Holder Overlap'
            : 'Multi-Session Repeat Accumulator Cluster',
        detail: `${repeatSmartBrokers.length} broker(s) remained net buyers on >=${Math.min(3, sessionsPresent)}/${sessionsPresent} sessions.${
          avgBuyPriceShiftPct !== null
            ? ` Broker buy WAP shifted ${avgBuyPriceShiftPct >= 0 ? '+' : ''}${avgBuyPriceShiftPct.toFixed(2)}% in recent half.`
            : ''
        }${alignText}`,
      });
    }

    if (
      (preBreakoutAccumulation || (accumulationScore >= 64 && (distFromAccumPricePct ?? 0) >= -2 && (distFromAccumPricePct ?? 99) <= 4.5)) &&
      !stealthDistributionWarning
    ) {
      const fundText = hasFundamentalData && fundamentalSnapshot
        ? ` Fundamentals verified: ${fundamentalSnapshot.verdict} (Master ${fundamentalSnapshot.masterScore}/100${fundamentalSnapshot.marginOfSafetyPct !== null ? `, MOS ${fundamentalSnapshot.marginOfSafetyPct.toFixed(0)}%` : ''}).`
        : ' Fundamental statement coverage: No (price & broker structure only).';
      intelligentInsights.push({
        category: 'Breakout Opportunity',
        severity: hasFundamentalData && (fundamentalSnapshot?.masterScore ?? 0) >= 60 ? 'positive' : 'neutral',
        title: preBreakoutAccumulation
          ? 'Pre-Breakout Broker Absorption Coil'
          : 'Breakout Readiness Near Broker Cost Basis',
        detail: `LTP Rs ${refLtp.toFixed(1)} is ${
          distFromAccumPricePct !== null
            ? `${distFromAccumPricePct >= 0 ? '+' : ''}${distFromAccumPricePct.toFixed(1)}% vs broker WAP Rs ${brokerAccumWap?.toFixed(1)}`
            : 'coiling tightly'
        } with ${topAccumPctOfFloat !== null ? `${topAccumPctOfFloat.toFixed(2)}% of float absorbed by top buyers.` : `Accum Score ${accumulationScore}/100.`}${fundText}`,
      });
    }

    const leadBuyer = repeatedBuyers[0];
    const explanation = stealthDistributionWarning
      ? `Distribution alert: Top-3 sell concentration ${top3SellerConcentrationPct.toFixed(1)}% & avg NAS ${avgNas.toFixed(1)} while price moved ${priceChangeWindowPct !== null ? `${priceChangeWindowPct >= 0 ? '+' : ''}${priceChangeWindowPct.toFixed(1)}%` : 'up'}.`
      : preBreakoutAccumulation
        ? `Quiet absorption: ${repeatedNetBuyersCount} repeated net-buyer broker(s)${leadBuyer ? ` led by Broker #${leadBuyer.brokerId} (${leadBuyer.buyDays}/${sessionsPresent}d)` : ''}, NAS ${avgNas.toFixed(1)}, flat-to-modest price coil.`
        : accumulationScore >= 60
          ? `Consistent buyer flow (${sessionsPresent}D net Top-5 Rs ${netTop5FlowCr >= 0 ? '+' : ''}${netTop5FlowCr.toFixed(2)} Cr, NAS ${avgNas.toFixed(1)}).`
          : `Balanced broker participation across ${sessionsPresent} floorsheet session(s) (NAS ${avgNas.toFixed(1)}, DRS ${avgDrs.toFixed(1)}).`;

    const verifiedVsEstimatedNote = floatedShares
      ? `Estimated ${sessionsPresent}D floorsheet net broker accumulation (${topAccumTotalNetShares.toLocaleString()} shares across top ${topAccumBrokers.length} buyers) measured against ${capitalStructure.floatSource} (${floatedShares.toLocaleString()} floated / ${paidUpShares?.toLocaleString() ?? '—'} paid-up shares). Prior inventory & off-market DP transfers remain unobservable.`
      : `Estimated ${sessionsPresent}D floorsheet flow only; verified public float split unavailable in SQLite, so % of float is marked Unverified rather than guessed.`;

    const brokerVolumeLedger = [...fullLedgerRows]
      .sort(
        (a, b) =>
          b.buyQty + b.sellQty - (a.buyQty + a.sellQty) ||
          b.buyValueCr + b.sellValueCr - (a.buyValueCr + a.sellValueCr)
      )
      .slice(0, 50);
    const ledgerBuyQtySum = fullLedgerRows.reduce((acc, b) => acc + b.buyQty, 0);
    const ledgerSellQtySum = fullLedgerRows.reduce((acc, b) => acc + b.sellQty, 0);

    const item: NDayFloorsheetSymbolIntel = {
      symbol,
      companyName: symMeta?.companyName || latest.companyName || symbol,
      sector: symMeta?.sector || latest.sector || 'Others',
      ltp: lastPx ?? latest.ltp ?? 0,
      priceChangeWindowPct,
      sessionsPresent,
      totalTurnoverCr,
      totalVolume,
      cumulativeBuyQty: ledgerBuyQtySum > 0 ? ledgerBuyQtySum : totalVolume,
      cumulativeSellQty: ledgerSellQtySum > 0 ? ledgerSellQtySum : totalVolume,
      avgDailyTurnoverCr,
      avgNas,
      latestNas: round2(latest.metrics.nas),
      avgDrs,
      avgBsi,
      netTop5FlowCr,
      top3BuyerConcentrationPct,
      top5BuyerConcentrationPct,
      top3SellerConcentrationPct,
      repeatedBuyers,
      topSellers,
      brokerNetLedger,
      topDistributingBrokers,
      activeBrokersCount: fullLedgerRows.length,
      datesUsed,
      brokerVolumeLedger,
      topAccumTotalNetShares,
      topAccumTotalNetValueCr,
      topAccumPctOfPaidUp,
      topAccumPctOfFloat,
      leadAccumBrokerId,
      leadAccumBrokerNetShares,
      leadAccumBrokerPctOfPaidUp,
      leadAccumBrokerPctOfFloat,
      brokerDataMode,
      hasFundamentalData,
      fundamentalSnapshot,
      capitalStructure,
      verifiedVsEstimatedNote,
      intelligentInsights,
      avgBuyPriceRecent,
      avgBuyPricePrior,
      avgBuyPriceShiftPct,
      brokerAccumWap,
      brokerAccumSource,
      distFromAccumPricePct,
      unusualBrokerParticipation,
      preBreakoutAccumulation,
      stealthDistributionWarning,
      accumulationScore,
      distributionScore,
      patternLabel,
      explanation,
    };

    symbols.push(item);
    bySymbol.set(symbol, item);
  }

  symbols.sort(
    (a, b) =>
      b.accumulationScore - a.accumulationScore ||
      (b.topAccumPctOfFloat ?? -1) - (a.topAccumPctOfFloat ?? -1) ||
      b.totalTurnoverCr - a.totalTurnoverCr
  );

  // Market-wide Broker-level N-day aggregation (prefer contractFlows totals when present for 100% coverage)
  const brokerAcc = new Map<
    string,
    {
      buyQty: number;
      buyValue: number;
      sellQty: number;
      sellValue: number;
      netQty: number;
      netValue: number;
      activeDays: Set<string>;
      netBuyDays: Set<string>;
      symSet: Set<string>;
      symNetMap: Map<string, { netQty: number; netValue: number; buyDays: number }>;
    }
  >();

  if (contractFlows.hasContractData && contractFlows.marketBrokerTotals.size > 0) {
    for (const [brokerId, mb] of contractFlows.marketBrokerTotals.entries()) {
      const symEntries = contractBrokerSymbols.get(brokerId) || [];
      const symNetMap = new Map<string, { netQty: number; netValue: number; buyDays: number }>();
      const symSet = new Set<string>();
      for (const se of symEntries) {
        symSet.add(se.symbol);
        symNetMap.set(se.symbol, {
          netQty: se.netQty,
          netValue: se.netValue,
          buyDays: se.buyDays,
        });
      }
      brokerAcc.set(brokerId, {
        buyQty: mb.buyQty,
        buyValue: mb.buyValue,
        sellQty: mb.sellQty,
        sellValue: mb.sellValue,
        netQty: mb.buyQty - mb.sellQty,
        netValue: mb.buyValue - mb.sellValue,
        activeDays: mb.activeDays,
        netBuyDays: mb.netBuyDays,
        symSet,
        symNetMap,
      });
    }
  } else {
    for (const d of datesUsed) {
      const dayBrokers = brokerRowsByDate.get(d) || [];
      for (const br of dayBrokers) {
        let b = brokerAcc.get(br.brokerId);
        if (!b) {
          b = {
            buyQty: 0,
            buyValue: 0,
            sellQty: 0,
            sellValue: 0,
            netQty: 0,
            netValue: 0,
            activeDays: new Set(),
            netBuyDays: new Set(),
            symSet: new Set(),
            symNetMap: new Map(),
          };
          brokerAcc.set(br.brokerId, b);
        }
        b.buyQty += br.buyQty;
        b.buyValue += br.buyValue;
        b.sellQty += br.sellQty;
        b.sellValue += br.sellValue;
        b.netQty += br.netQty;
        b.netValue += br.netValue;
        b.activeDays.add(d);
        if (br.netValue > 0) b.netBuyDays.add(d);

        for (const pos of br.positions || []) {
          b.symSet.add(pos.symbol);
          const cur = b.symNetMap.get(pos.symbol) ?? { netQty: 0, netValue: 0, buyDays: 0 };
          cur.netQty += pos.netQty ?? Math.round((pos.buyQty ?? 0) - (pos.sellQty ?? 0));
          cur.netValue += pos.netValue;
          if (pos.netValue > 0) cur.buyDays += 1;
          b.symNetMap.set(pos.symbol, cur);
        }
      }
    }
  }

  const topBrokers: NDayBrokerSummary[] = Array.from(brokerAcc.entries())
    .map(([brokerId, b]) => {
      const symEntries = Array.from(b.symNetMap.entries());
      const topAccumulatedSymbols = symEntries
        .filter(([, s]) => s.netValue > 0 || s.netQty > 0)
        .sort((a, c) => c[1].netValue - a[1].netValue || c[1].netQty - a[1].netQty)
        .slice(0, 5)
        .map(([symbol, s]) => {
          const cap = capitalMetaBySym.get(symbol)?.capitalStructure;
          const paidSh = cap?.paidUpShares ?? null;
          const floatSh = cap?.floatedShares ?? null;
          return {
            symbol,
            netQty: s.netQty,
            netValueCr: round2(s.netValue / 1e7),
            buyDays: s.buyDays,
            pctOfPaidUpShares: paidSh && paidSh > 0 ? round3((s.netQty / paidSh) * 100) : null,
            pctOfFloatedShares: floatSh && floatSh > 0 ? round3((s.netQty / floatSh) * 100) : null,
          };
        });
      const topDistributedSymbols = symEntries
        .filter(([, s]) => s.netValue < 0 || s.netQty < 0)
        .sort((a, c) => a[1].netValue - c[1].netValue || a[1].netQty - c[1].netQty)
        .slice(0, 3)
        .map(([symbol, s]) => {
          const cap = capitalMetaBySym.get(symbol)?.capitalStructure;
          const paidSh = cap?.paidUpShares ?? null;
          const floatSh = cap?.floatedShares ?? null;
          return {
            symbol,
            netQty: s.netQty,
            netValueCr: round2(s.netValue / 1e7),
            pctOfPaidUpShares: paidSh && paidSh > 0 ? round3((s.netQty / paidSh) * 100) : null,
            pctOfFloatedShares: floatSh && floatSh > 0 ? round3((s.netQty / floatSh) * 100) : null,
          };
        });

      return {
        brokerId,
        buyQty: b.buyQty,
        buyValueCr: round2(b.buyValue / 1e7),
        sellQty: b.sellQty,
        sellValueCr: round2(b.sellValue / 1e7),
        netQty: b.netQty,
        netValueCr: round2(b.netValue / 1e7),
        activeDays: b.activeDays.size,
        netBuyDays: b.netBuyDays.size,
        symbolsTraded: b.symSet.size,
        avgBuyRate: b.buyQty > 0 ? round2(b.buyValue / b.buyQty) : null,
        avgSellRate: b.sellQty > 0 ? round2(b.sellValue / b.sellQty) : null,
        topAccumulatedSymbols,
        topDistributedSymbols,
      };
    })
    .sort((a, b) => Math.abs(b.netValueCr) - Math.abs(a.netValueCr))
    .slice(0, 35);

  const topAccumulation = [...symbols]
    .filter((s) => s.totalTurnoverCr >= 0.25 && !s.stealthDistributionWarning)
    .sort((a, b) => b.accumulationScore - a.accumulationScore || b.netTop5FlowCr - a.netTop5FlowCr)
    .slice(0, 40);

  const stealthDistributionAlerts = [...symbols]
    .filter((s) => s.stealthDistributionWarning || s.distributionScore >= 60)
    .sort((a, b) => b.distributionScore - a.distributionScore)
    .slice(0, 30);

  const marketInsights: NDayFloorsheetResponse['marketInsights'] = [];
  for (const s of symbols) {
    if (s.totalTurnoverCr < 0.25) continue;
    for (const ins of s.intelligentInsights) {
      marketInsights.push({
        category: ins.category,
        symbol: s.symbol,
        title: ins.title,
        detail: ins.detail,
        metricLabel:
          s.topAccumPctOfFloat !== null
            ? `${s.topAccumPctOfFloat.toFixed(2)}% Float · Accum ${s.accumulationScore}`
            : `NAS ${s.avgNas.toFixed(0)} · Accum ${s.accumulationScore}`,
      });
    }
  }

  const summaryStats = {
    symbolsAnalyzed: symbols.length,
    withFundamentalData: symbols.filter((s) => s.hasFundamentalData).length,
    withoutFundamentalData: symbols.filter((s) => !s.hasFundamentalData).length,
    withVerifiedFloat: symbols.filter((s) => s.capitalStructure.floatedShares !== null).length,
    unusualAccumulationCount: symbols.filter((s) =>
      s.intelligentInsights.some((i) => i.category === 'Unusual Accumulation')
    ).length,
    smartMoneyCount: symbols.filter((s) =>
      s.intelligentInsights.some((i) => i.category === 'Smart-Money Activity')
    ).length,
    distributionAlertCount: symbols.filter((s) =>
      s.intelligentInsights.some((i) => i.category === 'Distribution Pattern')
    ).length,
    breakoutCandidateCount: symbols.filter((s) =>
      s.intelligentInsights.some((i) => i.category === 'Breakout Opportunity')
    ).length,
  };

  return {
    response: {
      generatedAt: new Date().toISOString(),
      requestedWindowDays,
      sessionsAnalyzed,
      datesUsed,
      dataCoverageNote,
      provenanceNote: PROVENANCE_NOTE,
      summaryStats,
      marketInsights: marketInsights.slice(0, 24),
      symbols: symbols.slice(0, 200),
      topAccumulation,
      stealthDistributionAlerts,
      topBrokers,
    },
    bySymbol,
  };
}
