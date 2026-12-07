import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type { MasterScreenerResponse, MasterScreenerRow } from '../../src/types/fundamental.ts';
import type { LiveTerminalSnapshot } from '../../src/types/liveMarket.ts';
import {
  TRADE_DESK_METHOD_LABELS,
  type DeployGoalMode,
  type TradeDeskMethodId,
  type TradeDeskRecommendation,
  type TradeDeskResponse,
} from '../../src/types/tradeDesk.ts';
import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import { buildFloorSheetDashboard } from '../floorSheet/floorSheetAnalytics.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import {
  computeAfterCostRr,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from '../live/nepseCostModel.ts';
import { computeTechnicalIndicators } from '../live/technicalIndicators.ts';
import type { MarketStore } from '../marketStore.ts';

interface SymbolNDayStats {
  samples: number;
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

function computeHistoricalNDayStats(
  store: MarketStore,
  tradingDate: string,
  lookbackDays: number
): Map<string, SymbolNDayStats> {
  const allDates = store.getDates();
  const priorDates = allDates.filter((d) => d < tradingDate);
  // Load up to max(70, lookbackDays + 10) for reliable EMA50/RSI14 while measuring exact N-day window stats on last N
  const fetchDates = priorDates.slice(-Math.max(65, lookbackDays + 5));
  const barsBySym = new Map<string, AnalyzerBar[]>();

  for (const d of fetchDates) {
    for (const r of store.getDayPrices(d, false)) {
      if (r.close <= 0) continue;
      const arr = barsBySym.get(r.symbol) ?? [];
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
      barsBySym.set(r.symbol, arr);
    }
  }

  const out = new Map<string, SymbolNDayStats>();

  for (const [symbol, allBars] of barsBySym.entries()) {
    if (allBars.length < 3) continue;
    const windowBars = allBars.slice(-lookbackDays);
    const samples = windowBars.length;
    const prevNDayHigh = Math.max(...windowBars.map((b) => b.high));
    const prevNDayLow = Math.min(...windowBars.map((b) => b.low));
    const avgNDayVol = windowBars.reduce((s, b) => s + b.volume, 0) / samples;
    const avgNDayTurnCr = windowBars.reduce((s, b) => s + b.turnover, 0) / samples / 1e7;

    const firstClose = windowBars[0].close;
    const lastBar = windowBars[windowBars.length - 1];
    const returnNDaysPct =
      firstClose > 0 ? round2(((lastBar.close - firstClose) / firstClose) * 100) : null;
    let upDaysCount = 0;
    for (let i = 0; i < windowBars.length; i++) {
      const prevC = i > 0 ? windowBars[i - 1].close : windowBars[i].open;
      if (windowBars[i].close > prevC) upDaysCount += 1;
    }
    const winDayPct = round2((upDaysCount / samples) * 100);

    // Volatility Contraction Pattern (VCP): last 5D range compressed vs prior N-day range
    let vcpTightnessNote: string | null = null;
    if (windowBars.length >= 10) {
      const last5 = windowBars.slice(-5);
      const priorRest = windowBars.slice(0, -5);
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

    out.set(symbol, {
      samples,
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
    });
  }

  return out;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function buildTradeDeskRecommendations(params: {
  marketStore: MarketStore;
  liveSnapshot: LiveTerminalSnapshot | null;
  masterScreener: MasterScreenerResponse;
  floorSheetStore?: FloorSheetStore;
  lookbackDays?: number;
  deployBudgetNpr?: number;
  deployGoal?: DeployGoalMode;
  maxSingleStockPct?: number;
  minAvgTurnCr?: number;
  roundLot10?: boolean;
}): TradeDeskResponse {
  const lookbackDays = clamp(Math.round(params.lookbackDays ?? 20), 5, 120);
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
    masterMap.set(r.symbol, r);
  }

  // Latest floor sheet institutional edge when archived
  const floorMap = new Map<
    string,
    { nas: number; bsi: number; netTop5FlowCr: number; tradingDate: string }
  >();
  if (params.floorSheetStore && params.floorSheetStore.getAvailableDates().length > 0) {
    try {
      const fsDash = buildFloorSheetDashboard({
        floorSheetStore: params.floorSheetStore,
        marketStore: params.marketStore,
      });
      if (fsDash.tradingDate) {
        for (const s of fsDash.allStocks) {
          floorMap.set(s.symbol, {
            nas: s.metrics.nas,
            bsi: s.metrics.bsi,
            netTop5FlowCr: round2(s.netTop5FlowValue / 1e7),
            tradingDate: fsDash.tradingDate,
          });
        }
      }
    } catch {
      // non-fatal
    }
  }

  const liveStocks = snap?.stocks ?? [];
  const nepseChg = snap?.summary.nepseIndex?.perChange ?? 0;
  const adv = snap?.summary.advancers ?? 0;
  const dec = snap?.summary.decliners ?? 0;
  const breadthRatio = adv + dec > 0 ? adv / (adv + dec) : 0.5;

  const regimeLabel: TradeDeskResponse['marketRegime']['label'] =
    nepseChg >= 0.4 || breadthRatio >= 0.58
      ? 'Risk-On / Breakout Favorable'
      : nepseChg <= -0.7 || breadthRatio <= 0.36
        ? 'Defensive / Capital Preservation'
        : 'Selective Rotation';

  const candidates: TradeDeskRecommendation[] = [];

  // Build candidate pool primarily from live quotes (falling back to master rows if snapshot empty)
  const stockInputs =
    liveStocks.length > 0
      ? liveStocks.map((s) => ({
          symbol: s.symbol,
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
          symbol: r.symbol,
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

  for (const s of stockInputs) {
    if (s.ltp <= 0 || s.volume <= 0 || s.turnoverCr < 0.04) continue;
    const master = masterMap.get(s.symbol);
    const hist = histStatsMap.get(s.symbol);
    const fsEdge = floorMap.get(s.symbol);

    // Hard safety exclusions for winning positions
    if (master?.fundamentals.lockInOverhangFlag) continue;
    if (master?.fundamentals.regulatoryStanding === 'Alert') continue;
    if (master?.fundamentals.verdict === 'AVOID') continue;
    if (master?.comingQuarterOutlook.direction === 'Blow Down') continue;
    if (s.divergenceType === 'Bearish Distribution Divergence') continue;

    const { upperCircuit } = computeNepseCircuitLimits(s.prevClose > 0 ? s.prevClose : s.ltp);
    const distToUpperCircuitPct =
      upperCircuit > 0 ? round2(((upperCircuit - s.ltp) / s.ltp) * 100) : 10;
    const nearCircuitLock = distToUpperCircuitPct <= 1.05;
    if (nearCircuitLock) continue; // Cannot cleanly fill circuit-locked stocks

    const avgNDayTurnCr = hist?.avgNDayTurnCr ?? master?.liquidity.avgTurnover20Cr ?? s.turnoverCr;
    const rvolN =
      hist && hist.avgNDayVol > 0 ? round2(s.volume / hist.avgNDayVol) : round2(s.rvol20 || 1);
    const rtoN =
      avgNDayTurnCr > 0 ? round2(s.turnoverCr / avgNDayTurnCr) : round2(s.rto20 || 1);

    const prevNDayHigh = hist?.prevNDayHigh ?? null;
    const distToNHighPct =
      prevNDayHigh && prevNDayHigh > 0 ? round2(((s.ltp - prevNDayHigh) / prevNDayHigh) * 100) : null;
    const breakoutCleared =
      (prevNDayHigh !== null && s.ltp > prevNDayHigh) || s.breakoutStage === 'Breaking Out';

    const ema20 = hist?.ema20 ?? master?.technical.ema20 ?? null;
    const ema50 = hist?.ema50 ?? null;
    const rsi14 = hist?.rsi14 ?? master?.technical.rsi14 ?? null;
    const macdHist = hist?.macdHist ?? null;
    const aboveEma20 = ema20 !== null ? s.ltp >= ema20 : Boolean(master?.technical.aboveEma20);
    const emaAligned =
      ema20 !== null && ema50 !== null ? ema20 >= ema50 : aboveEma20;
    const atr14 =
      hist?.atr14 && hist.atr14 > 0
        ? hist.atr14
        : round2(Math.max(s.ltp * 0.022, s.high - s.low));

    // ---- Score Pillar 1: Live Momentum & Tape Strength (0..25)
    let liveMomentumPts = 0;
    if (s.changePct >= 0.4 && s.changePct <= 6.8) {
      liveMomentumPts += Math.min(9, s.changePct * 2.1);
    } else if (s.changePct > 6.8 && s.changePct < 9.0) {
      liveMomentumPts += 6.5;
    } else if (s.changePct >= -0.6 && s.changePct < 0.4) {
      liveMomentumPts += 3;
    }
    if (s.closePosPct >= 75) liveMomentumPts += 6.5;
    else if (s.closePosPct >= 60) liveMomentumPts += 4.5;
    else if (s.closePosPct >= 48) liveMomentumPts += 2;
    if (s.vwap && s.ltp >= s.vwap) liveMomentumPts += 4;
    if (s.directionalPressureScore >= 20) liveMomentumPts += 3;
    if (s.hasOrb || s.hasVwapReclaim || s.hasHighCloseAccum) liveMomentumPts += 2.5;
    liveMomentumPts = round2(clamp(liveMomentumPts, 0, 25));

    // ---- Score Pillar 2: N-Day Breakout & Volume Expansion (0..25)
    let breakoutVolumePts = 0;
    if (rvolN >= 2.2) breakoutVolumePts += 9.5;
    else if (rvolN >= 1.5) breakoutVolumePts += 7.5;
    else if (rvolN >= 1.2) breakoutVolumePts += 5;
    else if (rvolN >= 0.95) breakoutVolumePts += 2.5;
    if (rtoN >= 1.4) breakoutVolumePts += 4;
    else if (rtoN >= 1.1) breakoutVolumePts += 2;
    if (breakoutCleared) breakoutVolumePts += 7;
    else if (distToNHighPct !== null && distToNHighPct >= -2.5) breakoutVolumePts += 4.5;
    else if (s.breakoutStage === 'Approaching High' || s.breakoutStage === 'Coiling Near High') {
      breakoutVolumePts += 4;
    }
    if (hist?.vcpTightnessNote) breakoutVolumePts += 2.5;
    if ((hist?.winDayPct ?? 0) >= 55) breakoutVolumePts += 2;
    breakoutVolumePts = round2(clamp(breakoutVolumePts, 0, 25));

    // ---- Score Pillar 3: Technical Structure & Institutional Floor Sheet (0..25)
    let technicalPts = 0;
    if (aboveEma20) technicalPts += 6;
    if (emaAligned) technicalPts += 5;
    if (rsi14 !== null) {
      if (rsi14 >= 52 && rsi14 <= 68) technicalPts += 6;
      else if (rsi14 >= 42 && rsi14 < 52) technicalPts += 4;
      else if (rsi14 > 68 && rsi14 <= 76) technicalPts += 2.5;
    } else if (master && master.technical.technicalScore >= 60) {
      technicalPts += 5;
    }
    if (macdHist !== null && macdHist > 0) technicalPts += 4;
    if (fsEdge) {
      if (fsEdge.nas >= 60 && fsEdge.bsi > 3) technicalPts += 4;
      else if (fsEdge.nas >= 52) technicalPts += 2;
    } else if (master && (master.technical.vsD120Pct ?? -5) > 0) {
      technicalPts += 2.5;
    }
    technicalPts = round2(clamp(technicalPts, 0, 25));

    // ---- Score Pillar 4: Fundamental, Valuation & Qtr Safety (0..25)
    let fundamentalPts = 0;
    const fundOverall = master?.fundamentals.overallScore ?? 0;
    const mosPct = master?.valuation.marginOfSafetyPct ?? null;
    const hasFund = Boolean(master?.hasFundamentalData);
    if (hasFund) {
      fundamentalPts += clamp(fundOverall * 0.12, 0, 10);
      if (mosPct !== null && mosPct >= 15) fundamentalPts += 6;
      else if (mosPct !== null && mosPct >= 5) fundamentalPts += 4;
      else if (mosPct !== null && mosPct >= -5) fundamentalPts += 2;

      const qDir = master?.comingQuarterOutlook.direction ?? 'Steady';
      if (qDir === 'Blow Up') fundamentalPts += 5;
      else if (qDir === 'Moderate Upside') fundamentalPts += 3.5;
      else if (qDir === 'Steady') fundamentalPts += 1.5;

      if ((master?.earnings.epsYoyPct ?? 0) >= 12 || (master?.fundamentals.roePct ?? 0) >= 14) {
        fundamentalPts += 4;
      } else if ((master?.earnings.epsYoyPct ?? 0) > 0) {
        fundamentalPts += 2;
      }
    } else {
      fundamentalPts = 6; // Neutral baseline when financial filing is sparse
    }
    fundamentalPts = round2(clamp(fundamentalPts, 0, 25));

    const confluenceScore = round2(
      liveMomentumPts + breakoutVolumePts + technicalPts + fundamentalPts
    );

    // Build exact trade plan levels
    const idealEntry = roundToNepseTick(s.ltp);
    const zoneLow = roundToNepseTick(Math.max(idealEntry * 0.99, s.vwap && s.vwap < idealEntry ? Math.max(idealEntry * 0.992, s.vwap * 0.998) : idealEntry * 0.992));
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

    // Determine primary method tag cleanly
    let methodId: TradeDeskMethodId = 'breakout_momentum';
    let setupLabel = `${lookbackDays}D Momentum Setup`;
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
      s.vwapSpreadPct !== null &&
      s.vwapSpreadPct >= -1.2 &&
      s.vwapSpreadPct <= 1.2 &&
      s.changePct >= -0.8 &&
      s.changePct <= 2.2 &&
      s.closePosPct >= 52
    ) {
      methodId = 'pullback_vwap';
      setupLabel = 'Uptrend VWAP / EMA20 Pullback';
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
      reasons.push(`Volume surge ${rvolN.toFixed(2)}x vs ${lookbackDays}D avg (Rs ${s.turnoverCr.toFixed(2)} Cr today).`);
    }
    if (s.vwap && s.ltp >= s.vwap) {
      reasons.push(`Price holding above session VWAP Rs ${s.vwap.toFixed(1)} with ${s.closePosPct.toFixed(0)}% close strength.`);
    }
    if (hist?.vcpTightnessNote) {
      reasons.push(`VCP Coil: ${hist.vcpTightnessNote}.`);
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
    if (fsEdge && fsEdge.nas >= 58) {
      reasons.push(`Broker Floor Sheet accumulation NAS ${fsEdge.nas.toFixed(0)} (BSI ${fsEdge.bsi.toFixed(0)}).`);
    }

    const riskNotes: string[] = [];
    if (avgNDayTurnCr < 0.35) riskNotes.push(`Moderate liquidity (${avgNDayTurnCr.toFixed(2)} Cr ${lookbackDays}D avg).`);
    if (rsi14 !== null && rsi14 >= 72) riskNotes.push(`Elevated RSI(${rsi14.toFixed(0)}) — avoid chasing gap-ups.`);
    if (s.divergenceType === 'Unconfirmed Low-Vol Rally') riskNotes.push('Low intraday volume confirmation — monitor follow-through.');
    if (master?.comingQuarterOutlook.direction === 'Downside Risk') {
      riskNotes.push(`${master.comingQuarterOutlook.comingQuarterLabel} Downside Risk watch.`);
    }

    candidates.push({
      symbol: s.symbol,
      companyName: s.companyName,
      sector: s.sector,
      methodId,
      methodLabel: TRADE_DESK_METHOD_LABELS[methodId],
      setupLabel,
      confluenceScore,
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
        vwapSpreadPct: s.vwapSpreadPct !== null ? round2(s.vwapSpreadPct) : null,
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
        prevNDayHigh: prevNDayHigh ? round2(prevNDayHigh) : null,
        prevNDayLow: hist?.prevNDayLow ? round2(hist.prevNDayLow) : null,
        avgNDayTurnoverCr: avgNDayTurnCr,
        returnNDaysPct: hist?.returnNDaysPct ?? null,
        upDaysCount: hist?.upDaysCount ?? 0,
        winDayPct: hist?.winDayPct ?? null,
        breakoutCleared,
        distToNHighPct,
        vcpTightnessNote: hist?.vcpTightnessNote ?? null,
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
      fundamental: {
        hasData: hasFund,
        masterScore: round2(master?.masterScore ?? 0),
        overallScore: round2(fundOverall),
        verdict: master?.fundamentals.verdict ?? 'WATCHLIST',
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
        comingQuarterDirection: master?.comingQuarterOutlook.direction ?? 'Steady',
        comingQuarterScore: master?.comingQuarterOutlook.score ?? null,
        creditRatingLabel: master?.fundamentals.creditRatingLabel ?? null,
        lockInOverhangFlag: Boolean(master?.fundamentals.lockInOverhangFlag),
        regulatoryStanding: master?.fundamentals.regulatoryStanding ?? 'Clean',
      },
      floorSheetEdge: {
        nas: fsEdge ? round2(fsEdge.nas) : null,
        bsi: fsEdge ? round2(fsEdge.bsi) : null,
        netTop5FlowCr: fsEdge ? fsEdge.netTop5FlowCr : null,
        tradingDate: fsEdge ? fsEdge.tradingDate : null,
      },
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
    });
  }

  // Rank Today's Actionable Trading Scripts (Volume + Breakout + Upside Momentum)
  const sizeDefaultScript = (item: TradeDeskRecommendation, capBudget: number): TradeDeskRecommendation => {
    const rawShares = Math.floor(capBudget / (item.plan.idealEntry * 1.005));
    const shares = roundLot10 ? Math.max(10, Math.floor(rawShares / 10) * 10) : Math.max(1, rawShares);
    const buyCost = calcNepseBuyCost(shares, item.plan.idealEntry);
    const sellT1 = calcNepseSellProceeds(shares, item.plan.target1, buyCost.total, 0, 0.075);
    const sellSl = calcNepseSellProceeds(shares, item.plan.stopLoss, buyCost.total, 0, 0.075);
    return {
      ...item,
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

  const todaysTradingScripts = [...candidates]
    .filter(
      (c) =>
        (c.historyN.breakoutCleared ||
          (c.historyN.distToNHighPct ?? -99) >= -3.5 ||
          c.live.rvolN >= 1.2 ||
          c.live.directionalPressureScore >= 15) &&
        c.live.changePct >= -0.4 &&
        c.live.closePosPct >= 48 &&
        c.historyN.avgNDayTurnoverCr >= Math.min(minAvgTurnCr, 0.25)
    )
    .sort(
      (a, b) =>
        b.confluenceScore - a.confluenceScore ||
        b.live.rvolN - a.live.rvolN ||
        b.live.changePct - a.live.changePct
    )
    .slice(0, 18)
    .map((c) => sizeDefaultScript(c, singleScriptUnitCap));

  // Smart Capital Deployer Basket (Fuses Live + N-day + Technical + Fundamental + Sector Diversity)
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
    // balanced: requires healthy technical OR fundamental footing + live momentum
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

  // Pick up to 6 diversified across sectors (max 2 per sector when available)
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
      const rawShares = Math.floor(cap / (p.plan.idealEntry * 1.005));
      const shares = roundLot10 ? Math.floor(rawShares / 10) * 10 : rawShares;
      if (shares <= 0) return null;
      const buyCost = calcNepseBuyCost(shares, p.plan.idealEntry);
      const sellT1 = calcNepseSellProceeds(shares, p.plan.target1, buyCost.total, 0, 0.075);
      const sellSl = calcNepseSellProceeds(shares, p.plan.stopLoss, buyCost.total, 0, 0.075);
      return {
        ...p,
        methodId: 'smart_deployer' as const,
        methodLabel: TRADE_DESK_METHOD_LABELS.smart_deployer,
        plan: {
          ...p.plan,
          suggestedShares: shares,
          allocatedCapitalNpr: round2(buyCost.total),
          buyFeeNpr: round2(buyCost.fee),
          weightPct: round2((buyCost.total / deployBudgetNpr) * 100),
          expectedProfitAtT1Npr: round2(sellT1.netProfit),
          maxRiskAtSlNpr: round2(Math.abs(Math.min(0, sellSl.netProfit))),
        },
      };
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

  const byMethod = (id: Exclude<TradeDeskMethodId, 'manual'>) =>
    [...candidates]
      .filter((c) => c.methodId === id)
      .sort((a, b) => b.confluenceScore - a.confluenceScore)
      .slice(0, 8)
      .map((c) => sizeDefaultScript(c, singleScriptUnitCap));

  const topSectors = (snap?.sectorRotations ?? []).slice(0, 4).map((sr) => ({
    sector: sr.sector,
    avgChangePct: sr.avgChangePct,
    turnoverSharePct: sr.currentSharePct,
    rotationPhase: sr.rotationPhase,
  }));

  const limitations: string[] = [];
  if (!snap || snap.summary.dataMode === 'HISTORICAL_EOD') {
    limitations.push(
      `Market is currently using ${snap?.summary.dataMode ?? 'EOD'} quotes (${tradingDate}); intraday VWAP/RVOL signals refresh automatically once live NEPSE ticks arrive.`
    );
  }
  if (floorMap.size === 0) {
    limitations.push('No floor sheet snapshot loaded for this date; broker NAS/BSI weighting skipped cleanly.');
  }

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
      totalTurnoverCr: round2((snap?.summary.totalTurnover ?? 0) / 1e7),
      topSectors,
    },
    todaysTradingScripts,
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
      smart_deployer: smartDeployerBasket,
      fundamental_breakout: byMethod('fundamental_breakout'),
      pullback_vwap: byMethod('pullback_vwap'),
      qtr_blowup_live: byMethod('qtr_blowup_live'),
    },
    limitations,
  };
}
