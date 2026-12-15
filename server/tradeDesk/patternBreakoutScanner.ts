import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type {
  BullishPatternCandidateRead,
  BullishPatternCategory,
  BullishPatternMiniChartBar,
  BullishPatternScanSummary,
  BullishPatternStage,
} from '../../src/types/tradeDesk.ts';
import { computeAfterCostRr, round2, roundToNepseTick } from '../live/nepseCostModel.ts';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function median(values: number[]): number {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
}

function quantile(values: number[], q: number): number {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const pos = clamp(q, 0, 1) * (valid.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return valid[lo];
  return valid[lo] + (valid[hi] - valid[lo]) * (pos - lo);
}

function linearSlopePct(series: number[]): number {
  if (series.length < 3) return 0;
  const n = series.length;
  const meanX = (n - 1) / 2;
  const meanY = series.reduce((a, b) => a + b, 0) / n;
  if (meanY <= 0) return 0;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (series[i] - meanY);
    den += dx * dx;
  }
  if (den <= 0) return 0;
  const slopePerBar = num / den;
  return round2(((slopePerBar * (n - 1)) / meanY) * 100);
}

function toMiniBars(bars: AnalyzerBar[], limit = 60): BullishPatternMiniChartBar[] {
  const slice = bars.slice(-limit);
  return slice.map((b) => ({
    date: b.date,
    open: round2(b.open > 0 ? b.open : b.close),
    high: round2(b.high > 0 ? b.high : b.close),
    low: round2(b.low > 0 ? b.low : b.close),
    close: round2(b.close),
    volume: Math.max(0, Math.round(b.volume)),
  }));
}

function computeUpDownVolumeRatio(bars: AnalyzerBar[]): {
  upDownRatio: number;
  obvRising: boolean;
  greenRatioPct: number;
} {
  if (bars.length < 4) {
    return { upDownRatio: 1, obvRising: false, greenRatioPct: 50 };
  }
  let upVol = 0;
  let downVol = 0;
  let greenCount = 0;
  let obv = 0;
  const obvSeries: number[] = [];

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prevC = i > 0 ? bars[i - 1].close : b.open;
    const rng = Math.max(0.01, b.high - b.low);
    const closePos = (b.close - b.low) / rng;
    const isBull = (b.close >= b.open && closePos >= 0.45) || (b.close > prevC * 1.002 && closePos >= 0.5);
    if (isBull) greenCount += 1;

    if (b.close > prevC || (b.close >= b.open && b.close >= prevC * 0.998)) {
      upVol += b.volume;
      obv += b.volume;
    } else if (b.close < prevC || b.close < b.open) {
      downVol += b.volume;
      obv -= b.volume;
    }
    obvSeries.push(obv);
  }

  const mid = Math.floor(obvSeries.length / 2);
  const firstHalfObv = obvSeries.slice(0, Math.max(1, mid));
  const secondHalfObv = obvSeries.slice(Math.max(1, mid));
  const avg1 = firstHalfObv.reduce((a, b) => a + b, 0) / firstHalfObv.length;
  const avg2 = secondHalfObv.reduce((a, b) => a + b, 0) / secondHalfObv.length;

  return {
    upDownRatio: round2(upVol / Math.max(1, downVol)),
    obvRising: avg2 > avg1,
    greenRatioPct: round2((greenCount / bars.length) * 100),
  };
}

function countHigherLows(bars: AnalyzerBar[], segments = 4): number {
  if (bars.length < segments * 2) return 0;
  const chunkSize = Math.floor(bars.length / segments);
  const lows: number[] = [];
  for (let s = 0; s < segments; s++) {
    const start = s * chunkSize;
    const end = s === segments - 1 ? bars.length : (s + 1) * chunkSize;
    const seg = bars.slice(start, end);
    if (seg.length > 0) {
      lows.push(quantile(seg.map((b) => b.low), 0.15));
    }
  }
  let hl = 0;
  for (let i = 1; i < lows.length; i++) {
    if (lows[i] >= lows[i - 1] * 1.003) hl += 1;
  }
  return hl;
}

function stageScorePotential(stage: BullishPatternStage, distToConfirmPct: number): number {
  if (stage === 'Early Ignition') {
    const proximityBonus = clamp(18 - Math.abs(distToConfirmPct - 1.2) * 3.5, 0, 18);
    return round2(82 + proximityBonus);
  }
  if (stage === 'Pre-Surge Coil') {
    const proximityBonus = clamp(24 - Math.abs(distToConfirmPct) * 3.2, 0, 24);
    return round2(74 + proximityBonus);
  }
  if (stage === 'Breakout Confirmation') {
    const decay = clamp((distToConfirmPct - 3.5) * 4.5, 0, 24);
    return round2(clamp(82 - decay, 52, 84));
  }
  return 22;
}

export interface PatternDetectorInput {
  symbol: string;
  bars: AnalyzerBar[];
  ltp: number;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  turnoverCr: number;
  tradingDate: string;
  ema20: number | null;
  ema50: number | null;
  atr14: number | null;
  nas: number | null;
  cai: number | null;
  cdi: number | null;
  windowNetAccCr: number | null;
  sectorPositiveOrLeading?: boolean;
  dumpAlertActive?: boolean;
  sampleCapitalNpr?: number;
  rsVsNepse20dPct?: number | null;
  rsVsNepse5dPct?: number | null;
  upsideCaptureRatio?: number | null;
}

export function normalizePatternSeries(input: PatternDetectorInput): AnalyzerBar[] {
  const prior = input.bars.filter((b) => b.close > 0 && b.date < input.tradingDate);
  const exactToday = input.bars.find((b) => b.date === input.tradingDate);
  const todayBar: AnalyzerBar = {
    idx: prior.length,
    date: input.tradingDate || exactToday?.date || 'LIVE',
    open: input.open > 0 ? input.open : exactToday?.open || input.ltp,
    high: Math.max(input.high || 0, input.ltp, input.open || 0),
    low:
      input.low > 0
        ? Math.min(input.low, input.ltp)
        : exactToday?.low && exactToday.low > 0
          ? Math.min(exactToday.low, input.ltp)
          : input.ltp,
    close: input.ltp,
    volume: Math.max(0, input.volume || exactToday?.volume || 0),
    turnover: Math.max(0, input.turnoverCr * 1e7 || exactToday?.turnover || 0),
    trans: exactToday?.trans ?? 0,
    vwap: exactToday?.vwap ?? input.ltp,
    w52_high: exactToday?.w52_high ?? null,
    w52_low: exactToday?.w52_low ?? null,
    diff_pct:
      input.prevClose > 0
        ? round2(((input.ltp - input.prevClose) / input.prevClose) * 100)
        : exactToday?.diff_pct ?? null,
    atr14: 0,
    isUpperCircuit: false,
    isLowerCircuit: false,
    possibleCorpActionGap: false,
    corpActionNote: null,
  };
  return [...prior, todayBar];
}

function detectAccumulationToExplosiveShort(
  series: AnalyzerBar[],
  input: PatternDetectorInput
): BullishPatternCandidateRead | null {
  if (series.length < 5 || series.length >= 24 || input.ltp <= 0 || input.dumpAlertActive) {
    return null;
  }
  if ((input.cdi ?? 0) >= 64) return null;

  const win = series;
  const mid = Math.floor(win.length / 2);
  const early = win.slice(0, mid);
  const late = win.slice(mid);
  if (early.length < 2 || late.length < 3) return null;

  const earlyLow = Math.min(...early.map((b) => b.low));
  const lateLow = Math.min(...late.map((b) => b.low));
  const recentLow = Math.min(...win.slice(-2).map((b) => b.low));
  if (earlyLow <= 0 || lateLow <= 0) return null;

  const supportSlopePct = round2(((lateLow - earlyLow) / earlyLow) * 100);
  const hasRisingSupport =
    lateLow >= earlyLow * 0.992 &&
    recentLow >= earlyLow * 1.0 &&
    (supportSlopePct >= 0.5 || recentLow >= earlyLow * 1.008);
  if (!hasRisingSupport) return null;

  const preRecent = win.slice(0, -1);
  const baseFloor = Math.min(...preRecent.map((b) => b.low));
  const baseCeiling =
    preRecent.length >= 8
      ? quantile(preRecent.map((b) => b.high), 0.93)
      : Math.max(...preRecent.map((b) => b.high));
  const baseRangePct = baseFloor > 0 ? round2(((baseCeiling - baseFloor) / baseFloor) * 100) : 99;
  if (baseRangePct < 1.5 || baseRangePct > 24) return null;

  if (input.ltp < lateLow * 0.985) return null;

  const stats = computeUpDownVolumeRatio(win);
  const tail3Stats = computeUpDownVolumeRatio(win.slice(-3));
  if (stats.greenRatioPct < 45 && tail3Stats.greenRatioPct < 60) return null;

  const earlyVols = early.map((b) => b.volume).filter((v) => v > 0);
  const earlyBaseVol = Math.max(1, median(earlyVols));
  const last2AvgVol = win.slice(-2).reduce((s, b) => s + b.volume, 0) / 2;
  const recentVolExpansionRatio = round2(Math.max(input.volume, last2AvgVol) / earlyBaseVol);
  if (recentVolExpansionRatio < 1.12 && stats.upDownRatio < 1.18) return null;

  const confirmLevel = roundToNepseTick(Math.max(baseCeiling, lateLow * 1.025));
  const distToConfirmPct = round2(((input.ltp - confirmLevel) / confirmLevel) * 100);
  if (distToConfirmPct < -7.5) return null;

  let stage: BullishPatternStage = 'Pre-Surge Coil';
  if (distToConfirmPct > 11.5) stage = 'Extended';
  else if (distToConfirmPct >= 3.2) stage = 'Breakout Confirmation';
  else if (distToConfirmPct >= -0.8) stage = 'Early Ignition';
  else stage = 'Pre-Surge Coil';

  const isPreSurge = stage === 'Pre-Surge Coil' || stage === 'Early Ignition';
  const dynSupport = roundToNepseTick(
    Math.max(lateLow, input.ema20 ? Math.min(input.ema20, input.ltp * 0.992) : lateLow)
  );
  const atrEst = input.atr14 && input.atr14 > 0 ? input.atr14 : input.ltp * 0.025;
  const entryZoneLow =
    stage === 'Pre-Surge Coil'
      ? roundToNepseTick(Math.max(dynSupport * 1.004, input.ltp * 0.985))
      : roundToNepseTick(Math.max(confirmLevel * 0.988, input.ltp * 0.982));
  const entryZoneHigh = roundToNepseTick(
    Math.max(entryZoneLow * 1.012, Math.min(confirmLevel * 1.018, input.ltp * 1.008))
  );
  const idealEntry = roundToNepseTick(clamp(input.ltp, entryZoneLow, entryZoneHigh));
  const stopLoss = roundToNepseTick(
    Math.min(
      idealEntry * 0.968,
      Math.max(idealEntry * 0.89, Math.min(dynSupport * 0.982, idealEntry - 1.5 * atrEst))
    )
  );
  const boxHeight = Math.max(idealEntry * 0.06, confirmLevel - earlyLow);
  const target1 = roundToNepseTick(
    Math.max(confirmLevel + boxHeight * 0.85, idealEntry + (idealEntry - stopLoss) * 2.2)
  );
  const target2 = roundToNepseTick(
    Math.max(confirmLevel + boxHeight * 1.65, idealEntry + (idealEntry - stopLoss) * 3.6)
  );
  const rrInfo = computeAfterCostRr({
    entryPrice: idealEntry,
    stopLoss,
    targetPrice: target1,
    sampleCapitalNpr: input.sampleCapitalNpr ?? 100_000,
  });
  const netRr = rrInfo.netRr ?? 0;
  if (netRr < 1.35) return null;

  const tightnessScore = clamp(30 - baseRangePct * 0.9, 6, 30);
  const greenScore = clamp((stats.greenRatioPct - 35) * 0.85, 0, 28);
  const obvPts = stats.obvRising ? 15 : 4;
  const fsPts = clamp(
    (input.nas !== null ? Math.max(0, input.nas - 45) * 0.55 : 7) +
      ((input.cai ?? 0) >= 56 ? 8 : 0) +
      ((input.windowNetAccCr ?? 0) > 0 ? 7 : 0),
    0,
    24
  );
  const accumulationQuality = round2(clamp(tightnessScore + greenScore + obvPts + fsPts, 0, 100));

  const volRatioPts = clamp((stats.upDownRatio - 0.9) * 28, 0, 34);
  const expPts = clamp((recentVolExpansionRatio - 0.95) * 30, 0, 36);
  const turnoverPts = input.turnoverCr >= 1.5 ? 20 : input.turnoverCr >= 0.4 ? 14 : 6;
  const greenClusterPts = stats.greenRatioPct >= 60 ? 10 : stats.greenRatioPct >= 50 ? 6 : 0;
  const volumeStrength = round2(clamp(volRatioPts + expPts + turnoverPts + greenClusterPts, 0, 100));

  const hlCount = Math.max(1, recentLow > lateLow ? 2 : 1);
  const slopePts = clamp(supportSlopePct * 3.2, 10, 34);
  const hlPts = clamp(hlCount * 11, 10, 28);
  const emaPts =
    (input.ema20 && input.ltp >= input.ema20 * 0.99 ? 16 : 6) +
    (input.ema20 && input.ema50 && input.ema20 >= input.ema50 * 0.98 ? 10 : 0);
  const priceStructure = round2(clamp(slopePts + hlPts + emaPts, 0, 100));

  const breakoutPotential = stageScorePotential(stage, distToConfirmPct);
  const riskRewardScore = round2(clamp((netRr - 1.0) * 32, 0, 100));
  const earlyPenalty = stage === 'Extended' ? 28 : 0;
  const sectorBonus = input.sectorPositiveOrLeading ? 3 : 0;
  const compositeScore = round2(
    clamp(
      accumulationQuality * 0.24 +
        volumeStrength * 0.22 +
        priceStructure * 0.2 +
        breakoutPotential * 0.2 +
        riskRewardScore * 0.14 +
        sectorBonus -
        earlyPenalty,
      0,
      96
    )
  );

  const highlights: string[] = [
    `${win.length}-session accumulation base (${baseRangePct.toFixed(1)}% box) with rising support +${supportSlopePct.toFixed(1)}%`,
    `Bullish candle density ${stats.greenRatioPct.toFixed(0)}% · Up/Down Vol ${stats.upDownRatio.toFixed(2)}x${stats.obvRising ? ' · Rising OBV' : ''}`,
    `Volume expansion ${recentVolExpansionRatio.toFixed(2)}x vs early base · Confirm Rs ${confirmLevel.toFixed(1)} (${distToConfirmPct >= 0 ? '+' : ''}${distToConfirmPct.toFixed(1)}%)`,
  ];

  return {
    category: 'accum_explosive',
    patternTitle: 'Accumulation → Explosive Breakout',
    stage,
    isPreSurge,
    isTriggered:
      stage === 'Early Ignition' ||
      stage === 'Breakout Confirmation' ||
      (stage === 'Pre-Surge Coil' && distToConfirmPct >= -3.5 && recentVolExpansionRatio >= 1.2),
    entryZoneLow,
    entryZoneHigh,
    idealEntry,
    breakoutConfirmLevel: confirmLevel,
    distToConfirmPct,
    supportLevel: dynSupport,
    stopLoss,
    target1,
    target2,
    netRr: round2(netRr),
    baseDays: win.length,
    baseRangePct,
    priorPeakPrice: round2(baseCeiling),
    troughLowPrice: round2(earlyLow),
    drawdownFromPeakPct: null,
    reboundFromTroughPct: round2(((input.ltp - earlyLow) / earlyLow) * 100),
    supportSlopePct,
    greenCandleRatioPct: stats.greenRatioPct,
    upDownVolRatio: stats.upDownRatio,
    recentVolExpansionRatio,
    higherLowsCount: hlCount,
    scores: {
      accumulationQuality,
      volumeStrength,
      priceStructure,
      breakoutPotential,
      riskRewardScore,
      compositeScore,
    },
    highlights,
    miniChart: {
      bars: toMiniBars(win, 60),
      supportStartPrice: round2(earlyLow),
      supportEndPrice: round2(lateLow),
      confirmLevel,
      entryLow: entryZoneLow,
      entryHigh: entryZoneHigh,
      stopLoss,
      troughIdx: null,
      peakIdx: null,
    },
  };
}

function detectAccumulationToExplosive(
  series: AnalyzerBar[],
  input: PatternDetectorInput
): BullishPatternCandidateRead | null {
  if (series.length < 24) {
    return detectAccumulationToExplosiveShort(series, input);
  }
  if (input.ltp <= 0 || input.dumpAlertActive) return null;
  if ((input.cdi ?? 0) >= 64) return null;
  if (input.ema20 !== null && input.ltp < input.ema20 * 0.965) return null;
  if (
    input.ema20 !== null &&
    input.ema50 !== null &&
    input.ema20 < input.ema50 * 0.975 &&
    input.ltp < input.ema50
  ) {
    return null;
  }

  const evalLengths = [80, 60, 45, 32, 24].filter((len) => series.length >= len);
  if (evalLengths.length === 0) evalLengths.push(series.length);

  let bestCandidate: BullishPatternCandidateRead | null = null;

  for (const baseLen of evalLengths) {
    const win = series.slice(-baseLen);
    if (win.length < 24) continue;

    const preRecent = win.slice(0, -2);
    const tail = win.slice(-Math.min(20, win.length));
    const tail8 = win.slice(-8);

    const thirdSize = Math.floor(win.length / 3);
    const t1 = win.slice(0, thirdSize);
    const t2 = win.slice(thirdSize, thirdSize * 2);
    const t3 = win.slice(thirdSize * 2);
    if (t1.length < 5 || t2.length < 5 || t3.length < 5) continue;

    const low1 = quantile(t1.map((b) => b.low), 0.15);
    const low2 = quantile(t2.map((b) => b.low), 0.15);
    const low3 = quantile(t3.map((b) => b.low), 0.15);
    if (low1 <= 0 || low3 <= 0) continue;

    const supportSlopePct = round2(((low3 - low1) / low1) * 100);
    const segmentLows: number[] = [];
    const segCount = Math.min(6, Math.floor(win.length / 5));
    const segLen = Math.floor(win.length / segCount);
    for (let i = 0; i < segCount; i++) {
      const seg = win.slice(i * segLen, i === segCount - 1 ? win.length : (i + 1) * segLen);
      segmentLows.push(quantile(seg.map((b) => b.low), 0.2));
    }
    const regSlopePct = linearSlopePct(segmentLows);

    const hasRisingSupport =
      supportSlopePct >= 0.8 &&
      low2 >= low1 * 0.975 &&
      low3 >= low2 * 0.99 &&
      regSlopePct >= 0.6;
    if (!hasRisingSupport) continue;

    const baseFloor = Math.min(...preRecent.map((b) => b.low));
    const baseCeiling = quantile(preRecent.map((b) => b.high), 0.93);
    const baseRangePct = baseFloor > 0 ? round2(((baseCeiling - baseFloor) / baseFloor) * 100) : 99;
    if (baseRangePct > 28 || baseRangePct < 2) continue;

    if (input.ltp < low3 * 0.975) continue;

    const tailStats = computeUpDownVolumeRatio(tail);
    const tail8Stats = computeUpDownVolumeRatio(tail8);
    if (tailStats.greenRatioPct < 42 && tail8Stats.greenRatioPct < 52) continue;
    if (tailStats.upDownRatio < 1.08) continue;

    const earlyVols = win.slice(0, Math.floor(win.length * 0.65)).map((b) => b.volume).filter((v) => v > 0);
    const earlyBaseVol = Math.max(1, median(earlyVols));
    const last5AvgVol = win.slice(-5).reduce((s, b) => s + b.volume, 0) / 5;
    const recentVolExpansionRatio = round2(Math.max(input.volume, last5AvgVol) / earlyBaseVol);

    if (recentVolExpansionRatio < 1.1 && tailStats.upDownRatio < 1.2) continue;

    const confirmLevel = roundToNepseTick(Math.max(baseCeiling, low3 * 1.03));
    const distToConfirmPct = round2(((input.ltp - confirmLevel) / confirmLevel) * 100);

    if (distToConfirmPct < -9.5) continue;

    let stage: BullishPatternStage = 'Pre-Surge Coil';
    if (distToConfirmPct > 11.5) stage = 'Extended';
    else if (distToConfirmPct >= 3.2) stage = 'Breakout Confirmation';
    else if (distToConfirmPct >= -0.8) stage = 'Early Ignition';
    else stage = 'Pre-Surge Coil';

    const isPreSurge = stage === 'Pre-Surge Coil' || stage === 'Early Ignition';

    const dynSupport = roundToNepseTick(
      Math.max(low3, input.ema20 ? Math.min(input.ema20, input.ltp * 0.992) : low3)
    );
    const atrEst = input.atr14 && input.atr14 > 0 ? input.atr14 : input.ltp * 0.025;
    const entryZoneLow =
      stage === 'Pre-Surge Coil'
        ? roundToNepseTick(Math.max(dynSupport * 1.004, input.ltp * 0.985))
        : roundToNepseTick(Math.max(confirmLevel * 0.988, input.ltp * 0.982));
    const entryZoneHigh = roundToNepseTick(
      Math.max(entryZoneLow * 1.012, Math.min(confirmLevel * 1.018, input.ltp * 1.008))
    );
    const idealEntry = roundToNepseTick(clamp(input.ltp, entryZoneLow, entryZoneHigh));
    const stopLoss = roundToNepseTick(
      Math.min(
        idealEntry * 0.968,
        Math.max(idealEntry * 0.89, Math.min(dynSupport * 0.982, idealEntry - 1.5 * atrEst))
      )
    );
    const boxHeight = Math.max(idealEntry * 0.06, confirmLevel - low1);
    const target1 = roundToNepseTick(
      Math.max(confirmLevel + boxHeight * 0.85, idealEntry + (idealEntry - stopLoss) * 2.2)
    );
    const target2 = roundToNepseTick(
      Math.max(confirmLevel + boxHeight * 1.65, idealEntry + (idealEntry - stopLoss) * 3.6)
    );
    const rrInfo = computeAfterCostRr({
      entryPrice: idealEntry,
      stopLoss,
      targetPrice: target1,
      sampleCapitalNpr: input.sampleCapitalNpr ?? 100_000,
    });
    const netRr = rrInfo.netRr ?? 0;
    if (netRr < 1.35) continue;

    const tightnessScore = clamp(32 - baseRangePct * 0.9, 6, 32);
    const greenScore = clamp((tailStats.greenRatioPct - 35) * 0.85, 0, 28);
    const obvPts = tailStats.obvRising ? 16 : 4;
    const fsPts = clamp(
      (input.nas !== null ? Math.max(0, input.nas - 45) * 0.55 : 7) +
        ((input.cai ?? 0) >= 56 ? 8 : 0) +
        ((input.windowNetAccCr ?? 0) > 0 ? 7 : 0),
      0,
      24
    );
    const accumulationQuality = round2(clamp(tightnessScore + greenScore + obvPts + fsPts, 0, 100));

    const volRatioPts = clamp((tailStats.upDownRatio - 0.9) * 28, 0, 34);
    const expPts = clamp((recentVolExpansionRatio - 0.95) * 32, 0, 36);
    const turnoverPts = input.turnoverCr >= 1.5 ? 20 : input.turnoverCr >= 0.4 ? 14 : 6;
    const greenVolClusterPts = tail8Stats.greenRatioPct >= 60 ? 10 : tail8Stats.greenRatioPct >= 50 ? 6 : 0;
    const volumeStrength = round2(clamp(volRatioPts + expPts + turnoverPts + greenVolClusterPts, 0, 100));

    const hlCount = countHigherLows(win, 4);
    const slopePts = clamp(regSlopePct * 2.8, 8, 34);
    const hlPts = clamp(hlCount * 10, 0, 30);
    const emaPts =
      (input.ema20 && input.ltp >= input.ema20 * 0.99 ? 16 : 0) +
      (input.ema20 && input.ema50 && input.ema20 >= input.ema50 * 0.98 ? 10 : 0);
    const lengthBonus = baseLen >= 55 ? 10 : baseLen >= 40 ? 6 : 3;
    const priceStructure = round2(clamp(slopePts + hlPts + emaPts + lengthBonus, 0, 100));

    const breakoutPotential = stageScorePotential(stage, distToConfirmPct);
    const riskRewardScore = round2(clamp((netRr - 1.0) * 32, 0, 100));

    const earlyPenalty = stage === 'Extended' ? 28 : 0;
    const sectorBonus = input.sectorPositiveOrLeading ? 3 : 0;
    const emaTrendAdj =
      input.ema20 && input.ema50
        ? input.ema20 > input.ema50
          ? input.ltp >= input.ema20 && input.ltp <= input.ema20 * 1.045
            ? 6
            : 2
          : -5
        : 0;
    const rsAdj =
      input.rsVsNepse20dPct !== undefined && input.rsVsNepse20dPct !== null
        ? input.rsVsNepse20dPct >= 1.5
          ? 5
          : input.rsVsNepse20dPct < -1.5
            ? -7
            : 0
        : 0;
    const upCapAdj =
      input.upsideCaptureRatio !== undefined && input.upsideCaptureRatio !== null
        ? input.upsideCaptureRatio >= 1.15
          ? 4
          : input.upsideCaptureRatio < 0.75
            ? -4
            : 0
        : 0;
    const chasePenalty = input.ema20 && input.ltp > input.ema20 * 1.06 ? 8 : 0;
    const compositeScore = round2(
      clamp(
        accumulationQuality * 0.24 +
          volumeStrength * 0.22 +
          priceStructure * 0.2 +
          breakoutPotential * 0.2 +
          riskRewardScore * 0.14 +
          sectorBonus +
          emaTrendAdj +
          rsAdj +
          upCapAdj -
          earlyPenalty -
          chasePenalty,
        0,
        98
      )
    );

    const highlights: string[] = [
      `${win.length}D accumulation box (${baseRangePct.toFixed(1)}% range) with rising support +${supportSlopePct.toFixed(1)}%`,
      `Bullish candle density ${tailStats.greenRatioPct.toFixed(0)}% · Up/Down Vol ${tailStats.upDownRatio.toFixed(2)}x${tailStats.obvRising ? ' · Rising OBV' : ''}`,
      `Volume expansion ${recentVolExpansionRatio.toFixed(2)}x vs quiet base · Confirm Rs ${confirmLevel.toFixed(1)} (${distToConfirmPct >= 0 ? '+' : ''}${distToConfirmPct.toFixed(1)}%)${input.rsVsNepse20dPct !== undefined && input.rsVsNepse20dPct !== null ? ` · RS20 ${input.rsVsNepse20dPct >= 0 ? '+' : ''}${input.rsVsNepse20dPct.toFixed(1)}%` : ''}`,
    ];

    const alphaTriggerOk =
      (input.ema20 === null || input.ltp >= input.ema20 * 0.995) &&
      (input.ema20 === null || input.ema50 === null || input.ema20 >= input.ema50 * 0.992) &&
      (input.rsVsNepse20dPct === undefined ||
        input.rsVsNepse20dPct === null ||
        input.rsVsNepse20dPct >= 0.5) &&
      tailStats.upDownRatio >= 1.2 &&
      distToConfirmPct <= 4.5;

    const miniBars = toMiniBars(win, 60);
    const cand: BullishPatternCandidateRead = {
      category: 'accum_explosive',
      patternTitle: 'Accumulation → Explosive Breakout',
      stage,
      isPreSurge,
      isTriggered:
        alphaTriggerOk &&
        (stage === 'Early Ignition' ||
          stage === 'Breakout Confirmation' ||
          (stage === 'Pre-Surge Coil' && distToConfirmPct >= -3.5 && recentVolExpansionRatio >= 1.2)),
      entryZoneLow,
      entryZoneHigh,
      idealEntry,
      breakoutConfirmLevel: confirmLevel,
      distToConfirmPct,
      supportLevel: dynSupport,
      stopLoss,
      target1,
      target2,
      netRr: round2(netRr),
      baseDays: win.length,
      baseRangePct,
      priorPeakPrice: round2(baseCeiling),
      troughLowPrice: round2(low1),
      drawdownFromPeakPct: null,
      reboundFromTroughPct: round2(((input.ltp - low1) / low1) * 100),
      supportSlopePct,
      greenCandleRatioPct: tailStats.greenRatioPct,
      upDownVolRatio: tailStats.upDownRatio,
      recentVolExpansionRatio,
      higherLowsCount: hlCount,
      scores: {
        accumulationQuality,
        volumeStrength,
        priceStructure,
        breakoutPotential,
        riskRewardScore,
        compositeScore,
      },
      highlights,
      miniChart: {
        bars: miniBars,
        supportStartPrice: round2(low1),
        supportEndPrice: round2(low3),
        confirmLevel,
        entryLow: entryZoneLow,
        entryHigh: entryZoneHigh,
        stopLoss,
        troughIdx: null,
        peakIdx: null,
      },
    };

    if (!bestCandidate || cand.scores.compositeScore > bestCandidate.scores.compositeScore) {
      bestCandidate = cand;
    }
  }

  return bestCandidate;
}

function detectDowntrendToReversalShort(
  series: AnalyzerBar[],
  input: PatternDetectorInput
): BullishPatternCandidateRead | null {
  if (series.length < 5 || series.length >= 30 || input.ltp <= 0 || input.dumpAlertActive) {
    return null;
  }
  if ((input.cdi ?? 0) >= 70) return null;

  const w52Highs = series.map((b) => b.w52_high ?? 0).filter((v) => v > 0);
  const w52Lows = series.map((b) => b.w52_low ?? 0).filter((v) => v > 0);
  const sessionHigh = Math.max(...series.map((b) => b.high));
  const sessionLow = Math.min(...series.map((b) => b.low));

  const peakHigh = Math.max(sessionHigh, w52Highs.length > 0 ? Math.max(...w52Highs) : 0);
  const troughLow = Math.min(
    sessionLow,
    w52Lows.length > 0 ? Math.min(...w52Lows) : Infinity
  );
  if (peakHigh <= 0 || !Number.isFinite(troughLow) || troughLow <= 0) return null;

  const drawdownFromPeakPct = round2(((peakHigh - troughLow) / peakHigh) * 100);
  if (drawdownFromPeakPct < 17) return null;

  const reboundFromTroughPct = round2(((input.ltp - troughLow) / troughLow) * 100);
  if (reboundFromTroughPct < 2.0 || reboundFromTroughPct > 48) return null;
  // Must still be recovering from prior downtrend, not already back near peak highs
  if (input.ltp > peakHigh * 0.92) return null;

  const mid = Math.floor(series.length / 2);
  const early = series.slice(0, mid);
  const late = series.slice(mid);
  if (early.length < 2 || late.length < 3) return null;

  const earlyLow = Math.min(...early.map((b) => b.low));
  const lateLow = Math.min(...late.map((b) => b.low));
  const recentSwingLow = Math.min(...series.slice(-3).map((b) => b.low));

  // Anti-falling-knife check: hold above session lows and show higher-low / rebound stabilization
  if (input.ltp < recentSwingLow * 1.008) return null;
  if (input.ema20 && input.ltp < input.ema20 * 0.94) return null;

  const higherLowRatioPct = round2(((recentSwingLow - earlyLow) / earlyLow) * 100);
  const earlyMaxClose = Math.max(...early.map((b) => b.close));
  if (lateLow < earlyLow * 0.988) return null;
  if (higherLowRatioPct < 0.4 && input.ltp <= earlyMaxClose * 0.995) return null;

  const bottomStats = computeUpDownVolumeRatio(series);
  const earlyMedianVol = Math.max(
    1,
    median(early.map((b) => b.volume).filter((v) => v > 0))
  );
  const recentVolAvg = series.slice(-2).reduce((s, b) => s + b.volume, 0) / 2;
  const bottomVolClusterDays = series.filter((b, i) => {
    const prevC = i > 0 ? series[i - 1].close : b.open;
    return (
      b.volume >= earlyMedianVol * 1.15 &&
      b.close >= b.open * 0.994 &&
      b.close >= prevC * 0.992
    );
  }).length;
  const recentVolExpansionRatio = round2(Math.max(recentVolAvg, input.volume) / earlyMedianVol);
  if (
    bottomStats.greenRatioPct < 45 ||
    (recentVolExpansionRatio < 1.1 && bottomStats.upDownRatio < 1.05 && bottomVolClusterDays < 1)
  ) {
    return null;
  }

  const preLastHigh = Math.max(...series.slice(0, -1).map((b) => b.high));
  const confirmLevel = roundToNepseTick(Math.max(preLastHigh, recentSwingLow * 1.035));
  const distToConfirmPct = round2(((input.ltp - confirmLevel) / confirmLevel) * 100);
  if (distToConfirmPct < -10.0) return null;

  let stage: BullishPatternStage = 'Pre-Surge Coil';
  if (reboundFromTroughPct > 36 || distToConfirmPct > 11.5) stage = 'Extended';
  else if (distToConfirmPct >= 2.8) stage = 'Breakout Confirmation';
  else if (distToConfirmPct >= -1.2) stage = 'Early Ignition';
  else stage = 'Pre-Surge Coil';

  const isPreSurge = stage === 'Pre-Surge Coil' || stage === 'Early Ignition';

  const supportLevel = roundToNepseTick(Math.max(troughLow, recentSwingLow));
  const atrEst = input.atr14 && input.atr14 > 0 ? input.atr14 : input.ltp * 0.028;
  const entryZoneLow =
    stage === 'Pre-Surge Coil'
      ? roundToNepseTick(Math.max(supportLevel * 1.005, input.ltp * 0.982))
      : roundToNepseTick(Math.max(confirmLevel * 0.985, input.ltp * 0.98));
  const entryZoneHigh = roundToNepseTick(
    Math.max(entryZoneLow * 1.015, Math.min(confirmLevel * 1.02, input.ltp * 1.01))
  );
  const idealEntry = roundToNepseTick(clamp(input.ltp, entryZoneLow, entryZoneHigh));
  const stopLoss = roundToNepseTick(
    Math.min(
      idealEntry * 0.962,
      Math.max(
        idealEntry * 0.88,
        Math.min(supportLevel * 0.978, idealEntry - 1.6 * atrEst)
      )
    )
  );
  const retracement38 = troughLow + (peakHigh - troughLow) * 0.382;
  const retracement61 = troughLow + (peakHigh - troughLow) * 0.618;
  const riskPerShare = Math.max(idealEntry * 0.025, idealEntry - stopLoss);
  const target1 = roundToNepseTick(
    Math.max(retracement38 * 0.94, idealEntry + riskPerShare * 2.2)
  );
  const target2 = roundToNepseTick(
    Math.max(retracement61 * 0.95, idealEntry + riskPerShare * 3.6)
  );
  const rrInfo = computeAfterCostRr({
    entryPrice: idealEntry,
    stopLoss,
    targetPrice: target1,
    sampleCapitalNpr: input.sampleCapitalNpr ?? 100_000,
  });
  const netRr = rrInfo.netRr ?? 0;
  if (netRr < 1.35) return null;

  const bottomBoxRangePct =
    recentSwingLow > 0 ? round2(((confirmLevel - recentSwingLow) / recentSwingLow) * 100) : 15;
  const bottomTightPts = clamp(28 - bottomBoxRangePct * 0.65, 6, 28);
  const clusterPts = clamp(bottomVolClusterDays * 9, 0, 27);
  const obvPts = bottomStats.obvRising ? 16 : 5;
  const fsPts = clamp(
    (input.nas !== null ? Math.max(0, input.nas - 45) * 0.6 : 7) +
      ((input.cai ?? 0) >= 55 ? 8 : 0) +
      ((input.windowNetAccCr ?? 0) > 0 ? 7 : 0),
    0,
    27
  );
  const accumulationQuality = round2(
    clamp(bottomTightPts + clusterPts + obvPts + fsPts, 0, 100)
  );

  const expPts = clamp((recentVolExpansionRatio - 1.0) * 28, 8, 42);
  const ratioPts = clamp((bottomStats.upDownRatio - 0.85) * 26, 0, 32);
  const turnPts = input.turnoverCr >= 1.5 ? 18 : input.turnoverCr >= 0.4 ? 12 : 5;
  const volumeStrength = round2(
    clamp(expPts + ratioPts + turnPts + (bottomVolClusterDays >= 2 ? 8 : 0), 0, 100)
  );

  const drawdownPts = clamp((drawdownFromPeakPct - 15) * 0.85, 8, 28);
  const hlCount = Math.max(1, higherLowRatioPct >= 0.8 ? 2 : 1);
  const hlPts = clamp(Math.max(0, higherLowRatioPct) * 4.2 + hlCount * 8, 8, 34);
  const curlPts =
    (input.ema20 && input.ltp >= input.ema20 * 0.99 ? 20 : 8) +
    (bottomStats.greenRatioPct >= 50 ? 12 : 4);
  const priceStructure = round2(clamp(drawdownPts + hlPts + curlPts, 0, 100));

  const breakoutPotential = stageScorePotential(stage, distToConfirmPct);
  const riskRewardScore = round2(clamp((netRr - 1.0) * 32, 0, 100));
  const earlyPenalty = stage === 'Extended' ? 30 : 0;
  const sectorBonus = input.sectorPositiveOrLeading ? 3 : 0;
  const compositeScore = round2(
    clamp(
      accumulationQuality * 0.24 +
        volumeStrength * 0.24 +
        priceStructure * 0.2 +
        breakoutPotential * 0.18 +
        riskRewardScore * 0.14 +
        sectorBonus -
        earlyPenalty,
      0,
      96
    )
  );

  const highlights: string[] = [
    `Reversing after -${drawdownFromPeakPct.toFixed(1)}% downtrend (52W Peak Rs ${peakHigh.toFixed(0)} → Bottom Rs ${troughLow.toFixed(0)})`,
    `Higher Low curl Rs ${recentSwingLow.toFixed(1)} across ${series.length} sessions · ${bottomVolClusterDays} green volume cluster day(s)`,
    `Vol expansion ${recentVolExpansionRatio.toFixed(2)}x vs early base · Neckline Confirm Rs ${confirmLevel.toFixed(1)} (${distToConfirmPct >= 0 ? '+' : ''}${distToConfirmPct.toFixed(1)}%)`,
  ];

  let minBarIdx = 0;
  let minBarLow = Infinity;
  for (let i = 0; i < series.length; i++) {
    if (series[i].low > 0 && series[i].low < minBarLow) {
      minBarLow = series[i].low;
      minBarIdx = i;
    }
  }

  return {
    category: 'downtrend_reversal',
    patternTitle: 'Downtrend → Bullish Reversal',
    stage,
    isPreSurge,
    isTriggered:
      stage === 'Early Ignition' ||
      stage === 'Breakout Confirmation' ||
      (stage === 'Pre-Surge Coil' && bottomVolClusterDays >= 1 && distToConfirmPct >= -4.5),
    entryZoneLow,
    entryZoneHigh,
    idealEntry,
    breakoutConfirmLevel: confirmLevel,
    distToConfirmPct,
    supportLevel,
    stopLoss,
    target1,
    target2,
    netRr: round2(netRr),
    baseDays: series.length,
    baseRangePct: bottomBoxRangePct,
    priorPeakPrice: round2(peakHigh),
    troughLowPrice: round2(troughLow),
    drawdownFromPeakPct,
    reboundFromTroughPct,
    supportSlopePct: higherLowRatioPct,
    greenCandleRatioPct: bottomStats.greenRatioPct,
    upDownVolRatio: bottomStats.upDownRatio,
    recentVolExpansionRatio,
    higherLowsCount: hlCount,
    scores: {
      accumulationQuality,
      volumeStrength,
      priceStructure,
      breakoutPotential,
      riskRewardScore,
      compositeScore,
    },
    highlights,
    miniChart: {
      bars: toMiniBars(series, 60),
      supportStartPrice: round2(earlyLow),
      supportEndPrice: round2(recentSwingLow),
      confirmLevel,
      entryLow: entryZoneLow,
      entryHigh: entryZoneHigh,
      stopLoss,
      troughIdx: minBarIdx,
      peakIdx: null,
    },
  };
}

function detectDowntrendToReversal(
  series: AnalyzerBar[],
  input: PatternDetectorInput
): BullishPatternCandidateRead | null {
  if (series.length < 30) {
    return detectDowntrendToReversalShort(series, input);
  }
  if (input.ltp <= 0 || input.dumpAlertActive) return null;
  if ((input.cdi ?? 0) >= 70) return null;
  if (input.ema20 !== null && input.ltp < input.ema20 * 0.985) return null;
  if (
    input.ema20 !== null &&
    input.ema50 !== null &&
    input.ema20 < input.ema50 * 0.96 &&
    input.ltp < input.ema50
  ) {
    return null;
  }

  const win = series.slice(-130);
  const n = win.length;

  const peakSearchEnd = Math.max(8, n - 14);
  let peakIdx = 0;
  let peakHigh = -1;
  for (let i = 0; i < peakSearchEnd; i++) {
    if (win[i].high > peakHigh) {
      peakHigh = win[i].high;
      peakIdx = i;
    }
  }
  if (peakHigh <= 0) return null;

  let troughIdx = peakIdx;
  let troughLow = Infinity;
  for (let i = peakIdx + 1; i < n; i++) {
    if (win[i].low > 0 && win[i].low < troughLow) {
      troughLow = win[i].low;
      troughIdx = i;
    }
  }
  if (!Number.isFinite(troughLow) || troughLow <= 0) return null;

  const peakToTroughBars = troughIdx - peakIdx;
  const drawdownFromPeakPct = round2(((peakHigh - troughLow) / peakHigh) * 100);
  if (peakToTroughBars < 10 || drawdownFromPeakPct < 17) return null;

  const barsSinceTrough = n - 1 - troughIdx;
  if (barsSinceTrough < 10) return null;

  const postTrough = win.slice(troughIdx + 1);
  if (input.ltp < troughLow * 1.018) return null;
  const postMinLow = Math.min(...postTrough.map((b) => b.low));
  if (postMinLow < troughLow * 0.985) return null;

  const bottomStartIdx = Math.max(peakIdx + 3, troughIdx - 5);
  const bottomZone = win.slice(bottomStartIdx);
  const tailRecent = postTrough.slice(-Math.max(3, Math.floor(postTrough.length / 2)));
  const recentSwingLow = Math.min(...tailRecent.map((b) => b.low));
  const higherLowRatioPct = round2(((recentSwingLow - troughLow) / troughLow) * 100);

  const hlCount = countHigherLows(bottomZone, Math.min(4, Math.max(2, Math.floor(bottomZone.length / 4))));
  if (higherLowRatioPct < 0.8 && hlCount < 1) return null;

  const necklineCandidates = win.slice(Math.max(0, troughIdx - 4), n - 1);
  const necklineHigh =
    necklineCandidates.length >= 3
      ? quantile(necklineCandidates.map((b) => b.high), 0.92)
      : troughLow * 1.08;
  const confirmLevel = roundToNepseTick(Math.max(necklineHigh, troughLow * 1.035));

  const downtrendSlice = win.slice(peakIdx + 2, Math.max(peakIdx + 6, troughIdx));
  const downtrendMedianVol = Math.max(1, median(downtrendSlice.map((b) => b.volume)));

  const bottomVolArea = win.slice(Math.max(0, troughIdx - 2));
  const bottomStats = computeUpDownVolumeRatio(bottomVolArea);
  const greenVolsAtBottom = bottomVolArea
    .filter((b, i) => {
      const prevC = i > 0 ? bottomVolArea[i - 1].close : b.open;
      return b.close >= b.open * 0.995 && b.close >= prevC * 0.992;
    })
    .map((b) => b.volume);
  const maxGreenBottomVol = greenVolsAtBottom.length > 0 ? Math.max(...greenVolsAtBottom) : 0;
  const recentVolAvg = win.slice(-4).reduce((s, b) => s + b.volume, 0) / 4;
  const bottomVolClusterDays = bottomVolArea.filter((b, i) => {
    const prevC = i > 0 ? bottomVolArea[i - 1].close : b.open;
    return (
      b.volume >= downtrendMedianVol * 1.25 &&
      b.close >= b.open * 0.992 &&
      b.close >= prevC * 0.99
    );
  }).length;

  const recentVolExpansionRatio = round2(
    Math.max(maxGreenBottomVol, recentVolAvg, input.volume) / downtrendMedianVol
  );
  if (recentVolExpansionRatio < 1.18 || bottomStats.upDownRatio < 1.1) {
    return null;
  }

  const reboundFromTroughPct = round2(((input.ltp - troughLow) / troughLow) * 100);
  const distToConfirmPct = round2(((input.ltp - confirmLevel) / confirmLevel) * 100);

  if (distToConfirmPct < -11.0) return null;

  let stage: BullishPatternStage = 'Pre-Surge Coil';
  if (reboundFromTroughPct > 34 || distToConfirmPct > 11.5) stage = 'Extended';
  else if (distToConfirmPct >= 2.8) stage = 'Breakout Confirmation';
  else if (distToConfirmPct >= -1.2) stage = 'Early Ignition';
  else stage = 'Pre-Surge Coil';

  const isPreSurge = stage === 'Pre-Surge Coil' || stage === 'Early Ignition';

  const supportLevel = roundToNepseTick(Math.max(troughLow, recentSwingLow));
  const atrEst = input.atr14 && input.atr14 > 0 ? input.atr14 : input.ltp * 0.028;
  const entryZoneLow =
    stage === 'Pre-Surge Coil'
      ? roundToNepseTick(Math.max(supportLevel * 1.005, input.ltp * 0.982))
      : roundToNepseTick(Math.max(confirmLevel * 0.985, input.ltp * 0.98));
  const entryZoneHigh = roundToNepseTick(
    Math.max(entryZoneLow * 1.015, Math.min(confirmLevel * 1.02, input.ltp * 1.01))
  );
  const idealEntry = roundToNepseTick(clamp(input.ltp, entryZoneLow, entryZoneHigh));
  const stopLoss = roundToNepseTick(
    Math.min(
      idealEntry * 0.962,
      Math.max(idealEntry * 0.88, Math.min(troughLow * 0.988, supportLevel * 0.978, idealEntry - 1.6 * atrEst))
    )
  );
  const retracement38 = troughLow + (peakHigh - troughLow) * 0.382;
  const retracement61 = troughLow + (peakHigh - troughLow) * 0.618;
  const riskPerShare = Math.max(idealEntry * 0.025, idealEntry - stopLoss);
  const target1 = roundToNepseTick(Math.max(retracement38 * 0.94, idealEntry + riskPerShare * 2.2));
  const target2 = roundToNepseTick(Math.max(retracement61 * 0.95, idealEntry + riskPerShare * 3.6));
  const rrInfo = computeAfterCostRr({
    entryPrice: idealEntry,
    stopLoss,
    targetPrice: target1,
    sampleCapitalNpr: input.sampleCapitalNpr ?? 100_000,
  });
  const netRr = rrInfo.netRr ?? 0;
  if (netRr < 1.35) return null;

  const bottomBoxRangePct =
    troughLow > 0 ? round2(((confirmLevel - troughLow) / troughLow) * 100) : 20;
  const bottomTightPts = clamp(28 - bottomBoxRangePct * 0.65, 6, 28);
  const clusterPts = clamp(bottomVolClusterDays * 9, 0, 27);
  const obvPts = bottomStats.obvRising ? 18 : 5;
  const fsPts = clamp(
    (input.nas !== null ? Math.max(0, input.nas - 45) * 0.6 : 7) +
      ((input.cai ?? 0) >= 55 ? 8 : 0) +
      ((input.windowNetAccCr ?? 0) > 0 ? 7 : 0),
    0,
    27
  );
  const accumulationQuality = round2(clamp(bottomTightPts + clusterPts + obvPts + fsPts, 0, 100));

  const expPts = clamp((recentVolExpansionRatio - 1.0) * 28, 8, 42);
  const ratioPts = clamp((bottomStats.upDownRatio - 0.85) * 26, 0, 32);
  const turnPts = input.turnoverCr >= 1.5 ? 18 : input.turnoverCr >= 0.4 ? 12 : 5;
  const volumeStrength = round2(clamp(expPts + ratioPts + turnPts + (bottomVolClusterDays >= 2 ? 8 : 0), 0, 100));

  const drawdownPts = clamp((drawdownFromPeakPct - 15) * 0.85, 8, 28);
  const hlPts = clamp(higherLowRatioPct * 4.5 + hlCount * 8, 8, 34);
  const curlPts =
    (input.ema20 && input.ltp >= input.ema20 * 0.99 ? 20 : 6) +
    (bottomStats.greenRatioPct >= 50 ? 12 : 4);
  const priceStructure = round2(clamp(drawdownPts + hlPts + curlPts, 0, 100));

  const breakoutPotential = stageScorePotential(stage, distToConfirmPct);
  const riskRewardScore = round2(clamp((netRr - 1.0) * 32, 0, 100));

  const earlyPenalty = stage === 'Extended' ? 30 : 0;
  const sectorBonus = input.sectorPositiveOrLeading ? 3 : 0;
  const stage2Adj =
    input.ema20 && input.ema50
      ? input.ema20 > input.ema50 && input.ltp >= input.ema20
        ? 7
        : input.ltp >= input.ema50
          ? 2
          : -7
      : 0;
  const rsAdj =
    input.rsVsNepse20dPct !== undefined && input.rsVsNepse20dPct !== null
      ? input.rsVsNepse20dPct >= 1.0
        ? 5
        : input.rsVsNepse20dPct < -1.5
          ? -6
          : 0
      : 0;
  const upCapAdj =
    input.upsideCaptureRatio !== undefined && input.upsideCaptureRatio !== null
      ? input.upsideCaptureRatio >= 1.05
        ? 4
        : input.upsideCaptureRatio < 0.75
          ? -4
          : 0
      : 0;
  const compositeScore = round2(
    clamp(
      accumulationQuality * 0.24 +
        volumeStrength * 0.24 +
        priceStructure * 0.2 +
        breakoutPotential * 0.18 +
        riskRewardScore * 0.14 +
        sectorBonus +
        stage2Adj +
        rsAdj +
        upCapAdj -
        earlyPenalty,
      0,
      98
    )
  );

  const highlights: string[] = [
    `Reversing after -${drawdownFromPeakPct.toFixed(1)}% downtrend (Peak Rs ${peakHigh.toFixed(0)} → Bottom Rs ${troughLow.toFixed(0)})`,
    `Confirmed Higher Low Rs ${recentSwingLow.toFixed(1)} (+${higherLowRatioPct.toFixed(1)}% above trough, ${barsSinceTrough}D base) · ${bottomVolClusterDays} green volume cluster day(s)`,
    `Bottom Vol surge ${recentVolExpansionRatio.toFixed(2)}x (Up/Down ${bottomStats.upDownRatio.toFixed(2)}x) · Neckline Confirm Rs ${confirmLevel.toFixed(1)} (${distToConfirmPct >= 0 ? '+' : ''}${distToConfirmPct.toFixed(1)}%)`,
  ];

  // Sample downtrend portion if peak-to-now exceeds 65 bars so peak + full bottom + reversal fit cleanly
  const startSlice = Math.max(0, peakIdx - 2);
  const spanBars = win.slice(startSlice);
  let selectedIndices: number[];
  if (spanBars.length <= 65) {
    selectedIndices = spanBars.map((_, i) => i);
  } else {
    const keepRecent = 35;
    const earlyCount = spanBars.length - keepRecent;
    const earlySlots = 30;
    const picked = new Set<number>([peakIdx - startSlice, troughIdx - startSlice]);
    for (let s = 0; s < earlySlots; s++) {
      picked.add(Math.min(earlyCount - 1, Math.floor((s / earlySlots) * earlyCount)));
    }
    for (let i = earlyCount; i < spanBars.length; i++) {
      picked.add(i);
    }
    selectedIndices = Array.from(picked).sort((a, b) => a - b);
  }
  const sampledBars = selectedIndices.map((idx) => spanBars[idx]);
  const miniBars = toMiniBars(sampledBars, sampledBars.length);
  const relPeakIdx = selectedIndices.indexOf(peakIdx - startSlice);
  const relTroughIdx = selectedIndices.indexOf(troughIdx - startSlice);

  const stage2TriggerOk =
    barsSinceTrough >= 14 &&
    (input.ema20 === null || input.ltp >= input.ema20) &&
    (input.ema20 === null ||
      input.ema50 === null ||
      input.ema20 >= input.ema50 * 0.99 ||
      input.ltp >= input.ema50 * 1.005) &&
    bottomStats.upDownRatio >= 1.2 &&
    (input.rsVsNepse20dPct === undefined ||
      input.rsVsNepse20dPct === null ||
      input.rsVsNepse20dPct >= 0.5);

  return {
    category: 'downtrend_reversal',
    patternTitle: 'Downtrend → Bullish Reversal',
    stage,
    isPreSurge,
    isTriggered:
      stage2TriggerOk &&
      (stage === 'Early Ignition' ||
        stage === 'Breakout Confirmation' ||
        (stage === 'Pre-Surge Coil' && bottomVolClusterDays >= 1 && distToConfirmPct >= -4.5)),
    entryZoneLow,
    entryZoneHigh,
    idealEntry,
    breakoutConfirmLevel: confirmLevel,
    distToConfirmPct,
    supportLevel,
    stopLoss,
    target1,
    target2,
    netRr: round2(netRr),
    baseDays: bottomZone.length,
    baseRangePct: bottomBoxRangePct,
    priorPeakPrice: round2(peakHigh),
    troughLowPrice: round2(troughLow),
    drawdownFromPeakPct,
    reboundFromTroughPct,
    supportSlopePct: higherLowRatioPct,
    greenCandleRatioPct: bottomStats.greenRatioPct,
    upDownVolRatio: bottomStats.upDownRatio,
    recentVolExpansionRatio,
    higherLowsCount: Math.max(1, hlCount),
    scores: {
      accumulationQuality,
      volumeStrength,
      priceStructure,
      breakoutPotential,
      riskRewardScore,
      compositeScore,
    },
    highlights,
    miniChart: {
      bars: miniBars,
      supportStartPrice: round2(troughLow),
      supportEndPrice: round2(recentSwingLow),
      confirmLevel,
      entryLow: entryZoneLow,
      entryHigh: entryZoneHigh,
      stopLoss,
      troughIdx: relTroughIdx >= 0 && relTroughIdx < miniBars.length ? relTroughIdx : null,
      peakIdx: relPeakIdx >= 0 && relPeakIdx < miniBars.length ? relPeakIdx : null,
    },
  };
}

export function detectBullishBreakoutPatterns(input: PatternDetectorInput): BullishPatternScanSummary {
  const series = normalizePatternSeries(input);
  const accumExplosive = detectAccumulationToExplosive(series, input);
  const downtrendReversal = detectDowntrendToReversal(series, input);

  let primaryPattern: BullishPatternCategory | null = null;
  if (accumExplosive && downtrendReversal) {
    primaryPattern =
      accumExplosive.scores.compositeScore >= downtrendReversal.scores.compositeScore
        ? 'accum_explosive'
        : 'downtrend_reversal';
  } else if (accumExplosive) {
    primaryPattern = 'accum_explosive';
  } else if (downtrendReversal) {
    primaryPattern = 'downtrend_reversal';
  }

  return {
    primaryPattern,
    accumExplosive,
    downtrendReversal,
  };
}
