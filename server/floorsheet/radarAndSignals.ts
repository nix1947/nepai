import type {
  EarlyAccumulationAlert,
  FloorSheetBacktestResult,
  FloorSheetTradingRecommendation,
  SignalDataMode,
  StockFloorSheetSummary,
  TradingIntelligenceResponse,
  TradingSignalAction,
} from '../../src/types/floorsheet.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { MarketStore } from '../marketStore.ts';
import type { FloorSheetStore } from './floorsheetStore.ts';
import {
  computeAllStocksFloorsheet,
  computeSingleStockFloorsheet,
} from './metricsEngine.ts';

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

export function computeRsi14(closes: number[]): number | null {
  if (closes.length < 15) return null;
  const slice = closes.slice(-15);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < slice.length; i++) {
    const delta = slice[i] - slice[i - 1];
    if (delta > 0) gains += delta;
    else if (delta < 0) losses += Math.abs(delta);
  }
  const avgGain = gains / 14;
  const avgLoss = losses / 14;
  if (avgLoss === 0) return avgGain > 0 ? 100 : 50;
  const rs = avgGain / avgLoss;
  return round1(100 - 100 / (1 + rs));
}

export function computeAtr14(bars: PriceRow[]): number | null {
  if (bars.length < 15) return null;
  const slice = bars.slice(-15);
  const trs: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const prevClose = slice[i - 1].close || slice[i].prev_close || slice[i].close;
    const h = slice[i].high || slice[i].close;
    const l = slice[i].low || slice[i].close;
    const tr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
    trs.push(tr);
  }
  return trs.length > 0 ? round2(mean(trs)) : null;
}

/**
 * Surprise Feature: Broker Footprint & Early Accumulation Radar.
 * Identifies multi-broker early accumulation before major price breakout,
 * plus sudden broker rotation, hidden distribution, unusual concentration,
 * strong buying with muted price, and unconfirmed price rallies.
 * Purely evidence-based; never promises future returns.
 */
export function computeEarlyAccumulationRadar(opts: {
  date: string;
  stocks: StockFloorSheetSummary[];
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
}): EarlyAccumulationAlert[] {
  const { date, stocks, marketStore, floorStore } = opts;
  const alerts: EarlyAccumulationAlert[] = [];

  const availableFsDates = floorStore.getAvailableDates().filter((d) => d <= date);
  const prevFsDate = availableFsDates.length >= 2 ? availableFsDates[availableFsDates.length - 2] : null;
  const prevDayData = prevFsDate ? floorStore.loadDay(prevFsDate) : null;
  const prevTopBuyersBySym = new Map<string, Set<string>>();
  const prevBnfBySym = new Map<string, number>();

  if (prevDayData && prevFsDate) {
    const grouped = new Map<string, typeof prevDayData.contracts>();
    for (const c of prevDayData.contracts) {
      let arr = grouped.get(c.symbol);
      if (!arr) {
        arr = [];
        grouped.set(c.symbol, arr);
      }
      arr.push(c);
    }
    for (const [sym, cs] of grouped.entries()) {
      const comp = computeSingleStockFloorsheet({ date: prevFsDate, symbol: sym, contracts: cs });
      prevTopBuyersBySym.set(
        sym,
        new Set(comp.summary.top5Buyers.slice(0, 3).map((b) => b.brokerId))
      );
      prevBnfBySym.set(sym, comp.summary.metrics.bnf);
    }
  }

  for (const st of stocks) {
    if (st.totalValue < 1_000_000) continue; // Ignore micro-liquidity noise (< Rs 10L)

    const hist = marketStore.getSymbolHistory(st.symbol, date, 21);
    const prior = hist.filter((h) => h.date < date);
    const avgVol20 = prior.length > 0 ? mean(prior.map((h) => h.volume)) : st.totalQty;
    const avgTurn20 = prior.length > 0 ? mean(prior.map((h) => h.turnover)) : st.totalValue;
    const volRatio = avgVol20 > 0 ? round2(st.totalQty / avgVol20) : 1;
    const turnRatio = avgTurn20 > 0 ? round2(st.totalValue / avgTurn20) : 1;

    const baseSlice = hist.slice(-10);
    const baseStart = baseSlice[0]?.prev_close || baseSlice[0]?.close || st.closePrice || 0;
    const periodPriceChg =
      baseStart > 0 && st.closePrice ? round2(((st.closePrice - baseStart) / baseStart) * 100) : null;
    const dayChg = st.diffPct ?? 0;

    const netBuyers = st.top5Buyers.filter((b) => b.netValue > 250_000).length;
    const prevBnf = prevBnfBySym.get(st.symbol) ?? null;
    const bnfRising = prevBnf !== null ? st.metrics.bnf > prevBnf : true;
    const prevTop3Set = prevTopBuyersBySym.get(st.symbol);
    const currTop3 = st.top5Buyers.slice(0, 3).map((b) => b.brokerId);

    // 1. Early Accumulation Alert
    const isMutedPrice =
      dayChg >= -1.8 &&
      dayChg <= 3.0 &&
      (periodPriceChg === null || (periodPriceChg >= -4.0 && periodPriceChg <= 6.5));
    const hasVolConfirm = volRatio >= 1.15 || turnRatio >= 1.15;
    const hasAccum =
      st.metrics.nas >= 60 &&
      st.metrics.bnf >= 12 &&
      netBuyers >= 2 &&
      st.metrics.drs <= 46;

    if (hasAccum && isMutedPrice && hasVolConfirm && bnfRising) {
      const mcapAccumBump =
        st.netAccumPctOfMcap && st.netAccumPctOfMcap >= 0.08
          ? clip(st.netAccumPctOfMcap * 25, 0, 5)
          : 0;
      const score = round1(
        clip(
          0.45 * st.metrics.nas +
            0.25 * (st.metrics.aps ?? st.metrics.nas) +
            0.15 * clip(volRatio * 28, 0, 100) +
            0.15 * (100 - st.metrics.drs) +
            mcapAccumBump,
          0,
          100
        )
      );
      const topBuyerText = st.top5Buyers
        .slice(0, 3)
        .map((b) => `#${b.brokerId} (${b.buySharePct.toFixed(1)}%)`)
        .join(', ');
      alerts.push({
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        alertType: 'early_accumulation',
        title: `Early Accumulation Footprint (${netBuyers} active net-buying desks, muted ${dayChg >= 0 ? '+' : ''}${dayChg.toFixed(2)}% price)`,
        score,
        sessionsAnalyzed: Math.max(1, availableFsDates.length),
        priceChangePct: st.diffPct,
        periodPriceChangePct: periodPriceChg,
        turnoverNpr: st.totalValue,
        marketCapCr: st.marketCapCr ?? null,
        netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
        turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
        bnf: st.metrics.bnf,
        nas: st.metrics.nas,
        drs: st.metrics.drs,
        bci: st.metrics.bci,
        explanation: `${netBuyers} of top 5 buying brokers built net positive inventory (${topBuyerText}) while price remained compressed (${dayChg >= 0 ? '+' : ''}${dayChg.toFixed(2)}% today${
          periodPriceChg !== null ? `, ${periodPriceChg >= 0 ? '+' : ''}${periodPriceChg.toFixed(1)}% over ${baseSlice.length}d` : ''
        }) on ${volRatio.toFixed(1)}x 20d volume with contained distribution risk (DRS ${st.metrics.drs.toFixed(0)}). Evidence reflects historical order-flow skew only and does not guarantee breakout.`,
        evidence: [
          `NAS ${st.metrics.nas.toFixed(0)}/100 · BNF +${st.metrics.bnf.toFixed(1)} · DRS ${st.metrics.drs.toFixed(0)}/100`,
          `Buyer Top-5 ${st.concentration.buyerTop5Pct.toFixed(1)}% vs Seller Top-5 ${st.concentration.sellerTop5Pct.toFixed(1)}%`,
          `Volume ${volRatio.toFixed(2)}x / Turnover ${turnRatio.toFixed(2)}x 20-day average`,
          ...(st.netAccumPctOfMcap && st.marketCapCr
            ? [`Net broker accum absorbed ${st.netAccumPctOfMcap.toFixed(3)}% of Rs ${st.marketCapCr.toFixed(1)} Cr cap`]
            : []),
          ...(prevBnf !== null
            ? [`BNF increased from ${prevBnf.toFixed(1)} to ${st.metrics.bnf.toFixed(1)} vs prior floor sheet`]
            : []),
        ],
        invalidationConditions: [
          `Close below 10-day base low${baseSlice.length > 0 ? ` (~Rs ${Math.min(...baseSlice.map((x) => x.low || x.close)).toFixed(1)})` : ''} on elevated volume`,
          'Top buying brokers flip to net sellers (BNF < -10 or DRS > 60)',
          'Buyer concentration collapses while Seller Top-5 exceeds 55%',
        ],
      });
    }

    // 2. Hidden Distribution Pattern
    if (
      st.metrics.drs >= 64 &&
      dayChg >= -0.8 &&
      dayChg <= 3.5 &&
      st.concentration.sellerTop5Pct >= st.concentration.buyerTop5Pct + 12 &&
      st.metrics.bnf <= -10
    ) {
      alerts.push({
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        alertType: 'hidden_distribution',
        title: `Hidden Distribution (Top-5 Sellers ${st.concentration.sellerTop5Pct.toFixed(1)}% while price holds ${dayChg >= 0 ? '+' : ''}${dayChg.toFixed(2)}%)`,
        score: round1(st.metrics.drs),
        sessionsAnalyzed: Math.max(1, availableFsDates.length),
        priceChangePct: st.diffPct,
        periodPriceChangePct: periodPriceChg,
        turnoverNpr: st.totalValue,
        marketCapCr: st.marketCapCr ?? null,
        netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
        turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
        bnf: st.metrics.bnf,
        nas: st.metrics.nas,
        drs: st.metrics.drs,
        bci: st.metrics.bci,
        explanation: `Price held resilient (${dayChg >= 0 ? '+' : ''}${dayChg.toFixed(2)}%) even though top 5 selling brokers supplied ${st.concentration.sellerTop5Pct.toFixed(1)}% of total value into ${st.activeBuyingBrokers} dispersed buyers (BNF ${st.metrics.bnf.toFixed(1)}).`,
        evidence: [
          `DRS ${st.metrics.drs.toFixed(0)}/100 · BNF ${st.metrics.bnf.toFixed(1)}`,
          `Active Buyers (${st.activeBuyingBrokers}) > Active Sellers (${st.activeSellingBrokers}) with Seller Top-5 dominance`,
          `Top seller #${st.top5Sellers[0]?.brokerId ?? '-'} supplied ${st.top5Sellers[0]?.sellSharePct.toFixed(1) ?? '0'}%`,
          ...(st.turnoverPctOfMcap && st.marketCapCr
            ? [`Turnover ${st.turnoverPctOfMcap.toFixed(2)}% of Rs ${st.marketCapCr.toFixed(1)} Cr cap`]
            : []),
        ],
        invalidationConditions: [
          'Fresh concentrated buying absorbs overhang (BNF > +12 and price closes above VWAP)',
          'Seller Top-5 concentration falls back below Buyer Top-5',
        ],
      });
    }

    // 3. Price Increase Without Broker-Flow Confirmation
    if (dayChg >= 2.5 && st.metrics.bnf <= -8 && st.metrics.pvbc <= 40) {
      alerts.push({
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        alertType: 'unconfirmed_rally',
        title: `Unconfirmed Rally (+${dayChg.toFixed(2)}% price gain on negative BNF ${st.metrics.bnf.toFixed(1)})`,
        score: round1(clip(55 + dayChg * 3 + Math.abs(st.metrics.bnf) * 0.4, 0, 100)),
        sessionsAnalyzed: Math.max(1, availableFsDates.length),
        priceChangePct: st.diffPct,
        periodPriceChangePct: periodPriceChg,
        turnoverNpr: st.totalValue,
        marketCapCr: st.marketCapCr ?? null,
        netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
        turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
        bnf: st.metrics.bnf,
        nas: st.metrics.nas,
        drs: st.metrics.drs,
        bci: st.metrics.bci,
        explanation: `Price rallied +${dayChg.toFixed(2)}%, but floor sheet net broker flow remained negative (${st.metrics.bnf.toFixed(1)}), yielding low confirmation (PVBC ${st.metrics.pvbc.toFixed(0)}/100).`,
        evidence: [
          `PVBC ${st.metrics.pvbc.toFixed(0)}/100 · BNF ${st.metrics.bnf.toFixed(1)}`,
          `Seller Top-5 ${st.concentration.sellerTop5Pct.toFixed(1)}% vs Buyer Top-5 ${st.concentration.buyerTop5Pct.toFixed(1)}%`,
        ],
        invalidationConditions: [
          'Subsequent session flips BNF > +10 with sustained close above VWAP',
        ],
      });
    }

    // 4. Strong Buying with Weak Price Movement (Stealth Absorption)
    if (!hasAccum && st.metrics.bnf >= 20 && dayChg <= 0.25 && st.totalValue >= 2_500_000) {
      alerts.push({
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        alertType: 'stealth_absorption',
        title: `Strong Net Buying with Weak Price (${dayChg.toFixed(2)}% move, BNF +${st.metrics.bnf.toFixed(1)})`,
        score: round1(clip(st.metrics.nas * 0.8 + 15, 0, 100)),
        sessionsAnalyzed: Math.max(1, availableFsDates.length),
        priceChangePct: st.diffPct,
        periodPriceChangePct: periodPriceChg,
        turnoverNpr: st.totalValue,
        marketCapCr: st.marketCapCr ?? null,
        netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
        turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
        bnf: st.metrics.bnf,
        nas: st.metrics.nas,
        drs: st.metrics.drs,
        bci: st.metrics.bci,
        explanation: `Substantial net broker inflow (BNF +${st.metrics.bnf.toFixed(1)}) occurred while price closed flat or down (${dayChg.toFixed(2)}%), indicating passive limit absorption.`,
        evidence: [
          `BNF +${st.metrics.bnf.toFixed(1)} · SMAP ${st.metrics.smap.toFixed(0)}/100`,
          `Top buyer #${st.top5Buyers[0]?.brokerId ?? '-'} took ${st.top5Buyers[0]?.buySharePct.toFixed(1) ?? '0'}% of volume`,
          ...(st.netAccumPctOfMcap && st.marketCapCr
            ? [`Net broker accum absorbed ${st.netAccumPctOfMcap.toFixed(3)}% of Rs ${st.marketCapCr.toFixed(1)} Cr cap`]
            : []),
        ],
        invalidationConditions: [
          'Price closes lower for 2+ additional sessions with rising seller dominance',
        ],
      });
    }

    // 5. Sudden Broker Rotation (when prior session exists)
    if (prevTop3Set && prevTop3Set.size >= 2 && currTop3.length >= 2) {
      const overlap = currTop3.filter((id) => prevTop3Set.has(id)).length;
      const topDelta = st.concentration.buyerTop5DeltaPct ?? 0;
      if (overlap === 0 && Math.abs(topDelta) >= 10) {
        alerts.push({
          symbol: st.symbol,
          securityName: st.securityName,
          sector: st.sector,
          alertType: 'broker_rotation',
          title: `Sudden Broker Cohort Rotation (0/3 prior top buyers retained)`,
          score: round1(clip(65 + Math.abs(topDelta), 0, 100)),
          sessionsAnalyzed: availableFsDates.length,
          priceChangePct: st.diffPct,
          periodPriceChangePct: periodPriceChg,
          turnoverNpr: st.totalValue,
          marketCapCr: st.marketCapCr ?? null,
          netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
          turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
          bnf: st.metrics.bnf,
          nas: st.metrics.nas,
          drs: st.metrics.drs,
          bci: st.metrics.bci,
          explanation: `All top 3 buying brokers rotated completely vs ${prevFsDate}, accompanied by a ${topDelta >= 0 ? '+' : ''}${topDelta.toFixed(1)}% shift in Top-5 buyer concentration.`,
          evidence: [
            `New Top-3 buyers: ${currTop3.map((id) => `#${id}`).join(', ')}`,
            `Prior Top-3 (${prevFsDate}): ${Array.from(prevTop3Set).map((id) => `#${id}`).join(', ')}`,
          ],
          invalidationConditions: [
            'Rotation reverses in next session without turnover follow-through',
          ],
        });
      }
    }

    // 6. Unusual Buyer/Seller Concentration Alert
    if (st.metrics.bci >= 65 && st.totalValue >= 2_500_000) {
      alerts.push({
        symbol: st.symbol,
        securityName: st.securityName,
        sector: st.sector,
        alertType: 'unusual_concentration',
        title: `Unusual Broker Concentration (BCI ${st.metrics.bci.toFixed(0)}/100)`,
        score: round1(st.metrics.bci),
        sessionsAnalyzed: Math.max(1, availableFsDates.length),
        priceChangePct: st.diffPct,
        periodPriceChangePct: periodPriceChg,
        turnoverNpr: st.totalValue,
        marketCapCr: st.marketCapCr ?? null,
        netAccumPctOfMcap: st.netAccumPctOfMcap ?? null,
        turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
        bnf: st.metrics.bnf,
        nas: st.metrics.nas,
        drs: st.metrics.drs,
        bci: st.metrics.bci,
        explanation: st.concentration.dominanceContext,
        evidence: [
          `Buyer HHI ${st.concentration.buyerHHI.toFixed(0)} · Seller HHI ${st.concentration.sellerHHI.toFixed(0)}`,
          `Buyer Top-3 ${st.concentration.buyerTop3Pct.toFixed(1)}% · Seller Top-3 ${st.concentration.sellerTop3Pct.toFixed(1)}%`,
        ],
        invalidationConditions: [
          'Concentration normalizes below BCI 45 on lower volume',
        ],
      });
    }
  }

  // Prefer Early Accumulation alerts & higher scores cleanly
  const priorityOrder: Record<EarlyAccumulationAlert['alertType'], number> = {
    early_accumulation: 6,
    stealth_absorption: 5,
    hidden_distribution: 4,
    broker_rotation: 3,
    unconfirmed_rally: 2,
    unusual_concentration: 1,
  };

  return alerts.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 8) return scoreDiff;
    return priorityOrder[b.alertType] - priorityOrder[a.alertType];
  });
}

/**
 * Combines Technicals (Price, Vol, VWAP, MAs, RSI, S/R) + Floor Sheet Intelligence
 * into actionable BUY / SELL / HOLD / WATCHLIST recommendations with full risk/reward,
 * counter-arguments, invalidation rules, and honest EOD vs Live provenance.
 */
export function computeFloorSheetTradingSignals(opts: {
  date: string;
  stocks: StockFloorSheetSummary[];
  marketStore: MarketStore;
  marketStatusAtFetch: string | null;
  asOfTimestamp: string;
}): {
  dataMode: SignalDataMode;
  recommendations: FloorSheetTradingRecommendation[];
} {
  const { date, stocks, marketStore, marketStatusAtFetch, asOfTimestamp } = opts;
  const dataMode: SignalDataMode =
    marketStatusAtFetch?.toUpperCase() === 'OPEN' ? 'LIVE_INTRADAY' : 'EOD_DERIVED';

  const recommendations: FloorSheetTradingRecommendation[] = [];

  for (const st of stocks) {
    if (st.totalValue < 1_000_000) continue; // Minimum NPR 10L liquidity threshold
    const hist = marketStore.getSymbolHistory(st.symbol, date, 120);
    const currentClose = st.closePrice ?? hist[hist.length - 1]?.close ?? st.avgRate;
    if (!currentClose || currentClose <= 0) continue;

    const closes = hist.map((h) => h.close);
    const rsi14 = computeRsi14(closes);
    const atr14 = computeAtr14(hist) ?? round2(currentClose * 0.025);
    const sma20 = closes.length >= 20 ? round2(mean(closes.slice(-20))) : null;
    const sma50 = closes.length >= 50 ? round2(mean(closes.slice(-50))) : null;
    const lastRow = hist[hist.length - 1] ?? null;
    const ma120 = lastRow?.d120 ?? null;
    const vwap = st.vwap ?? lastRow?.vwap ?? st.avgRate;
    const vwapDiffPct = vwap && vwap > 0 ? round2(((currentClose - vwap) / vwap) * 100) : null;

    const prior20 = hist.filter((h) => h.date < date).slice(-20);
    const avgVol20 = prior20.length > 0 ? mean(prior20.map((h) => h.volume)) : st.totalQty;
    const volumeRatio20d = avgVol20 > 0 ? round2(st.totalQty / avgVol20) : null;
    const supportLevel =
      prior20.length >= 5 ? round2(Math.min(...prior20.map((h) => h.low || h.close))) : round2(currentClose * 0.95);
    const resistanceLevel =
      prior20.length >= 5 ? round2(Math.max(...prior20.map((h) => h.high || h.close))) : round2(currentClose * 1.06);

    // Build technical score [-50, +50]
    let techScore = 0;
    const techNotes: string[] = [];
    const againstNotes: string[] = [];

    if (sma20 !== null) {
      if (currentClose > sma20) {
        techScore += 12;
        techNotes.push(`Above SMA20 (Rs ${sma20.toFixed(1)})`);
      } else {
        techScore -= 12;
        againstNotes.push(`Trading below SMA20 (Rs ${sma20.toFixed(1)})`);
      }
    }
    if (ma120 !== null && ma120 > 0) {
      if (currentClose > ma120) {
        techScore += 8;
        techNotes.push(`Above MA120 (Rs ${ma120.toFixed(1)})`);
      } else {
        techScore -= 8;
        againstNotes.push(`Below long-term MA120 (Rs ${ma120.toFixed(1)})`);
      }
    }
    if (vwapDiffPct !== null) {
      if (vwapDiffPct >= 0) {
        techScore += 8;
        techNotes.push(`Closed +${vwapDiffPct.toFixed(2)}% above EOD session VWAP`);
      } else {
        techScore -= 8;
        againstNotes.push(`Closed ${vwapDiffPct.toFixed(2)}% below EOD session VWAP`);
      }
    }
    if (rsi14 !== null) {
      if (rsi14 >= 50 && rsi14 <= 68) {
        techScore += 10;
        techNotes.push(`Constructive RSI(14) at ${rsi14.toFixed(1)}`);
      } else if (rsi14 > 74) {
        techScore -= 6;
        againstNotes.push(`Overbought RSI(14) at ${rsi14.toFixed(1)} risks pullback`);
      } else if (rsi14 < 38) {
        techScore -= 8;
        againstNotes.push(`Weak momentum RSI(14) at ${rsi14.toFixed(1)}`);
      }
    }
    if (volumeRatio20d !== null && volumeRatio20d >= 1.3) {
      techNotes.push(`Volume ${volumeRatio20d.toFixed(2)}x 20-day average`);
      if ((st.diffPct ?? 0) >= 0) techScore += 8;
      else techScore -= 8;
    }

    // Build broker-flow score [-50, +50]
    let flowScore = 0;
    flowScore += clip(st.metrics.bnf * 0.45, -22, 22);
    flowScore += clip((st.metrics.nas - 50) * 0.45, -18, 18);
    flowScore += clip(st.metrics.bsi * 0.15, -10, 10);
    if (st.metrics.drs >= 65) {
      flowScore -= 12;
      againstNotes.push(`Elevated distribution risk (DRS ${st.metrics.drs.toFixed(0)}/100)`);
    }
    if (st.metrics.bci >= 65) {
      againstNotes.push(
        `High broker concentration (BCI ${st.metrics.bci.toFixed(0)}/100) increases single-desk reversal risk`
      );
    }

    const totalNetScore = techScore + flowScore; // [-100, +100]

    // Determine BUY / SELL / WATCHLIST / HOLD cleanly
    let signal: TradingSignalAction = 'HOLD';
    if (
      totalNetScore >= 24 &&
      st.metrics.bnf >= 8 &&
      st.metrics.nas >= 56 &&
      st.metrics.drs <= 48 &&
      (rsi14 === null || rsi14 <= 74)
    ) {
      signal = 'BUY';
    } else if (
      totalNetScore <= -22 ||
      (st.metrics.bnf <= -15 && st.metrics.drs >= 62)
    ) {
      signal = 'SELL';
    } else if (
      (st.metrics.nas >= 58 && st.metrics.bnf >= 10 && st.metrics.drs <= 50) ||
      (totalNetScore >= 12 && st.metrics.bnf >= 5)
    ) {
      signal = 'WATCHLIST';
    }

    const confidenceScore = round1(
      clip(
        50 + Math.abs(totalNetScore) * 0.48 + (st.metrics.pvbc >= 60 ? 6 : 0),
        32,
        96
      )
    );

    // Entry zone, stop-loss, targets, and R:R
    const entryLow = round2(Math.max(supportLevel, currentClose - 0.6 * atr14));
    const entryHigh = round2(currentClose + 0.25 * atr14);
    let stopLoss: number;
    let target1: number;
    let target2: number;

    if (signal === 'SELL') {
      stopLoss = round2(Math.min(resistanceLevel * 1.01, currentClose + 1.5 * atr14));
      target1 = round2(Math.max(10, currentClose - 2.0 * atr14));
      target2 = round2(Math.max(10, currentClose - 3.5 * atr14));
    } else {
      const candidateStop = Math.max(supportLevel * 0.985, currentClose - 1.6 * atr14);
      stopLoss = round2(Math.min(currentClose * 0.96, candidateStop));
      const riskPerShare = Math.max(currentClose - stopLoss, atr14 * 0.8);
      target1 = round2(currentClose + 1.8 * riskPerShare);
      target2 = round2(Math.max(resistanceLevel * 1.03, currentClose + 3.2 * riskPerShare));
    }

    const riskDenom = Math.abs(currentClose - stopLoss);
    const rewardNum = Math.abs(target1 - currentClose);
    const riskRewardRatio = riskDenom > 0 ? round2(rewardNum / riskDenom) : 1.5;

    if (riskRewardRatio < 1.3 && signal === 'BUY') {
      againstNotes.push(`Tight upside vs stop (${riskRewardRatio.toFixed(2)}R to T1)`);
    }
    if (resistanceLevel > currentClose && ((resistanceLevel - currentClose) / currentClose) * 100 < 2.5) {
      againstNotes.push(`Nearby overhead resistance at Rs ${resistanceLevel.toFixed(1)}`);
    }
    if (st.marketCapTier === 'Micro') {
      againstNotes.push(
        `Micro-cap (< Rs 250 Cr) — thin float amplifies volatility/slippage`
      );
    }
    if (againstNotes.length === 0) {
      againstNotes.push('No major technical conflict, though EOD signals require next-session open/liquidity verification.');
    }

    const topBuyTxt = st.top5Buyers
      .slice(0, 2)
      .map((b) => `Broker #${b.brokerId} (${b.buySharePct.toFixed(1)}%)`)
      .join(' & ');
    const topSellTxt = st.top5Sellers
      .slice(0, 2)
      .map((b) => `Broker #${b.brokerId} (${b.sellSharePct.toFixed(1)}%)`)
      .join(' & ');

    const brokerActivityExplanation = `BNF ${st.metrics.bnf >= 0 ? '+' : ''}${st.metrics.bnf.toFixed(1)}, NAS ${st.metrics.nas.toFixed(0)}/100, BSI ${st.metrics.bsi >= 0 ? '+' : ''}${st.metrics.bsi.toFixed(1)}. Top buyers (${topBuyTxt || 'n/a'}) accounted for ${st.concentration.buyerTop5Pct.toFixed(1)}% vs Top-5 sellers (${topSellTxt || 'n/a'}) at ${st.concentration.sellerTop5Pct.toFixed(1)}%. ${st.concentration.dominanceContext}`;

    const supportingMetrics = [
      ...techNotes,
      `BNF ${st.metrics.bnf >= 0 ? '+' : ''}${st.metrics.bnf.toFixed(1)} · NAS ${st.metrics.nas.toFixed(0)} · PVBC ${st.metrics.pvbc.toFixed(0)}`,
      ...(st.turnoverPctOfMcap !== null && st.turnoverPctOfMcap !== undefined && st.marketCapCr
        ? [`Turnover/MCap ${st.turnoverPctOfMcap.toFixed(2)}% (${st.marketCapTier ?? 'Cap'} Rs ${st.marketCapCr.toFixed(1)} Cr)`]
        : []),
      ...(st.metrics.aps !== null ? [`APS persistence ${st.metrics.aps.toFixed(0)}/100`] : []),
    ];

    const invalidationConditions =
      signal === 'SELL'
        ? [
            `Daily close above Rs ${stopLoss.toFixed(1)}`,
            'BNF flips positive above +12 with Top-5 buyer absorption above 50%',
          ]
        : [
            `Daily close below stop-loss Rs ${stopLoss.toFixed(1)} or 20d support Rs ${supportLevel.toFixed(1)}`,
            'BNF turns negative below -12 or Distribution Risk Score (DRS) rises above 62',
            'Next-session gap down > 3% below VWAP without recovery',
          ];

    recommendations.push({
      symbol: st.symbol,
      securityName: st.securityName,
      sector: st.sector,
      date,
      dataMode,
      asOfTimestamp,
      signal,
      confidenceScore,
      closePrice: round2(currentClose),
      changePct: st.diffPct,
      marketCapCr: st.marketCapCr ?? null,
      marketCapTier: st.marketCapTier ?? null,
      turnoverPctOfMcap: st.turnoverPctOfMcap ?? null,
      entryZone: { low: entryLow, high: entryHigh },
      stopLoss,
      target1,
      target2,
      riskRewardRatio,
      indicators: {
        rsi14,
        sma20,
        sma50,
        ma120,
        vwap: vwap ? round2(vwap) : null,
        vwapDiffPct,
        volumeRatio20d,
        supportLevel,
        resistanceLevel,
      },
      floorMetrics: st.metrics,
      supportingMetrics,
      brokerActivityExplanation,
      reasonsAgainstTrade: Array.from(new Set(againstNotes)),
      invalidationConditions,
    });
  }

  const order: Record<TradingSignalAction, number> = {
    BUY: 4,
    WATCHLIST: 3,
    SELL: 2,
    HOLD: 1,
  };
  return {
    dataMode,
    recommendations: recommendations.sort((a, b) => {
      if (order[a.signal] !== order[b.signal]) return order[b.signal] - order[a.signal];
      return b.confidenceScore - a.confidenceScore;
    }),
  };
}

/**
 * Strictly causal zero-lookahead backtest across available floor sheet dates
 * (and if fewer than 5 floor sheet dates have forward price sessions yet, pairs them
 * cleanly with historical OHLCV+VWAP proxy walk-forward sessions marked clearly as `ohlcv_proxy`).
 */
export function runFloorSheetBacktest(opts: {
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
  holdingDays?: number;
  endDate?: string;
}): FloorSheetBacktestResult {
  const holdingDays = Math.max(3, Math.min(20, opts.holdingDays ?? 7));
  const allPriceDates = opts.marketStore
    .getDates()
    .filter((d) => (!opts.endDate ? true : d <= opts.endDate));
  const fsDates = opts.floorStore
    .getAvailableDates()
    .filter((d) => (!opts.endDate ? true : d <= opts.endDate));

  type SampleTrade = FloorSheetBacktestResult['sampleTrades'][number] & { condition: string };
  const trades: SampleTrade[] = [];

  // Determine market regime strictly causally up to signalDate
  const getCondition = (sigDate: string): string => {
    const rows = opts.marketStore.getDayPrices(sigDate, true);
    if (rows.length === 0) return 'Neutral';
    const adv = rows.filter((r) => r.diff > 0).length;
    const breadth = (adv / rows.length) * 100;
    if (breadth >= 56) return 'Bullish Breadth';
    if (breadth <= 42) return 'Bearish Breadth';
    return 'Neutral / Selective';
  };

  // 1. Exact floor sheet causal evaluation for any floor sheet date that has >= 1 forward session
  let exactDatesWithForward = 0;
  for (const sigDate of fsDates) {
    const sigIdx = allPriceDates.indexOf(sigDate);
    if (sigIdx === -1 || sigIdx + 1 >= allPriceDates.length) continue;
    exactDatesWithForward++;

    const fsDay = opts.floorStore.loadDay(sigDate);
    if (!fsDay) continue;
    const { stocks } = computeAllStocksFloorsheet({
      date: sigDate,
      contracts: fsDay.contracts,
      marketStore: opts.marketStore,
      floorStore: opts.floorStore,
      equityOnly: true,
    });
    const { recommendations } = computeFloorSheetTradingSignals({
      date: sigDate,
      stocks,
      marketStore: opts.marketStore,
      marketStatusAtFetch: fsDay.metadata.marketStatusAtFetch,
      asOfTimestamp: fsDay.metadata.collectedAt,
    });

    const entryDate = allPriceDates[sigIdx + 1];
    const maxExitIdx = Math.min(allPriceDates.length - 1, sigIdx + holdingDays);
    const exitDate = allPriceDates[maxExitIdx];
    const condition = getCondition(sigDate);

    for (const rec of recommendations.filter((r) => r.signal === 'BUY' || r.signal === 'SELL').slice(0, 12)) {
      const entryBar = opts.marketStore
        .getDayPrices(entryDate, false)
        .find((r) => r.symbol === rec.symbol);
      if (!entryBar || entryBar.open <= 0) continue;

      const entryPrice = round2(entryBar.open); // Causal next-session open after EOD signal
      let finalExitPrice = entryPrice;
      let finalExitDate = exitDate;

      for (let idx = sigIdx + 1; idx <= maxExitIdx; idx++) {
        const d = allPriceDates[idx];
        const bar = opts.marketStore.getDayPrices(d, false).find((r) => r.symbol === rec.symbol);
        if (!bar) continue;
        if (rec.signal === 'BUY') {
          if (bar.low <= rec.stopLoss && bar.low > 0) {
            finalExitPrice = round2(rec.stopLoss);
            finalExitDate = d;
            break;
          }
          if (bar.high >= rec.target1) {
            finalExitPrice = round2(rec.target1);
            finalExitDate = d;
            break;
          }
        } else {
          if (bar.high >= rec.stopLoss) {
            finalExitPrice = round2(rec.stopLoss);
            finalExitDate = d;
            break;
          }
          if (bar.low <= rec.target1 && bar.low > 0) {
            finalExitPrice = round2(rec.target1);
            finalExitDate = d;
            break;
          }
        }
        finalExitPrice = round2(bar.close || entryPrice);
        finalExitDate = d;
      }

      const rawRet =
        rec.signal === 'BUY'
          ? ((finalExitPrice - entryPrice) / entryPrice) * 100
          : ((entryPrice - finalExitPrice) / entryPrice) * 100;
      const returnPct = round2(rawRet - 0.85); // Net of ~0.85% round-trip SEBON/brokerage friction

      trades.push({
        symbol: rec.symbol,
        signalDate: sigDate,
        entryDate,
        exitDate: finalExitDate,
        signal: rec.signal,
        entryPrice,
        exitPrice: finalExitPrice,
        returnPct,
        outcome: returnPct > 0 ? 'WIN' : 'LOSS',
        basis: 'floorsheet_exact',
        condition,
      });
    }
  }

  // 2. Causal OHLCV+VWAP Walk-Forward Proxy when historical floor sheet snapshots < 5 forward sessions
  const useHybridProxy = exactDatesWithForward < 5 && allPriceDates.length >= 30;
  if (useHybridProxy) {
    const startIdx = Math.max(20, allPriceDates.length - 45);
    const endIdx = allPriceDates.length - holdingDays - 1;
    for (let sigIdx = startIdx; sigIdx <= endIdx; sigIdx += 3) {
      const sigDate = allPriceDates[sigIdx];
      if (fsDates.includes(sigDate)) continue;
      const dayRows = opts.marketStore.getDayPrices(sigDate, true);
      const condition = getCondition(sigDate);
      const entryDate = allPriceDates[sigIdx + 1];

      const candidates: Array<{ row: PriceRow; side: 'BUY' | 'SELL'; score: number; stop: number; t1: number }> = [];
      for (const row of dayRows) {
        if (row.turnover < 2_500_000) continue;
        const hist = opts.marketStore.getSymbolHistory(row.symbol, sigDate, 21);
        if (hist.length < 18) continue;
        const prior = hist.slice(0, -1);
        const avgVol = mean(prior.map((h) => h.volume));
        const upVol = hist.slice(-10).filter((h) => h.diff > 0).reduce((s, h) => s + h.volume, 0);
        const dnVol = hist.slice(-10).filter((h) => h.diff < 0).reduce((s, h) => s + h.volume, 0);
        const ud = upVol / Math.max(1, dnVol);
        const vr = avgVol > 0 ? row.volume / avgVol : 1;
        const vwapPct = row.vwap && row.vwap > 0 ? ((row.close - row.vwap) / row.vwap) * 100 : 0;
        const atr = computeAtr14(hist) ?? row.close * 0.025;

        if (ud >= 1.55 && vr >= 1.35 && vwapPct > 0.2 && (row.diff_pct ?? 0) > 0.3) {
          candidates.push({
            row,
            side: 'BUY',
            score: ud * vr,
            stop: round2(row.close - 1.5 * atr),
            t1: round2(row.close + 2.5 * atr),
          });
        } else if (ud <= 0.65 && vr >= 1.35 && vwapPct < -0.4 && (row.diff_pct ?? 0) < -0.5) {
          candidates.push({
            row,
            side: 'SELL',
            score: (1 / Math.max(0.2, ud)) * vr,
            stop: round2(row.close + 1.5 * atr),
            t1: round2(Math.max(10, row.close - 2.5 * atr)),
          });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      for (const c of candidates.slice(0, 3)) {
        const entryBar = opts.marketStore
          .getDayPrices(entryDate, false)
          .find((r) => r.symbol === c.row.symbol);
        if (!entryBar || entryBar.open <= 0) continue;
        const entryPrice = round2(entryBar.open);
        const maxExitIdx = Math.min(allPriceDates.length - 1, sigIdx + holdingDays);
        let exitPrice = entryPrice;
        let exitDate = allPriceDates[maxExitIdx];

        for (let k = sigIdx + 1; k <= maxExitIdx; k++) {
          const d = allPriceDates[k];
          const b = opts.marketStore.getDayPrices(d, false).find((r) => r.symbol === c.row.symbol);
          if (!b) continue;
          if (c.side === 'BUY') {
            if (b.low <= c.stop && b.low > 0) {
              exitPrice = c.stop;
              exitDate = d;
              break;
            }
            if (b.high >= c.t1) {
              exitPrice = c.t1;
              exitDate = d;
              break;
            }
          } else {
            if (b.high >= c.stop) {
              exitPrice = c.stop;
              exitDate = d;
              break;
            }
            if (b.low <= c.t1 && b.low > 0) {
              exitPrice = c.t1;
              exitDate = d;
              break;
            }
          }
          exitPrice = round2(b.close || entryPrice);
          exitDate = d;
        }

        const rawRet =
          c.side === 'BUY'
            ? ((exitPrice - entryPrice) / entryPrice) * 100
            : ((entryPrice - exitPrice) / entryPrice) * 100;
        const returnPct = round2(rawRet - 0.85);

        trades.push({
          symbol: c.row.symbol,
          signalDate: sigDate,
          entryDate,
          exitDate,
          signal: c.side,
          entryPrice,
          exitPrice,
          returnPct,
          outcome: returnPct > 0 ? 'WIN' : 'LOSS',
          basis: 'ohlcv_proxy',
          condition,
        });
      }
    }
  }

  const totalSignals = trades.length;
  const buySignals = trades.filter((t) => t.signal === 'BUY').length;
  const sellSignals = trades.filter((t) => t.signal === 'SELL').length;
  const wins = trades.filter((t) => t.returnPct > 0);
  const losses = trades.filter((t) => t.returnPct <= 0);
  const winRatePct = totalSignals > 0 ? round1((wins.length / totalSignals) * 100) : null;
  const avgReturnPct = totalSignals > 0 ? round2(mean(trades.map((t) => t.returnPct))) : null;

  const grossProfit = wins.reduce((s, t) => s + t.returnPct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.returnPct, 0));
  const profitFactor =
    totalSignals === 0 ? null : grossLoss > 0 ? round2(grossProfit / grossLoss) : grossProfit > 0 ? 9.99 : 0;

  const avgWin = wins.length > 0 ? mean(wins.map((t) => t.returnPct)) : 0;
  const avgLoss = losses.length > 0 ? Math.abs(mean(losses.map((t) => t.returnPct))) : 0;
  const avgRiskReward = totalSignals === 0 ? null : avgLoss > 0 ? round2(avgWin / avgLoss) : null;

  // Compute equity curve max drawdown (20% position sizing per trade)
  let eq = 100;
  let peak = 100;
  let maxDd = 0;
  for (const t of trades) {
    eq *= 1 + (t.returnPct / 100) * 0.2;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  const byCondMap = new Map<string, SampleTrade[]>();
  for (const t of trades) {
    let arr = byCondMap.get(t.condition);
    if (!arr) {
      arr = [];
      byCondMap.set(t.condition, arr);
    }
    arr.push(t);
  }
  const byCondition = Array.from(byCondMap.entries()).map(([condition, list]) => ({
    condition,
    trades: list.length,
    winRatePct: list.length > 0 ? round1((list.filter((x) => x.returnPct > 0).length / list.length) * 100) : null,
    avgReturnPct: list.length > 0 ? round2(mean(list.map((x) => x.returnPct))) : null,
  }));

  return {
    mode: exactDatesWithForward >= 5 ? 'exact_floorsheet' : 'hybrid_historical_plus_floorsheet',
    floorsheetDatesTested: exactDatesWithForward,
    holdingDays,
    totalSignals,
    buySignals,
    sellSignals,
    signalAccuracyPct: winRatePct,
    winRatePct,
    avgReturnPct,
    maxDrawdownPct: totalSignals > 0 ? round2(maxDd) : null,
    profitFactor,
    avgRiskReward,
    lookaheadPreventionNote:
      'Zero look-ahead enforced: signals at EOD t use only data with date <= t, enter at next-session t+1 open price, apply intraday high/low stops causally over [t+1..t+H], and deduct 0.85% SEBON/brokerage friction.',
    limitationsNote:
      exactDatesWithForward < 5
        ? `Only ${exactDatesWithForward} historical floor sheet date(s) currently have forward trading sessions on disk. Exact floor-sheet backtesting grows automatically each trading day after 3:25 PM NPT; supplemented with strictly causal OHLCV+VWAP flow-proxy trades marked as ohlcv_proxy.`
        : `Evaluated across ${exactDatesWithForward} complete historical floor sheet sessions with forward outcomes.`,
    byCondition,
    sampleTrades: trades.slice(-40).reverse().map(({ condition: _c, ...rest }) => rest),
  };
}

export function buildTradingIntelligenceResponse(opts: {
  date?: string;
  marketStore: MarketStore;
  floorStore: FloorSheetStore;
}): TradingIntelligenceResponse | null {
  const availableDates = opts.floorStore.getAvailableDates();
  const targetDate =
    opts.date && availableDates.includes(opts.date)
      ? opts.date
      : availableDates[availableDates.length - 1];
  if (!targetDate) return null;

  const fsDay = opts.floorStore.loadDay(targetDate);
  if (!fsDay) return null;

  const { stocks } = computeAllStocksFloorsheet({
    date: targetDate,
    contracts: fsDay.contracts,
    marketStore: opts.marketStore,
    floorStore: opts.floorStore,
    equityOnly: true,
  });

  const { dataMode, recommendations } = computeFloorSheetTradingSignals({
    date: targetDate,
    stocks,
    marketStore: opts.marketStore,
    marketStatusAtFetch: fsDay.metadata.marketStatusAtFetch,
    asOfTimestamp: fsDay.metadata.collectedAt,
  });

  const radarAlerts = computeEarlyAccumulationRadar({
    date: targetDate,
    stocks,
    marketStore: opts.marketStore,
    floorStore: opts.floorStore,
  });

  const backtest = runFloorSheetBacktest({
    marketStore: opts.marketStore,
    floorStore: opts.floorStore,
    holdingDays: 7,
    endDate: targetDate,
  });

  return {
    date: targetDate,
    availableDates,
    dataMode,
    asOfTimestamp: fsDay.metadata.collectedAt,
    dataFreshnessNote:
      dataMode === 'LIVE_INTRADAY'
        ? `Captured while NEPSE session status was OPEN (${fsDay.metadata.collectedAt}).`
        : `Post-market EOD & full floor sheet snapshot for ${targetDate} (collected ${fsDay.metadata.collectedAt}). Not live intraday streaming.`,
    summary: {
      totalAnalyzed: recommendations.length,
      buyCount: recommendations.filter((r) => r.signal === 'BUY').length,
      sellCount: recommendations.filter((r) => r.signal === 'SELL').length,
      watchlistCount: recommendations.filter((r) => r.signal === 'WATCHLIST').length,
      holdCount: recommendations.filter((r) => r.signal === 'HOLD').length,
    },
    recommendations,
    radarAlerts,
    backtest,
  };
}
