import type {
  AnalyzerConfig,
  AnalyzerStrategyFilter,
  AnalyzerTimeframe,
} from '../../src/types/analyzer.ts';
import type { ExplorerOverviewResponse } from '../../src/types/fundamental.ts';
import type {
  LiveChartWorkbenchResponse,
  LiveStockQuantum,
  TechnicalIndicatorBundle,
  TechFundConfluenceItem,
} from '../../src/types/liveMarket.ts';
import type { PriceRow } from '../../src/types/market.ts';
import { analyzeBars } from '../analyzer/index.ts';
import type { CompanyIntelService } from '../fundamental/companyIntelService.ts';
import { buildExplorerOverview } from '../fundamental/explorerEngine.ts';
import type { FundamentalMonitorService } from '../fundamental/fundamentalCollector.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import type { LiveMarketEngine } from './liveMarketEngine.ts';
import { computeTechnicalIndicators } from './technicalIndicators.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildLiveSessionPriceRow(
  symbol: string,
  liveQuote: LiveStockQuantum,
  tradingDate: string,
  history: PriceRow[]
): PriceRow {
  const prevRow = history.filter((r) => r.date < tradingDate).slice(-1)[0];
  const prevClose = liveQuote.prevClose > 0 ? liveQuote.prevClose : prevRow?.close ?? liveQuote.ltp;
  const close = liveQuote.ltp;
  const open = liveQuote.open > 0 ? liveQuote.open : close;
  const high = Math.max(open, close, liveQuote.high > 0 ? liveQuote.high : close);
  const low = Math.min(
    open > 0 ? open : close,
    close,
    liveQuote.low > 0 ? liveQuote.low : close
  );
  const diff = prevClose > 0 ? round2(close - prevClose) : round2(liveQuote.absChange);
  const diffPct = prevClose > 0 ? round2((diff / prevClose) * 100) : round2(liveQuote.changePct);
  const priceRange = round2(Math.max(0, high - low));
  const rangePct = low > 0 ? round2((priceRange / low) * 100) : null;
  const vwap =
    liveQuote.vwap ??
    (liveQuote.volume > 0 && liveQuote.turnover > 0
      ? round2(liveQuote.turnover / liveQuote.volume)
      : null);
  const vwapPct = vwap && vwap > 0 ? round2(((close - vwap) / vwap) * 100) : null;

  const priorCloses = history.filter((r) => r.date < tradingDate && r.close > 0).map((r) => r.close);
  priorCloses.push(close);
  const d120 =
    priorCloses.length >= 20
      ? round2(priorCloses.slice(-120).reduce((s, v) => s + v, 0) / Math.min(120, priorCloses.length))
      : null;
  const d180 =
    priorCloses.length >= 40
      ? round2(priorCloses.slice(-180).reduce((s, v) => s + v, 0) / Math.min(180, priorCloses.length))
      : null;

  return {
    symbol,
    date: tradingDate,
    conf: null,
    open: round2(open),
    high: round2(high),
    low: round2(low),
    close: round2(close),
    ltp: round2(close),
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap,
    volume: liveQuote.volume,
    prev_close: round2(prevClose),
    turnover: round2(liveQuote.turnover),
    trans: liveQuote.transactions,
    diff,
    price_range: priceRange,
    diff_pct: diffPct,
    range_pct: rangePct,
    vwap_pct: vwapPct,
    d120,
    d180,
    w52_high: liveQuote.breakoutWatch.high60d ?? prevRow?.w52_high ?? round2(high),
    w52_low: prevRow?.w52_low ?? round2(low),
    name: liveQuote.companyName || prevRow?.name || symbol,
  };
}

function synthesizeTechFundConfluence(params: {
  liveQuote: LiveStockQuantum | null;
  analyzerTrend: string;
  htfAlignmentLabel: string;
  topSetupGrade: string | null;
  topSetupName: string | null;
  topSetupRr: number | null;
  pctInRange: number;
  indicators: TechnicalIndicatorBundle;
  overview: ExplorerOverviewResponse;
}): LiveChartWorkbenchResponse['techFundConfluence'] {
  const {
    liveQuote,
    analyzerTrend,
    htfAlignmentLabel,
    topSetupGrade,
    topSetupName,
    topSetupRr,
    pctInRange,
    indicators,
    overview,
  } = params;

  const items: TechFundConfluenceItem[] = [];
  let points = 50;

  // 1. Live Flow & Relative Activity
  if (liveQuote) {
    const rvol = liveQuote.rvol;
    const isBullFlow = liveQuote.directionalPressure === 'Buying Pressure';
    const isBearFlow = liveQuote.directionalPressure === 'Selling Pressure';
    if (isBullFlow && rvol >= 1.3) {
      points += 12;
      items.push({
        label: 'Live Volume & Pressure',
        category: 'Live Flow',
        status: 'Pass',
        detail: `RVOL ${rvol.toFixed(2)}x with Buying Pressure (${liveQuote.compositeOpportunityScore}/100 opp score).`,
      });
    } else if (isBearFlow || liveQuote.divergenceType === 'Bearish Distribution Divergence') {
      points -= 10;
      items.push({
        label: 'Live Volume & Pressure',
        category: 'Live Flow',
        status: 'Caution',
        detail: `${liveQuote.directionalPressure} · Divergence: ${liveQuote.divergenceType} (RVOL ${rvol.toFixed(2)}x).`,
      });
    } else {
      items.push({
        label: 'Live Volume & Pressure',
        category: 'Live Flow',
        status: 'Watch',
        detail: `${liveQuote.directionalPressure} at RVOL ${rvol.toFixed(2)}x, RTO ${liveQuote.rto.toFixed(2)}x.`,
      });
    }
  } else {
    items.push({
      label: 'Live Volume & Pressure',
      category: 'Live Flow',
      status: 'Watch',
      detail: 'No active live snapshot row matched for this symbol; relying on EOD baseline.',
    });
  }

  // 2. ICT / SMC & Price Action Structure
  if (topSetupGrade === 'A' || topSetupGrade === 'B') {
    points += topSetupGrade === 'A' ? 14 : 9;
    items.push({
      label: 'Active Chart Setup',
      category: 'Technical',
      status: 'Pass',
      detail: `Grade ${topSetupGrade} ${topSetupName ?? 'Long Setup'}${topSetupRr ? ` (1:${topSetupRr.toFixed(1)} R:R)` : ''} · ${htfAlignmentLabel}.`,
    });
  } else if (analyzerTrend === 'Bullish' || pctInRange <= 45) {
    points += 4;
    items.push({
      label: 'Market Structure & Range',
      category: 'Technical',
      status: 'Watch',
      detail: `${analyzerTrend} structure at ${pctInRange}% of dealing range (${htfAlignmentLabel}).`,
    });
  } else {
    points -= 8;
    items.push({
      label: 'Market Structure & Range',
      category: 'Technical',
      status: 'Caution',
      detail: `${analyzerTrend} structure (${htfAlignmentLabel}) without a Grade A/B long trigger.`,
    });
  }

  // 3. Momentum & Moving Average Stack
  const { emaStackLabel, latestRsi14, rsiRegime, macdRegime } = indicators.summary;
  if (
    emaStackLabel.includes('Bullish') ||
    emaStackLabel.includes('Golden') ||
    macdRegime.includes('Bullish')
  ) {
    points += 8;
    items.push({
      label: 'EMA / RSI / MACD Stack',
      category: 'Technical',
      status: rsiRegime === 'Overbought' ? 'Watch' : 'Pass',
      detail: `${emaStackLabel} · RSI(14) ${latestRsi14?.toFixed(1) ?? '—'} (${rsiRegime}) · MACD: ${macdRegime}.`,
    });
  } else if (emaStackLabel.includes('Bearish') && macdRegime.includes('Negative')) {
    points -= 8;
    items.push({
      label: 'EMA / RSI / MACD Stack',
      category: 'Technical',
      status: 'Caution',
      detail: `${emaStackLabel} · RSI(14) ${latestRsi14?.toFixed(1) ?? '—'} · MACD: ${macdRegime}.`,
    });
  } else {
    items.push({
      label: 'EMA / RSI / MACD Stack',
      category: 'Technical',
      status: 'Watch',
      detail: `${emaStackLabel} · RSI(14) ${latestRsi14?.toFixed(1) ?? '—'} (${rsiRegime}) · MACD: ${macdRegime}.`,
    });
  }

  // 4. Fundamental Quality & Earnings
  const fundSummary = overview.fundamental?.summary ?? overview.pendingSummary;
  if (overview.hasFundamentalData && fundSummary) {
    const qScore = fundSummary.scores.fundamentalQualityScore;
    const eqCaution = fundSummary.keyMetrics.earningsQuality.hasNonOperatingCaution;
    if (qScore >= 60 && !eqCaution) {
      points += 10;
      items.push({
        label: 'Fundamental Quality & EPS',
        category: 'Fundamental',
        status: 'Pass',
        detail: `Quality ${qScore.toFixed(0)}/100 · ROE ${fundSummary.keyMetrics.roePct?.toFixed(1) ?? '—'}% · EPS Rs ${fundSummary.keyMetrics.eps?.toFixed(1) ?? '—'}.`,
      });
    } else if (eqCaution || qScore < 42) {
      points -= 8;
      items.push({
        label: 'Fundamental Quality & EPS',
        category: 'Fundamental',
        status: 'Caution',
        detail: `Quality ${qScore.toFixed(0)}/100${eqCaution ? ' · Non-operating / 1-off earnings gain caution' : ''}.`,
      });
    } else {
      items.push({
        label: 'Fundamental Quality & EPS',
        category: 'Fundamental',
        status: 'Watch',
        detail: `Quality ${qScore.toFixed(0)}/100 · ROE ${fundSummary.keyMetrics.roePct?.toFixed(1) ?? '—'}%.`,
      });
    }

    // 5. Valuation & Margin of Safety
    const mos = fundSummary.keyMetrics.marginOfSafetyPct;
    const iv = fundSummary.keyMetrics.intrinsicValue;
    if (mos !== null && mos >= 10) {
      points += 10;
      items.push({
        label: 'Intrinsic Value & MoS',
        category: 'Valuation',
        status: 'Pass',
        detail: `+${mos.toFixed(1)}% Margin of Safety vs composite fair value Rs ${iv?.toFixed(0) ?? '—'}.`,
      });
    } else if (mos !== null && mos < -20) {
      points -= 8;
      items.push({
        label: 'Intrinsic Value & MoS',
        category: 'Valuation',
        status: 'Caution',
        detail: `Trades ${Math.abs(mos).toFixed(1)}% above composite fair value Rs ${iv?.toFixed(0) ?? '—'}.`,
      });
    } else {
      items.push({
        label: 'Intrinsic Value & MoS',
        category: 'Valuation',
        status: 'Watch',
        detail:
          mos !== null
            ? `MoS ${mos >= 0 ? '+' : ''}${mos.toFixed(1)}% vs fair value Rs ${iv?.toFixed(0) ?? '—'}.`
            : 'Intrinsic fair value model pending full quarterly inputs.',
      });
    }
  } else {
    items.push({
      label: 'Fundamental Financial Statements',
      category: 'Fundamental',
      status: 'Watch',
      detail: 'Quarterly statements not yet archived for this symbol — pull financials in Knowledge Base.',
    });
  }

  // 6. Lock-In, Rating & Knowledge Base Risk
  const nearLockIns = overview.lockInEvents.filter(
    (l) => typeof l.daysRemaining === 'number' && l.daysRemaining >= 0 && l.daysRemaining <= 60
  );
  const ratingGrade = overview.kbEntry?.creditRating?.ratingGrade;
  if (nearLockIns.length > 0) {
    points -= 8;
    items.push({
      label: 'KB Lock-In & Rating Radar',
      category: 'Risk & KB',
      status: 'Caution',
      detail: `Upcoming lock-in expiry in ${nearLockIns[0].daysRemaining}d (${nearLockIns[0].shareholderCategory})${ratingGrade ? ` · Rating ${ratingGrade}` : ''}.`,
    });
  } else if (ratingGrade || overview.corporateActions.length > 0 || overview.companyIntel?.archived) {
    points += 4;
    items.push({
      label: 'KB Rating & Disclosures',
      category: 'Risk & KB',
      status: 'Pass',
      detail: `${ratingGrade ? `Credit Rating: ${ratingGrade} · ` : ''}${overview.corporateActions.length} corp. action(s) · ${overview.companyIntel?.shareSansar?.news?.length ?? 0} archived news.`,
    });
  }

  const finalScore = Math.max(5, Math.min(98, Math.round(points)));
  const techGood = topSetupGrade === 'A' || topSetupGrade === 'B' || analyzerTrend === 'Bullish';
  const fundGood =
    Boolean(overview.hasFundamentalData) &&
    (fundSummary?.scores.fundamentalQualityScore ?? 0) >= 55 &&
    (fundSummary?.keyMetrics.marginOfSafetyPct ?? 0) >= 0;

  let verdict: LiveChartWorkbenchResponse['techFundConfluence']['verdict'] = 'Neutral / Monitor';
  if (finalScore >= 74 && techGood && fundGood) {
    verdict = 'High-Conviction Confluence';
  } else if (finalScore >= 60 && (techGood || fundGood)) {
    verdict = techGood && !fundGood && overview.hasFundamentalData
      ? 'Technical Only / Fundamental Caution'
      : 'Constructive Dual Setup';
  } else if (!techGood && fundGood) {
    verdict = 'Value Wait / Weak Structure';
  } else if (techGood && overview.hasFundamentalData && (fundSummary?.keyMetrics.marginOfSafetyPct ?? 0) < -20) {
    verdict = 'Technical Only / Fundamental Caution';
  }

  return {
    score: finalScore,
    verdict,
    items,
  };
}

export function buildLiveChartWorkbench(params: {
  store: MarketStore;
  vault: FundamentalVault;
  kb: RegulatoryKnowledgeBase;
  companyIntel: CompanyIntelService;
  liveEngine: LiveMarketEngine;
  fundamentalMonitor: FundamentalMonitorService;
  benchmarkFdRatePct: number;
  symbol: string;
  tf?: AnalyzerTimeframe;
  strategy?: AnalyzerStrategyFilter;
  mergeLive?: boolean;
  equityOnly?: boolean;
  config?: Partial<AnalyzerConfig>;
}): LiveChartWorkbenchResponse | null {
  const sym = params.symbol.trim().toUpperCase();
  const tf: AnalyzerTimeframe = params.tf ?? '1D';
  const strategy: AnalyzerStrategyFilter = params.strategy ?? 'All';
  const mergeLive = params.mergeLive !== false;
  const equityOnly = params.equityOnly !== false;

  const liveSnapshot = params.liveEngine.getCachedSnapshot();
  const liveQuote = liveSnapshot?.stocks.find((s) => s.symbol === sym) ?? null;
  const liveDate = liveSnapshot?.summary.tradingDate ?? null;

  const storedHistory = params.store.getSymbolHistory(sym);
  const dailyRows = [...storedHistory];

  let mergedLiveSession = false;
  if (mergeLive && liveQuote && liveQuote.ltp > 0 && liveDate && /^\d{4}-\d{2}-\d{2}$/.test(liveDate)) {
    const liveRow = buildLiveSessionPriceRow(sym, liveQuote, liveDate, dailyRows);
    const existingIdx = dailyRows.findIndex((r) => r.date === liveDate);
    if (existingIdx >= 0) {
      dailyRows[existingIdx] = liveRow;
      mergedLiveSession = true;
    } else {
      dailyRows.push(liveRow);
      mergedLiveSession = true;
    }
  }

  if (dailyRows.length === 0) {
    return null;
  }

  const lastRow = dailyRows[dailyRows.length - 1];
  const analyzer = analyzeBars({
    symbol: sym,
    name: liveQuote?.companyName || lastRow.name,
    sector: liveQuote?.sector,
    dailyRows,
    tf,
    strategy,
    config: params.config,
  });

  const indicators = computeTechnicalIndicators(analyzer.bars);

  const fundamentalOverview = buildExplorerOverview({
    store: params.store,
    vault: params.vault,
    kb: params.kb,
    companyIntel: params.companyIntel.getArchivedCompanyIntel(sym),
    symbol: sym,
    equityOnly,
    monitorStatusMap: params.fundamentalMonitor.getStatusMap(),
    benchmarkFdRatePct: params.benchmarkFdRatePct,
  });

  const techFundConfluence = synthesizeTechFundConfluence({
    liveQuote,
    analyzerTrend: analyzer.trendState,
    htfAlignmentLabel: analyzer.htfBias.alignmentLabel,
    topSetupGrade: analyzer.topLongSetup?.grade ?? null,
    topSetupName: analyzer.topLongSetup?.name ?? null,
    topSetupRr: analyzer.topLongSetup?.tradePlan.rrT2 ?? null,
    pctInRange: analyzer.premiumDiscount.pctInRange,
    indicators,
    overview: fundamentalOverview,
  });

  return {
    symbol: sym,
    generatedAt: new Date().toISOString(),
    mergedLiveSession,
    liveTradingDate: liveDate,
    liveQuote,
    intradaySeriesCount: params.liveEngine.intradayStore.loadSessionTicks(liveDate || '', 360).length,
    analyzer,
    indicators,
    fundamentalOverview,
    techFundConfluence,
  };
}
