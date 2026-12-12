import { calcNepseBuyCost, calcNepseSellProceeds } from '../../src/utils/nepseFees.ts';
import type { LiveTerminalSnapshot } from '../../src/types/liveMarket.ts';
import type {
  PortfolioRiskBenchmarkReport,
  PortfolioWarningAlert,
  RebalanceSuggestion,
} from '../../src/types/tradeDeskIntel.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import { round2 } from '../live/nepseCostModel.ts';

export interface RiskHoldingInput {
  symbol: string;
  companyName?: string;
  sector?: string;
  shares: number;
  buyPrice: number;
  stopLoss?: number | null;
  targetPrice?: number | null;
}

function computeNepse20dBenchmarkReturn(store: MarketStore): number | null {
  const dates = store.getDates().slice(-21);
  if (dates.length < 5) return null;
  let comp = 100;
  for (let i = 1; i < dates.length; i++) {
    const rows = store.getDayPrices(dates[i], false);
    let sum = 0;
    let cnt = 0;
    for (const r of rows) {
      if (typeof r.diff_pct === 'number' && Number.isFinite(r.diff_pct)) {
        sum += r.diff_pct;
        cnt += 1;
      }
    }
    const avgRet = cnt > 0 ? sum / cnt : 0;
    comp *= 1 + avgRet / 100;
  }
  return round2(comp - 100);
}

export function buildPortfolioRiskAndBenchmarkReport(params: {
  portfolioType: 'real_holdings' | 'paper_portfolio';
  accountLabel: string;
  holdings: RiskHoldingInput[];
  liquidCashNpr?: number;
  marketStore: MarketStore;
  liveSnapshot: LiveTerminalSnapshot | null;
  openPaperSymbols?: string[];
}): PortfolioRiskBenchmarkReport {
  const liveMap = new Map(
    (params.liveSnapshot?.stocks ?? []).map((s) => [s.symbol.toUpperCase(), s])
  );

  // Latest EOD fallback closes
  const latestDate = params.marketStore.getDates().at(-1);
  const eodMap = new Map<string, number>();
  if (latestDate) {
    for (const r of params.marketStore.getDayPrices(latestDate, false)) {
      if (r.close > 0) eodMap.set(r.symbol.toUpperCase(), r.close);
    }
  }

  let totalInvestedNpr = 0;
  let totalHoldingsValueNpr = 0;
  const sectorVal = new Map<string, number>();
  const positionValues: Array<{
    symbol: string;
    sector: string;
    valueNpr: number;
    investedNpr: number;
    ltp: number;
    netRetPct: number;
    stopLoss: number | null;
    targetPrice: number | null;
  }> = [];

  for (const h of params.holdings) {
    const sym = h.symbol.trim().toUpperCase();
    if (!sym || h.shares <= 0 || h.buyPrice <= 0) continue;
    const live = liveMap.get(sym);
    const ltp = live?.ltp && live.ltp > 0 ? live.ltp : eodMap.get(sym) ?? h.buyPrice;
    const sector = h.sector || live?.sector || getNepseSector(sym);
    const buy = calcNepseBuyCost(h.shares, h.buyPrice, 0);
    const sell = calcNepseSellProceeds(h.shares, ltp, buy.total, 0, 0.075);

    totalInvestedNpr += buy.total;
    totalHoldingsValueNpr += sell.netReceivable;
    sectorVal.set(sector, (sectorVal.get(sector) ?? 0) + sell.netReceivable);

    const netRetPct = buy.total > 0 ? round2((sell.netProfit / buy.total) * 100) : 0;
    positionValues.push({
      symbol: sym,
      sector,
      valueNpr: round2(sell.netReceivable),
      investedNpr: round2(buy.total),
      ltp,
      netRetPct,
      stopLoss: h.stopLoss ?? null,
      targetPrice: h.targetPrice ?? null,
    });
  }

  const cashNpr = Math.max(0, Number(params.liquidCashNpr ?? 0));
  const totalEquityNpr = round2(totalHoldingsValueNpr + cashNpr);
  const netReturnPct =
    totalInvestedNpr > 0
      ? round2(((totalHoldingsValueNpr - totalInvestedNpr) / totalInvestedNpr) * 100)
      : 0;

  const denom = Math.max(1, totalHoldingsValueNpr);
  const sectorConcentration = Array.from(sectorVal.entries())
    .map(([sector, valueNpr]) => ({
      sector,
      weightPct: round2((valueNpr / denom) * 100),
      valueNpr: round2(valueNpr),
    }))
    .sort((a, b) => b.weightPct - a.weightPct);

  const weights = positionValues.map((p) => p.valueNpr / denom);
  const topPositionWeightPct = weights.length > 0 ? round2(Math.max(...weights) * 100) : 0;
  // Herfindahl-Hirschman diversification score (0..100)
  const hhi = weights.reduce((a, w) => a + w * w, 0);
  const diversificationScore =
    positionValues.length <= 1
      ? positionValues.length === 1
        ? 25
        : 0
      : Math.max(15, Math.min(100, Math.round((1 - hhi) * 105)));

  const nepse20dReturnPct = computeNepse20dBenchmarkReturn(params.marketStore);
  const alphaPct =
    nepse20dReturnPct !== null ? round2(netReturnPct - nepse20dReturnPct) : null;

  const paperSet = new Set((params.openPaperSymbols ?? []).map((s) => s.toUpperCase()));
  const overlappingPaperSymbols =
    params.portfolioType === 'real_holdings'
      ? Array.from(new Set(positionValues.map((p) => p.symbol).filter((s) => paperSet.has(s))))
      : [];

  const warnings: PortfolioWarningAlert[] = [];
  const rebalanceSuggestions: RebalanceSuggestion[] = [];

  for (const sec of sectorConcentration) {
    if (sec.weightPct >= 45 && positionValues.length >= 2) {
      warnings.push({
        severity: 'high',
        category: 'Concentration',
        symbol: null,
        title: `Heavy ${sec.sector} concentration (${sec.weightPct.toFixed(1)}%)`,
        detail: `${sec.sector} represents ${sec.weightPct.toFixed(1)}% of invested equity (>45% risk limit).`,
      });
      rebalanceSuggestions.push({
        symbol: null,
        action: 'DIVERSIFY',
        priority: 'High',
        rationale: `Reduce ${sec.sector} exposure below 35% by trimming weakest performer or allocating new capital elsewhere.`,
      });
    }
  }

  for (const p of positionValues) {
    const wt = round2((p.valueNpr / denom) * 100);
    if (wt >= 30 && positionValues.length >= 2) {
      warnings.push({
        severity: 'medium',
        category: 'Concentration',
        symbol: p.symbol,
        title: `Single-stock concentration: ${p.symbol} (${wt.toFixed(1)}%)`,
        detail: `${p.symbol} exceeds a 30% single-position ceiling.`,
      });
      rebalanceSuggestions.push({
        symbol: p.symbol,
        action: 'TRIM',
        priority: 'Medium',
        rationale: `Consider trimming 20–30% of ${p.symbol} to lock risk below single-name limits.`,
      });
    }
    if (p.stopLoss && p.ltp <= p.stopLoss) {
      warnings.push({
        severity: 'high',
        category: 'Stop-Loss',
        symbol: p.symbol,
        title: `Stop-loss breached on ${p.symbol}`,
        detail: `Current LTP NPR ${p.ltp.toFixed(1)} is at or below stop NPR ${p.stopLoss.toFixed(1)}.`,
      });
      rebalanceSuggestions.push({
        symbol: p.symbol,
        action: 'STOP_LOSS_REVIEW',
        priority: 'High',
        rationale: `Review ${p.symbol} thesis immediately — stop level breached.`,
      });
    } else if (p.netRetPct <= -10) {
      warnings.push({
        severity: 'high',
        category: 'Underperformer',
        symbol: p.symbol,
        title: `Drawdown alert on ${p.symbol} (${p.netRetPct.toFixed(1)}%)`,
        detail: `${p.symbol} carries a ${p.netRetPct.toFixed(1)}% after-cost drawdown.`,
      });
      rebalanceSuggestions.push({
        symbol: p.symbol,
        action: 'STOP_LOSS_REVIEW',
        priority: 'High',
        rationale: `Audit fundamentals & floorsheet flow on ${p.symbol} before averaging down.`,
      });
    }
    if (p.targetPrice && p.ltp >= p.targetPrice) {
      warnings.push({
        severity: 'low',
        category: 'Target',
        symbol: p.symbol,
        title: `Target reached on ${p.symbol}`,
        detail: `LTP NPR ${p.ltp.toFixed(1)} reached target NPR ${p.targetPrice.toFixed(1)}.`,
      });
      rebalanceSuggestions.push({
        symbol: p.symbol,
        action: 'TAKE_PROFIT',
        priority: 'Medium',
        rationale: `Book partial gains or trail stop-loss higher on ${p.symbol}.`,
      });
    }
  }

  if (overlappingPaperSymbols.length > 0) {
    warnings.push({
      severity: 'low',
      category: 'Overlap',
      symbol: overlappingPaperSymbols[0],
      title: `Paper & Real overlap (${overlappingPaperSymbols.join(', ')})`,
      detail: `${overlappingPaperSymbols.length} symbol(s) appear in both your MeroShare Real Holdings and Virtual Paper sandbox.`,
    });
  }

  // Health Score 0..100
  let healthScore = 70;
  if (positionValues.length === 0) {
    healthScore = 50;
  } else {
    healthScore = Math.round(
      diversificationScore * 0.45 +
        Math.max(0, Math.min(35, 20 + netReturnPct * 0.8)) +
        Math.max(0, 20 - warnings.filter((w) => w.severity === 'high').length * 8 - warnings.filter((w) => w.severity === 'medium').length * 4)
    );
  }
  healthScore = Math.max(10, Math.min(100, healthScore));
  const healthGrade: PortfolioRiskBenchmarkReport['healthGrade'] =
    healthScore >= 78
      ? 'Strong'
      : healthScore >= 60
        ? 'Balanced'
        : healthScore >= 42
          ? 'Needs Attention'
          : 'High Risk';

  return {
    generatedAt: new Date().toISOString(),
    portfolioType: params.portfolioType,
    accountLabel: params.accountLabel,
    healthScore,
    healthGrade,
    totalEquityNpr,
    totalInvestedNpr: round2(totalInvestedNpr),
    netReturnPct,
    benchmark: {
      indexName: 'NEPSE Equal-Weight 20D Index',
      nepse20dReturnPct,
      portfolioReturnPct: netReturnPct,
      alphaPct,
      note:
        nepse20dReturnPct !== null
          ? `Compares net portfolio return against archived 20-session NEPSE equal-weight market movement (${nepse20dReturnPct >= 0 ? '+' : ''}${nepse20dReturnPct.toFixed(2)}%).`
          : 'Insufficient archived sessions to compute 20D NEPSE benchmark return.',
    },
    diversificationScore,
    sectorConcentration,
    topPositionWeightPct,
    overlappingPaperSymbols,
    warnings,
    rebalanceSuggestions,
  };
}
