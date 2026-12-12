import type { BreakoutClassification } from '../../src/types/tradeDeskIntel.ts';

export interface BreakoutDetectionInput {
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  changePct: number;
  prev20High: number | null;
  prev20Low: number | null;
  prev60High: number | null;
  supportLevel?: number | null;
  recentLow5d?: number | null;
  rvol20: number;
  rto20: number;
  closePosPct: number;
  volatilityContractionRatio: number | null;
  volumeDryUpThenExpand: boolean;
  floorsheetNasAvg: number | null;
  floorsheetDistributionWarning: boolean;
  nepse20dReturnPct: number | null;
  sectorAvg20dReturnPct: number | null;
  macroLow?: number | null;
  macroHigh?: number | null;
  baseFloor?: number | null;
  baseCeiling?: number | null;
  baseBoxRangePct?: number | null;
  volClusterSurgeRatio?: number | null;
  isTrendStart?: boolean;
}

export interface BreakoutDetectionOutput {
  classification: BreakoutClassification;
  breakoutScore: number; // 0..100
  consolidationRangePct: number | null;
  distTo20dHighPct: number | null;
  distFromSupportPct: number | null;
  reasons: string[];
  flags: {
    earlySetup: boolean;
    confirmed: boolean;
    strong: boolean;
    supportBreakout: boolean;
    bottomBaseTrendStart: boolean;
    failed: boolean;
    distribution: boolean;
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function classifyConsolidatedBreakout(input: BreakoutDetectionInput): BreakoutDetectionOutput {
  const reasons: string[] = [];

  const consolidationRangePct =
    input.prev20High && input.prev20Low && input.prev20Low > 0
      ? round2(((input.prev20High - input.prev20Low) / input.prev20Low) * 100)
      : null;
  const distTo20dHighPct =
    input.prev20High && input.prev20High > 0
      ? round2(((input.ltp - input.prev20High) / input.prev20High) * 100)
      : null;
  const distFromSupportPct =
    input.supportLevel && input.supportLevel > 0
      ? round2(((input.ltp - input.supportLevel) / input.supportLevel) * 100)
      : null;

  const clearedResistance = input.prev20High !== null && input.ltp >= input.prev20High * 0.996;
  const touchedResistanceIntraday =
    input.prev20High !== null && input.high >= input.prev20High * 0.995;
  const approachingResistance =
    distTo20dHighPct !== null && distTo20dHighPct >= -4.8 && distTo20dHighPct < -0.4;
  const tightCoil =
    (input.volatilityContractionRatio !== null && input.volatilityContractionRatio <= 0.88) ||
    (consolidationRangePct !== null && consolidationRangePct <= 14);
  const marketAndSectorConstructive =
    (input.nepse20dReturnPct === null || input.nepse20dReturnPct >= -4.5) &&
    (input.sectorAvg20dReturnPct === null || input.sectorAvg20dReturnPct >= -4.5);

  const testedSupport =
    input.supportLevel !== null &&
    input.supportLevel !== undefined &&
    input.supportLevel > 0 &&
    ((input.recentLow5d !== null &&
      input.recentLow5d !== undefined &&
      input.recentLow5d <= input.supportLevel * 1.032 &&
      input.recentLow5d >= input.supportLevel * 0.965) ||
      (input.low <= input.supportLevel * 1.028 && input.ltp >= input.supportLevel * 0.995));

  // Bottom Base Consolidation + Volume Cluster + Stage-2 Trend Start (BPCL/SAHAS/SBL/CEDB/SHL archetype)
  const macroPosPct =
    input.macroHigh &&
    input.macroLow &&
    input.macroHigh > input.macroLow &&
    input.baseFloor
      ? ((input.baseFloor - input.macroLow) / (input.macroHigh - input.macroLow)) * 100
      : null;
  const inBottomZone = macroPosPct === null ? testedSupport : macroPosPct <= 52;
  const flatBottomBox =
    (input.baseBoxRangePct !== null &&
      input.baseBoxRangePct !== undefined &&
      input.baseBoxRangePct <= 24) ||
    tightCoil;
  const emergingFromBase =
    input.baseCeiling !== null &&
    input.baseCeiling !== undefined &&
    input.baseCeiling > 0 &&
    input.ltp >= input.baseCeiling * 0.985 &&
    (!input.baseFloor || input.ltp <= input.baseFloor * 1.18);
  const clusteredBaseVolume =
    (input.volClusterSurgeRatio !== null &&
      input.volClusterSurgeRatio !== undefined &&
      input.volClusterSurgeRatio >= 1.65) ||
    (input.rvol20 >= 1.45 && input.volumeDryUpThenExpand);

  // Check failed breakout & distribution warnings first so price traps are never disguised as breakouts
  const failed =
    touchedResistanceIntraday &&
    !clearedResistance &&
    input.closePosPct < 42 &&
    (input.rvol20 >= 1.2 || input.ltp < input.open);

  const distribution =
    !failed &&
    (input.floorsheetDistributionWarning ||
      (input.rvol20 >= 1.45 && input.closePosPct < 38 && input.changePct <= 1.2) ||
      (input.changePct >= 2.0 &&
        input.floorsheetNasAvg !== null &&
        input.floorsheetNasAvg <= -15));

  const supportBreakout =
    !failed &&
    !distribution &&
    testedSupport &&
    distFromSupportPct !== null &&
    distFromSupportPct >= 0.7 &&
    distFromSupportPct <= 5.5 &&
    input.rvol20 >= 1.35 &&
    input.closePosPct >= 56 &&
    input.changePct > 0.4 &&
    input.ltp >= input.open * 0.996;

  const bottomBaseTrendStart =
    !failed &&
    !distribution &&
    inBottomZone &&
    flatBottomBox &&
    emergingFromBase &&
    clusteredBaseVolume &&
    (input.isTrendStart ?? true) &&
    input.rvol20 >= 1.3 &&
    input.closePosPct >= 55 &&
    input.changePct >= 0.3;

  const strong =
    !failed &&
    !distribution &&
    (clearedResistance ||
      bottomBaseTrendStart ||
      (supportBreakout && input.rvol20 >= 1.55)) &&
    input.rvol20 >= 1.5 &&
    input.rto20 >= 1.35 &&
    input.closePosPct >= 70 &&
    input.changePct > 0.8 &&
    (input.floorsheetNasAvg === null || input.floorsheetNasAvg >= 4) &&
    marketAndSectorConstructive;

  const confirmed =
    !failed &&
    !distribution &&
    !strong &&
    (clearedResistance || supportBreakout || bottomBaseTrendStart) &&
    input.rvol20 >= 1.22 &&
    input.closePosPct >= 56 &&
    input.changePct > 0;

  const earlySetup =
    !failed &&
    !distribution &&
    !strong &&
    !confirmed &&
    (approachingResistance || testedSupport || input.volumeDryUpThenExpand || tightCoil || (inBottomZone && flatBottomBox)) &&
    (input.rvol20 >= 1.05 ||
      input.volumeDryUpThenExpand ||
      (input.floorsheetNasAvg !== null && input.floorsheetNasAvg >= 10));

  let classification: BreakoutClassification = 'Range / Neutral';
  if (failed) classification = 'Failed Breakout';
  else if (distribution) classification = 'Distribution Warning';
  else if (strong) classification = 'Strong Breakout';
  else if (confirmed) classification = 'Breakout Confirmation';
  else if (earlySetup) classification = 'Early Breakout Setup';

  // Composite breakout quality score (0..100)
  let score = 35;
  if (bottomBaseTrendStart) {
    score += 24;
    const surgeTxt = input.volClusterSurgeRatio ? `${input.volClusterSurgeRatio.toFixed(1)}x base vol` : `${input.rvol20.toFixed(2)}x RVOL`;
    reasons.push(
      `Bottom base trend-start breakout from Rs ${(input.baseFloor ?? input.supportLevel ?? input.ltp).toFixed(1)} support (${surgeTxt})`
    );
  } else if (clearedResistance) {
    score += 22;
    reasons.push(`Cleared 20D high (Rs ${input.prev20High?.toFixed(1)})`);
  } else if (supportBreakout && input.supportLevel && distFromSupportPct !== null) {
    score += 21;
    reasons.push(
      `Support line volume breakout (Rs ${input.supportLevel.toFixed(1)} -> +${distFromSupportPct.toFixed(1)}%)`
    );
  } else if (approachingResistance) {
    score += 14;
    reasons.push(`Approaching 20D high (${distTo20dHighPct?.toFixed(1)}%)`);
  } else if (testedSupport && input.supportLevel) {
    score += 11;
    reasons.push(`Holding support line near Rs ${input.supportLevel.toFixed(1)}`);
  }
  if (tightCoil) {
    score += 12;
    reasons.push(
      input.volatilityContractionRatio !== null
        ? `Volatility contracting (ATR5/20 ${input.volatilityContractionRatio.toFixed(2)}x)`
        : `Tight 20D range (${consolidationRangePct?.toFixed(1)}%)`
    );
  }
  if (input.rvol20 >= 1.5 && input.rto20 >= 1.35) {
    score += 18;
    reasons.push(`RVOL ${input.rvol20.toFixed(2)}x & turnover ${input.rto20.toFixed(2)}x confirmed`);
  } else if (input.rvol20 >= 1.2) {
    score += 11;
    reasons.push(`Above-average relative volume (${input.rvol20.toFixed(2)}x)`);
  }
  if (input.volumeDryUpThenExpand) {
    score += 10;
    reasons.push('Prior volume dry-up followed by green expansion bar');
  }
  if (input.closePosPct >= 70) {
    score += 10;
    reasons.push(`Strong closing conviction (${input.closePosPct.toFixed(0)}% of intraday range)`);
  }
  if (input.floorsheetNasAvg !== null && input.floorsheetNasAvg >= 12) {
    score += 10;
    reasons.push(`Floorsheet buyer accumulation (NAS ${input.floorsheetNasAvg.toFixed(1)})`);
  }
  if (input.prev60High !== null && input.ltp >= input.prev60High * 0.995) {
    score += 6;
    reasons.push(`At/above 60D multi-month high`);
  }
  if (failed) {
    score = Math.min(score, 26);
    reasons.unshift(
      `Failed breakout: tested resistance but faded to ${input.closePosPct.toFixed(0)}% closing range`
    );
  } else if (distribution) {
    score = Math.min(score, 28);
    reasons.unshift('Distribution warning: weak upper-wick churn or heavy broker net selling');
  }

  return {
    classification,
    breakoutScore: clamp(Math.round(score), 0, 100),
    consolidationRangePct,
    distTo20dHighPct,
    distFromSupportPct,
    reasons: reasons.slice(0, 4),
    flags: {
      earlySetup,
      confirmed,
      strong,
      supportBreakout,
      bottomBaseTrendStart,
      failed,
      distribution,
    },
  };
}
