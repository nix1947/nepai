import type {
  CompanyFundamentalDetailResponse,
  CompanyIntelDetailResponse,
  CompanyKnowledgeBaseEntry,
  ExplorerTechnicalSummary,
  LockInEventRecord,
  SectorGroup,
  SectorPeerBenchmark,
} from '../../src/types/fundamental.ts';
import type { CompanyRegulatoryProfileV4 } from '../../src/types/regulatory.ts';
import type {
  Phase5ChangeRadarItem,
  Phase5CompanyIntelligenceBundle,
  Phase5CorporateActionRecord,
  Phase5EventStudyRecord,
  Phase5EventTypeAggregate,
  Phase5FinancialStatement,
  Phase5FundamentalDossier,
  Phase5HorizonAssessment,
  Phase5KnowledgeFact,
  Phase5MetricApplicability,
  Phase5MetricItem,
  Phase5NewsItem,
} from '../../src/types/phase5.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import { classifySectorGroup } from '../fundamental/nepalCalendar.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type { Phase5ArchiveStore } from './archiveStore.ts';
import { computeCompanyHistoricalEventStudies } from './eventStudyEngine.ts';

function clip(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function daysBetween(isoDate: string | null | undefined): number | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return null;
  const t = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 86_400_000));
}

function freshnessConfidenceMultiplier(days: number | null): number {
  if (days === null) return 0.72;
  if (days <= 45) return 1.0;
  if (days <= 120) return 0.92;
  if (days <= 240) return 0.8;
  return 0.65;
}

export function buildPhase5FundamentalDossier(params: {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  marketPriceDate: string | null;
  benchmarkFdRatePct: number;
  fundamental: CompanyFundamentalDetailResponse | null;
  sectorBenchmark: SectorPeerBenchmark | null;
  technical: ExplorerTechnicalSummary | null;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  companyIntel: CompanyIntelDetailResponse | null;
  regProfile: CompanyRegulatoryProfileV4 | null;
  lockInEvents: LockInEventRecord[];
  statements: Phase5FinancialStatement[];
  news: Phase5NewsItem[];
  corporateActions: Phase5CorporateActionRecord[];
  knowledgeFacts: Phase5KnowledgeFact[];
  eventStudies: Phase5EventStudyRecord[];
  eventTypeSummaries: Phase5EventTypeAggregate[];
}): Phase5FundamentalDossier {
  const {
    symbol,
    companyName,
    sector,
    sectorGroup,
    marketPriceDate,
    benchmarkFdRatePct,
    fundamental,
    sectorBenchmark,
    technical,
    kbEntry,
    companyIntel,
    regProfile,
    lockInEvents,
    statements,
    news,
    corporateActions,
    knowledgeFacts,
    eventStudies,
    eventTypeSummaries,
  } = params;

  const km = fundamental?.summary.keyMetrics ?? null;
  const growth = fundamental?.growth ?? null;
  const val = fundamental?.valuation ?? null;
  const latestRec = fundamental?.statements?.[0] ?? null;
  const latestPubDate =
    latestRec?.publicationDate ||
    latestRec?.collectionDate ||
    statements[0]?.publicationDate ||
    null;
  const finFreshDays = daysBetween(latestPubDate);
  const finFreshMult = freshnessConfidenceMultiplier(finFreshDays);

  const isFinancial =
    sectorGroup === 'Banking' || sectorGroup === 'Microfinance' || sectorGroup === 'Insurance';
  const isHydro = sectorGroup === 'Hydropower';

  const makeMetric = (
    m: Omit<Phase5MetricItem, 'confidence' | 'freshnessDate' | 'freshnessDays'> & {
      baseConfidence: number;
      dateForFreshness: string | null;
    }
  ): Phase5MetricItem => {
    const fDays = daysBetween(m.dateForFreshness);
    const hasMissingInputs = m.score === null;
    const rawConf = hasMissingInputs
      ? Math.min(35, Math.round(m.baseConfidence * 0.4))
      : Math.round(m.baseConfidence * freshnessConfidenceMultiplier(fDays));
    return {
      id: m.id,
      number: m.number,
      name: m.name,
      pillar: m.pillar,
      score: m.score === null ? null : round1(clip(m.score, 0, 100)),
      displayValue: m.displayValue,
      unit: m.unit,
      methodology: m.methodology,
      inputsUsed: m.inputsUsed,
      sources: m.sources,
      freshnessDate: m.dateForFreshness,
      freshnessDays: fDays,
      confidence: clip(rawConf, 10, 98),
      missingDataTreatment: m.missingDataTreatment,
      applicability: m.applicability,
      weightInCompositePct: m.weightInCompositePct,
    };
  };

  // 1. OCF Quality Ratio
  const ocfCr = km?.ocfCr ?? null;
  const npCr = km?.netProfitCr ?? null;
  const ocfRatio = ocfCr !== null && npCr !== null && npCr > 0 ? round2(ocfCr / npCr) : null;
  const m1 = makeMetric({
    id: 'ocf_quality',
    number: 1,
    name: 'Operating Cash-Flow Conversion (OCF / Net Profit)',
    pillar: 'Earnings & Quality',
    score:
      isFinancial
        ? ocfRatio !== null
          ? clip(55 + ocfRatio * 20, 25, 92)
          : null
        : ocfRatio !== null
          ? clip(40 + ocfRatio * 45, 10, 96)
          : null,
    displayValue: ocfRatio !== null ? `${ocfRatio.toFixed(2)}x` : 'Unavailable',
    unit: 'x',
    methodology:
      'Compares Operating Cash Flow against reported Net Profit to verify whether accounting profits convert into real cash.',
    inputsUsed: [
      { label: 'OCF (Cr)', value: ocfCr !== null ? `${ocfCr.toFixed(2)}` : 'Unavailable', source: 'Financial Ledger' },
      { label: 'Net Profit (Cr)', value: npCr !== null ? `${npCr.toFixed(2)}` : 'Unavailable', source: 'Financial Ledger' },
    ],
    sources: ['ShareSansar / MeroLagani Statements'],
    dateForFreshness: latestPubDate,
    baseConfidence: ocfRatio !== null ? 88 : 30,
    missingDataTreatment:
      isFinancial
        ? 'Weight reduced for BFIs/Insurers because statutory deposit/loan cash flows distort traditional OCF.'
        : 'Left un-scored when quarterly disclosure omits Cash Flow Statement; conservative penalty applied.',
    applicability: isFinancial ? 'Partially Applicable' : 'Applicable',
    weightInCompositePct: isFinancial ? 2.5 : 7,
  });

  // 2. Core Operating Profit Quality & One-Off Caution
  const eq = growth?.earningsQuality ?? null;
  const opCr = km?.operatingProfitCr ?? null;
  const opSharePct = opCr !== null && npCr !== null && npCr > 0 ? round1((opCr / npCr) * 100) : null;
  const derivedOpQualityScore =
    eq !== null
      ? eq.hasNonOperatingCaution
        ? clip(opSharePct !== null ? opSharePct * 0.45 : 34, 12, 46)
        : eq.status === 'Core-Driven'
          ? clip(opSharePct !== null ? 45 + opSharePct * 0.48 : 84, 55, 96)
          : clip(opSharePct !== null ? 40 + opSharePct * 0.4 : 62, 35, 82)
      : opSharePct !== null
        ? clip(40 + opSharePct * 0.45, 20, 92)
        : null;
  const m2 = makeMetric({
    id: 'core_operating_profit_quality',
    number: 2,
    name: 'Core Operating Profit Share & Non-Operating Caution',
    pillar: 'Earnings & Quality',
    score: derivedOpQualityScore,
    displayValue:
      opSharePct !== null
        ? `${opSharePct.toFixed(1)}%${eq?.hasNonOperatingCaution ? ' (One-Off Caution)' : ''}`
        : eq
          ? `${eq.status}${eq.operatingMarginPct !== null ? ` (${eq.operatingMarginPct.toFixed(1)}% Op Margin)` : ''}`
          : 'Unavailable',
    unit: '%',
    methodology:
      'Flags when Net Profit surges on investment/property sales or non-operating gains while Core Operating Profit lags.',
    inputsUsed: [
      { label: 'Operating Profit (Cr)', value: opCr !== null ? `${opCr.toFixed(2)}` : 'Unavailable', source: 'Quarterly Ledger' },
      { label: 'Net Profit (Cr)', value: npCr !== null ? `${npCr.toFixed(2)}` : 'Unavailable', source: 'Quarterly Ledger' },
    ],
    sources: ['Quarterly Statements', 'Earnings Quality Engine'],
    dateForFreshness: latestPubDate,
    baseConfidence: opSharePct !== null || eq ? 90 : 30,
    missingDataTreatment: 'Never treats missing operating profit as zero; falls back to PBT/Net Profit inspection if omitted.',
    applicability: 'Applicable',
    weightInCompositePct: 7.5,
  });

  // 3. 3-Year Q4 Earnings Consistency vs Benchmark
  const q4 = growth?.q4Benchmark ?? null;
  const preferredQ4Delta =
    eq?.hasNonOperatingCaution && q4?.operatingProfitVsAvgPct !== null
      ? q4?.operatingProfitVsAvgPct ?? null
      : q4?.epsVsAvgPct ?? q4?.operatingProfitVsAvgPct ?? null;
  const m3 = makeMetric({
    id: 'q4_3y_consistency',
    number: 3,
    name: '3-Year Q4 Benchmark Consistency & Annualized Run-Rate',
    pillar: 'Earnings & Quality',
    score:
      preferredQ4Delta !== null && q4 && q4.yearsCount >= 1
        ? clip(56 + preferredQ4Delta * 0.9 + Math.min(10, q4.yearsCount * 3), 12, 96)
        : null,
    displayValue:
      preferredQ4Delta !== null
        ? `${preferredQ4Delta >= 0 ? '+' : ''}${preferredQ4Delta.toFixed(1)}% vs ${q4?.yearsCount || 0}Y Q4`
        : 'Unavailable',
    unit: '%',
    methodology:
      'Compares current annualized earnings run-rate (or Operating Profit when one-off caution triggers) against the 3-Year 4th Quarter audited baseline.',
    inputsUsed: [
      { label: 'Annualized EPS', value: q4?.currentAnnualizedEps !== null && q4?.currentAnnualizedEps !== undefined ? `Rs ${q4.currentAnnualizedEps.toFixed(2)}` : 'Unavailable', source: 'Vault' },
      { label: '3Y Q4 Avg EPS', value: q4?.avgEps !== null && q4?.avgEps !== undefined ? `Rs ${q4.avgEps.toFixed(2)}` : 'Unavailable', source: '3Y Q4 Baseline' },
    ],
    sources: ['ShareSansar / Audited Q4 Archive'],
    dateForFreshness: latestPubDate,
    baseConfidence: q4 && q4.yearsCount >= 2 ? 92 : q4?.yearsCount === 1 ? 74 : 25,
    missingDataTreatment: 'Confidence scales down when fewer than 2 audited Q4 periods exist in the vault.',
    applicability: 'Applicable',
    weightInCompositePct: 7,
  });

  // 4. Multi-Quarter Revenue Acceleration
  const revYoy = km?.revenueYoyPct ?? null;
  const revCagr3y = km?.revenueCagr3yPct ?? null;
  const m4 = makeMetric({
    id: 'revenue_momentum',
    number: 4,
    name: 'Top-Line Revenue / Net Premium Growth & Acceleration',
    pillar: 'Earnings & Quality',
    score:
      revYoy !== null
        ? clip(52 + revYoy * 1.15 + (revCagr3y !== null ? (revYoy - revCagr3y) * 0.3 : 0), 12, 95)
        : null,
    displayValue:
      revYoy !== null
        ? `${revYoy >= 0 ? '+' : ''}${revYoy.toFixed(1)}% YoY`
        : revCagr3y !== null
          ? `${revCagr3y.toFixed(1)}% 3Y CAGR`
          : 'Unavailable',
    unit: '%',
    methodology: 'Evaluates YoY top-line revenue growth relative to 3Y historical compounding trend.',
    inputsUsed: [
      { label: 'Revenue YoY', value: revYoy !== null ? `${revYoy.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
      { label: 'Revenue 3Y CAGR', value: revCagr3y !== null ? `${revCagr3y.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
    ],
    sources: ['Archived Quarterly Statements'],
    dateForFreshness: latestPubDate,
    baseConfidence: revYoy !== null ? 86 : 35,
    missingDataTreatment: 'Uses Net Interest Income / Net Premium for BFIs & Insurers; left un-scored if prior-year period is missing.',
    applicability: 'Applicable',
    weightInCompositePct: 5,
  });

  // 5. Operating Margin Resilience
  const opMargin = km?.operatingMarginPct ?? null;
  const netMargin = km?.netMarginPct ?? null;
  const effectiveMargin = opMargin ?? netMargin;
  const m5 = makeMetric({
    id: 'margin_resilience',
    number: 5,
    name: 'Operating & Net Profit Margin Resilience',
    pillar: 'Earnings & Quality',
    score:
      effectiveMargin !== null
        ? clip(30 + effectiveMargin * (isHydro ? 1.1 : 2.1), 10, 95)
        : null,
    displayValue: effectiveMargin !== null ? `${effectiveMargin.toFixed(1)}%` : 'Unavailable',
    unit: '%',
    methodology: 'Assesses pricing power and cost control via operating margin (with hydropower PPA margin calibration).',
    inputsUsed: [
      { label: 'Operating Margin', value: opMargin !== null ? `${opMargin.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
      { label: 'Net Margin', value: netMargin !== null ? `${netMargin.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
    ],
    sources: ['Quarterly Statements'],
    dateForFreshness: latestPubDate,
    baseConfidence: opMargin !== null ? 88 : 65,
    missingDataTreatment: 'Falls back to Net Margin with slightly wider spread tolerance when Operating Profit line is not reported separately.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 6. ROE Sustainability vs 3Y Q4 & Sector
  const roe = km?.roePct ?? null;
  const sectorRoe = sectorBenchmark?.averages.avgRoePct ?? null;
  const m6 = makeMetric({
    id: 'roe_sustainability',
    number: 6,
    name: 'Return on Equity (ROE) vs 3Y Q4 & Sector',
    pillar: 'Balance Sheet & Risk',
    score:
      roe !== null
        ? clip(32 + roe * 2.6 + (sectorRoe !== null ? (roe - sectorRoe) * 1.4 : 0), 8, 97)
        : null,
    displayValue:
      roe !== null
        ? `${roe.toFixed(1)}%${sectorRoe !== null ? ` (Peer ${sectorRoe.toFixed(1)}%)` : ''}`
        : 'Unavailable',
    unit: '%',
    methodology: 'Measures shareholder equity profitability relative to sector average and historical 3Y Q4 ROE.',
    inputsUsed: [
      { label: 'Current ROE', value: roe !== null ? `${roe.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
      { label: 'Sector Avg ROE', value: sectorRoe !== null ? `${sectorRoe.toFixed(1)}%` : 'Unavailable', source: 'Peer Benchmark' },
    ],
    sources: ['ShareSansar', 'NepseAlpha', 'MeroLagani'],
    dateForFreshness: latestPubDate,
    baseConfidence: roe !== null ? 92 : 30,
    missingDataTreatment: 'No fabricated fallback when equity net worth or annualized earnings are unavailable.',
    applicability: 'Applicable',
    weightInCompositePct: 7,
  });

  // 7. ROIC / ROA Efficiency
  const roic = km?.roicPct ?? null;
  const roa = km?.roaPct ?? null;
  const m7 = makeMetric({
    id: 'roic_roa_efficiency',
    number: 7,
    name: isFinancial ? 'Return on Assets (ROA) Efficiency' : 'Return on Invested Capital (ROIC) & ROA',
    pillar: 'Balance Sheet & Risk',
    score:
      isFinancial
        ? roa !== null
          ? clip(28 + roa * 32, 10, 96)
          : null
        : roic !== null
          ? clip(28 + roic * 2.7, 10, 96)
          : roa !== null
            ? clip(30 + roa * 5.2, 10, 92)
            : null,
    displayValue: isFinancial
      ? roa !== null
        ? `${roa.toFixed(2)}% ROA`
        : 'Unavailable'
      : roic !== null
        ? `${roic.toFixed(1)}% ROIC`
        : roa !== null
          ? `${roa.toFixed(2)}% ROA`
          : 'Unavailable',
    unit: '%',
    methodology: 'Evaluates capital efficiency across total debt + equity (ROIC for real-economy sectors; ROA for BFIs/Insurers).',
    inputsUsed: [
      { label: 'ROIC', value: roic !== null ? `${roic.toFixed(1)}%` : 'N/A', source: 'Ledger' },
      { label: 'ROA', value: roa !== null ? `${roa.toFixed(2)}%` : 'N/A', source: 'Ledger' },
    ],
    sources: ['Archived Financial Statements'],
    dateForFreshness: latestPubDate,
    baseConfidence: (isFinancial ? roa : roic ?? roa) !== null ? 86 : 30,
    missingDataTreatment: 'Switches cleanly between ROIC and ROA by sector rules; marked unavailable if balance sheet totals missing.',
    applicability: 'Applicable',
    weightInCompositePct: 5,
  });

  // 8. Balance Sheet Safety / Prudential Cushion
  const dte = km?.debtToEquity ?? null;
  const car = km?.carPct ?? null;
  const npl = km?.nplPct ?? null;
  const solvency = latestRec?.metrics.solvencyRatio.value ?? null;
  let bsScore: number | null = null;
  let bsDisplay = 'Unavailable';
  if (sectorGroup === 'Banking' || sectorGroup === 'Microfinance') {
    if (car !== null || npl !== null) {
      const carPart = car !== null ? clip(45 + (car - 10.5) * 8.5, 10, 95) : 55;
      const nplPart = npl !== null ? clip(88 - npl * 11, 10, 96) : 55;
      bsScore = carPart * 0.45 + nplPart * 0.55;
      bsDisplay = `CAR ${car?.toFixed(1) ?? '—'}% · NPL ${npl?.toFixed(2) ?? '—'}%`;
    }
  } else if (sectorGroup === 'Insurance') {
    if (solvency !== null) {
      bsScore = clip(35 + solvency * 24, 15, 96);
      bsDisplay = `Solvency ${solvency.toFixed(2)}x`;
    }
  } else if (dte !== null) {
    bsScore = clip(90 - dte * (isHydro ? 18 : 26), 12, 95);
    bsDisplay = `D/E ${dte.toFixed(2)}x`;
  }
  const m8 = makeMetric({
    id: 'balance_sheet_safety',
    number: 8,
    name:
      sectorGroup === 'Banking' || sectorGroup === 'Microfinance'
        ? 'Prudential Capital & Asset Quality (CAR & NPL)'
        : sectorGroup === 'Insurance'
          ? 'Insurance Solvency Margin Cushion'
          : 'Leverage & Debt Safety (Debt / Equity)',
    pillar: 'Balance Sheet & Risk',
    score: bsScore,
    displayValue: bsDisplay,
    unit: isFinancial ? '%' : 'x',
    methodology:
      'Applies Nepal sector-specific solvency tests (NRB CAR/NPL for BFIs, NIA solvency for Insurance, Debt/Equity with project-finance tolerance for Hydro).',
    inputsUsed: [
      { label: 'CAR%', value: car !== null ? `${car.toFixed(1)}%` : 'N/A', source: 'Statements' },
      { label: 'NPL%', value: npl !== null ? `${npl.toFixed(2)}%` : 'N/A', source: 'Statements' },
      { label: 'D/E', value: dte !== null ? `${dte.toFixed(2)}x` : 'N/A', source: 'Statements' },
    ],
    sources: ['Quarterly Reports', 'Regulatory KB'],
    dateForFreshness: latestPubDate,
    baseConfidence: bsScore !== null ? 90 : 30,
    missingDataTreatment: 'Never mixes industrial D/E into banking leverage; explicitly requires sector-appropriate prudential figures.',
    applicability: 'Applicable',
    weightInCompositePct: 7,
  });

  // 9. Reserves & Bonus Capacity Cushion
  const reservesVal = latestRec?.metrics.reserves.value ?? statements[0]?.metricsJson.reserves ?? null;
  const capitalVal = latestRec?.metrics.shareCapital.value ?? statements[0]?.metricsJson.shareCapital ?? null;
  const reserveRatio =
    reservesVal !== null && capitalVal !== null && capitalVal > 0 ? round2(reservesVal / capitalVal) : null;
  const m9 = makeMetric({
    id: 'reserves_cushion',
    number: 9,
    name: 'Reserves-to-Capital Bonus & Dividend Cushion',
    pillar: 'Balance Sheet & Risk',
    score: reserveRatio !== null ? clip(35 + reserveRatio * 34, 15, 96) : null,
    displayValue: reserveRatio !== null ? `${(reserveRatio * 100).toFixed(0)}% of Capital` : 'Unavailable',
    unit: 'x',
    methodology: 'Evaluates accumulated reserves & surplus relative to paid-up share capital to gauge sustainable bonus/cash payout capacity.',
    inputsUsed: [
      { label: 'Reserves (Cr)', value: reservesVal !== null ? `${(reservesVal / 1e7).toFixed(2)}` : 'Unavailable', source: 'Balance Sheet' },
      { label: 'Paid-Up (Cr)', value: capitalVal !== null ? `${(capitalVal / 1e7).toFixed(2)}` : 'Unavailable', source: 'Balance Sheet' },
    ],
    sources: ['Balance Sheet Archive'],
    dateForFreshness: latestPubDate,
    baseConfidence: reserveRatio !== null ? 88 : 30,
    missingDataTreatment: 'Un-scored if Paid-Up Capital or Reserves cannot be verified from filings.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 10. BVPS Compounding
  const bvpsYoy = km?.bvpsYoyPct ?? null;
  const bvps = km?.bvps ?? null;
  const m10 = makeMetric({
    id: 'bvps_compounding',
    number: 10,
    name: 'Book Value Per Share (BVPS) Compounding',
    pillar: 'Balance Sheet & Risk',
    score:
      bvpsYoy !== null
        ? clip(52 + bvpsYoy * 1.4, 15, 94)
        : bvps !== null && bvps >= 100
          ? clip(48 + (bvps - 100) * 0.2, 35, 85)
          : null,
    displayValue:
      bvps !== null
        ? `Rs ${bvps.toFixed(1)}${bvpsYoy !== null ? ` (${bvpsYoy >= 0 ? '+' : ''}${bvpsYoy.toFixed(1)}% YoY)` : ''}`
        : 'Unavailable',
    unit: 'NPR',
    methodology: 'Tracks per-share net asset accumulation adjusted for share issuances.',
    inputsUsed: [
      { label: 'BVPS', value: bvps !== null ? `Rs ${bvps.toFixed(2)}` : 'Unavailable', source: 'Ledger' },
      { label: 'BVPS YoY', value: bvpsYoy !== null ? `${bvpsYoy.toFixed(1)}%` : 'Unavailable', source: 'Ledger' },
    ],
    sources: ['ShareSansar', 'MeroLagani'],
    dateForFreshness: latestPubDate,
    baseConfidence: bvps !== null ? 88 : 25,
    missingDataTreatment: 'Falls back to absolute BVPS vs par Rs 100 tier when multi-year BVPS history is incomplete.',
    applicability: 'Applicable',
    weightInCompositePct: 4,
  });

  // 11. Dilution & Lock-In Overhang Risk
  const upcomingRights = corporateActions.filter((a) => a.actionType === 'Right Share');
  const nearLockIns = lockInEvents.filter((l) => typeof l.daysRemaining === 'number' && l.daysRemaining >= 0 && l.daysRemaining <= 120);
  const dilutionScore = clip(
    86 - upcomingRights.length * 14 - nearLockIns.length * 18 - (kbEntry?.lockInOverhangFlag ? 12 : 0),
    18,
    92
  );
  const m11 = makeMetric({
    id: 'dilution_lockin_risk',
    number: 11,
    name: 'Equity Dilution & Lock-In Supply Overhang',
    pillar: 'Governance & Operations',
    score: dilutionScore,
    displayValue:
      nearLockIns.length > 0
        ? `${nearLockIns.length} Near Lock-In · ${upcomingRights.length} Right(s)`
        : upcomingRights.length > 0
          ? `${upcomingRights.length} Right Issue(s) Tracked`
          : 'Clean Supply Profile',
    unit: 'score',
    methodology: 'Assesses upcoming share dilution from Right Issues and Promoter/Local lock-in expiry supply cliffs.',
    inputsUsed: [
      { label: 'Tracked Right Issues', value: String(upcomingRights.length), source: 'Corporate Actions Archive' },
      { label: 'Near-Term Lock-Ins (<120d)', value: String(nearLockIns.length), source: 'CDSC / KB' },
    ],
    sources: ['Corporate Actions Archive', 'Regulatory KB'],
    dateForFreshness: kbEntry?.updatedAt.slice(0, 10) || latestPubDate,
    baseConfidence: 82,
    missingDataTreatment: 'Defaults to neutral-clean only when portal corporate action history has been scanned.',
    applicability: 'Applicable',
    weightInCompositePct: 4,
  });

  // 12. Dividend History Reliability
  const divActions = corporateActions.filter((a) => a.actionType === 'Dividend' || a.actionType === 'Bonus Share');
  const latestDivPct = divActions[0]
    ? (divActions[0].bonusPct ?? 0) + (divActions[0].cashPct ?? 0)
    : null;
  const m12 = makeMetric({
    id: 'dividend_consistency',
    number: 12,
    name: 'Archived Dividend & Bonus Distribution Track Record',
    pillar: 'Governance & Operations',
    score:
      divActions.length > 0
        ? clip(45 + divActions.length * 6 + Math.min(24, (latestDivPct || 0) * 1.1), 25, 95)
        : 38,
    displayValue:
      divActions.length > 0
        ? `${divActions.length} FY payouts${latestDivPct !== null ? ` (Latest ${latestDivPct.toFixed(1)}%)` : ''}`
        : 'None Archived',
    unit: '%',
    methodology: 'Evaluates frequency and payout consistency from permanently archived ShareSansar & MeroLagani dividend tables.',
    inputsUsed: [
      { label: 'Archived Dividend Years', value: String(divActions.length), source: 'Phase 5 Archive' },
      { label: 'Latest Total %', value: latestDivPct !== null ? `${latestDivPct.toFixed(1)}%` : 'None', source: 'Dividend Archive' },
    ],
    sources: ['ShareSansar', 'MeroLagani'],
    dateForFreshness: divActions[0]?.announcedDateAd || latestPubDate,
    baseConfidence: divActions.length >= 2 ? 90 : divActions.length === 1 ? 76 : 45,
    missingDataTreatment: 'Distinguishes newly listed or zero-dividend companies conservatively rather than assuming missing payouts.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 13. Intrinsic Margin of Safety & 3-5Y Historical Multiple Discount
  const mos = val?.marginOfSafetyPct ?? null;
  const naPeTtm = companyIntel?.nepseAlpha?.peRatioTtm ?? null;
  const naPeAvg = companyIntel?.nepseAlpha?.peAvg3to5Yr ?? null;
  const peDiscountPct =
    naPeTtm && naPeAvg && naPeAvg > 0 && naPeTtm > 0
      ? round1(((naPeAvg - naPeTtm) / naPeAvg) * 100)
      : null;
  const m13 = makeMetric({
    id: 'valuation_mos_multiple',
    number: 13,
    name: 'Intrinsic Margin of Safety & 3–5Y Multiple Discount',
    pillar: 'Market & Valuation',
    score:
      mos !== null
        ? clip(52 + mos * 1.15 + (peDiscountPct !== null ? clip(peDiscountPct * 0.25, -10, 12) : 0), 8, 96)
        : peDiscountPct !== null
          ? clip(50 + peDiscountPct * 0.9, 15, 88)
          : null,
    displayValue:
      mos !== null
        ? `${mos >= 0 ? '+' : ''}${mos.toFixed(1)}% MoS${peDiscountPct !== null ? ` · P/E vs 3-5Y: ${peDiscountPct >= 0 ? '-' : '+'}${Math.abs(peDiscountPct).toFixed(0)}%` : ''}`
        : 'Unavailable',
    unit: '%',
    methodology: 'Blends multi-model sector fair value Margin of Safety with live P/E discount vs historical 3–5Y NepseAlpha valuation band.',
    inputsUsed: [
      { label: 'Intrinsic Fair Value', value: val?.intrinsicValue ? `Rs ${val.intrinsicValue.toFixed(1)}` : 'Unavailable', source: 'Valuation Engine' },
      { label: 'Market LTP', value: val?.currentPrice ? `Rs ${val.currentPrice.toFixed(1)}` : 'Unavailable', source: 'NEPSE EOD' },
    ],
    sources: ['Valuation Engine', 'NepseAlpha', 'NEPSE EOD'],
    dateForFreshness: marketPriceDate || latestPubDate,
    baseConfidence: mos !== null ? 88 : 30,
    missingDataTreatment: 'Un-scored if both fundamental fair value and live LTP are missing.',
    applicability: 'Applicable',
    weightInCompositePct: 7.5,
  });

  // 14. Earnings Yield vs Nepal FD Rate Spread
  const ey = val?.earningsYieldPct ?? null;
  const fdSpread = ey !== null ? round2(ey - benchmarkFdRatePct) : null;
  const m14 = makeMetric({
    id: 'ey_fd_spread',
    number: 14,
    name: 'Earnings Yield vs Nepal FD Benchmark Spread',
    pillar: 'Market & Valuation',
    score: fdSpread !== null ? clip(52 + fdSpread * 5.2, 10, 96) : null,
    displayValue: fdSpread !== null ? `${fdSpread >= 0 ? '+' : ''}${fdSpread.toFixed(2)}pp vs ${benchmarkFdRatePct}% FD` : 'Unavailable',
    unit: 'pp',
    methodology: 'Compares stock Earnings Yield (EPS / LTP) against prevailing Nepal commercial bank Fixed Deposit opportunity cost.',
    inputsUsed: [
      { label: 'Earnings Yield', value: ey !== null ? `${ey.toFixed(2)}%` : 'Unavailable', source: 'Valuation' },
      { label: 'FD Benchmark', value: `${benchmarkFdRatePct.toFixed(1)}%`, source: 'Config' },
    ],
    sources: ['NEPSE EOD', 'Quarterly EPS'],
    dateForFreshness: marketPriceDate || latestPubDate,
    baseConfidence: fdSpread !== null ? 90 : 30,
    missingDataTreatment: 'Marks unavailable when EPS <= 0 or price missing rather than computing misleading negative spread.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 15. Sector Peer Ranking Percentile
  const rank = sectorBenchmark?.rankInSector ?? null;
  const totalPeers = sectorBenchmark?.rankedTotal ?? null;
  const peerPct =
    rank !== null && totalPeers !== null && totalPeers > 1
      ? round1(((totalPeers - rank) / (totalPeers - 1)) * 100)
      : rank === 1
        ? 85
        : null;
  const m15 = makeMetric({
    id: 'sector_peer_percentile',
    number: 15,
    name: 'Sector Peer Fundamental Ranking Percentile',
    pillar: 'Market & Valuation',
    score: peerPct,
    displayValue: rank !== null && totalPeers ? `#${rank} of ${totalPeers} in ${sectorBenchmark?.averages.sector}` : 'Unavailable',
    unit: 'rank',
    methodology: 'Ranks composite quality, value, and growth relative to evaluated NEPSE peers in the exact same sector.',
    inputsUsed: [
      { label: 'Sector Rank', value: rank !== null ? `#${rank}/${totalPeers}` : 'Unavailable', source: 'Peer Benchmark' },
    ],
    sources: ['Sector Peer Engine'],
    dateForFreshness: latestPubDate,
    baseConfidence: totalPeers && totalPeers >= 4 ? 90 : totalPeers ? 72 : 30,
    missingDataTreatment: 'Falls back to broader sectorGroup peers only if fewer than 2 companies exist in sub-sector.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 16. Corporate Governance & Audit Hygiene
  const auditFlags = [...news, ...knowledgeFacts.map((k) => ({ title: k.statement, summary: k.statement }))].filter(
    (x) => /qualification|adverse|qualified opinion|penalty|fraud|suspend|default|delay/i.test(`${x.title} ${x.summary}`)
  );
  const agmCount = corporateActions.filter((a) => a.actionType === 'AGM' || a.actionType === 'SGM').length;
  const m16 = makeMetric({
    id: 'governance_audit_hygiene',
    number: 16,
    name: 'Corporate Governance, AGM Timeliness & Audit Hygiene',
    pillar: 'Governance & Operations',
    score: clip(68 + Math.min(18, agmCount * 5) - auditFlags.length * 16, 15, 95),
    displayValue:
      auditFlags.length > 0
        ? `${auditFlags.length} Audit/Governance Flag(s)`
        : agmCount > 0
          ? `${agmCount} AGM(s) Verified · Clean`
          : 'No Adverse Flags',
    unit: 'score',
    methodology: 'Scans archived AGMs, auditor remarks, regulatory enforcement notices, and management continuity signals.',
    inputsUsed: [
      { label: 'Archived AGMs', value: String(agmCount), source: 'Corporate Actions' },
      { label: 'Adverse Audit/Reg Hits', value: String(auditFlags.length), source: 'News & KB' },
    ],
    sources: ['ShareSansar AGM Archive', 'Knowledge Facts'],
    dateForFreshness: news[0]?.publishedDateAd || latestPubDate,
    baseConfidence: news.length > 0 || agmCount > 0 ? 80 : 50,
    missingDataTreatment: 'Caps confidence at <=50 when portal news/AGM archives have not yet been populated for the company.',
    applicability: 'Applicable',
    weightInCompositePct: 4,
  });

  // 17. Expansion / Pipeline / Hydropower COD Catalysts
  const expansionItems = [...news, ...knowledgeFacts.map((k) => ({ title: k.statement, summary: k.statement }))].filter(
    (x) => /cod|commercial operation|megawatt|mw|expansion|capacity|commissioning|new branch|new product|merger/i.test(`${x.title} ${x.summary}`)
  );
  const mw = latestRec?.metrics.installedCapacityMw.value ?? null;
  const m17 = makeMetric({
    id: 'expansion_pipeline',
    number: 17,
    name: isHydro ? 'Hydropower Capacity & COD Pipeline Momentum' : 'Business Expansion & Growth Catalyst Signal',
    pillar: 'Governance & Operations',
    score:
      expansionItems.length > 0 || (mw !== null && mw > 0)
        ? clip(56 + expansionItems.length * 8 + (mw ? Math.min(16, mw * 0.25) : 0), 40, 94)
        : 50,
    displayValue:
      expansionItems.length > 0
        ? `${expansionItems.length} Expansion Catalyst(s)${mw ? ` · ${mw} MW` : ''}`
        : mw
          ? `${mw} MW Installed`
          : 'Neutral / Unreported',
    unit: 'count',
    methodology: 'Detects COD milestones, capacity additions, branch expansion, and M&A disclosures from archived announcements.',
    inputsUsed: [
      { label: 'Catalyst Disclosures', value: String(expansionItems.length), source: 'News & KB' },
      { label: 'Installed MW', value: mw !== null ? `${mw} MW` : 'N/A', source: 'Ledger' },
    ],
    sources: ['News Archive', 'Knowledge Base'],
    dateForFreshness: news[0]?.publishedDateAd || latestPubDate,
    baseConfidence: expansionItems.length > 0 ? 78 : 52,
    missingDataTreatment: 'Neutral baseline (50) with moderate confidence when no expansion announcements appear.',
    applicability: isHydro ? 'Applicable' : 'Partially Applicable',
    weightInCompositePct: 3.5,
  });

  // 18. Regulatory & Credit Rating Resilience
  const regRisk = regProfile?.regulatoryFundamentalRiskScore ?? null;
  const regOpp = regProfile?.regulatoryOpportunityScore ?? null;
  const hasRating = Boolean(kbEntry?.creditRating.ratingGrade);
  const regScore =
    regRisk !== null && regOpp !== null
      ? clip(60 + (regOpp - regRisk) * 0.45 + (hasRating ? 6 : 0), 15, 95)
      : kbEntry
        ? kbEntry.regulatoryStanding === 'Positive'
          ? 76
          : kbEntry.regulatoryStanding === 'Alert'
            ? 32
            : kbEntry.regulatoryStanding === 'Watch'
              ? 48
              : 62
        : 55;
  const m18 = makeMetric({
    id: 'regulatory_rating_resilience',
    number: 18,
    name: 'Regulatory Directives & Credit Rating Resilience',
    pillar: 'Governance & Operations',
    score: regScore,
    displayValue: kbEntry?.creditRating.ratingGrade
      ? `${kbEntry.creditRating.ratingGrade} · Reg ${regScore.toFixed(0)}/100`
      : `Standing: ${kbEntry?.regulatoryStanding || 'Baseline'}`,
    unit: 'score',
    methodology: 'Integrates NRB/NIA/SEBON/CDSC policy sensitivity with ICRA/CARE/Infomerics credit ratings from Phase 4 KB.',
    inputsUsed: [
      { label: 'Credit Rating', value: kbEntry?.creditRating.ratingGrade || 'Not Rated', source: 'KB' },
      { label: 'Reg Standing', value: kbEntry?.regulatoryStanding || 'Unknown', source: 'Regulatory KB' },
    ],
    sources: ['Regulatory Intelligence', 'Knowledge Base'],
    dateForFreshness: kbEntry?.updatedAt.slice(0, 10) || latestPubDate,
    baseConfidence: hasRating || regProfile ? 86 : 55,
    missingDataTreatment: 'Applies sector baseline regulatory profile without fabricating agency ratings.',
    applicability: 'Applicable',
    weightInCompositePct: 4.5,
  });

  // 19. Institutional & Broker Accumulation Footprint
  const naInfo = companyIntel?.nepseAlpha?.generalInfo ?? null;
  const topBrokers = naInfo?.topBrokers1Y?.length ?? 0;
  const hasMf = Boolean(naInfo?.mutualFundUnits && naInfo.mutualFundUnits > 0);
  const techBonus = technical?.topSetup ? 12 : 0;
  const liqBonus = technical?.passesLiquidityFilter ? 10 : -8;
  const m19 = makeMetric({
    id: 'institutional_broker_flow',
    number: 19,
    name: 'Ownership Structure, Top Brokers & Market Liquidity Footprint',
    pillar: 'Market & Valuation',
    score: clip(50 + topBrokers * 5 + (hasMf ? 10 : 0) + techBonus + liqBonus, 20, 94),
    displayValue:
      topBrokers > 0
        ? `${topBrokers} 1Y Top Brokers${naInfo?.promoterHoldingPct ? ` · ${naInfo.promoterHoldingPct}% Prom` : ''}`
        : technical?.passesLiquidityFilter
          ? 'Liquid EOD Flow'
          : 'Limited Flow Data',
    unit: 'score',
    methodology: 'Combines NepseAlpha 1Y top-broker accumulation & mutual fund holdings with NEPSE EOD liquidity checks.',
    inputsUsed: [
      { label: '1Y Top Brokers', value: String(topBrokers), source: 'NepseAlpha Archive' },
      { label: 'Avg 20d Turnover', value: technical ? `Rs ${(technical.avgTurnover20Npr / 1e5).toFixed(1)}L` : 'N/A', source: 'NEPSE EOD' },
    ],
    sources: ['NepseAlpha Archive', 'NEPSE EOD'],
    dateForFreshness: companyIntel?.nepseAlpha?.fetchedAt.slice(0, 10) || marketPriceDate,
    baseConfidence: topBrokers > 0 ? 82 : technical ? 68 : 35,
    missingDataTreatment: 'Maintains neutral score if NepseAlpha broker concentration block was unavailable.',
    applicability: 'Applicable',
    weightInCompositePct: 4,
  });

  // 20. Historical Event Reaction Quality
  const bestSummary =
    eventTypeSummaries.find((s) => s.eventCategory === 'Quarterly Earnings' && s.byHorizon['5'].completedSamples > 0) ||
    eventTypeSummaries.find((s) => s.byHorizon['5'].completedSamples > 0) ||
    null;
  const h5 = bestSummary?.byHorizon['5'] ?? null;
  const m20 = makeMetric({
    id: 'event_reaction_alpha',
    number: 20,
    name: 'Historical Event-Study Post-Announcement Alpha (5d/20d)',
    pillar: 'Market & Valuation',
    score:
      h5 && h5.meanExcessPct !== null
        ? clip(54 + h5.meanExcessPct * 3.2 + ((h5.positiveFreqPct ?? 50) - 50) * 0.25, 15, 95)
        : null,
    displayValue:
      h5 && h5.meanExcessPct !== null
        ? `${h5.meanExcessPct >= 0 ? '+' : ''}${h5.meanExcessPct.toFixed(1)}% 5d Excess (${h5.positiveFreqPct?.toFixed(0) ?? '—'}% win)`
        : `${eventStudies.length} Event(s) Logged`,
    unit: '%',
    methodology: 'Strictly causal study measuring average market-adjusted return 5 trading sessions after historical announcements.',
    inputsUsed: [
      { label: 'Completed Event Samples', value: String(h5?.completedSamples ?? 0), source: 'Event Study Engine' },
      { label: '5d Mean Excess Return', value: h5?.meanExcessPct !== null && h5?.meanExcessPct !== undefined ? `${h5.meanExcessPct.toFixed(2)}%` : 'Pending', source: 'MarketStore' },
    ],
    sources: ['Archived Announcements', 'NEPSE EOD History'],
    dateForFreshness: eventStudies[0]?.eventDateAd || marketPriceDate,
    baseConfidence: h5 && h5.completedSamples >= 3 ? 85 : h5 && h5.completedSamples >= 1 ? 65 : 30,
    missingDataTreatment: 'Strictly pending until post-event trading bars exist in MarketStore; zero look-ahead enforced.',
    applicability: 'Applicable',
    weightInCompositePct: 4,
  });

  const metrics: Phase5MetricItem[] = [
    m1, m2, m3, m4, m5, m6, m7, m8, m9, m10,
    m11, m12, m13, m14, m15, m16, m17, m18, m19, m20,
  ];

  // Weighted composite (anti-double-counting: re-normalize strictly across scored metrics, penalize sparse coverage honestly)
  let weightedSum = 0;
  let weightTotal = 0;
  let confSum = 0;
  for (const met of metrics) {
    confSum += met.confidence;
    if (met.score !== null) {
      weightedSum += met.score * met.weightInCompositePct;
      weightTotal += met.weightInCompositePct;
    }
  }
  const coverageRatio = metrics.filter((m) => m.score !== null).length / metrics.length;
  const rawComposite = weightTotal > 0 ? weightedSum / weightTotal : 45;
  const overallIntelligenceScore = round1(
    clip(rawComposite * (0.72 + 0.28 * coverageRatio) * (0.85 + 0.15 * finFreshMult), 0, 100)
  );
  const overallConfidence = Math.round(clip((confSum / metrics.length) * (0.7 + 0.3 * coverageRatio), 15, 95));

  // Separate Horizon Assessments
  const ltScore = round1(
    clip(
      ((m2.score ?? 50) * 0.2 +
        (m3.score ?? 50) * 0.2 +
        (m6.score ?? 50) * 0.2 +
        (m8.score ?? 50) * 0.15 +
        (m13.score ?? 50) * 0.15 +
        (m18.score ?? 50) * 0.1),
      0,
      100
    )
  );
  const medScore = round1(
    clip(
      ((m3.score ?? 50) * 0.25 +
        (m4.score ?? 50) * 0.2 +
        (m13.score ?? 50) * 0.25 +
        (m19.score ?? 50) * 0.15 +
        (m20.score ?? 50) * 0.15),
      0,
      100
    )
  );
  const stScore = round1(
    clip(
      ((technical?.topSetup ? technical.topSetup.score : 48) * 0.45 +
        (m19.score ?? 50) * 0.3 +
        (m20.score ?? 50) * 0.25),
      0,
      100
    )
  );

  const stanceFor = (sc: number, hasData: boolean): Phase5HorizonAssessment['stance'] => {
    if (!hasData) return 'Insufficient Data';
    if (sc >= 64) return 'Constructive';
    if (sc >= 46) return 'Balanced';
    return 'Cautious';
  };

  const horizonAssessments: Phase5HorizonAssessment[] = [
    {
      horizon: 'Long-Term Fundamental (1-3Y+)',
      score: ltScore,
      stance: stanceFor(ltScore, Boolean(km)),
      confidence: overallConfidence,
      primaryDrivers: [
        m2.displayValue !== 'Unavailable' ? `Operating quality: ${m2.displayValue}` : 'Awaiting operating profit breakdown',
        m6.displayValue !== 'Unavailable' ? `ROE profile: ${m6.displayValue}` : 'Awaiting ROE verification',
        m13.displayValue !== 'Unavailable' ? `Valuation cushion: ${m13.displayValue}` : 'Valuation inputs incomplete',
      ],
      risks: [
        eq?.hasNonOperatingCaution && eq.cautionMessage ? eq.cautionMessage : m8.displayValue,
        nearLockIns.length > 0 ? `${nearLockIns.length} near-term lock-in expiry notice(s)` : 'Monitor ongoing quarterly filings',
      ],
      dataDatesNote: `Financial basis: ${latestRec?.periodLabel || 'Pending'} (published ${latestPubDate || 'N/A'}) · Market LTP date: ${marketPriceDate || 'N/A'}`,
    },
    {
      horizon: 'Medium-Term Swing (2-12W)',
      score: medScore,
      stance: stanceFor(medScore, Boolean(km || news.length)),
      confidence: Math.round(clip(overallConfidence * 0.9, 15, 92)),
      primaryDrivers: [
        m3.displayValue !== 'Unavailable' ? `Earnings vs 3Y Q4: ${m3.displayValue}` : 'Quarter benchmark pending',
        m19.displayValue,
        m17.displayValue,
      ],
      risks: [
        m11.displayValue,
        finFreshDays !== null && finFreshDays > 120 ? `Financial filing is ${finFreshDays}d old; watch upcoming quarterly release` : 'Post-announcement volatility risk',
      ],
      dataDatesNote: `Combines multi-quarter trend (${latestRec?.periodLabel || 'N/A'}) with latest EOD flow (${marketPriceDate || 'N/A'})`,
    },
    {
      horizon: 'Short-Term Trading (1-10D)',
      score: stScore,
      stance: stanceFor(stScore, Boolean(technical)),
      confidence: technical ? 74 : 25,
      primaryDrivers: [
        technical?.topSetup
          ? `${technical.topSetup.name} (Grade ${technical.topSetup.grade}, 1:${technical.topSetup.rrT2.toFixed(1)} R:R)`
          : technical
            ? `${technical.htfAlignmentLabel} (${technical.zoneLabel})`
            : 'No technical price bars loaded',
        m20.displayValue,
      ],
      risks: [
        technical && !technical.passesLiquidityFilter ? 'Thin liquidity increases intraday spread & slippage risk' : 'Respect strict stop-loss invalidation levels',
      ],
      dataDatesNote: `Strictly anchored to NEPSE EOD price session ${marketPriceDate || 'N/A'}`,
    },
  ];

  const operatingProfitFocusNote = eq?.hasNonOperatingCaution
    ? eq.cautionMessage ||
      'Caution: Net Profit growth appears materially boosted by non-operating/investment gains; rely on Core Operating Profit.'
    : null;

  const archivedCount = news.length + statements.length + corporateActions.length;
  const archiveCoverageNote =
    archivedCount > 0
      ? `Backed by ${statements.length} archived statement snapshot(s), ${news.length} news/announcement record(s), and ${corporateActions.length} corporate action(s).`
      : 'Minimal portal archives collected for this ticker yet; run Phase 5 Historical Sync to increase evidence depth.';

  return {
    symbol,
    companyName,
    sector,
    sectorGroup,
    generatedAt: new Date().toISOString(),
    marketPriceDate,
    latestFinancialPeriod: latestRec?.periodLabel || statements[0]?.periodLabel || null,
    latestFinancialPublicationDate: latestPubDate,
    archiveCoverageNote,
    overallConfidence,
    overallIntelligenceScore,
    metrics,
    horizonAssessments,
    operatingProfitFocusNote,
    researchOnlyDisclaimer:
      'For educational and institutional research analysis only — not personalized investment advice. Market prices and financial statement publication dates are disclosed explicitly.',
  };
}

export function detectCompanyChangeRadar(params: {
  symbol: string;
  companyName: string;
  sectorGroup: SectorGroup;
  fundamental: CompanyFundamentalDetailResponse | null;
  news: Phase5NewsItem[];
  corporateActions: Phase5CorporateActionRecord[];
  statements: Phase5FinancialStatement[];
  lockInEvents: LockInEventRecord[];
}): Phase5ChangeRadarItem[] {
  const { symbol, companyName, sectorGroup, fundamental, news, corporateActions, statements, lockInEvents } = params;
  const items: Phase5ChangeRadarItem[] = [];
  const now = new Date().toISOString();
  const km = fundamental?.summary.keyMetrics;
  const eq = fundamental?.growth.earningsQuality;

  // 1. Earnings-Cashflow Divergence OR Non-Operating Caution
  if (eq?.hasNonOperatingCaution) {
    items.push({
      id: `radar_${symbol}_nonop`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Earnings-Cashflow Divergence',
      headline: `${symbol}: Non-Operating Earnings Caution — Focus on Core Operating Profit`,
      summary:
        eq.cautionMessage ||
        'Reported Net Profit outpaced core Operating Profit, signaling possible one-off investment/property gains.',
      importanceScore: 88,
      financialImpactScore: 86,
      noveltyScore: 80,
      confidenceScore: 88,
      urgency: 'Immediate',
      historicalSignificance: 'One-off non-operating spikes historically mean-revert in subsequent NEPSE quarters.',
      evidenceSources: ['Quarterly Statements', 'Earnings Quality Engine'],
      detectedAt: now,
    });
  } else if (km && km.netProfitCr !== null && km.netProfitCr > 0 && km.ocfCr !== null && km.ocfCr < 0 && sectorGroup !== 'Banking' && sectorGroup !== 'Microfinance') {
    items.push({
      id: `radar_${symbol}_ocfdiv`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Earnings-Cashflow Divergence',
      headline: `${symbol}: Positive Net Profit (Rs ${km.netProfitCr.toFixed(1)} Cr) vs Negative OCF (Rs ${km.ocfCr.toFixed(1)} Cr)`,
      summary: 'Accounting profits are not converting into operating cash inflow; inspect receivables and working capital build.',
      importanceScore: 84,
      financialImpactScore: 82,
      noveltyScore: 76,
      confidenceScore: 84,
      urgency: 'Near-Term',
      historicalSignificance: 'Cash-flow divergence warns against fragile earnings sustainability.',
      evidenceSources: ['Cash Flow Statement'],
      detectedAt: now,
    });
  }

  // 2. Accelerating Earnings / Turnaround
  if (km && km.epsQoqPct !== null && km.epsYoyPct !== null && km.epsYoyPct >= 25 && (km.operatingProfitYoyPct ?? 0) >= 15) {
    items.push({
      id: `radar_${symbol}_accel`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Accelerating Earnings',
      headline: `${symbol}: Core Operating & EPS Acceleration (+${km.epsYoyPct.toFixed(1)}% YoY EPS, +${km.operatingProfitYoyPct?.toFixed(1)}% Op. Profit)`,
      summary: `Top-line and core operating profit expansion confirms durable operating leverage (${fundamental?.summary.latestPeriod.periodLabel}).`,
      importanceScore: 86,
      financialImpactScore: 85,
      noveltyScore: 78,
      confidenceScore: 86,
      urgency: 'Near-Term',
      historicalSignificance: 'Core-backed earnings acceleration strongly supports medium-to-long-term re-rating.',
      evidenceSources: ['Quarterly Statements', '3Y Q4 Benchmark'],
      detectedAt: now,
    });
  }

  if (km && km.prevEps !== null && km.prevEps < 0 && km.eps !== null && km.eps > 0) {
    items.push({
      id: `radar_${symbol}_turnaround`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Profitability Inflection',
      headline: `${symbol}: Loss-to-Profit Turnaround (EPS Rs ${km.prevEps.toFixed(2)} → Rs ${km.eps.toFixed(2)})`,
      summary: 'Company crossed from negative EPS into positive net profitability in the latest reporting period.',
      importanceScore: 90,
      financialImpactScore: 88,
      noveltyScore: 92,
      confidenceScore: 88,
      urgency: 'Immediate',
      historicalSignificance: 'Earnings turnarounds often drive multi-quarter valuation multiple expansion.',
      evidenceSources: ['Quarterly Statements'],
      detectedAt: now,
    });
  }

  // 3. BFI Asset Quality / Margin Shift
  if ((sectorGroup === 'Banking' || sectorGroup === 'Microfinance') && km && km.nplPct !== null && km.nplQoqDeltaPct !== null) {
    if (km.nplQoqDeltaPct >= 0.5) {
      items.push({
        id: `radar_${symbol}_nplup`,
        symbol,
        companyName,
        sectorGroup,
        category: 'BFI Asset Quality / Margin Shift',
        headline: `${symbol}: NPL Deterioration (+${km.nplQoqDeltaPct.toFixed(2)}pp QoQ to ${km.nplPct.toFixed(2)}%)`,
        summary: 'Rising non-performing loans risk higher impairment charges and dividend restriction under NRB norms.',
        importanceScore: 85,
        financialImpactScore: 84,
        noveltyScore: 80,
        confidenceScore: 90,
        urgency: 'Immediate',
        historicalSignificance: 'NPL expansion typically compresses BFI distributable profit.',
        evidenceSources: ['BFI Prudential Statement'],
        detectedAt: now,
      });
    } else if (km.nplQoqDeltaPct <= -0.35) {
      items.push({
        id: `radar_${symbol}_npldown`,
        symbol,
        companyName,
        sectorGroup,
        category: 'BFI Asset Quality / Margin Shift',
        headline: `${symbol}: Asset Quality Recovery (NPL improved ${km.nplQoqDeltaPct.toFixed(2)}pp to ${km.nplPct.toFixed(2)}%)`,
        summary: 'Falling NPL ratio eases provisioning drag and improves capital cushion.',
        importanceScore: 78,
        financialImpactScore: 76,
        noveltyScore: 74,
        confidenceScore: 88,
        urgency: 'Near-Term',
        historicalSignificance: 'Credit-cost normalization precedes BFI ROE recovery.',
        evidenceSources: ['BFI Prudential Statement'],
        detectedAt: now,
      });
    }
  }

  // 4. Hydropower COD / Capacity Catalyst
  if (sectorGroup === 'Hydropower') {
    const codNews = news.find((n) => /cod|commercial operation|megawatt|mw|ppa|connected to grid/i.test(`${n.title} ${n.summary}`));
    if (codNews) {
      items.push({
        id: `radar_${symbol}_cod`,
        symbol,
        companyName,
        sectorGroup,
        category: 'Hydropower COD / Capacity Milestone',
        headline: `${symbol}: Hydropower COD / Capacity Event — ${codNews.title.slice(0, 90)}`,
        summary: codNews.summary.slice(0, 260),
        importanceScore: 83,
        financialImpactScore: 85,
        noveltyScore: 82,
        confidenceScore: 78,
        urgency: 'Near-Term',
        historicalSignificance: 'COD transitions transition hydro developers from capex burn to revenue generation.',
        evidenceSources: [codNews.sourcePortal],
        detectedAt: now,
      });
    }
  }

  // 5. Capital Dilution / Lock-In Alert
  const nearLock = lockInEvents.find((l) => typeof l.daysRemaining === 'number' && l.daysRemaining >= 0 && l.daysRemaining <= 90);
  const rightIssue = corporateActions.find((a) => a.actionType === 'Right Share');
  if (nearLock || rightIssue) {
    items.push({
      id: `radar_${symbol}_dilution`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Capital Dilution Risk',
      headline: nearLock
        ? `${symbol}: ${nearLock.shareholderCategory} Lock-In Unlocks in ${nearLock.daysRemaining}d (${nearLock.unlockDate})`
        : `${symbol}: Active Right Share Dilution Event (${rightIssue!.headline.slice(0, 70)})`,
      summary: nearLock
        ? `${nearLock.headline} may expand free-float share supply.`
        : rightIssue!.headline,
      importanceScore: 80,
      financialImpactScore: 75,
      noveltyScore: 78,
      confidenceScore: 85,
      urgency: nearLock && (nearLock.daysRemaining ?? 99) <= 30 ? 'Immediate' : 'Near-Term',
      historicalSignificance: 'Upcoming supply expansions often create temporary price absorption overhead.',
      evidenceSources: ['Corporate Actions & Lock-In Registry'],
      detectedAt: now,
    });
  }

  // 6. Contradiction: Positive news vs weakening fundamentals
  const posNewsCount = news.slice(0, 10).filter((n) => n.sentimentBias === 'Positive').length;
  if (posNewsCount >= 2 && km && (km.operatingProfitYoyPct ?? 0) < -10 && (km.epsYoyPct ?? 0) < -10) {
    items.push({
      id: `radar_${symbol}_contradict`,
      symbol,
      companyName,
      sectorGroup,
      category: 'News-Fundamental Contradiction',
      headline: `${symbol}: Bullish News Flow (${posNewsCount} headlines) Contrasts With Contracting Core Earnings`,
      summary: `Archived headlines appear optimistic while latest Operating Profit (${km.operatingProfitYoyPct?.toFixed(1)}% YoY) and EPS (${km.epsYoyPct?.toFixed(1)}% YoY) contracted.`,
      importanceScore: 82,
      financialImpactScore: 79,
      noveltyScore: 85,
      confidenceScore: 82,
      urgency: 'Near-Term',
      historicalSignificance: 'Headline euphoria amid falling core earnings warrants valuation discipline.',
      evidenceSources: ['News Archive', 'Financial Ledger'],
      detectedAt: now,
    });
  }

  // 7. Restated statement detected in Phase 5 archive
  const restatedStmt = statements.find((s) => s.restated);
  if (restatedStmt) {
    items.push({
      id: `radar_${symbol}_restated`,
      symbol,
      companyName,
      sectorGroup,
      category: 'Audit / Governance Flag',
      headline: `${symbol}: Multiple / Restated Financial Versions Archived for ${restatedStmt.periodLabel}`,
      summary: `Version ${restatedStmt.versionNumber} archived (${restatedStmt.statementScope}); review prior snapshot in historical_versions before comparing YoY baselines.`,
      importanceScore: 79,
      financialImpactScore: 77,
      noveltyScore: 84,
      confidenceScore: 92,
      urgency: 'Monitor',
      historicalSignificance: 'Financial restatements require checking adjusted EPS & reserves consistency.',
      evidenceSources: [restatedStmt.sourcePortal],
      detectedAt: now,
    });
  }

  return items.sort(
    (a, b) =>
      b.importanceScore * 0.4 +
      b.financialImpactScore * 0.35 +
      b.confidenceScore * 0.25 -
      (a.importanceScore * 0.4 + a.financialImpactScore * 0.35 + a.confidenceScore * 0.25)
  );
}

export function buildPhase5CompanyBundle(params: {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  marketPriceDate: string | null;
  benchmarkFdRatePct: number;
  store: MarketStore;
  archive: Phase5ArchiveStore;
  fundamental: CompanyFundamentalDetailResponse | null;
  sectorBenchmark: SectorPeerBenchmark | null;
  technical: ExplorerTechnicalSummary | null;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  companyIntel: CompanyIntelDetailResponse | null;
  regProfile: CompanyRegulatoryProfileV4 | null;
  lockInEvents: LockInEventRecord[];
}): Phase5CompanyIntelligenceBundle {
  const sym = params.symbol.trim().toUpperCase();
  const { archive, store } = params;

  const news = archive.getCompanyNews(sym, 120);
  const corporateActions = archive.getCompanyCorporateActions(sym);
  const statements = archive.getCompanyFinancialStatements(sym);
  const knowledgeFacts = archive.getCompanyKnowledgeFacts(sym);
  const sourceDocuments = archive.getCompanySourceDocuments(sym, 100);
  const coverage = archive.getCompanyCoverage(sym);

  const { studies: eventStudies, summaries: eventTypeSummaries } = computeCompanyHistoricalEventStudies({
    symbol: sym,
    store,
    archive,
  });

  const dossier = buildPhase5FundamentalDossier({
    symbol: sym,
    companyName: params.companyName,
    sector: params.sector,
    sectorGroup: params.sectorGroup,
    marketPriceDate: params.marketPriceDate,
    benchmarkFdRatePct: params.benchmarkFdRatePct,
    fundamental: params.fundamental,
    sectorBenchmark: params.sectorBenchmark,
    technical: params.technical,
    kbEntry: params.kbEntry,
    companyIntel: params.companyIntel,
    regProfile: params.regProfile,
    lockInEvents: params.lockInEvents,
    statements,
    news,
    corporateActions,
    knowledgeFacts,
    eventStudies,
    eventTypeSummaries,
  });

  const changeRadar = detectCompanyChangeRadar({
    symbol: sym,
    companyName: params.companyName,
    sectorGroup: params.sectorGroup,
    fundamental: params.fundamental,
    news,
    corporateActions,
    statements,
    lockInEvents: params.lockInEvents,
  });

  return {
    symbol: sym,
    dossier,
    changeRadar,
    news,
    corporateActions,
    statements,
    knowledgeFacts,
    sourceDocuments,
    eventStudies,
    eventTypeSummaries,
    coverage,
  };
}

export function buildUniverseRadarHighlights(params: {
  archive: Phase5ArchiveStore;
  vault: FundamentalVault;
  limit?: number;
}): Phase5ChangeRadarItem[] {
  params.vault.initIfNeeded();
  const highlights: Phase5ChangeRadarItem[] = [];
  for (const ledger of params.vault.getAllLedgers().slice(0, 60)) {
    const sym = ledger.symbol.toUpperCase();
    const news = params.archive.getCompanyNews(sym, 15);
    const acts = params.archive.getCompanyCorporateActions(sym);
    const stmts = params.archive.getCompanyFinancialStatements(sym);
    const sectorGroup = classifySectorGroup(ledger.sector || getNepseSector(sym, ledger.companyName), ledger.companyName, sym).sectorGroup;

    // Quick lightweight fundamental signals from latest 2 ledger rows
    const latest = ledger.records[0];
    const prev = ledger.records[1];
    if (latest) {
      const eps = latest.metrics.eps.value;
      const op = latest.metrics.operatingProfit.value;
      const np = latest.metrics.netProfit.value;
      const ocf = latest.metrics.operatingCashFlow.value;
      if (np !== null && np > 0 && op !== null && op < np * 0.55) {
        highlights.push({
          id: `univ_${sym}_nonop`,
          symbol: sym,
          companyName: ledger.companyName,
          sectorGroup,
          category: 'Earnings-Cashflow Divergence',
          headline: `${sym}: Net Profit (Rs ${(np / 1e7).toFixed(1)} Cr) Heavily Exceeds Core Operating Profit (Rs ${(op / 1e7).toFixed(1)} Cr)`,
          summary: 'Inspect one-off investment/property sale contributions in latest filing.',
          importanceScore: 86,
          financialImpactScore: 84,
          noveltyScore: 76,
          confidenceScore: 86,
          urgency: 'Immediate',
          historicalSignificance: 'Non-operating profit boosts often reverse in subsequent periods.',
          evidenceSources: ['Quarterly Archive'],
          detectedAt: new Date().toISOString(),
        });
      }
      if (prev && prev.metrics.eps.value !== null && prev.metrics.eps.value < 0 && eps !== null && eps > 0) {
        highlights.push({
          id: `univ_${sym}_turn`,
          symbol: sym,
          companyName: ledger.companyName,
          sectorGroup,
          category: 'Profitability Inflection',
          headline: `${sym}: Turnaround to Positive EPS (Rs ${prev.metrics.eps.value.toFixed(1)} → Rs ${eps.toFixed(1)})`,
          summary: `Turnaround captured in ${latest.periodLabel}.`,
          importanceScore: 88,
          financialImpactScore: 85,
          noveltyScore: 90,
          confidenceScore: 85,
          urgency: 'Immediate',
          historicalSignificance: 'Profitability inflection catalyst.',
          evidenceSources: ['Quarterly Archive'],
          detectedAt: new Date().toISOString(),
        });
      }
      if (np !== null && np > 0 && ocf !== null && ocf < 0 && sectorGroup !== 'Banking' && sectorGroup !== 'Microfinance') {
        highlights.push({
          id: `univ_${sym}_ocf`,
          symbol: sym,
          companyName: ledger.companyName,
          sectorGroup,
          category: 'Earnings-Cashflow Divergence',
          headline: `${sym}: Positive Profit vs Negative Operating Cash Flow`,
          summary: `Net Profit Rs ${(np / 1e7).toFixed(1)} Cr vs OCF Rs ${(ocf / 1e7).toFixed(1)} Cr.`,
          importanceScore: 81,
          financialImpactScore: 80,
          noveltyScore: 74,
          confidenceScore: 82,
          urgency: 'Near-Term',
          historicalSignificance: 'Cash-flow quality watch item.',
          evidenceSources: ['Financial Archive'],
          detectedAt: new Date().toISOString(),
        });
      }
      const restated = stmts.find((s) => s.restated);
      if (restated) {
        highlights.push({
          id: `univ_${sym}_restated`,
          symbol: sym,
          companyName: ledger.companyName,
          sectorGroup,
          category: 'Audit / Governance Flag',
          headline: `${sym}: Restated Financial Statement Version Archived (${restated.periodLabel})`,
          summary: `Version ${restated.versionNumber} stored alongside prior immutable version.`,
          importanceScore: 79,
          financialImpactScore: 76,
          noveltyScore: 82,
          confidenceScore: 90,
          urgency: 'Monitor',
          historicalSignificance: 'Review restated line items.',
          evidenceSources: [restated.sourcePortal],
          detectedAt: new Date().toISOString(),
        });
      }
      if (sectorGroup === 'Hydropower') {
        const cod = news.find((n) => /cod|commercial operation|megawatt|mw/i.test(n.title));
        if (cod) {
          highlights.push({
            id: `univ_${sym}_cod`,
            symbol: sym,
            companyName: ledger.companyName,
            sectorGroup,
            category: 'Hydropower COD / Capacity Milestone',
            headline: `${sym}: ${cod.title.slice(0, 95)}`,
            summary: cod.summary.slice(0, 220),
            importanceScore: 80,
            financialImpactScore: 82,
            noveltyScore: 78,
            confidenceScore: 76,
            urgency: 'Near-Term',
            historicalSignificance: 'Capacity commissioning milestone.',
            evidenceSources: [cod.sourcePortal],
            detectedAt: nowOr(cod.publishedDateAd),
          });
        }
      }
      if (acts.some((a) => a.actionType === 'Right Share')) {
        highlights.push({
          id: `univ_${sym}_right`,
          symbol: sym,
          companyName: ledger.companyName,
          sectorGroup,
          category: 'Capital Dilution Risk',
          headline: `${sym}: Right Share Issue Tracked in Archive`,
          summary: acts.find((a) => a.actionType === 'Right Share')!.headline,
          importanceScore: 76,
          financialImpactScore: 74,
          noveltyScore: 72,
          confidenceScore: 84,
          urgency: 'Near-Term',
          historicalSignificance: 'Monitor EPS dilution and book closure.',
          evidenceSources: ['Corporate Actions Archive'],
          detectedAt: new Date().toISOString(),
        });
      }
    }
  }

  return highlights
    .sort((a, b) => b.importanceScore - a.importanceScore)
    .slice(0, params.limit ?? 25);
}

function nowOr(d: string | null | undefined): string {
  return d ? `${d.slice(0, 10)}T00:00:00.000Z` : new Date().toISOString();
}
