import type { StockFloorSheetSummaryRow } from '../../src/types/floorSheet.ts';
import type {
  NDayBrokerSummary,
  NDayFloorsheetResponse,
  NDayFloorsheetSymbolIntel,
} from '../../src/types/tradeDeskIntel.ts';
import type { MarketStore } from '../marketStore.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export interface NDayFloorsheetUniverseResult {
  response: NDayFloorsheetResponse;
  bySymbol: Map<string, NDayFloorsheetSymbolIntel>;
}

export function buildNDayFloorsheetUniverse(params: {
  floorSheetStore: FloorSheetStore;
  marketStore?: MarketStore;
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
        symbols: [],
        topAccumulation: [],
        stealthDistributionAlerts: [],
        topBrokers: [],
      },
      bySymbol: new Map(),
    };
  }

  const summariesByDate = params.floorSheetStore.repo.getStockSummariesForDates(datesUsed);
  const brokerRowsByDate = params.floorSheetStore.repo.getBrokerSummariesForDates(datesUsed);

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

  for (const [symbol, entries] of symSessions.entries()) {
    entries.sort((a, b) => a.date.localeCompare(b.date));
    const latest = entries[entries.length - 1].row;
    const earliest = entries[0].row;
    const sessionsPresent = entries.length;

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

    const buyerMap = new Map<
      string,
      {
        buyDays: number;
        netBuyDays: number;
        totalBuyValue: number;
        totalBuyQty: number;
        netValue: number;
      }
    >();
    const sellerMap = new Map<
      string,
      {
        sellDays: number;
        totalSellValue: number;
        totalSellQty: number;
        netValue: number;
      }
    >();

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
        let acc = buyerMap.get(b.brokerId);
        if (!acc) {
          acc = { buyDays: 0, netBuyDays: 0, totalBuyValue: 0, totalBuyQty: 0, netValue: 0 };
          buyerMap.set(b.brokerId, acc);
        }
        acc.buyDays += 1;
        if (b.netValue > 0) acc.netBuyDays += 1;
        acc.totalBuyValue += b.value;
        acc.totalBuyQty += b.qty;
        acc.netValue += b.netValue;

        if (isRecentHalf) {
          recentBuyWeightedVal += b.value;
          recentBuyWeightedQty += b.qty;
        } else {
          priorBuyWeightedVal += b.value;
          priorBuyWeightedQty += b.qty;
        }
      }

      for (const s of row.topSellBrokers || []) {
        let sAcc = sellerMap.get(s.brokerId);
        if (!sAcc) {
          sAcc = { sellDays: 0, totalSellValue: 0, totalSellQty: 0, netValue: 0 };
          sellerMap.set(s.brokerId, sAcc);
        }
        sAcc.sellDays += 1;
        sAcc.totalSellValue += s.value;
        sAcc.totalSellQty += s.qty;
        sAcc.netValue += s.netValue;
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

    const repeatedBuyers = Array.from(buyerMap.entries())
      .map(([brokerId, b]) => ({
        brokerId,
        buyDays: b.buyDays,
        netBuyDays: b.netBuyDays,
        totalBuyValueCr: round2(b.totalBuyValue / 1e7),
        netValueCr: round2(b.netValue / 1e7),
        avgBuyRate: b.totalBuyQty > 0 ? round2(b.totalBuyValue / b.totalBuyQty) : 0,
        sharePct: totalTurnover > 0 ? round2((b.totalBuyValue / totalTurnover) * 100) : 0,
      }))
      .filter((b) => b.netValueCr > 0 || b.buyDays >= Math.min(2, sessionsPresent))
      .sort((a, b) => b.netValueCr - a.netValueCr || b.buyDays - a.buyDays)
      .slice(0, 6);

    const topSellers = Array.from(sellerMap.entries())
      .map(([brokerId, s]) => ({
        brokerId,
        sellDays: s.sellDays,
        netValueCr: round2(s.netValue / 1e7),
        avgSellRate: s.totalSellQty > 0 ? round2(s.totalSellValue / s.totalSellQty) : 0,
        sharePct: totalTurnover > 0 ? round2((s.totalSellValue / totalTurnover) * 100) : 0,
      }))
      .sort((a, b) => a.netValueCr - b.netValueCr)
      .slice(0, 5);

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

    // Broker Accumulation Price: weighted average rate of net-accumulating buyer brokers across the window,
    // falling back to overall floorsheet VWAP across the window when broker-level net rates aren't isolated.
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
      netAccumQtySum > 0
        ? round2(netAccumValSum / netAccumQtySum)
        : windowFsVwap;
    const brokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | null =
      netAccumQtySum > 0
        ? 'Broker Accum Avg'
        : windowFsVwap !== null
          ? 'Floorsheet VWAP'
          : null;
    const refLtp = lastPx ?? latest.ltp ?? 0;
    const distFromAccumPricePct =
      brokerAccumWap !== null && brokerAccumWap > 0 && refLtp > 0
        ? round2(((refLtp - brokerAccumWap) / brokerAccumWap) * 100)
        : null;

    const repeatedNetBuyersCount = repeatedBuyers.filter(
      (b) => b.netBuyDays >= Math.min(2, sessionsPresent) && b.netValueCr > 0
    ).length;
    const unusualBrokerParticipation =
      top3BuyerConcentrationPct >= 46 || repeatedNetBuyersCount >= 2;
    const preBreakoutAccumulation =
      avgNas >= 15 &&
      netTop5FlowCr > 0 &&
      (priceChangeWindowPct === null || (priceChangeWindowPct >= -2.5 && priceChangeWindowPct <= 5.5));
    const stealthDistributionWarning =
      (priceChangeWindowPct !== null && priceChangeWindowPct >= 1.5 && (avgNas <= -10 || avgDrs >= 58)) ||
      (latest.metrics.nas <= -18 && latest.concentration.top3SellerPct >= 48);

    const accumulationScore = clamp(
      Math.round(
        40 +
          avgNas * 0.65 +
          (top3BuyerConcentrationPct - top3SellerConcentrationPct) * 0.45 +
          Math.min(18, repeatedNetBuyersCount * 6) +
          (netTop5FlowCr > 0 ? Math.min(12, netTop5FlowCr * 2.5) : Math.max(-15, netTop5FlowCr * 2.5))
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

    const leadBuyer = repeatedBuyers[0];
    const explanation = stealthDistributionWarning
      ? `Distribution alert: Top-3 sell concentration ${top3SellerConcentrationPct.toFixed(1)}% & avg NAS ${avgNas.toFixed(1)} while price moved ${priceChangeWindowPct !== null ? `${priceChangeWindowPct >= 0 ? '+' : ''}${priceChangeWindowPct.toFixed(1)}%` : 'up'}.`
      : preBreakoutAccumulation
        ? `Quiet absorption: ${repeatedNetBuyersCount} repeated net-buyer broker(s)${leadBuyer ? ` led by Broker #${leadBuyer.brokerId} (${leadBuyer.buyDays}/${sessionsPresent}d)` : ''}, NAS ${avgNas.toFixed(1)}, flat-to-modest price coil.`
        : accumulationScore >= 60
          ? `Consistent buyer flow (${sessionsPresent}D net Top-5 Rs ${netTop5FlowCr >= 0 ? '+' : ''}${netTop5FlowCr.toFixed(2)} Cr, NAS ${avgNas.toFixed(1)}).`
          : `Balanced broker participation across ${sessionsPresent} floorsheet session(s) (NAS ${avgNas.toFixed(1)}, DRS ${avgDrs.toFixed(1)}).`;

    const item: NDayFloorsheetSymbolIntel = {
      symbol,
      companyName: latest.companyName || symbol,
      sector: latest.sector || 'Others',
      ltp: lastPx ?? latest.ltp ?? 0,
      priceChangeWindowPct,
      sessionsPresent,
      totalTurnoverCr,
      totalVolume,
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
      b.totalTurnoverCr - a.totalTurnoverCr
  );

  // Broker-level N-day aggregation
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
      symNetMap: Map<string, { netValue: number; buyDays: number }>;
    }
  >();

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
        const cur = b.symNetMap.get(pos.symbol) ?? { netValue: 0, buyDays: 0 };
        cur.netValue += pos.netValue;
        if (pos.netValue > 0) cur.buyDays += 1;
        b.symNetMap.set(pos.symbol, cur);
      }
    }
  }

  const topBrokers: NDayBrokerSummary[] = Array.from(brokerAcc.entries())
    .map(([brokerId, b]) => {
      const symEntries = Array.from(b.symNetMap.entries());
      const topAccumulatedSymbols = symEntries
        .filter(([, s]) => s.netValue > 0)
        .sort((a, c) => c[1].netValue - a[1].netValue)
        .slice(0, 4)
        .map(([symbol, s]) => ({
          symbol,
          netValueCr: round2(s.netValue / 1e7),
          buyDays: s.buyDays,
        }));
      const topDistributedSymbols = symEntries
        .filter(([, s]) => s.netValue < 0)
        .sort((a, c) => a[1].netValue - c[1].netValue)
        .slice(0, 3)
        .map(([symbol, s]) => ({
          symbol,
          netValueCr: round2(s.netValue / 1e7),
        }));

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
    .slice(0, 25);

  const topAccumulation = [...symbols]
    .filter((s) => s.totalTurnoverCr >= 0.25 && !s.stealthDistributionWarning)
    .sort((a, b) => b.accumulationScore - a.accumulationScore || b.netTop5FlowCr - a.netTop5FlowCr)
    .slice(0, 25);

  const stealthDistributionAlerts = [...symbols]
    .filter((s) => s.stealthDistributionWarning || s.distributionScore >= 60)
    .sort((a, b) => b.distributionScore - a.distributionScore)
    .slice(0, 20);

  return {
    response: {
      generatedAt: new Date().toISOString(),
      requestedWindowDays,
      sessionsAnalyzed,
      datesUsed,
      dataCoverageNote,
      symbols: symbols.slice(0, 80),
      topAccumulation,
      stealthDistributionAlerts,
      topBrokers,
    },
    bySymbol,
  };
}
