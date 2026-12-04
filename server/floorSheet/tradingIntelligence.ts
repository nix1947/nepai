import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type {
  StockFloorSheetSummaryRow,
  TradingDataBasis,
  TradingIntelligenceResponse,
  TradingIntelligenceSignal,
  TradingSignalVerdict,
} from '../../src/types/floorSheet.ts';
import type { CompanyRegulatoryProfileV4 } from '../../src/types/regulatory.ts';
import type { LiveMarketEngine } from '../live/liveMarketEngine.ts';
import { calcWilderRsiSeries } from '../live/technicalIndicators.ts';
import type { MarketStore } from '../marketStore.ts';
import {
  buildFloorSheetSessionContext,
  type ComputedFloorSheetContext,
} from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function priceRowsToBars(
  rows: ReturnType<MarketStore['getSymbolHistory']>
): AnalyzerBar[] {
  return rows.map((r, idx) => ({
    idx,
    date: r.date,
    open: r.open > 0 ? r.open : r.close,
    high: r.high > 0 ? r.high : r.close,
    low: r.low > 0 ? r.low : r.close,
    close: r.close > 0 ? r.close : r.ltp,
    volume: Math.max(0, r.volume),
    turnover: Math.max(0, r.turnover),
    trans: Math.max(0, r.trans),
    vwap: r.vwap !== null && r.vwap > 0 ? r.vwap : null,
    w52_high: r.w52_high !== null && r.w52_high > 0 ? r.w52_high : null,
    w52_low: r.w52_low !== null && r.w52_low > 0 ? r.w52_low : null,
    diff_pct: r.diff_pct,
    atr14: 0,
    isUpperCircuit: false,
    isLowerCircuit: false,
    possibleCorpActionGap: false,
    corpActionNote: null,
  }));
}

function calcAtr14(bars: AnalyzerBar[]): number | null {
  if (bars.length < 5) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-14);
  if (slice.length === 0) return null;
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function buildBrokerActivityExplanation(stock: StockFloorSheetSummaryRow): string {
  const topBuy = stock.topBuyBrokers
    .slice(0, 3)
    .map((b) => `#${b.brokerId} (${b.sharePct.toFixed(1)}%)`)
    .join(', ');
  const topSell = stock.topSellBrokers
    .slice(0, 3)
    .map((b) => `#${b.brokerId} (${b.sharePct.toFixed(1)}%)`)
    .join(', ');

  const netCr = (stock.netTop5FlowValue / 1e7).toFixed(2);
  const netSign = stock.netTop5FlowValue >= 0 ? '+' : '';
  const apsStr =
    stock.metrics.aps !== null ? `, APS ${stock.metrics.aps.toFixed(0)}/100` : '';

  return (
    `Top-5 buyers hold ${stock.concentration.top5BuyerPct.toFixed(1)}% (${topBuy || 'N/A'}) vs ` +
    `Top-5 sellers ${stock.concentration.top5SellerPct.toFixed(1)}% (${topSell || 'N/A'}); ` +
    `Net Top-5 flow ${netSign}Rs ${netCr} Cr. NAS ${stock.metrics.nas.toFixed(0)}/100, ` +
    `BSI ${stock.metrics.bsi.toFixed(0)}, DRS ${stock.metrics.drs.toFixed(0)}${apsStr}.`
  );
}

export function buildTradingIntelligenceFromContext(params: {
  ctx: ComputedFloorSheetContext;
  marketStore: MarketStore;
  liveEngine?: LiveMarketEngine | null;
  minTurnover?: number;
  regProfileMap?: Map<string, CompanyRegulatoryProfileV4>;
}): TradingIntelligenceResponse {
  const { ctx, marketStore, liveEngine, regProfileMap } = params;
  const minTurnover = params.minTurnover ?? 200_000;

  const liveSnapshot = liveEngine?.getCachedSnapshot() ?? null;
  const isLiveMatchedSession = Boolean(
    liveSnapshot &&
      liveSnapshot.summary.tradingDate === ctx.tradingDate &&
      liveSnapshot.summary.dataMode === 'LIVE'
  );

  const liveMap = new Map<
    string,
    { ltp: number; vwap: number | null; changePct: number }
  >();
  if (isLiveMatchedSession && liveSnapshot) {
    for (const st of liveSnapshot.stocks) {
      liveMap.set(st.symbol.toUpperCase(), {
        ltp: st.ltp,
        vwap: st.vwap,
        changePct: st.changePct,
      });
    }
  }

  const dataBasis: TradingDataBasis = isLiveMatchedSession
    ? 'Live Intraday + EOD Floor Sheet'
    : 'EOD-Derived';

  const signals: TradingIntelligenceSignal[] = [];

  for (const stock of ctx.stocks) {
    if (stock.totalValue < minTurnover) continue;

    // Strictly causal OHLCV bars up to ctx.tradingDate
    const rawHistory = marketStore.getSymbolHistory(
      stock.symbol,
      ctx.tradingDate,
      60
    );
    const bars = priceRowsToBars(rawHistory);
    const lastRow = rawHistory[rawHistory.length - 1] ?? null;
    const liveQuote = liveMap.get(stock.symbol.toUpperCase()) ?? null;

    const sessionVwap =
      stock.totalQty > 0 ? round2(stock.totalValue / stock.totalQty) : null;
    const fallbackEodClose =
      lastRow && (lastRow.close > 0 || lastRow.ltp > 0)
        ? lastRow.close > 0
          ? lastRow.close
          : lastRow.ltp
        : null;

    const resolvedRefPrice =
      liveQuote && liveQuote.ltp > 0
        ? liveQuote.ltp
        : stock.ltp !== null && stock.ltp > 0
          ? stock.ltp
          : fallbackEodClose ?? sessionVwap;

    if (resolvedRefPrice === null || resolvedRefPrice <= 0) continue;
    const refPrice: number = resolvedRefPrice;
    const refChangePct =
      liveQuote !== null ? liveQuote.changePct : stock.changePct;

    // RSI 14
    const rsiSeries = calcWilderRsiSeries(bars, 14);
    const rsi14 =
      rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1].value : null;

    // SMA 20 & Volume Ratio 20D
    let vsSma20Pct: number | null = null;
    let volumeRatio20d: number | null = null;
    if (bars.length >= 20) {
      const last20 = bars.slice(-20);
      const sma20 = last20.reduce((s, b) => s + b.close, 0) / 20;
      if (sma20 > 0) {
        vsSma20Pct = round2(((refPrice - sma20) / sma20) * 100);
      }
      const prev19 = bars.slice(-20, -1);
      const avgVol =
        prev19.length > 0
          ? prev19.reduce((s, b) => s + b.volume, 0) / prev19.length
          : 0;
      if (avgVol > 0) {
        volumeRatio20d = round2(stock.totalQty / avgVol);
      }
    }

    // VWAP basis separation — NEVER pretend EOD VWAP is live intraday
    let vwapValue: number | null = null;
    let vwapBasis: TradingIntelligenceSignal['supportingMetrics']['vwapBasis'] =
      'Unavailable';
    if (liveQuote && liveQuote.vwap && liveQuote.vwap > 0) {
      vwapValue = liveQuote.vwap;
      vwapBasis = 'Live Intraday';
    } else if (lastRow && lastRow.vwap && lastRow.vwap > 0) {
      vwapValue = lastRow.vwap;
      vwapBasis = 'EOD Typical/Reported';
    } else if (lastRow && lastRow.high > 0 && lastRow.low > 0) {
      vwapValue = round2((lastRow.high + lastRow.low + refPrice) / 3);
      vwapBasis = 'EOD Typical/Reported';
    } else if (sessionVwap !== null && sessionVwap > 0) {
      vwapValue = sessionVwap;
      vwapBasis = 'EOD Typical/Reported';
    }

    const vwapPct =
      vwapValue !== null && vwapValue > 0
        ? round2(((refPrice - vwapValue) / vwapValue) * 100)
        : null;

    // Support / Resistance from last 20 causal bars (excluding today for breakout levels when >= 10 bars)
    const srBars = bars.length > 10 ? bars.slice(-21, -1) : bars;
    const supportLevel =
      srBars.length >= 3
        ? round2(Math.min(...srBars.map((b) => b.low)))
        : null;
    const resistanceLevel =
      srBars.length >= 3
        ? round2(Math.max(...srBars.map((b) => b.high)))
        : null;

    const atr14 = calcAtr14(bars) ?? Math.max(refPrice * 0.025, 4);

    // Composite Bull/Bear evidence scoring
    const { nas, bsi, bci, aps, drs, pvbc } = stock.metrics;
    let bullScore = 0;
    let bearScore = 0;
    const reasonsAgainst: string[] = [];
    const invalidations: string[] = [];

    // 1. Floor sheet primary signals
    if (nas >= 65) bullScore += 28;
    else if (nas >= 56) bullScore += 15;
    else if (nas <= 35) bearScore += 24;

    if (bsi >= 22) bullScore += 20;
    else if (bsi >= 10) bullScore += 10;
    else if (bsi <= -22) bearScore += 20;
    else if (bsi <= -10) bearScore += 10;

    if (drs >= 66) bearScore += 26;
    else if (drs >= 56) bearScore += 12;

    if (aps !== null) {
      if (aps >= 62) bullScore += 14;
      else if (aps >= 52) bullScore += 7;
      else if (aps <= 32) bearScore += 10;
    }

    if (pvbc >= 15) bullScore += 8;
    else if (pvbc <= -18) bearScore += 10;

    // 2. Technical alignment
    if (rsi14 !== null) {
      if (rsi14 >= 45 && rsi14 <= 66) bullScore += 12;
      else if (rsi14 > 74) {
        bearScore += 8;
        reasonsAgainst.push(
          `RSI(14) stretched at ${rsi14.toFixed(1)} (overbought pullback risk)`
        );
      } else if (rsi14 < 34) {
        bearScore += 8;
        reasonsAgainst.push(
          `RSI(14) weak at ${rsi14.toFixed(1)} — downward trend pressure still active`
        );
      }
    }

    if (vsSma20Pct !== null) {
      if (vsSma20Pct >= 0 && vsSma20Pct <= 9) bullScore += 10;
      else if (vsSma20Pct > 12) {
        reasonsAgainst.push(
          `Price trading ${vsSma20Pct.toFixed(1)}% above 20D SMA (extended entry)`
        );
      } else if (vsSma20Pct < -6) {
        bearScore += 10;
        reasonsAgainst.push(
          `Price trading ${Math.abs(vsSma20Pct).toFixed(1)}% below 20D SMA`
        );
      }
    }

    if (volumeRatio20d !== null && volumeRatio20d >= 1.35) {
      if (bsi > 0) bullScore += 8;
      else if (bsi < 0) bearScore += 8;
    }

    // Reasons against based on broker structure
    if (stock.concentration.buyerHHI >= 3200 && bsi > 0) {
      reasonsAgainst.push(
        `Single-broker dominance risk (Buyer HHI ${stock.concentration.buyerHHI.toFixed(0)})`
      );
    }
    if (stock.totalValue < 1_500_000) {
      reasonsAgainst.push(
        `Moderate liquidity (Rs ${(stock.totalValue / 1e5).toFixed(1)} Lakh daily turnover)`
      );
    }
    const selfCrossFlag = stock.unusualFlags.find((f) =>
      f.toLowerCase().includes('self-cross')
    );
    if (selfCrossFlag) {
      reasonsAgainst.push(selfCrossFlag);
    }
    if (vwapPct !== null && vwapPct > 3.5 && bullScore > bearScore) {
      reasonsAgainst.push(
        `LTP sits ${vwapPct.toFixed(1)}% above ${vwapBasis === 'Live Intraday' ? 'live VWAP' : 'session VWAP'}`
      );
    }
    if (bsi > 8 && drs > 52) {
      reasonsAgainst.push(
        `Mixed cross-currents: buyer concentration balanced by elevated DRS (${drs.toFixed(0)})`
      );
    }

    // Verdict determination
    let signal: TradingSignalVerdict = 'HOLD';
    let confidenceScore = 50;

    if (bullScore >= 58 && bearScore <= 24 && nas >= 58 && bsi >= 8) {
      signal = 'BUY';
      confidenceScore = round1(
        clip(52 + (bullScore - bearScore) * 0.65, 55, 94)
      );
    } else if (bearScore >= 52 && bullScore <= 28 && (drs >= 58 || bsi <= -15)) {
      signal = 'SELL';
      confidenceScore = round1(
        clip(52 + (bearScore - bullScore) * 0.65, 55, 92)
      );
    } else if (
      (bullScore >= 40 && nas >= 54) ||
      (bearScore >= 38 && drs >= 56) ||
      bci >= 66
    ) {
      signal = 'WATCHLIST';
      confidenceScore = round1(
        clip(44 + Math.abs(bullScore - bearScore) * 0.5, 42, 76)
      );
    } else {
      signal = 'HOLD';
      confidenceScore = round1(
        clip(40 + Math.abs(bullScore - bearScore) * 0.35, 35, 68)
      );
    }

    // Trade levels & R:R
    let entryZone: { low: number; high: number } | null = null;
    let stopLoss: number | null = null;
    let target1: number | null = null;
    let target2: number | null = null;
    let riskRewardRatio: number | null = null;

    if (signal === 'BUY' || (signal === 'WATCHLIST' && bullScore >= bearScore)) {
      const anchor =
        vwapValue !== null && vwapValue > 0
          ? Math.min(refPrice, vwapValue * 1.01)
          : refPrice;
      const eLow = round2(Math.max(1, anchor - 0.35 * atr14));
      const eHigh = round2(Math.max(eLow, refPrice * 1.005));
      const entryMid = (eLow + eHigh) / 2;
      const rawSl = supportLevel
        ? Math.max(supportLevel - 0.35 * atr14, entryMid - 2.2 * atr14)
        : entryMid - 1.5 * atr14;
      const sl = round2(Math.min(eLow * 0.985, Math.max(1, rawSl)));
      const risk = Math.max(1, entryMid - sl);
      const t1 = round2(
        resistanceLevel && resistanceLevel > entryMid + 1.2 * risk
          ? Math.min(resistanceLevel, entryMid + 2.0 * risk)
          : entryMid + 1.8 * risk
      );
      const t2 = round2(entryMid + 2.8 * risk);
      entryZone = { low: eLow, high: eHigh };
      stopLoss = sl;
      target1 = t1;
      target2 = t2;
      riskRewardRatio = round2((t1 - entryMid) / risk);

      invalidations.push(
        `Daily close below stop Rs ${sl.toFixed(1)} invalidates accumulation support.`
      );
      invalidations.push(
        'If Top-5 selling overtakes Top-5 buying (BSI < -10) with rising DRS >= 60.'
      );
    } else if (
      signal === 'SELL' ||
      (signal === 'WATCHLIST' && bearScore > bullScore)
    ) {
      const eLow = round2(Math.max(1, refPrice * 0.995));
      const eHigh = round2(
        vwapValue !== null && vwapValue > refPrice
          ? Math.min(vwapValue * 1.01, refPrice + 0.5 * atr14)
          : refPrice + 0.4 * atr14
      );
      const entryMid = (eLow + eHigh) / 2;
      const rawSl = resistanceLevel
        ? Math.min(resistanceLevel + 0.35 * atr14, entryMid + 2.2 * atr14)
        : entryMid + 1.5 * atr14;
      const sl = round2(Math.max(eHigh * 1.015, rawSl));
      const risk = Math.max(1, sl - entryMid);
      const t1 = round2(Math.max(1, entryMid - 1.8 * risk));
      const t2 = round2(Math.max(1, entryMid - 2.7 * risk));
      entryZone = { low: eLow, high: eHigh };
      stopLoss = sl;
      target1 = t1;
      target2 = t2;
      riskRewardRatio = round2((entryMid - t1) / risk);

      invalidations.push(
        `Sustained close above Rs ${sl.toFixed(1)} negates immediate distribution setup.`
      );
      invalidations.push(
        'If concentrated buying returns (NAS >= 62 and BSI >= 15) on expanding turnover.'
      );
    } else {
      invalidations.push(
        'Wait for either NAS >= 60 (accumulation breakout) or DRS >= 62 (distribution risk).'
      );
    }

    const regProfile = regProfileMap?.get(stock.symbol.toUpperCase()) ?? null;
    const regulatoryContext = regProfile
      ? {
          riskScore: regProfile.regulatoryFundamentalRiskScore,
          opportunityScore: regProfile.regulatoryOpportunityScore,
          activeAlertsCount: regProfile.activeRegulatoryAlertCount,
          summary: regProfile.regulatorySummary,
          linkedDocIds: regProfile.linkedDocumentIds,
          topAlertTitle: regProfile.topAlerts[0]?.title ?? null,
          upcomingDeadline: regProfile.upcomingComplianceDeadline ?? null,
        }
      : null;

    if (regProfile && regProfile.regulatoryFundamentalRiskScore >= 55) {
      reasonsAgainst.push(
        `Regulatory Headwind (${regProfile.regulatoryFundamentalRiskScore.toFixed(0)}/100): ${regProfile.topAlerts[0]?.title || regProfile.regulatorySummary}`
      );
      if (regProfile.upcomingComplianceDeadline) {
        invalidations.push(
          `Regulatory compliance window active until ${regProfile.upcomingComplianceDeadline}; avoid over-sizing ahead of policy enforcement.`
        );
      }
    }

    if (reasonsAgainst.length === 0) {
      reasonsAgainst.push(
        'Floor sheet broker IDs do not disclose underlying retail vs institutional beneficiary identity.'
      );
    }

    signals.push({
      symbol: stock.symbol,
      companyName: stock.companyName,
      sector: stock.sector,
      tradingDate: ctx.tradingDate,
      dataBasis,
      dataBasisNote:
        dataBasis === 'Live Intraday + EOD Floor Sheet'
          ? 'Price and VWAP sourced from live matched NEPSE intraday feed; broker flows sourced from archived NEPSE floor sheet.'
          : 'All levels, technicals, and typical/reported VWAP are EOD-Derived from archived NEPSE closing prices and floor sheet contracts.',
      signal,
      confidenceScore,
      ltp: round2(refPrice),
      changePct: refChangePct !== null ? round2(refChangePct) : null,
      entryZone,
      stopLoss,
      target1,
      target2,
      riskRewardRatio,
      supportingMetrics: {
        nas,
        bsi,
        bci,
        aps,
        drs,
        pvbc,
        rsi14,
        vsSma20Pct,
        vwapPct,
        vwapBasis,
        supportLevel,
        resistanceLevel,
        volumeRatio20d,
      },
      brokerActivityExplanation: buildBrokerActivityExplanation(stock),
      reasonsAgainst,
      invalidationConditions: invalidations,
      regulatoryContext,
    });
  }

  // Sort BUY & SELL strongest first, then WATCHLIST, then HOLD
  const orderWeight: Record<TradingSignalVerdict, number> = {
    BUY: 0,
    SELL: 1,
    WATCHLIST: 2,
    HOLD: 3,
  };
  signals.sort(
    (a, b) =>
      orderWeight[a.signal] - orderWeight[b.signal] ||
      b.confidenceScore - a.confidenceScore
  );

  const counts: Record<TradingSignalVerdict, number> = {
    BUY: 0,
    SELL: 0,
    HOLD: 0,
    WATCHLIST: 0,
  };
  for (const s of signals) counts[s.signal]++;

  return {
    generatedAt: new Date().toISOString(),
    tradingDate: ctx.tradingDate,
    availableDates: ctx.availableDates,
    dataBasis,
    counts,
    signals,
    dataAvailabilityNote:
      ctx.availableDates.length < 2
        ? 'Multi-session APS is currently N/A (single floor-sheet date archived). Signals automatically strengthen as more trading sessions accumulate.'
        : null,
  };
}

export function buildTradingIntelligence(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  liveEngine?: LiveMarketEngine | null;
  date?: string;
  regProfileMap?: Map<string, CompanyRegulatoryProfileV4>;
}): TradingIntelligenceResponse {
  const availableDates = params.floorSheetStore.getAvailableDates();
  const ctx = buildFloorSheetSessionContext({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    date: params.date,
  });

  if (!ctx) {
    return {
      generatedAt: new Date().toISOString(),
      tradingDate: null,
      availableDates,
      dataBasis: 'EOD-Derived',
      counts: { BUY: 0, SELL: 0, HOLD: 0, WATCHLIST: 0 },
      signals: [],
      dataAvailabilityNote:
        'No archived floor sheet sessions available yet. Sync or import NEPSE floor sheet data to generate broker-backed trading intelligence.',
    };
  }

  return buildTradingIntelligenceFromContext({
    ctx,
    marketStore: params.marketStore,
    liveEngine: params.liveEngine,
    regProfileMap: params.regProfileMap,
  });
}
