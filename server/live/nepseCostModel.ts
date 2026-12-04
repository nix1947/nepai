import {
  calcNepseBuyCost,
  calcNepseSellProceeds,
  solvePriceForNetProceeds,
} from '../../src/utils/nepseFees.ts';
import type {
  PositionSizingResult,
  RiskManagementConfig,
} from '../../src/types/liveMarket.ts';

export const DEFAULT_RISK_CONFIG: RiskManagementConfig = {
  accountCapitalNpr: 500_000,
  riskPerTradePct: 1.5,
  maxDailyLossPct: 3.0,
  maxSingleStockPct: 20,
  maxSectorExposurePct: 35,
  maxTotalExposurePct: 80,
  minNetRr: 1.5,
  minTurnoverNpr: 1_500_000,
  slippagePct: 0.15,
  cgtRatePct: 7.5,
  autoCloseOnSlTp: false,
};

/** Official NEPSE equity tick size is Rs 0.10 */
export function roundToNepseTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.round(price * 10) / 10;
}

/** Official NEPSE daily ±10% circuit breaker bounds around previous close */
export function computeNepseCircuitLimits(prevClose: number): {
  upperCircuit: number;
  lowerCircuit: number;
} {
  if (!Number.isFinite(prevClose) || prevClose <= 0) {
    return { upperCircuit: 0, lowerCircuit: 0 };
  }
  return {
    upperCircuit: roundToNepseTick(prevClose * 1.1),
    lowerCircuit: Math.max(0.1, roundToNepseTick(prevClose * 0.9)),
  };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Computes net after-cost Risk/Reward ratio for a long NEPSE equity trade
 * given nominal entry, stop-loss, and target-1 prices.
 */
export function computeAfterCostRr(opts: {
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  sampleCapitalNpr?: number;
  slippagePct?: number;
  cgtRatePct?: 7.5 | 5;
}): {
  grossRr: number | null;
  netRr: number | null;
  breakevenPrice: number;
} {
  const {
    entryPrice,
    stopLoss,
    targetPrice,
    sampleCapitalNpr = 100_000,
    slippagePct = 0.15,
    cgtRatePct = 7.5,
  } = opts;
  if (entryPrice <= 0 || stopLoss <= 0 || targetPrice <= 0) {
    return { grossRr: null, netRr: null, breakevenPrice: entryPrice };
  }
  const shares = Math.max(10, Math.floor(sampleCapitalNpr / entryPrice / 10) * 10);
  const buy = calcNepseBuyCost(shares, entryPrice, slippagePct);
  const cgtRate = cgtRatePct / 100;
  const sellAtTarget = calcNepseSellProceeds(shares, targetPrice, buy.total, slippagePct, cgtRate);
  const sellAtStop = calcNepseSellProceeds(shares, stopLoss, buy.total, slippagePct, cgtRate);
  const breakeven = roundToNepseTick(
    solvePriceForNetProceeds(shares, buy.total, cgtRate, buy.total)
  );

  const grossRisk = entryPrice - stopLoss;
  const grossReward = targetPrice - entryPrice;
  const grossRr = grossRisk > 0 && grossReward > 0 ? round2(grossReward / grossRisk) : null;

  const netLoss = Math.max(0, -sellAtStop.netProfit);
  const netGain = sellAtTarget.netProfit;
  const netRr = netLoss > 0 && netGain > 0 ? round2(netGain / netLoss) : netGain <= 0 ? 0 : null;

  return { grossRr, netRr, breakevenPrice: breakeven };
}

export function computeIntelligentPositionSizing(input: {
  symbol: string;
  sector: string;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  turnoverNpr: number;
  prevClose: number;
  config: RiskManagementConfig;
  cashAvailableNpr: number;
  currentTotalExposureNpr: number;
  currentStockExposureNpr: number;
  currentSectorExposureNpr: number;
  dailyRealizedLossPct: number;
  customBudgetNpr?: number;
}): PositionSizingResult {
  const {
    symbol,
    sector,
    entryPrice,
    stopLoss,
    targetPrice,
    turnoverNpr,
    prevClose,
    config,
    cashAvailableNpr,
    currentTotalExposureNpr,
    currentStockExposureNpr,
    currentSectorExposureNpr,
    dailyRealizedLossPct,
    customBudgetNpr,
  } = input;

  const warnings: string[] = [];
  const cleanEntry = roundToNepseTick(entryPrice);
  const cleanStop = roundToNepseTick(stopLoss);
  const cleanTarget = roundToNepseTick(targetPrice);

  if (cleanEntry <= 0) {
    return {
      symbol,
      recommendedShares: 0,
      entryPrice: cleanEntry,
      stopLoss: cleanStop,
      targetPrice: cleanTarget,
      grossCapitalNpr: 0,
      buyFeesNpr: 0,
      totalBuyCostNpr: 0,
      breakevenExitNpr: 0,
      maxLossAfterFeesNpr: 0,
      netProfitAtTargetNpr: 0,
      netRr: null,
      exposurePct: 0,
      riskPctOfAccount: 0,
      guardrailWarnings: ['Entry price must be positive.'],
      allowed: false,
    };
  }

  const acctCap = Math.max(10_000, config.accountCapitalNpr);
  const riskPerShare = cleanStop > 0 && cleanStop < cleanEntry ? cleanEntry - cleanStop : cleanEntry * 0.04;
  const maxRiskBudgetNpr = acctCap * (config.riskPerTradePct / 100);

  // Risk-based share ceiling
  const riskSharesRaw = Math.floor(maxRiskBudgetNpr / Math.max(0.5, riskPerShare));

  // Single-stock / sector / total exposure ceilings
  const maxSingleStockNpr = acctCap * (config.maxSingleStockPct / 100) - currentStockExposureNpr;
  const maxSectorNpr = acctCap * (config.maxSectorExposurePct / 100) - currentSectorExposureNpr;
  const maxTotalNpr = acctCap * (config.maxTotalExposurePct / 100) - currentTotalExposureNpr;
  const effectiveBudgetNpr = Math.max(
    0,
    Math.min(
      customBudgetNpr && customBudgetNpr > 0 ? customBudgetNpr : Infinity,
      cashAvailableNpr * 0.992,
      maxSingleStockNpr,
      maxSectorNpr,
      maxTotalNpr
    )
  );

  const exposureSharesRaw = Math.floor(effectiveBudgetNpr / (cleanEntry * (1 + config.slippagePct / 100)));
  const rawShares = Math.max(0, Math.min(riskSharesRaw, exposureSharesRaw));

  // Prefer NEPSE 10-share board lot when >= 10 shares are warranted
  let recommendedShares = rawShares >= 10 ? Math.floor(rawShares / 10) * 10 : rawShares;
  if (recommendedShares <= 0 && cashAvailableNpr >= cleanEntry * 10 && effectiveBudgetNpr >= cleanEntry * 10) {
    recommendedShares = 10;
  }

  const cgtRate = config.cgtRatePct / 100;
  const buy = calcNepseBuyCost(Math.max(1, recommendedShares), cleanEntry, config.slippagePct);
  const sellTarget = calcNepseSellProceeds(
    Math.max(1, recommendedShares),
    cleanTarget > 0 ? cleanTarget : cleanEntry * 1.05,
    buy.total,
    config.slippagePct,
    cgtRate
  );
  const sellStop = calcNepseSellProceeds(
    Math.max(1, recommendedShares),
    cleanStop > 0 ? cleanStop : cleanEntry * 0.96,
    buy.total,
    config.slippagePct,
    cgtRate
  );
  const breakevenExitNpr = roundToNepseTick(
    solvePriceForNetProceeds(Math.max(1, recommendedShares), buy.total, cgtRate, buy.total)
  );

  const maxLossAfterFeesNpr = round2(Math.max(0, -sellStop.netProfit));
  const netProfitAtTargetNpr = round2(sellTarget.netProfit);
  const netRr =
    maxLossAfterFeesNpr > 0 && netProfitAtTargetNpr > 0
      ? round2(netProfitAtTargetNpr / maxLossAfterFeesNpr)
      : netProfitAtTargetNpr <= 0
        ? 0
        : null;

  const exposurePct = round2((buy.total / acctCap) * 100);
  const riskPctOfAccount = round2((maxLossAfterFeesNpr / acctCap) * 100);

  if (recommendedShares <= 0) {
    warnings.push(
      'Position cap reached: single-stock, sector, total exposure, or available cash prevents adding shares.'
    );
  } else if (recommendedShares < 10) {
    warnings.push('Odd-lot order (< 10 shares) — odd-lot liquidity in NEPSE can suffer wider spreads.');
  }
  if (dailyRealizedLossPct >= config.maxDailyLossPct) {
    warnings.push(
      `Daily realized loss limit (${dailyRealizedLossPct.toFixed(2)}% >= ${config.maxDailyLossPct}%) reached.`
    );
  }
  if (turnoverNpr > 0 && turnoverNpr < config.minTurnoverNpr) {
    warnings.push(
      `Liquidity below floor: session turnover Rs ${(turnoverNpr / 1e5).toFixed(1)}L < Rs ${(config.minTurnoverNpr / 1e5).toFixed(1)}L.`
    );
  }
  if (netRr !== null && netRr < config.minNetRr) {
    warnings.push(`After-cost R:R (${netRr.toFixed(2)}) is below minimum ${config.minNetRr.toFixed(2)} threshold.`);
  }
  if (prevClose > 0) {
    const { upperCircuit } = computeNepseCircuitLimits(prevClose);
    if (upperCircuit > 0 && cleanEntry >= upperCircuit * 0.985) {
      warnings.push(
        `Near +10% upper circuit lock (Rs ${upperCircuit.toFixed(1)}): execution fill risk & zero intraday upside headroom.`
      );
    }
  }
  if (sector) {
    const projectedSectorPct = ((currentSectorExposureNpr + buy.total) / acctCap) * 100;
    if (projectedSectorPct > config.maxSectorExposurePct + 0.01) {
      warnings.push(
        `${sector} exposure would hit ${projectedSectorPct.toFixed(1)}% (limit ${config.maxSectorExposurePct}%).`
      );
    }
  }

  return {
    symbol,
    recommendedShares,
    entryPrice: cleanEntry,
    stopLoss: cleanStop,
    targetPrice: cleanTarget,
    grossCapitalNpr: round2(buy.gross),
    buyFeesNpr: round2(buy.fee),
    totalBuyCostNpr: round2(buy.total),
    breakevenExitNpr,
    maxLossAfterFeesNpr,
    netProfitAtTargetNpr,
    netRr,
    exposurePct,
    riskPctOfAccount,
    guardrailWarnings: warnings,
    allowed:
      recommendedShares > 0 &&
      dailyRealizedLossPct < config.maxDailyLossPct &&
      cashAvailableNpr >= buy.total,
  };
}
