import type {
  CompanyKnowledgeBaseEntry,
  CorporateActionRecord,
  MasterScreenerResponse,
  MasterScreenerRow,
  QuarterlyStatementRecord,
} from '../../src/types/fundamental.ts';
import type { Phase5CorporateActionRecord, Phase5FinancialStatement } from '../../src/types/phase5.ts';
import type {
  DecisionDashboardBrokerRow,
  DecisionDashboardDividendRow,
  DecisionDashboardHistoricalEpsRow,
  IndustryBenchmarkPeerMetrics,
  StockDecisionDashboard,
  StrategyScannerId,
  TradeDeskMethodId,
} from '../../src/types/tradeDesk.ts';
import type { NDayFloorsheetSymbolIntel } from '../../src/types/tradeDeskIntel.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import type { FundamentalVault, CompanyLedgerFile } from '../fundamental/fundamentalVault.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import type { Phase5ArchiveStore } from '../phase5/archiveStore.ts';
import { buildCardBacktestCheck } from './cardBacktestEngine.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function mean(vals: Array<number | null | undefined>): number | null {
  const valid = vals.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  if (valid.length === 0) return null;
  return round2(valid.reduce((s, v) => s + v, 0) / valid.length);
}

function median(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pctDiff(current: number | null, prior: number | null): number | null {
  if (current === null || prior === null || !Number.isFinite(current) || !Number.isFinite(prior)) {
    return null;
  }
  if (Math.abs(prior) < 0.0001) return null;
  return round2(((current - prior) / Math.abs(prior)) * 100);
}

/**
 * Normalizes fiscal year variants (`2080/081`, `80/81`, `FY 2080/81`, `2080-81`) to `YYYY/YY`.
 */
export function normalizeFiscalYearLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^FY\s*/i, '');
  const m4 = cleaned.match(/(20\d{2})\s*[-/]\s*(\d{2,3})/);
  if (m4) {
    const start = Number(m4[1]);
    const endSuffix = String(Number(m4[2]) % 100).padStart(2, '0');
    return `${start}/${endSuffix}`;
  }
  const m2 = cleaned.match(/\b(\d{2})\s*[-/]\s*(\d{2})\b/);
  if (m2) {
    const start = 2000 + Number(m2[1]);
    const endSuffix = m2[2].padStart(2, '0');
    return `${start}/${endSuffix}`;
  }
  const singleYear = cleaned.match(/\b(20\d{2})\b/);
  if (singleYear) {
    const start = Number(singleYear[1]);
    return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
  }
  return null;
}

function fiscalYearSortNum(fy: string): number {
  const m = fy.match(/(20\d{2})/);
  return m ? Number(m[1]) : 0;
}

function annualMultForQuarter(q: string): number {
  const up = q.toUpperCase();
  if (up === 'Q1') return 4;
  if (up === 'Q2') return 2;
  if (up === 'Q3') return 4 / 3;
  return 1;
}

function formatDateRangeLabel(dates: string[] | undefined): string | null {
  if (!dates || dates.length === 0) return null;
  if (dates.length === 1) return dates[0];
  return `${dates[0]} to ${dates[dates.length - 1]}`;
}

interface SectorAggregateStats {
  sector: string;
  companyCount: number;
  companiesWithFundamentals: number;
  avgEps: number | null;
  avgPe: number | null;
  avgPb: number | null;
  avgPeg: number | null;
  avgRoePct: number | null;
  avgNetMarginPct: number | null;
  avgDividendYieldPct: number | null;
}

interface RankedPeerEntry {
  symbol: string;
  master: MasterScreenerRow;
  compositeScore: number;
  rank: number;
}

export interface DecisionDashboardContext {
  tradingDate: string;
  lookbackDays: number;
  marketStore: MarketStore;
  floorSheetStore?: FloorSheetStore;
  masterMap: Map<string, MasterScreenerRow>;
  nDayBySymbol: Map<string, NDayFloorsheetSymbolIntel>;
  ledgerBySymbol: Map<string, CompanyLedgerFile>;
  kbCompanyMap: Map<string, CompanyKnowledgeBaseEntry>;
  kbDivActionsBySymbol: Map<string, CorporateActionRecord[]>;
  phase5Archive?: Phase5ArchiveStore;
  sectorStatsBySector: Map<string, SectorAggregateStats>;
  rankedPeersBySector: Map<string, RankedPeerEntry[]>;
  sectorTotalCounts: Map<string, number>;
  dashboardMemo: Map<string, StockDecisionDashboard>;
  dividendHistoryMemo: Map<string, StockDecisionDashboard['fundamentalPerformance']['dividendHistory3Y']>;
}

function computePegForRow(row: MasterScreenerRow): {
  pegRatio: number | null;
  growthBasisPct: number | null;
  basisNote: string;
} {
  const pe =
    row.valuation.pe !== null && row.valuation.pe > 0 && row.valuation.pe <= 200
      ? row.valuation.pe
      : row.earnings.eps !== null && row.earnings.eps > 0 && row.ltp !== null && row.ltp > 0
        ? round2(row.ltp / row.earnings.eps)
        : null;

  const growthCandidates: Array<{ label: string; val: number | null }> = [
    { label: '3Y EPS CAGR', val: row.earnings.epsCagr3yPct },
    { label: 'YoY EPS Growth', val: row.earnings.epsYoyPct },
    { label: 'YoY Net Profit Growth', val: row.earnings.netProfitYoyPct },
  ];
  const chosen = growthCandidates.find((g) => g.val !== null && Number.isFinite(g.val));

  if (pe === null) {
    return {
      pegRatio: null,
      growthBasisPct: chosen?.val ?? null,
      basisNote: 'Positive TTM P/E unavailable (missing or negative EPS).',
    };
  }
  if (!chosen || chosen.val === null) {
    return {
      pegRatio: null,
      growthBasisPct: null,
      basisNote: 'Historical EPS growth rate unavailable — PEG cannot be computed.',
    };
  }
  if (chosen.val <= 0.5) {
    return {
      pegRatio: null,
      growthBasisPct: round2(chosen.val),
      basisNote: `${chosen.label} is ${chosen.val.toFixed(1)}% (non-positive/near-zero) — PEG N/A.`,
    };
  }
  return {
    pegRatio: round2(pe / chosen.val),
    growthBasisPct: round2(chosen.val),
    basisNote: `P/E ${pe.toFixed(1)}x ÷ ${chosen.label} ${chosen.val.toFixed(1)}%`,
  };
}

function computePeerCompositeRankScore(row: MasterScreenerRow): number {
  const fundScore = clip(row.fundamentals.overallScore || 0, 0, 100);
  const roePts =
    row.fundamentals.roePct !== null ? clip(((row.fundamentals.roePct - 4) / 20) * 100, 0, 100) : 45;
  const marginPts =
    row.fundamentals.netMarginPct !== null
      ? clip(((row.fundamentals.netMarginPct - 4) / 28) * 100, 0, 100)
      : 45;
  const profitPts = roePts * 0.65 + marginPts * 0.35;

  const pe = row.valuation.pe;
  const pb = row.valuation.pb;
  const peScore =
    pe !== null && pe > 0 ? clip(100 - Math.max(0, pe - 12) * 2.2, 15, 100) : 35;
  const pbScore =
    pb !== null && pb > 0 ? clip(100 - Math.max(0, pb - 1.2) * 22, 15, 100) : 45;
  const mosPts =
    row.valuation.marginOfSafetyPct !== null
      ? clip(50 + row.valuation.marginOfSafetyPct * 1.4, 0, 100)
      : 45;
  const valPts = peScore * 0.35 + pbScore * 0.25 + mosPts * 0.4;

  const growthRef = row.earnings.epsYoyPct ?? row.earnings.epsCagr3yPct ?? row.earnings.netProfitYoyPct;
  const growthPts =
    growthRef !== null ? clip(50 + growthRef * 1.1, 0, 100) : clip(row.earnings.earningsMomentumScore || 50, 0, 100);

  return round2(fundScore * 0.4 + profitPts * 0.25 + valPts * 0.2 + growthPts * 0.15);
}

function buildDividendHistoryForSymbol(
  symbol: string,
  ltp: number | null,
  ctx: DecisionDashboardContext
): DecisionDashboardDividendRow[] {
  const sym = symbol.toUpperCase();
  const cached = ctx.dividendHistoryMemo.get(sym);
  if (cached) {
    // Re-compute yield if caller passes a fresher LTP
    return cached.map((item) => ({
      ...item,
      dividendYieldAtLtpPct:
        ltp !== null && ltp > 0 && item.totalPct > 0 ? round2((item.totalPct / ltp) * 100) : item.dividendYieldAtLtpPct,
    }));
  }

  const byFy = new Map<
    string,
    {
      fiscalYear: string;
      bonusPct: number;
      cashPct: number;
      bookClosureDate: string | null;
      headline: string;
      source: string;
      score: number;
    }
  >();

  const considerEntry = (opts: {
    rawFy: string | null;
    bonusPct: number | null;
    cashPct: number | null;
    bookClose: string | null;
    headline: string;
    source: string;
    actionType: string;
  }) => {
    const bonus = opts.bonusPct !== null && Number.isFinite(opts.bonusPct) ? Math.max(0, round2(opts.bonusPct)) : 0;
    const cash = opts.cashPct !== null && Number.isFinite(opts.cashPct) ? Math.max(0, round2(opts.cashPct)) : 0;
    const isDivAction = opts.actionType === 'Dividend' || opts.actionType === 'Bonus Share';
    if (!isDivAction && bonus === 0 && cash === 0) return;
    if (bonus === 0 && cash === 0) return;
    const fy = normalizeFiscalYearLabel(opts.rawFy) ?? normalizeFiscalYearLabel(opts.headline);
    if (!fy) return;

    const qualityScore = (bonus > 0 ? 1 : 0) + (cash > 0 ? 1 : 0) + (opts.bookClose ? 1 : 0);
    const prev = byFy.get(fy);
    if (!prev) {
      byFy.set(fy, {
        fiscalYear: fy,
        bonusPct: bonus,
        cashPct: cash,
        bookClosureDate: opts.bookClose,
        headline: opts.headline,
        source: opts.source,
        score: qualityScore,
      });
    } else {
      // Merge complementary bonus/cash disclosures within the same fiscal year conservatively
      const nextBonus = Math.max(prev.bonusPct, bonus);
      const nextCash = Math.max(prev.cashPct, cash);
      byFy.set(fy, {
        fiscalYear: fy,
        bonusPct: nextBonus,
        cashPct: nextCash,
        bookClosureDate: prev.bookClosureDate ?? opts.bookClose,
        headline: qualityScore > prev.score ? opts.headline : prev.headline,
        source: prev.source.includes(opts.source) ? prev.source : `${prev.source} + ${opts.source}`,
        score: Math.max(prev.score, qualityScore),
      });
    }
  };

  for (const act of ctx.kbDivActionsBySymbol.get(sym) ?? []) {
    considerEntry({
      rawFy: act.fiscalYear,
      bonusPct: act.bonusPct,
      cashPct: act.cashPct,
      bookClose: act.bookClosureDate ?? act.exDate ?? act.agmDate,
      headline: act.headline,
      source: act.sourceLabel || 'Regulatory KB',
      actionType: act.actionType,
    });
  }

  if (ctx.phase5Archive) {
    try {
      const p5Acts: Phase5CorporateActionRecord[] = ctx.phase5Archive.getCompanyCorporateActions(sym);
      for (const act of p5Acts) {
        considerEntry({
          rawFy: act.fiscalYear,
          bonusPct: act.bonusPct,
          cashPct: act.cashPct,
          bookClose: act.bookClosureDateAd ?? act.meetingDateAd ?? act.announcedDateAd,
          headline: act.headline,
          source: act.sourcePortal ? `Phase5 (${act.sourcePortal})` : 'Phase5 Archive',
          actionType: act.actionType,
        });
      }
    } catch {
      // non-fatal
    }
  }

  const sorted = Array.from(byFy.values())
    .sort((a, b) => fiscalYearSortNum(b.fiscalYear) - fiscalYearSortNum(a.fiscalYear))
    .slice(0, 3)
    .map((d) => {
      const totalPct = round2(d.bonusPct + d.cashPct);
      return {
        fiscalYear: d.fiscalYear,
        bonusPct: d.bonusPct,
        cashPct: d.cashPct,
        totalPct,
        bookClosureDate: d.bookClosureDate,
        dividendYieldAtLtpPct:
          ltp !== null && ltp > 0 && totalPct > 0 ? round2((totalPct / ltp) * 100) : null,
        headline: d.headline,
        source: d.source,
      };
    });

  ctx.dividendHistoryMemo.set(sym, sorted);
  return sorted;
}

function buildHistoricalEps3Y(
  symbol: string,
  ledger: CompanyLedgerFile | undefined,
  phase5Statements: Phase5FinancialStatement[]
): DecisionDashboardHistoricalEpsRow[] {
  const byFy = new Map<
    string,
    {
      fiscalYear: string;
      periodLabel: string;
      basis: DecisionDashboardHistoricalEpsRow['basis'];
      publicationDate: string | null;
      eps: number | null;
      netProfitCr: number | null;
      bvps: number | null;
      roePct: number | null;
      priority: number;
    }
  >();

  if (ledger && ledger.records.length > 0) {
    for (const rec of ledger.records) {
      const fy = normalizeFiscalYearLabel(rec.fiscalYear) ?? rec.fiscalYear;
      const q = String(rec.quarter || '').toUpperCase();
      const epsVal = rec.metrics.eps.value;
      const npVal = rec.metrics.netProfit.value !== null ? round2(rec.metrics.netProfit.value / 1e7) : null;
      const bvpsVal = rec.metrics.bvps.value;
      const roeVal = rec.metrics.roePct.value;
      if (epsVal === null && npVal === null && bvpsVal === null) continue;

      const isAnnual = q === 'ANNUAL';
      const isQ4 = q === 'Q4';
      const priority = isAnnual ? 30 : isQ4 ? 20 : q === 'Q3' ? 13 : q === 'Q2' ? 12 : 11;
      const basis: DecisionDashboardHistoricalEpsRow['basis'] = isAnnual
        ? 'Audited Annual'
        : isQ4
          ? 'Q4 Full-Year'
          : 'Latest FY Quarter';

      const prev = byFy.get(fy);
      if (!prev || priority > prev.priority) {
        byFy.set(fy, {
          fiscalYear: fy,
          periodLabel: rec.periodLabel,
          basis,
          publicationDate: rec.publicationDate ?? rec.collectionDate ?? null,
          eps: epsVal !== null ? round2(epsVal) : null,
          netProfitCr: npVal,
          bvps: bvpsVal !== null ? round2(bvpsVal) : null,
          roePct: roeVal !== null ? round2(roeVal) : null,
          priority,
        });
      }
    }
  }

  for (const st of phase5Statements) {
    const fy = normalizeFiscalYearLabel(st.fiscalYear) ?? st.fiscalYear;
    const q = String(st.quarter || '').toUpperCase();
    const m = st.metricsJson || {};
    const epsVal = typeof m.eps === 'number' && Number.isFinite(m.eps) ? round2(m.eps) : null;
    const npRaw = typeof m.netProfit === 'number' && Number.isFinite(m.netProfit) ? m.netProfit : null;
    const npVal = npRaw !== null ? round2(npRaw / 1e7) : null;
    const bvpsVal = typeof m.bvps === 'number' && Number.isFinite(m.bvps) ? round2(m.bvps) : null;
    const roeVal = typeof m.roePct === 'number' && Number.isFinite(m.roePct) ? round2(m.roePct) : null;
    if (epsVal === null && npVal === null) continue;
    const isAnnual = q === 'ANNUAL';
    const isQ4 = q === 'Q4';
    const priority = isAnnual ? 29 : isQ4 ? 19 : q === 'Q3' ? 10 : 8;
    const basis: DecisionDashboardHistoricalEpsRow['basis'] = isAnnual
      ? 'Audited Annual'
      : isQ4
        ? 'Q4 Full-Year'
        : 'Latest FY Quarter';
    const prev = byFy.get(fy);
    if (!prev || priority > prev.priority) {
      byFy.set(fy, {
        fiscalYear: fy,
        periodLabel: st.periodLabel || `${fy} ${q}`,
        basis,
        publicationDate: st.publicationDate ?? null,
        eps: epsVal,
        netProfitCr: npVal,
        bvps: bvpsVal,
        roePct: roeVal,
        priority,
      });
    }
  }

  return Array.from(byFy.values())
    .sort((a, b) => fiscalYearSortNum(b.fiscalYear) - fiscalYearSortNum(a.fiscalYear))
    .slice(0, 3)
    .map(({ priority: _p, ...rest }) => rest);
}

function buildExpectedDividendEstimate(params: {
  hasFinancialData: boolean;
  epsTtm: number | null;
  roePct: number | null;
  reserveToCapitalRatio: number | null;
  dividendHistory3Y: DecisionDashboardDividendRow[];
  ltp: number;
  historicalEps3Y: DecisionDashboardHistoricalEpsRow[];
}): StockDecisionDashboard['valuationInsights']['expectedDividend'] {
  const {
    hasFinancialData,
    epsTtm,
    roePct,
    reserveToCapitalRatio,
    dividendHistory3Y,
    ltp,
    historicalEps3Y,
  } = params;

  if (!hasFinancialData || epsTtm === null) {
    return {
      expectedTotalPct: null,
      expectedCashPct: null,
      expectedBonusPct: null,
      estimatedYieldAtLtpPct: null,
      payoutRatioBasisPct: null,
      earningsCoverageRatio: null,
      confidence: 'Insufficient Data',
      basisNote: 'Expected dividend requires verified EPS and financial statements.',
      insufficientReason: 'Current fiscal-year EPS & financial filings are unavailable.',
    };
  }

  if (epsTtm <= 0) {
    return {
      expectedTotalPct: 0,
      expectedCashPct: 0,
      expectedBonusPct: 0,
      estimatedYieldAtLtpPct: 0,
      payoutRatioBasisPct: 0,
      earningsCoverageRatio: 0,
      confidence: 'Low',
      basisNote: `Trailing EPS is negative/zero (Rs ${epsTtm.toFixed(2)}), leaving no earnings capacity for a current-FY dividend.`,
      insufficientReason: null,
    };
  }

  const histWithEps: Array<{ payoutPct: number; cashShare: number }> = [];
  for (const div of dividendHistory3Y) {
    if (div.totalPct <= 0) continue;
    const matchEps =
      historicalEps3Y.find((h) => h.fiscalYear === div.fiscalYear && h.eps !== null && h.eps > 0)?.eps ??
      epsTtm;
    if (matchEps && matchEps > 0) {
      const ratio = clip((div.totalPct / matchEps) * 100, 12, 90);
      histWithEps.push({
        payoutPct: ratio,
        cashShare: div.totalPct > 0 ? div.cashPct / div.totalPct : 0.4,
      });
    }
  }

  // If neither historical dividends nor reserve/profitability capacity exists, stay honest
  if (histWithEps.length === 0 && roePct === null && reserveToCapitalRatio === null) {
    return {
      expectedTotalPct: null,
      expectedCashPct: null,
      expectedBonusPct: null,
      estimatedYieldAtLtpPct: null,
      payoutRatioBasisPct: null,
      earningsCoverageRatio: null,
      confidence: 'Insufficient Data',
      basisNote: 'Insufficient payout history and capital-reserve metrics for reliable dividend projection.',
      insufficientReason: 'No historical dividend payout ratio or reserve-to-capital ratio recorded.',
    };
  }

  const resCushion = reserveToCapitalRatio ?? (roePct !== null && roePct >= 14 ? 0.55 : 0.3);
  const structuralPayoutPct =
    roePct !== null && roePct >= 16 && resCushion >= 0.45
      ? 60
      : roePct !== null && roePct >= 11 && resCushion >= 0.25
        ? 50
        : 38;

  const medianHistPayout = median(histWithEps.map((h) => h.payoutPct));
  const avgCashShare =
    histWithEps.length > 0
      ? histWithEps.reduce((s, h) => s + h.cashShare, 0) / histWithEps.length
      : 0.35;

  const blendedPayoutPct =
    medianHistPayout !== null
      ? round1(medianHistPayout * 0.65 + structuralPayoutPct * 0.35)
      : structuralPayoutPct;

  const expectedTotalPct = round1(Math.max(0, (epsTtm * blendedPayoutPct) / 100));
  const expectedCashPct = round1(expectedTotalPct * avgCashShare);
  const expectedBonusPct = round1(Math.max(0, expectedTotalPct - expectedCashPct));
  const estimatedYieldAtLtpPct = ltp > 0 ? round2((expectedTotalPct / ltp) * 100) : null;
  const earningsCoverageRatio = expectedTotalPct > 0 ? round2(epsTtm / expectedTotalPct) : null;

  const confidence: StockDecisionDashboard['valuationInsights']['expectedDividend']['confidence'] =
    histWithEps.length >= 2
      ? 'High'
      : histWithEps.length === 1 || (roePct !== null && reserveToCapitalRatio !== null)
        ? 'Moderate'
        : 'Low';

  const basisNote =
    histWithEps.length > 0
      ? `Projects ${blendedPayoutPct.toFixed(0)}% payout on TTM EPS Rs ${epsTtm.toFixed(2)} (blending ${histWithEps.length}Y median payout ${medianHistPayout!.toFixed(0)}% with ${resCushion.toFixed(2)}x reserves).`
      : `Conservative ${blendedPayoutPct.toFixed(0)}% structural payout on TTM EPS Rs ${epsTtm.toFixed(2)} using ROE ${roePct?.toFixed(1) ?? '—'}% & ${resCushion.toFixed(2)}x reserve cushion (no prior dividend row cached).`;

  return {
    expectedTotalPct,
    expectedCashPct,
    expectedBonusPct,
    estimatedYieldAtLtpPct,
    payoutRatioBasisPct: blendedPayoutPct,
    earningsCoverageRatio,
    confidence,
    basisNote,
    insufficientReason: null,
  };
}

function buildDeepAndFairValues(params: {
  hasFinancialData: boolean;
  ltp: number;
  epsTtm: number | null;
  bvps: number | null;
  roePct: number | null;
  compositeFairValue: number | null;
  growthPct: number | null;
}): {
  deepValue: number | null;
  deepValueBasis: string | null;
  fairValue: number | null;
  fairValueBasis: string | null;
  upsideToFairValuePct: number | null;
  upsideToDeepValuePct: number | null;
  valuationStatus: StockDecisionDashboard['valuationInsights']['valuationStatus'];
  insufficiencyReason: string | null;
} {
  const { hasFinancialData, ltp, epsTtm, bvps, roePct, compositeFairValue, growthPct } = params;

  if (!hasFinancialData || (epsTtm === null && bvps === null)) {
    return {
      deepValue: null,
      deepValueBasis: null,
      fairValue: null,
      fairValueBasis: null,
      upsideToFairValuePct: null,
      upsideToDeepValuePct: null,
      valuationStatus: 'Insufficient Data',
      insufficiencyReason: 'Missing verified EPS and Book Value/Share (BVPS) statements.',
    };
  }

  let fairValue = compositeFairValue !== null && compositeFairValue > 0 ? round1(compositeFairValue) : null;
  let fairValueBasis =
    fairValue !== null ? 'Multi-model weighted Fair Value (Justified P/B, EPV, Graham, Compounder & Peer)' : null;

  if (fairValue === null) {
    const fairModels: number[] = [];
    if (epsTtm !== null && epsTtm > 0) {
      const gBound = clip(growthPct ?? 7, 3, 18);
      fairModels.push(epsTtm * (8.5 + 1.2 * gBound) * 0.85);
      fairModels.push(epsTtm / 0.115);
    }
    if (bvps !== null && bvps > 0) {
      const roeAdj = roePct !== null ? clip(roePct / 12.5, 0.7, 2.2) : 1.0;
      fairModels.push(bvps * roeAdj);
    }
    if (fairModels.length > 0) {
      fairValue = round1(fairModels.reduce((s, v) => s + v, 0) / fairModels.length);
      fairValueBasis = 'Intrinsic blend from verified EPS, growth & ROE-adjusted BVPS';
    }
  }

  if (fairValue === null && epsTtm !== null && epsTtm <= 0 && (bvps === null || bvps <= 0)) {
    return {
      deepValue: null,
      deepValueBasis: null,
      fairValue: null,
      fairValueBasis: null,
      upsideToFairValuePct: null,
      upsideToDeepValuePct: null,
      valuationStatus: 'Insufficient Data',
      insufficiencyReason: `Negative EPS (Rs ${epsTtm.toFixed(2)}) and no positive Book Value floor preclude fair-value estimation.`,
    };
  }

  // Deep Value: conservative intrinsic floor
  const conservativeAnchors: Array<{ label: string; value: number }> = [];
  if (epsTtm !== null && epsTtm > 0) {
    // Zero-growth conservative EPV at 14.5% hurdle
    conservativeAnchors.push({ label: 'EPV (14.5% hurdle)', value: epsTtm / 0.145 });
    if (bvps !== null && bvps > 0) {
      // Conservative 15x Graham floor (vs classic 22.5x)
      conservativeAnchors.push({ label: 'Conservative Graham (15x)', value: Math.sqrt(15 * epsTtm * bvps) });
    }
  }
  if (bvps !== null && bvps > 0) {
    const bookMult =
      roePct !== null && roePct >= 14 ? 1.0 : roePct !== null && roePct >= 9 ? 0.85 : 0.7;
    conservativeAnchors.push({ label: `${bookMult.toFixed(2)}x BVPS floor`, value: bvps * bookMult });
  }

  let deepValue: number | null = null;
  let deepValueBasis: string | null = null;
  if (conservativeAnchors.length > 0) {
    let rawDeep = conservativeAnchors.reduce((s, a) => s + a.value, 0) / conservativeAnchors.length;
    if (fairValue !== null && rawDeep > fairValue * 0.84) {
      rawDeep = fairValue * 0.78;
    }
    deepValue = round1(Math.max(1, rawDeep));
    deepValueBasis = conservativeAnchors.map((a) => a.label).join(' + ');
  } else if (fairValue !== null) {
    deepValue = round1(fairValue * 0.75);
    deepValueBasis = '25% margin-of-safety haircut to Fair Value';
  }

  const upsideToFairValuePct =
    fairValue !== null && ltp > 0 ? round1(((fairValue - ltp) / ltp) * 100) : null;
  const upsideToDeepValuePct =
    deepValue !== null && ltp > 0 ? round1(((deepValue - ltp) / ltp) * 100) : null;

  let valuationStatus: StockDecisionDashboard['valuationInsights']['valuationStatus'] = 'Insufficient Data';
  if (upsideToFairValuePct !== null) {
    if (upsideToFairValuePct >= 15 || (deepValue !== null && ltp <= deepValue * 1.03)) {
      valuationStatus = 'Undervalued';
    } else if (upsideToFairValuePct <= -15) {
      valuationStatus = 'Overvalued';
    } else {
      valuationStatus = 'Fairly Valued';
    }
  }

  return {
    deepValue,
    deepValueBasis,
    fairValue,
    fairValueBasis,
    upsideToFairValuePct,
    upsideToDeepValuePct,
    valuationStatus,
    insufficiencyReason:
      valuationStatus === 'Insufficient Data'
        ? 'Insufficient verified earnings/equity metrics to price Fair Value.'
        : null,
  };
}

export function createDecisionDashboardContext(params: {
  tradingDate: string;
  lookbackDays: number;
  marketStore: MarketStore;
  floorSheetStore?: FloorSheetStore;
  masterScreener: MasterScreenerResponse;
  nDayBySymbol: Map<string, NDayFloorsheetSymbolIntel>;
  fundamentalVault?: FundamentalVault;
  regulatoryKb?: RegulatoryKnowledgeBase;
  phase5Archive?: Phase5ArchiveStore;
}): DecisionDashboardContext {
  const masterMap = new Map<string, MasterScreenerRow>();
  for (const r of params.masterScreener.rows) {
    masterMap.set(r.symbol.toUpperCase(), r);
  }

  const ledgerBySymbol = new Map<string, CompanyLedgerFile>();
  if (params.fundamentalVault) {
    try {
      for (const ledger of params.fundamentalVault.getAllLedgers()) {
        ledgerBySymbol.set(ledger.symbol.toUpperCase(), ledger);
      }
    } catch {
      // non-fatal
    }
  }

  const kbCompanyMap = new Map<string, CompanyKnowledgeBaseEntry>();
  const kbDivActionsBySymbol = new Map<string, CorporateActionRecord[]>();
  if (params.regulatoryKb) {
    try {
      const kbData = params.regulatoryKb.queryKnowledgeBase();
      for (const co of kbData.companies) {
        kbCompanyMap.set(co.symbol.toUpperCase(), co);
      }
      for (const act of kbData.corporateActions) {
        const sym = act.symbol.toUpperCase();
        const arr = kbDivActionsBySymbol.get(sym) ?? [];
        arr.push(act);
        kbDivActionsBySymbol.set(sym, arr);
      }
    } catch {
      // non-fatal
    }
  }

  // Group all masterScreener rows by sector for industry averages & rankings
  const rowsBySector = new Map<string, MasterScreenerRow[]>();
  for (const row of params.masterScreener.rows) {
    const sec = row.sector || 'Others';
    const arr = rowsBySector.get(sec) ?? [];
    arr.push(row);
    rowsBySector.set(sec, arr);
  }

  const sectorStatsBySector = new Map<string, SectorAggregateStats>();
  const rankedPeersBySector = new Map<string, RankedPeerEntry[]>();
  const sectorTotalCounts = new Map<string, number>();

  for (const [sector, rows] of rowsBySector.entries()) {
    sectorTotalCounts.set(sector, rows.length);
    const withFund = rows.filter((r) => r.hasFundamentalData);

    const epsVals = withFund.map((r) => r.earnings.eps).filter((v): v is number => v !== null && Math.abs(v) <= 500);
    const peVals = withFund.map((r) => r.valuation.pe).filter((v): v is number => v !== null && v > 0 && v <= 150);
    const pbVals = withFund.map((r) => r.valuation.pb).filter((v): v is number => v !== null && v > 0 && v <= 30);
    const pegVals = withFund
      .map((r) => computePegForRow(r).pegRatio)
      .filter((v): v is number => v !== null && v > 0 && v <= 15);
    const roeVals = withFund
      .map((r) => r.fundamentals.roePct)
      .filter((v): v is number => v !== null && v > -50 && v <= 100);
    const marginVals = withFund
      .map((r) => r.fundamentals.netMarginPct)
      .filter((v): v is number => v !== null && v > -100 && v <= 100);

    const rankedRaw = withFund
      .map((row) => ({
        symbol: row.symbol.toUpperCase(),
        master: row,
        compositeScore: computePeerCompositeRankScore(row),
      }))
      .sort(
        (a, b) =>
          b.compositeScore - a.compositeScore ||
          b.master.fundamentals.overallScore - a.master.fundamentals.overallScore ||
          a.symbol.localeCompare(b.symbol)
      );

    rankedPeersBySector.set(
      sector,
      rankedRaw.map((item, idx) => ({ ...item, rank: idx + 1 }))
    );

    sectorStatsBySector.set(sector, {
      sector,
      companyCount: rows.length,
      companiesWithFundamentals: withFund.length,
      avgEps: mean(epsVals),
      avgPe: mean(peVals),
      avgPb: mean(pbVals),
      avgPeg: mean(pegVals),
      avgRoePct: mean(roeVals),
      avgNetMarginPct: mean(marginVals),
      avgDividendYieldPct: null, // populated when sector peers have dividend history
    });
  }

  return {
    tradingDate: params.tradingDate,
    lookbackDays: params.lookbackDays,
    marketStore: params.marketStore,
    floorSheetStore: params.floorSheetStore,
    masterMap,
    nDayBySymbol: params.nDayBySymbol,
    ledgerBySymbol,
    kbCompanyMap,
    kbDivActionsBySymbol,
    phase5Archive: params.phase5Archive,
    sectorStatsBySector,
    rankedPeersBySector,
    sectorTotalCounts,
    dashboardMemo: new Map(),
    dividendHistoryMemo: new Map(),
  };
}

export function buildStockDecisionDashboard(
  params: {
    symbol: string;
    sector: string;
    companyName: string;
    ltp: number;
    liveTurnoverCr: number;
    liveVolume: number;
    methodId?: TradeDeskMethodId;
    setupLabel?: string;
    strategyMatches?: StrategyScannerId[];
    planEntry?: number;
    planStopLoss?: number;
    planTarget1?: number;
  },
  ctx: DecisionDashboardContext
): StockDecisionDashboard {
  const sym = params.symbol.toUpperCase();
  const memoKey = `${sym}|${params.methodId ?? 'default'}|${params.setupLabel ?? ''}`;
  const cached = ctx.dashboardMemo.get(memoKey);
  if (cached) return cached;

  const master = ctx.masterMap.get(sym);
  const nd = ctx.nDayBySymbol.get(sym);
  const ledger = ctx.ledgerBySymbol.get(sym);

  // -------------------------------------------------------------------------
  // 1. Trading Volume & Broker Analysis (Last N Trading Days)
  // -------------------------------------------------------------------------
  const sessions = ctx.marketStore.getSymbolHistory(sym, ctx.tradingDate, ctx.lookbackDays);
  const eodTotalVolume = sessions.reduce((s, r) => s + (r.volume || 0), 0);
  const eodTotalTurnoverCr = round2(sessions.reduce((s, r) => s + (r.turnover || 0), 0) / 1e7);
  const marketDaysCount = sessions.length;
  const eodRangeLabel =
    sessions.length > 0
      ? sessions.length === 1
        ? sessions[0].date
        : `${sessions[0].date} to ${sessions[sessions.length - 1].date}`
      : null;

  const fsSessions = nd?.sessionsPresent ?? 0;
  const totalVolumeShares = nd && nd.totalVolume > 0 ? nd.totalVolume : eodTotalVolume || params.liveVolume;
  const totalTurnoverCr =
    nd && nd.totalTurnoverCr > 0
      ? round2(nd.totalTurnoverCr)
      : eodTotalTurnoverCr > 0
        ? eodTotalTurnoverCr
        : round2(params.liveTurnoverCr);
  const effectiveSessions = fsSessions > 0 ? fsSessions : Math.max(1, marketDaysCount);
  const avgDailyVolumeShares = Math.round(totalVolumeShares / effectiveSessions);
  const avgDailyTurnoverCr = round2(totalTurnoverCr / effectiveSessions);
  const dateRangeLabel = formatDateRangeLabel(nd?.datesUsed) ?? eodRangeLabel ?? ctx.tradingDate;

  const rawBrokers = nd?.brokerVolumeLedger ?? nd?.brokerNetLedger ?? [];
  const brokers: DecisionDashboardBrokerRow[] = rawBrokers.map((b) => {
    const totalVol = b.buyQty + b.sellQty;
    const totalValCr = round2(b.buyValueCr + b.sellValueCr);
    // Double-sided share: broker turnover share across total market buy+sell volume (2 * totalVolume) or max side vs totalVolume
    const shareOfVol =
      totalVolumeShares > 0 ? round2(((totalVol / 2) / totalVolumeShares) * 100) : b.sharePct;
    const stance: DecisionDashboardBrokerRow['stance'] =
      b.netQty > 0 && b.buyQty >= b.sellQty * 1.15
        ? 'Accumulating'
        : b.netQty < 0 && b.sellQty >= b.buyQty * 1.15
          ? 'Distributing'
          : 'Two-Way';
    return {
      brokerId: b.brokerId,
      totalVolumeShares: totalVol,
      totalValueCr: totalValCr,
      buyQty: b.buyQty,
      sellQty: b.sellQty,
      netQty: b.netQty,
      buyValueCr: b.buyValueCr,
      sellValueCr: b.sellValueCr,
      netValueCr: b.netValueCr,
      avgBuyRate: b.avgBuyRate,
      avgSellRate: b.avgSellRate,
      buyDays: b.buyDays,
      sellDays: b.sellDays,
      netBuyDays: b.netBuyDays,
      shareOfTotalVolPct: shareOfVol,
      pctOfFloatedShares: b.pctOfFloatedShares,
      stance,
    };
  });

  const netAccumulatedShares = nd?.topAccumTotalNetShares ?? 0;
  const netAccumulatedCr = nd?.netTop5FlowCr ?? 0;
  const avgNas = nd?.avgNas ?? null;
  const avgDrs = nd?.avgDrs ?? null;
  const top3BuyerSharePct = nd?.top3BuyerConcentrationPct ?? null;
  const top3SellerSharePct = nd?.top3SellerConcentrationPct ?? null;

  let netFlowTrend: StockDecisionDashboard['volumeBrokerAnalysis']['netFlowTrend'] =
    'Insufficient Floorsheet Data';
  if (nd && fsSessions > 0) {
    if (nd.stealthDistributionWarning || ((avgNas ?? 0) <= -20 && netAccumulatedCr < -0.1)) {
      netFlowTrend = 'Heavy Distribution';
    } else if ((avgNas ?? 0) <= -8 || netAccumulatedCr < -0.15) {
      netFlowTrend = 'Moderate Distribution';
    } else if ((avgNas ?? 0) >= 22 && netAccumulatedCr > 0.2) {
      netFlowTrend = 'Strong Net Accumulation';
    } else if ((avgNas ?? 0) >= 8 || netAccumulatedCr > 0.08) {
      netFlowTrend = 'Moderate Accumulation';
    } else {
      netFlowTrend = 'Balanced Two-Way';
    }
  }

  const trendSummary =
    nd && fsSessions > 0
      ? nd.explanation
      : marketDaysCount > 0
        ? `Market EOD total volume ${totalVolumeShares.toLocaleString()} shares across ${marketDaysCount} sessions; floorsheet contract breakdown unavailable for this window.`
        : 'Limited trading history available for this lookback window.';

  // -------------------------------------------------------------------------
  // 2. Fundamental Financial Performance
  // -------------------------------------------------------------------------
  const latestRec: QuarterlyStatementRecord | null = ledger?.records[0] ?? null;
  const phase5Statements: Phase5FinancialStatement[] = ctx.phase5Archive
    ? (() => {
        try {
          return ctx.phase5Archive.getCompanyFinancialStatements(sym);
        } catch {
          return [];
        }
      })()
    : [];

  const hasFinancialData = Boolean(
    master?.hasFundamentalData || latestRec || phase5Statements.length > 0
  );

  const asOfPeriod = latestRec?.periodLabel ?? master?.annualPeriodLabel ?? phase5Statements[0]?.periodLabel ?? null;
  const publicationDate =
    latestRec?.publicationDate ??
    latestRec?.collectionDate ??
    phase5Statements[0]?.publicationDate ??
    null;
  const dataSource = latestRec?.dataSource ?? (phase5Statements[0]?.sourcePortal ? `Phase5 (${phase5Statements[0].sourcePortal})` : master?.hasFundamentalData ? 'Screener Cache' : null);

  const epsTtm =
    latestRec?.metrics.eps.value ??
    master?.earnings.eps ??
    (typeof phase5Statements[0]?.metricsJson?.eps === 'number'
      ? round2(phase5Statements[0].metricsJson.eps)
      : null);

  const latestQuarterCode = String(latestRec?.quarter ?? phase5Statements[0]?.quarter ?? 'Q4').toUpperCase();
  const mult = annualMultForQuarter(latestQuarterCode);
  const isTrailingAnnualized = latestQuarterCode !== 'Q4' && latestQuarterCode !== 'ANNUAL';
  const epsLatestQuarter =
    epsTtm !== null ? round2(epsTtm / mult) : null;
  const epsLatestQuarterLabel = latestRec
    ? isTrailingAnnualized
      ? `${latestRec.periodLabel} YTD Unannualized`
      : `${latestRec.periodLabel} Full-Year`
    : asOfPeriod;

  const ltp = params.ltp > 0 ? params.ltp : master?.ltp ?? 0;
  const peRatio =
    epsTtm !== null && epsTtm > 0 && ltp > 0
      ? round2(ltp / epsTtm)
      : master?.valuation.pe !== null && master?.valuation.pe !== undefined
        ? round2(master.valuation.pe)
        : null;
  const peLatestQuarter =
    epsLatestQuarter !== null && epsLatestQuarter > 0 && ltp > 0
      ? round2(ltp / epsLatestQuarter)
      : null;

  const bvps =
    latestRec?.metrics.bvps.value ??
    master?.earnings.bvps ??
    (typeof phase5Statements[0]?.metricsJson?.bvps === 'number'
      ? round2(phase5Statements[0].metricsJson.bvps)
      : null);
  const pbRatio =
    bvps !== null && bvps > 0 && ltp > 0
      ? round2(ltp / bvps)
      : master?.valuation.pb !== null && master?.valuation.pb !== undefined
        ? round2(master.valuation.pb)
        : null;

  const roePct =
    latestRec?.metrics.roePct.value !== null && latestRec?.metrics.roePct.value !== undefined
      ? round2(latestRec.metrics.roePct.value)
      : master?.fundamentals.roePct ?? null;
  const roaPct =
    latestRec?.metrics.roaPct.value !== null && latestRec?.metrics.roaPct.value !== undefined
      ? round2(latestRec.metrics.roaPct.value)
      : null;
  const netMarginPct =
    latestRec?.metrics.netProfitMarginPct.value !== null && latestRec?.metrics.netProfitMarginPct.value !== undefined
      ? round2(latestRec.metrics.netProfitMarginPct.value)
      : master?.fundamentals.netMarginPct ?? null;

  // Latest Quarter YoY Comparison from FundamentalVault records (same quarter 1Y earlier)
  let latestQuarterYoY: StockDecisionDashboard['fundamentalPerformance']['latestQuarterYoY'] = null;
  if (latestRec && ledger && ledger.records.length > 1) {
    const targetSortYear = latestRec.sortKey - 10; // exact same quarter in previous fiscal year (sortKey = startYear*10 + qNum)
    const priorRec =
      ledger.records.find((r) => r.sortKey === targetSortYear) ??
      ledger.records.find(
        (r) => r.fiscalYear !== latestRec.fiscalYear && r.quarter === latestRec.quarter
      ) ??
      ledger.records[1];

    if (priorRec) {
      const epsCur = latestRec.metrics.eps.value !== null ? round2(latestRec.metrics.eps.value) : null;
      const epsPri = priorRec.metrics.eps.value !== null ? round2(priorRec.metrics.eps.value) : null;
      const npCur =
        latestRec.metrics.netProfit.value !== null ? round2(latestRec.metrics.netProfit.value / 1e7) : null;
      const npPri =
        priorRec.metrics.netProfit.value !== null ? round2(priorRec.metrics.netProfit.value / 1e7) : null;
      const revCur =
        latestRec.metrics.revenue.value !== null ? round2(latestRec.metrics.revenue.value / 1e7) : null;
      const revPri =
        priorRec.metrics.revenue.value !== null ? round2(priorRec.metrics.revenue.value / 1e7) : null;
      const roeCur = latestRec.metrics.roePct.value !== null ? round2(latestRec.metrics.roePct.value) : null;
      const roePri = priorRec.metrics.roePct.value !== null ? round2(priorRec.metrics.roePct.value) : null;

      latestQuarterYoY = {
        currentPeriod: latestRec.periodLabel,
        priorPeriod: priorRec.periodLabel,
        publicationDate: latestRec.publicationDate ?? latestRec.collectionDate ?? null,
        epsCurrent: epsCur,
        epsPrior: epsPri,
        epsGrowthPct: pctDiff(epsCur, epsPri) ?? master?.earnings.epsYoyPct ?? null,
        netProfitCurrentCr: npCur,
        netProfitPriorCr: npPri,
        netProfitGrowthPct: pctDiff(npCur, npPri) ?? master?.earnings.netProfitYoyPct ?? null,
        revenueCurrentCr: revCur,
        revenuePriorCr: revPri,
        revenueGrowthPct: pctDiff(revCur, revPri) ?? master?.earnings.revenueGrowthPct ?? null,
        roeCurrentPct: roeCur,
        roePriorPct: roePri,
        roeDeltaPp: roeCur !== null && roePri !== null ? round2(roeCur - roePri) : null,
      };
    }
  } else if (
    master &&
    (master.earnings.epsYoyPct !== null ||
      master.earnings.netProfitYoyPct !== null ||
      master.earnings.revenueGrowthPct !== null)
  ) {
    latestQuarterYoY = {
      currentPeriod: asOfPeriod,
      priorPeriod: 'Prior Year Comparable',
      publicationDate,
      epsCurrent: epsTtm,
      epsPrior: null,
      epsGrowthPct: master.earnings.epsYoyPct,
      netProfitCurrentCr: null,
      netProfitPriorCr: null,
      netProfitGrowthPct: master.earnings.netProfitYoyPct,
      revenueCurrentCr: null,
      revenuePriorCr: null,
      revenueGrowthPct: master.earnings.revenueGrowthPct,
      roeCurrentPct: roePct,
      roePriorPct: null,
      roeDeltaPp: null,
    };
  }

  const pegCalc = master
    ? computePegForRow({
        ...master,
        earnings: {
          ...master.earnings,
          eps: epsTtm ?? master.earnings.eps,
          epsYoyPct: latestQuarterYoY?.epsGrowthPct ?? master.earnings.epsYoyPct,
          netProfitYoyPct: latestQuarterYoY?.netProfitGrowthPct ?? master.earnings.netProfitYoyPct,
        },
        valuation: {
          ...master.valuation,
          pe: peRatio ?? master.valuation.pe,
        },
      })
    : {
        pegRatio: null,
        growthBasisPct: latestQuarterYoY?.epsGrowthPct ?? null,
        basisNote:
          peRatio !== null &&
          peRatio > 0 &&
          latestQuarterYoY?.epsGrowthPct !== null &&
          latestQuarterYoY?.epsGrowthPct !== undefined &&
          latestQuarterYoY.epsGrowthPct > 0.5
            ? `P/E ${peRatio.toFixed(1)}x ÷ YoY EPS Growth ${latestQuarterYoY.epsGrowthPct.toFixed(1)}%`
            : 'Requires positive P/E and positive EPS growth.',
      };

  const pegRatio =
    pegCalc.pegRatio ??
    (peRatio !== null &&
    peRatio > 0 &&
    pegCalc.growthBasisPct !== null &&
    pegCalc.growthBasisPct > 0.5
      ? round2(peRatio / pegCalc.growthBasisPct)
      : null);

  const historicalEps3Y = buildHistoricalEps3Y(sym, ledger, phase5Statements);
  const dividendHistory3Y = buildDividendHistoryForSymbol(sym, ltp > 0 ? ltp : null, ctx);
  const latestDividendYieldPct = dividendHistory3Y[0]?.dividendYieldAtLtpPct ?? null;

  // -------------------------------------------------------------------------
  // 3. Industry Average & Industry Benchmarking
  // -------------------------------------------------------------------------
  const sector = master?.sector || params.sector || 'Others';
  const sectorStats = ctx.sectorStatsBySector.get(sector) ?? {
    sector,
    companyCount: 1,
    companiesWithFundamentals: hasFinancialData ? 1 : 0,
    avgEps: epsTtm,
    avgPe: peRatio,
    avgPb: pbRatio,
    avgPeg: pegRatio,
    avgRoePct: roePct,
    avgNetMarginPct: netMarginPct,
    avgDividendYieldPct: latestDividendYieldPct,
  };

  const rankedPeers = ctx.rankedPeersBySector.get(sector) ?? [];
  const totalInSector = ctx.sectorTotalCounts.get(sector) ?? Math.max(1, rankedPeers.length);

  // Compute industry average dividend yield lazily across ranked sector peers when available
  const peerDivYields: number[] = [];
  for (const rp of rankedPeers) {
    const peerDivs = buildDividendHistoryForSymbol(rp.symbol, rp.master.ltp, ctx);
    const y = peerDivs[0]?.dividendYieldAtLtpPct;
    if (y !== null && y !== undefined && y > 0 && y < 35) {
      peerDivYields.push(y);
    }
  }
  const industryAvgDividendYieldPct = mean(peerDivYields) ?? sectorStats.avgDividendYieldPct;

  const industryAverage = {
    sector,
    companyCount: sectorStats.companyCount,
    companiesWithFundamentals: sectorStats.companiesWithFundamentals,
    avgEps: sectorStats.avgEps,
    avgPe: sectorStats.avgPe,
    avgPb: sectorStats.avgPb,
    avgPeg: sectorStats.avgPeg,
    avgRoePct: sectorStats.avgRoePct,
    avgNetMarginPct: sectorStats.avgNetMarginPct,
    avgDividendYieldPct: industryAvgDividendYieldPct,
  };

  const buildPeerMetrics = (
    peerRow: MasterScreenerRow | null,
    compositeScore: number,
    fallbackSymbol?: string,
    fallbackName?: string
  ): IndustryBenchmarkPeerMetrics => {
    if (!peerRow) {
      return {
        symbol: fallbackSymbol ?? sym,
        companyName: fallbackName ?? params.companyName,
        ltp: ltp > 0 ? round2(ltp) : null,
        compositeScore,
        eps: epsTtm,
        pe: peRatio,
        pb: pbRatio,
        peg: pegRatio,
        roePct,
        netMarginPct,
        latestDividendYieldPct,
        expectedDividendPct: null,
        fairValue: null,
        upsideToFairValuePct: null,
        asOfPeriod,
      };
    }

    const pSym = peerRow.symbol.toUpperCase();
    const pLtp = peerRow.ltp ?? 0;
    const pLedger = ctx.ledgerBySymbol.get(pSym);
    const pDivs = buildDividendHistoryForSymbol(pSym, pLtp > 0 ? pLtp : null, ctx);
    const pHistEps = buildHistoricalEps3Y(pSym, pLedger, []);
    const pEps = pLedger?.records[0]?.metrics.eps.value ?? peerRow.earnings.eps;
    const pRoe = pLedger?.records[0]?.metrics.roePct.value ?? peerRow.fundamentals.roePct;
    const pExpDiv = buildExpectedDividendEstimate({
      hasFinancialData: peerRow.hasFundamentalData,
      epsTtm: pEps,
      roePct: pRoe,
      reserveToCapitalRatio: peerRow.fundamentals.reserveToCapitalRatio,
      dividendHistory3Y: pDivs,
      ltp: pLtp,
      historicalEps3Y: pHistEps,
    });
    const pVal = buildDeepAndFairValues({
      hasFinancialData: peerRow.hasFundamentalData,
      ltp: pLtp,
      epsTtm: pEps,
      bvps: peerRow.earnings.bvps,
      roePct: pRoe,
      compositeFairValue: peerRow.valuation.compositeFairValue,
      growthPct: peerRow.earnings.epsCagr3yPct ?? peerRow.earnings.epsYoyPct,
    });
    const pPeg = computePegForRow(peerRow).pegRatio;
    return {
      symbol: pSym,
      companyName: peerRow.companyName,
      ltp: peerRow.ltp !== null ? round2(peerRow.ltp) : null,
      compositeScore,
      eps: pEps !== null ? round2(pEps) : null,
      pe: peerRow.valuation.pe !== null ? round2(peerRow.valuation.pe) : null,
      pb: peerRow.valuation.pb !== null ? round2(peerRow.valuation.pb) : null,
      peg: pPeg,
      roePct: pRoe !== null ? round2(pRoe) : null,
      netMarginPct:
        peerRow.fundamentals.netMarginPct !== null
          ? round2(peerRow.fundamentals.netMarginPct)
          : null,
      latestDividendYieldPct: pDivs[0]?.dividendYieldAtLtpPct ?? null,
      expectedDividendPct: pExpDiv.expectedTotalPct,
      fairValue: pVal.fairValue,
      upsideToFairValuePct: pVal.upsideToFairValuePct,
      asOfPeriod: pLedger?.records[0]?.periodLabel ?? peerRow.annualPeriodLabel ?? null,
    };
  };

  // -------------------------------------------------------------------------
  // 4. Valuation & Expected Dividend Insights
  // -------------------------------------------------------------------------
  const valCalc = buildDeepAndFairValues({
    hasFinancialData,
    ltp,
    epsTtm,
    bvps,
    roePct,
    compositeFairValue: master?.valuation.compositeFairValue ?? null,
    growthPct: pegCalc.growthBasisPct,
  });

  const expectedDividend = buildExpectedDividendEstimate({
    hasFinancialData,
    epsTtm,
    roePct,
    reserveToCapitalRatio: master?.fundamentals.reserveToCapitalRatio ?? null,
    dividendHistory3Y,
    ltp,
    historicalEps3Y,
  });

  const selectedEntry = rankedPeers.find((r) => r.symbol === sym) ?? null;
  const selectedRank = selectedEntry?.rank ?? null;
  const rankedCount = rankedPeers.length;
  const percentileRank =
    selectedRank !== null && rankedCount > 1
      ? round1(((rankedCount - selectedRank) / (rankedCount - 1)) * 100)
      : selectedRank === 1 && rankedCount === 1
        ? 100
        : null;

  const selectedMetrics: IndustryBenchmarkPeerMetrics = {
    ...(selectedEntry
      ? buildPeerMetrics(selectedEntry.master, selectedEntry.compositeScore)
      : buildPeerMetrics(master ?? null, hasFinancialData ? 50 : 0, sym, params.companyName)),
    eps: epsTtm !== null ? round2(epsTtm) : null,
    pe: peRatio,
    pb: pbRatio,
    peg: pegRatio,
    roePct,
    netMarginPct,
    latestDividendYieldPct,
    expectedDividendPct: expectedDividend.expectedTotalPct,
    fairValue: valCalc.fairValue,
    upsideToFairValuePct: valCalc.upsideToFairValuePct,
    asOfPeriod,
  };

  const topPeerEntry = rankedPeers[0] ?? null;
  const bottomPeerEntry = rankedCount >= 2 ? rankedPeers[rankedCount - 1] : null;
  const topCompany = topPeerEntry ? buildPeerMetrics(topPeerEntry.master, topPeerEntry.compositeScore) : null;
  const bottomCompany = bottomPeerEntry
    ? buildPeerMetrics(bottomPeerEntry.master, bottomPeerEntry.compositeScore)
    : null;

  const vsTopExpectedDividendDiffPct =
    expectedDividend.expectedTotalPct !== null && topCompany?.expectedDividendPct !== null && topCompany?.expectedDividendPct !== undefined
      ? round1(expectedDividend.expectedTotalPct - topCompany.expectedDividendPct)
      : null;
  const vsBottomExpectedDividendDiffPct =
    expectedDividend.expectedTotalPct !== null && bottomCompany?.expectedDividendPct !== null && bottomCompany?.expectedDividendPct !== undefined
      ? round1(expectedDividend.expectedTotalPct - bottomCompany.expectedDividendPct)
      : null;
  const vsTopFairUpsideDiffPpp =
    valCalc.upsideToFairValuePct !== null && topCompany?.upsideToFairValuePct !== null && topCompany?.upsideToFairValuePct !== undefined
      ? round1(valCalc.upsideToFairValuePct - topCompany.upsideToFairValuePct)
      : null;
  const vsBottomFairUpsideDiffPpp =
    valCalc.upsideToFairValuePct !== null && bottomCompany?.upsideToFairValuePct !== null && bottomCompany?.upsideToFairValuePct !== undefined
      ? round1(valCalc.upsideToFairValuePct - bottomCompany.upsideToFairValuePct)
      : null;
  const vsIndustryPePctDiff =
    peRatio !== null && industryAverage.avgPe !== null && industryAverage.avgPe > 0
      ? round1(((peRatio - industryAverage.avgPe) / industryAverage.avgPe) * 100)
      : null;
  const vsIndustryPbPctDiff =
    pbRatio !== null && industryAverage.avgPb !== null && industryAverage.avgPb > 0
      ? round1(((pbRatio - industryAverage.avgPb) / industryAverage.avgPb) * 100)
      : null;

  const peerCompParts: string[] = [];
  if (vsIndustryPePctDiff !== null) {
    peerCompParts.push(
      `P/E is ${Math.abs(vsIndustryPePctDiff).toFixed(0)}% ${vsIndustryPePctDiff <= 0 ? 'below' : 'above'} ${sector} avg`
    );
  }
  if (vsIndustryPbPctDiff !== null) {
    peerCompParts.push(
      `P/B is ${Math.abs(vsIndustryPbPctDiff).toFixed(0)}% ${vsIndustryPbPctDiff <= 0 ? 'below' : 'above'} avg`
    );
  }
  if (topCompany && valCalc.upsideToFairValuePct !== null && topCompany.upsideToFairValuePct !== null) {
    peerCompParts.push(
      `Fair upside ${valCalc.upsideToFairValuePct >= 0 ? '+' : ''}${valCalc.upsideToFairValuePct.toFixed(0)}% vs sector #1 ${topCompany.symbol} (${topCompany.upsideToFairValuePct >= 0 ? '+' : ''}${topCompany.upsideToFairValuePct.toFixed(0)}%)`
    );
  }

  // -------------------------------------------------------------------------
  // 5. Decision-Making Intelligence
  // -------------------------------------------------------------------------
  const positiveSignals: string[] = [];
  const negativeSignals: string[] = [];
  const riskFlags: StockDecisionDashboard['decisionIntelligence']['riskFlags'] = [];
  const dataCaveats: string[] = [];

  if (valCalc.valuationStatus === 'Undervalued' && valCalc.upsideToFairValuePct !== null) {
    positiveSignals.push(
      `Trading ${valCalc.upsideToFairValuePct.toFixed(0)}% below Fair Value (Rs ${valCalc.fairValue?.toFixed(0) ?? '—'})${valCalc.deepValue !== null ? `; Deep Value floor Rs ${valCalc.deepValue.toFixed(0)}` : ''}.`
    );
  } else if (valCalc.valuationStatus === 'Overvalued' && valCalc.upsideToFairValuePct !== null) {
    negativeSignals.push(
      `Priced ${Math.abs(valCalc.upsideToFairValuePct).toFixed(0)}% above Fair Value (Rs ${valCalc.fairValue?.toFixed(0) ?? '—'}) — limited fundamental margin of safety.`
    );
  }

  if (netFlowTrend === 'Strong Net Accumulation' || netFlowTrend === 'Moderate Accumulation') {
    positiveSignals.push(
      `${netFlowTrend} over ${effectiveSessions}D (NAS ${avgNas?.toFixed(0) ?? '—'}, Net Top-5 ${netAccumulatedCr >= 0 ? '+' : ''}${netAccumulatedCr.toFixed(2)} Cr across ${brokers.length} active brokers).`
    );
  } else if (netFlowTrend === 'Heavy Distribution' || netFlowTrend === 'Moderate Distribution') {
    negativeSignals.push(
      `${netFlowTrend} over ${effectiveSessions}D (NAS ${avgNas?.toFixed(0) ?? '—'}, Net Top-5 ${netAccumulatedCr.toFixed(2)} Cr).`
    );
    riskFlags.push({
      code: 'BROKER_DISTRIBUTION',
      severity: netFlowTrend === 'Heavy Distribution' ? 'high' : 'medium',
      label: 'Unusual Broker Distribution',
      detail: `${netFlowTrend}: Avg NAS ${avgNas?.toFixed(1) ?? '—'}, Top-3 sell share ${top3SellerSharePct?.toFixed(1) ?? '—'}%.`,
    });
  }

  const epsYoY = latestQuarterYoY?.epsGrowthPct ?? master?.earnings.epsYoyPct ?? null;
  if (epsYoY !== null) {
    if (epsYoY >= 12) {
      positiveSignals.push(`Strong YoY EPS growth (+${epsYoY.toFixed(1)}% in ${asOfPeriod ?? 'latest filing'}).`);
    } else if (epsYoY <= -10) {
      negativeSignals.push(`Declining YoY EPS (${epsYoY.toFixed(1)}% in ${asOfPeriod ?? 'latest filing'}).`);
      riskFlags.push({
        code: 'DECLINING_EPS',
        severity: epsYoY <= -25 ? 'high' : 'medium',
        label: 'Declining EPS',
        detail: `Latest comparable EPS contracted ${epsYoY.toFixed(1)}% YoY.`,
      });
    }
  }

  // Check multi-year EPS downtrend
  if (
    historicalEps3Y.length >= 2 &&
    historicalEps3Y[0].eps !== null &&
    historicalEps3Y[1].eps !== null &&
    historicalEps3Y[0].eps < historicalEps3Y[1].eps * 0.88 &&
    !riskFlags.some((f) => f.code === 'DECLINING_EPS')
  ) {
    riskFlags.push({
      code: 'DECLINING_EPS',
      severity: 'medium',
      label: 'Multi-Year EPS Softening',
      detail: `${historicalEps3Y[0].fiscalYear} EPS (Rs ${historicalEps3Y[0].eps.toFixed(2)}) trails ${historicalEps3Y[1].fiscalYear} (Rs ${historicalEps3Y[1].eps.toFixed(2)}).`,
    });
  }

  if (pegRatio !== null) {
    if (pegRatio <= 1.2) {
      positiveSignals.push(
        `Compelling GARP value: PEG ${pegRatio.toFixed(2)}x (${pegCalc.basisNote}).`
      );
    } else if (pegRatio >= 2.8) {
      negativeSignals.push(`Elevated PEG ${pegRatio.toFixed(2)}x — P/E outpaces earnings growth.`);
    }
  }

  if (
    peRatio !== null &&
    (peRatio >= 45 || (industryAverage.avgPe !== null && industryAverage.avgPe > 0 && peRatio > industryAverage.avgPe * 1.6))
  ) {
    negativeSignals.push(
      `Rich valuation multiple: P/E ${peRatio.toFixed(1)}x vs ${sector} avg ${industryAverage.avgPe?.toFixed(1) ?? '—'}x.`
    );
    riskFlags.push({
      code: 'EXCESSIVE_PE',
      severity: peRatio >= 60 ? 'high' : 'medium',
      label: 'Excessive P/E Multiple',
      detail: `Trading at ${peRatio.toFixed(1)}x TTM earnings (Industry Avg ${industryAverage.avgPe?.toFixed(1) ?? '—'}x).`,
    });
  } else if (
    peRatio !== null &&
    industryAverage.avgPe !== null &&
    peRatio <= industryAverage.avgPe * 0.85 &&
    (roePct ?? 0) >= (industryAverage.avgRoePct ?? 0) * 0.9
  ) {
    positiveSignals.push(
      `Trades at a discount to ${sector} peers (P/E ${peRatio.toFixed(1)}x vs Ind ${industryAverage.avgPe.toFixed(1)}x) with solid ROE ${roePct?.toFixed(1) ?? '—'}%.`
    );
  }

  if (
    roePct !== null &&
    industryAverage.avgRoePct !== null &&
    roePct >= industryAverage.avgRoePct + 2.5
  ) {
    positiveSignals.push(
      `Superior capital efficiency: ROE ${roePct.toFixed(1)}% vs ${sector} avg ${industryAverage.avgRoePct.toFixed(1)}%.`
    );
  }

  if (
    (latestQuarterYoY?.roeDeltaPp !== null &&
      latestQuarterYoY?.roeDeltaPp !== undefined &&
      latestQuarterYoY.roeDeltaPp <= -2.0) ||
    (latestQuarterYoY?.netProfitGrowthPct !== null &&
      latestQuarterYoY?.netProfitGrowthPct !== undefined &&
      latestQuarterYoY.netProfitGrowthPct <= -15) ||
    (netMarginPct !== null && netMarginPct < 5)
  ) {
    riskFlags.push({
      code: 'DECLINING_PROFITABILITY',
      severity:
        (latestQuarterYoY?.netProfitGrowthPct ?? 0) <= -30 || (netMarginPct ?? 10) < 0 ? 'high' : 'medium',
      label: 'Declining / Thin Profitability',
      detail:
        latestQuarterYoY?.roeDeltaPp !== null && latestQuarterYoY?.roeDeltaPp !== undefined && latestQuarterYoY.roeDeltaPp <= -2
          ? `ROE shifted ${latestQuarterYoY.roeDeltaPp.toFixed(1)} pp YoY.`
          : `Net margin ${netMarginPct?.toFixed(1) ?? '—'}%, Net Profit YoY ${latestQuarterYoY?.netProfitGrowthPct?.toFixed(1) ?? '—'}%.`,
    });
  }

  if (
    expectedDividend.earningsCoverageRatio !== null &&
    expectedDividend.earningsCoverageRatio < 1.15
  ) {
    negativeSignals.push(
      `Thin dividend coverage (${expectedDividend.earningsCoverageRatio.toFixed(2)}x EPS coverage for expected ${expectedDividend.expectedTotalPct?.toFixed(1) ?? '—'}% dividend).`
    );
    riskFlags.push({
      code: 'WEAK_DIVIDEND_COVERAGE',
      severity: expectedDividend.earningsCoverageRatio < 0.85 ? 'high' : 'medium',
      label: 'Weak Dividend Coverage',
      detail: `Earnings coverage is ${expectedDividend.earningsCoverageRatio.toFixed(2)}x; dividend sustainability depends on reserves.`,
    });
  }

  if (selectedRank !== null && rankedCount >= 3) {
    if (selectedRank <= Math.max(2, Math.ceil(rankedCount * 0.25))) {
      positiveSignals.push(`Top-quartile ${sector} rank (#${selectedRank} of ${rankedCount} ranked peers).`);
    } else if (selectedRank >= Math.ceil(rankedCount * 0.75)) {
      negativeSignals.push(`Lagging ${sector} peer group (#${selectedRank} of ${rankedCount} ranked peers).`);
    }
  }

  const completenessChecks = [
    Boolean(nd && fsSessions > 0),
    Boolean(hasFinancialData && epsTtm !== null),
    Boolean(bvps !== null && roePct !== null),
    historicalEps3Y.length >= 2,
    dividendHistory3Y.length >= 1,
    latestQuarterYoY !== null,
  ];
  const dataCompletenessPct = Math.round(
    (completenessChecks.filter(Boolean).length / completenessChecks.length) * 100
  );

  if (!nd || fsSessions === 0) {
    dataCaveats.push('N-day broker floorsheet ledger unavailable; volume reflects EOD tape only.');
  }
  if (!hasFinancialData) {
    dataCaveats.push('No verified financial filing loaded; valuations & dividend forecasts are withheld as Insufficient Data.');
  } else {
    if (historicalEps3Y.length < 3) {
      dataCaveats.push(`Only ${historicalEps3Y.length} fiscal year(s) of EPS filings archived.`);
    }
    if (dividendHistory3Y.length === 0) {
      dataCaveats.push('No recent 3Y dividend announcements cached in Regulatory KB / Phase 5 archive.');
    }
  }

  const keyInsightParts: string[] = [];
  if (valCalc.valuationStatus === 'Insufficient Data') {
    keyInsightParts.push(`Insufficient financial filings for intrinsic valuation (${ctx.tradingDate})`);
  } else {
    keyInsightParts.push(
      `${valCalc.valuationStatus} (${valCalc.upsideToFairValuePct !== null ? `${valCalc.upsideToFairValuePct >= 0 ? '+' : ''}${valCalc.upsideToFairValuePct.toFixed(0)}% vs Fair Value Rs ${valCalc.fairValue?.toFixed(0)}` : 'Fair Value N/A'})`
    );
  }
  if (selectedRank !== null) {
    keyInsightParts.push(`ranked #${selectedRank}/${rankedCount} in ${sector}`);
  }
  if (nd && fsSessions > 0) {
    keyInsightParts.push(`${netFlowTrend.toLowerCase()} over ${effectiveSessions}D`);
  }
  if (pegRatio !== null) {
    keyInsightParts.push(`PEG ${pegRatio.toFixed(2)}x`);
  }
  const keyInsight = `${sym}: ${keyInsightParts.join(' · ')}.`;

  const dashboard: StockDecisionDashboard = {
    asOfMarketDate: ctx.tradingDate,
    volumeBrokerAnalysis: {
      lookbackDays: ctx.lookbackDays,
      sessionsUsed: effectiveSessions,
      dateRangeLabel,
      dataSourceMode: nd?.brokerDataMode ?? 'Market EOD Only',
      totalVolumeShares,
      totalTurnoverCr,
      avgDailyVolumeShares,
      avgDailyTurnoverCr,
      netAccumulatedShares,
      netAccumulatedCr,
      top3BuyerSharePct,
      top3SellerSharePct,
      avgNas,
      avgDrs,
      netFlowTrend,
      trendSummary,
      activeBrokersCount: nd?.activeBrokersCount ?? brokers.length,
      brokers,
    },
    fundamentalPerformance: {
      hasFinancialData,
      asOfPeriod,
      publicationDate,
      dataSource,
      isTrailingAnnualized,
      epsTtm: epsTtm !== null ? round2(epsTtm) : null,
      epsLatestQuarter,
      epsLatestQuarterLabel,
      peRatio,
      peLatestQuarter,
      pbRatio,
      bvps: bvps !== null ? round2(bvps) : null,
      pegRatio,
      pegGrowthBasisPct: pegCalc.growthBasisPct,
      pegBasisNote: pegCalc.basisNote,
      roePct,
      roaPct,
      netMarginPct,
      latestQuarterYoY,
      historicalEps3Y,
      dividendHistory3Y,
      latestDividendYieldPct,
      industryAverage,
    },
    industryBenchmark: {
      sector,
      scopeLabel: `${sector} (${rankedCount} ranked with filings / ${totalInSector} listed)`,
      rank: selectedRank,
      totalCompanies: totalInSector,
      rankedCompaniesCount: rankedCount,
      percentileRank,
      selected: selectedMetrics,
      topCompany,
      bottomCompany,
    },
    valuationInsights: {
      asOfDate: ctx.tradingDate,
      ltp: round2(ltp),
      deepValue: valCalc.deepValue,
      deepValueBasis: valCalc.deepValueBasis,
      fairValue: valCalc.fairValue,
      fairValueBasis: valCalc.fairValueBasis,
      upsideToFairValuePct: valCalc.upsideToFairValuePct,
      upsideToDeepValuePct: valCalc.upsideToDeepValuePct,
      valuationStatus: valCalc.valuationStatus,
      insufficiencyReason: valCalc.insufficiencyReason,
      expectedDividend,
      peerValuationComparison: {
        vsTopExpectedDividendDiffPct,
        vsBottomExpectedDividendDiffPct,
        vsTopFairUpsideDiffPpp,
        vsBottomFairUpsideDiffPpp,
        vsIndustryPePctDiff,
        vsIndustryPbPctDiff,
        summaryNote:
          peerCompParts.length > 0
            ? peerCompParts.join(' · ')
            : 'Insufficient sector peer multiples for direct comparison.',
      },
    },
    decisionIntelligence: {
      keyInsight,
      valuationVerdict: valCalc.valuationStatus,
      positiveSignals: positiveSignals.slice(0, 4),
      negativeSignals: negativeSignals.slice(0, 4),
      riskFlags,
      dataCompletenessPct,
      dataCaveats,
    },
    backtestCheck: buildCardBacktestCheck({
      marketStore: ctx.marketStore,
      floorSheetStore: ctx.floorSheetStore,
      symbol: sym,
      methodId: params.methodId,
      setupLabel: params.setupLabel,
      strategyMatches: params.strategyMatches,
      planEntry: params.planEntry,
      planStopLoss: params.planStopLoss,
      planTarget1: params.planTarget1,
    }),
  };

  ctx.dashboardMemo.set(memoKey, dashboard);
  return dashboard;
}
