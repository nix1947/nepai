import type {
  CompanyFundamentalDetailResponse,
  GrowthComparisons,
  QuarterlyStatementRecord,
  ScreenedCompanyRow,
  SectorGroup,
} from '../../src/types/fundamental.ts';
import type {
  AdditionalValuationMethods,
  ComprehensiveValuationResult,
  DcfProjectionYear,
  DcfValuationResult,
  FinancialPerformanceRow,
  HistoricalMultiplePoint,
  HistoricalValuationResult,
  RelativeValuationResult,
  ValuationAssumptionsConfig,
} from '../../src/types/valuation.ts';
import type { MarketStore } from '../marketStore.ts';
import { getSectorThresholds } from '../fundamental/sectorMethodology.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function median(vals: number[]): number | null {
  const clean = vals.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1
    ? round2(clean[mid])
    : round2((clean[mid - 1] + clean[mid]) / 2);
}

export function buildDefaultAssumptions(
  sectorGroup: SectorGroup,
  growth: GrowthComparisons,
  benchmarkFdRatePct = 6.5
): ValuationAssumptionsConfig {
  const cfg = getSectorThresholds(sectorGroup);
  const costOfEquityPct = round1(Math.max(10.5, benchmarkFdRatePct + 5.5, cfg.defaultCostOfEquityPct));
  const waccPct =
    sectorGroup === 'Banking' || sectorGroup === 'Microfinance' || sectorGroup === 'Insurance'
      ? costOfEquityPct
      : round1(Math.max(9.5, costOfEquityPct - 1.0));
  const baseGrowth =
    growth.epsCagr3yPct ?? growth.epsYoyPct ?? growth.netProfitYoyPct ?? cfg.sustainableGrowthCapPct;
  const explicitGrowthRatePct = round1(clip(baseGrowth, 3.0, Math.max(8, cfg.sustainableGrowthCapPct + 3)));

  return {
    waccPct,
    costOfEquityPct,
    terminalGrowthPct: 4.0,
    explicitGrowthRatePct,
    forecastYears: 10,
    exitEvEbitdaMultiple: sectorGroup === 'Hydropower' ? 10.5 : sectorGroup === 'Manufacturing' ? 11.0 : 9.5,
    targetPeMultiple: cfg.maxPe ? round1(cfg.maxPe * 0.78) : 16,
    targetPbMultiple: cfg.maxPb ? round1(cfg.maxPb * 0.75) : 2.0,
    dividendGrowthPct: round1(clip(explicitGrowthRatePct * 0.65, 2.5, 7.5)),
    bearHaircutPct: 22,
    bullPremiumPct: 24,
  };
}

function mergeAssumptions(
  defaults: ValuationAssumptionsConfig,
  overrides?: Partial<ValuationAssumptionsConfig>
): ValuationAssumptionsConfig {
  if (!overrides) return defaults;
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clip(v, min, max) : fallback;

  const waccPct = num(overrides.waccPct, defaults.waccPct, 6, 25);
  const terminalGrowthPct = num(
    overrides.terminalGrowthPct,
    defaults.terminalGrowthPct,
    0,
    Math.min(8, waccPct - 1.5)
  );
  return {
    waccPct,
    costOfEquityPct: num(overrides.costOfEquityPct, defaults.costOfEquityPct, 7, 25),
    terminalGrowthPct,
    explicitGrowthRatePct: num(overrides.explicitGrowthRatePct, defaults.explicitGrowthRatePct, -5, 30),
    forecastYears: Math.round(num(overrides.forecastYears, defaults.forecastYears, 5, 10)),
    exitEvEbitdaMultiple: num(overrides.exitEvEbitdaMultiple, defaults.exitEvEbitdaMultiple, 4, 25),
    targetPeMultiple: num(overrides.targetPeMultiple, defaults.targetPeMultiple, 5, 45),
    targetPbMultiple: num(overrides.targetPbMultiple, defaults.targetPbMultiple, 0.4, 8),
    dividendGrowthPct: num(overrides.dividendGrowthPct, defaults.dividendGrowthPct, 0, 12),
    bearHaircutPct: num(overrides.bearHaircutPct, defaults.bearHaircutPct, 5, 50),
    bullPremiumPct: num(overrides.bullPremiumPct, defaults.bullPremiumPct, 5, 60),
  };
}

function getLineValue(
  rec: QuarterlyStatementRecord,
  patterns: string[]
): number | null {
  for (const item of rec.rawLineItems || []) {
    const low = item.particulars.toLowerCase();
    if (patterns.some((p) => low.includes(p)) && item.numericValue !== null) {
      return item.numericValue;
    }
  }
  return null;
}

export function buildPerformanceHistory(
  statementsDesc: QuarterlyStatementRecord[]
): { rows: FinancialPerformanceRow[]; trendSummary: string[] } {
  const chrono = [...statementsDesc].sort((a, b) => a.sortKey - b.sortKey);
  const toCr = (v: number | null): number | null =>
    v !== null && Number.isFinite(v) ? round2(v / 1e7) : null;

  const yoyDiff = (cur: number | null, prev: number | null): number | null => {
    if (cur === null || prev === null || prev <= 0) return null;
    return round2(((cur - prev) / Math.abs(prev)) * 100);
  };

  const rowsChrono: FinancialPerformanceRow[] = chrono.map((st, idx) => {
    const m = st.metrics;
    const rev = m.revenue.value;
    const opProfit = m.operatingProfit.value ?? m.ebit.value;
    const depr = m.depreciation.value;
    const ebitda =
      opProfit !== null ? opProfit + (depr ?? 0) : null;
    const netProfit = m.netProfit.value;
    const assets = m.totalAssets.value;
    const wc =
      m.currentAssets.value !== null && m.currentLiabilities.value !== null
        ? m.currentAssets.value - m.currentLiabilities.value
        : null;
    const interestCov =
      opProfit !== null && m.interestExpense.value !== null && m.interestExpense.value > 0
        ? round2(opProfit / m.interestExpense.value)
        : null;
    const annualMult = st.quarter === 'Q1' ? 4 : st.quarter === 'Q2' ? 2 : st.quarter === 'Q3' ? 4 / 3 : 1;
    const assetUtil =
      rev !== null && assets !== null && assets > 0
        ? round2((rev * annualMult) / assets)
        : null;
    const opMargin =
      opProfit !== null && rev !== null && rev > 0
        ? round2((opProfit / rev) * 100)
        : null;

    // Look back for same quarter in prior fiscal year (or prior row if Annual)
    let priorYoy: QuarterlyStatementRecord | null = null;
    for (let j = idx - 1; j >= 0; j--) {
      if (chrono[j].fiscalYear !== st.fiscalYear && chrono[j].quarter === st.quarter) {
        priorYoy = chrono[j];
        break;
      }
    }
    if (!priorYoy && st.quarter === 'Annual' && idx > 0) {
      priorYoy = chrono[idx - 1];
    }

    return {
      fiscalYear: st.fiscalYear,
      periodLabel: st.periodLabel,
      quarter: st.quarter,
      publicationDate: st.publicationDate,
      revenueCr: toCr(rev),
      operatingProfitCr: toCr(opProfit),
      ebitdaCr: toCr(ebitda),
      netProfitCr: toCr(netProfit),
      eps: m.eps.value,
      bvps: m.bvps.value,
      operatingMarginPct: opMargin,
      netMarginPct: m.netProfitMarginPct.value,
      roePct: m.roePct.value,
      roicPct: m.roicPct.value,
      roaPct: m.roaPct.value,
      debtToEquity: m.debtToEquity.value,
      interestCoverage: interestCov,
      ocfCr: toCr(m.operatingCashFlow.value),
      fcfCr: toCr(m.freeCashFlow.value),
      capexCr: toCr(m.capex.value),
      workingCapitalCr: toCr(wc),
      assetUtilization: assetUtil,
      dividendYieldPct: m.dividendYieldPct.value,
      nplPct: m.nplPct.value,
      carPct: m.carPct.value,
      revenueYoyPct: yoyDiff(rev, priorYoy?.metrics.revenue.value ?? null),
      operatingProfitYoyPct: yoyDiff(
        opProfit,
        priorYoy?.metrics.operatingProfit.value ?? priorYoy?.metrics.ebit.value ?? null
      ),
      netProfitYoyPct: yoyDiff(netProfit, priorYoy?.metrics.netProfit.value ?? null),
      epsYoyPct: yoyDiff(m.eps.value, priorYoy?.metrics.eps.value ?? null),
      dataSource: st.dataSource,
      validationStatus: st.validationStatus,
    };
  });

  const rowsDesc = [...rowsChrono].reverse();
  const trendSummary: string[] = [];
  if (rowsDesc.length >= 2) {
    const cur = rowsDesc[0];
    const prev = rowsDesc[1];
    if (cur.netMarginPct !== null && prev.netMarginPct !== null) {
      const d = round2(cur.netMarginPct - prev.netMarginPct);
      trendSummary.push(
        d >= 0.5
          ? `Net margin expanding (+${d.toFixed(1)}pp to ${cur.netMarginPct.toFixed(1)}% in ${cur.periodLabel}).`
          : d <= -0.5
            ? `Net margin compressing (${d.toFixed(1)}pp to ${cur.netMarginPct.toFixed(1)}% in ${cur.periodLabel}).`
            : `Net margin stable near ${cur.netMarginPct.toFixed(1)}%.`
      );
    }
    if (cur.roePct !== null && prev.roePct !== null) {
      const d = round2(cur.roePct - prev.roePct);
      trendSummary.push(
        `ROE ${d >= 0 ? 'improved' : 'softened'} by ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp (${prev.roePct.toFixed(1)}% → ${cur.roePct.toFixed(1)}%).`
      );
    }
    if (cur.nplPct !== null && prev.nplPct !== null) {
      const d = round2(cur.nplPct - prev.nplPct);
      trendSummary.push(
        d > 0.25
          ? `Asset quality watch: NPL ratio climbed +${d.toFixed(2)}pp to ${cur.nplPct.toFixed(2)}%.`
          : d < -0.25
            ? `Asset quality improving: NPL declined ${d.toFixed(2)}pp to ${cur.nplPct.toFixed(2)}%.`
            : `NPL stable at ${cur.nplPct.toFixed(2)}%.`
      );
    }
    if (cur.epsYoyPct !== null) {
      trendSummary.push(
        `Latest YoY EPS growth: ${cur.epsYoyPct >= 0 ? '+' : ''}${cur.epsYoyPct.toFixed(1)}% (${cur.periodLabel}).`
      );
    }
  } else if (rowsDesc.length === 1) {
    trendSummary.push(
      `Only 1 period (${rowsDesc[0].periodLabel}) loaded so far; collect prior fiscal periods to establish multi-year margin & growth trajectories.`
    );
  } else {
    trendSummary.push('No verified financial statement periods loaded yet.');
  }

  return { rows: rowsDesc, trendSummary };
}

function computeDcfModel(
  rec: QuarterlyStatementRecord,
  assumptions: ValuationAssumptionsConfig
): DcfValuationResult {
  const m = rec.metrics;
  const isFinancial =
    rec.sectorGroup === 'Banking' ||
    rec.sectorGroup === 'Microfinance' ||
    rec.sectorGroup === 'Insurance';
  const shares = m.outstandingShares.value;
  const annualMult = rec.quarter === 'Q1' ? 4 : rec.quarter === 'Q2' ? 2 : rec.quarter === 'Q3' ? 4 / 3 : 1;

  if (isFinancial) {
    // For BFIs/Insurers, Free Cash Flow to Firm DCF is structurally distorted by customer deposits/loans;
    // model Equity Excess Return / Residual Earnings flow per share when EPS & BVPS exist.
    const eps = m.eps.value;
    if (eps === null || eps <= 0) {
      return {
        applicable: false,
        basisLabel: 'Excess Equity Earnings / Residual Income (BFI/Insurance)',
        baseFcfPerShare: null,
        waccPct: assumptions.costOfEquityPct,
        terminalGrowthPct: assumptions.terminalGrowthPct,
        pvExplicitNpr: null,
        pvTerminalNpr: null,
        enterpriseValuePerShareNpr: null,
        equityIntrinsicPerShareNpr: null,
        projections: [],
        note: 'Positive EPS is required to model BFI/Insurance discounted residual equity cash flows without fabrication.',
      };
    }
    const payoutRetention = 0.45; // Distributable equity cash flow proxy after regulatory capital retention
    const baseDistributable = round2(eps * payoutRetention);
    const ke = assumptions.costOfEquityPct / 100;
    const gStart = assumptions.explicitGrowthRatePct / 100;
    const gTerm = assumptions.terminalGrowthPct / 100;
    let pvSum = 0;
    let cf = baseDistributable;
    const projections: DcfProjectionYear[] = [];

    for (let yr = 1; yr <= assumptions.forecastYears; yr++) {
      const fade = (yr - 1) / Math.max(1, assumptions.forecastYears - 1);
      const gYr = gStart * (1 - fade) + gTerm * fade;
      cf = cf * (1 + gYr);
      const df = Math.pow(1 + ke, yr);
      const pv = cf / df;
      pvSum += pv;
      projections.push({
        year: yr,
        growthRatePct: round2(gYr * 100),
        projectedFcfPerShare: round2(cf),
        discountFactor: round2(df),
        presentValuePerShare: round2(pv),
      });
    }

    const bvps = m.bvps.value ?? 0;
    const terminalVal = (cf * (1 + gTerm)) / Math.max(0.02, ke - gTerm);
    const pvTerm = terminalVal / Math.pow(1 + ke, assumptions.forecastYears);
    const intrinsic = round1(pvSum + pvTerm + bvps * 0.25);

    return {
      applicable: true,
      basisLabel: 'Discounted Distributable Equity Flow (BFI/Insurance Adaptation)',
      baseFcfPerShare: baseDistributable,
      waccPct: assumptions.costOfEquityPct,
      terminalGrowthPct: assumptions.terminalGrowthPct,
      pvExplicitNpr: round1(pvSum),
      pvTerminalNpr: round1(pvTerm),
      enterpriseValuePerShareNpr: null,
      equityIntrinsicPerShareNpr: intrinsic,
      projections,
      note: 'Deposit-taking institutions retain earnings for NRB capital adequacy; model discounts estimated distributable equity flow at Cost of Equity.',
    };
  }

  // Non-financial DCF: prefer explicit FCF -> OCF - Capex -> Owner Earnings -> NOPAT/Earnings cash proxy
  let rawCashFlow: number | null = m.freeCashFlow.value ?? m.ownerEarnings.value ?? null;
  let basisLabel = 'Free Cash Flow / Share';
  if (rawCashFlow === null && m.operatingCashFlow.value !== null) {
    rawCashFlow = m.operatingCashFlow.value - Math.abs(m.capex.value ?? 0);
    basisLabel = 'Operating Cash Flow (Net of Disclosed CapEx)';
  }
  if (rawCashFlow !== null) {
    rawCashFlow = rawCashFlow * annualMult;
  }

  let baseFcfPerShare =
    rawCashFlow !== null && shares !== null && shares > 0
      ? round2(rawCashFlow / shares)
      : null;

  if (baseFcfPerShare === null && m.eps.value !== null && m.eps.value > 0) {
    // Only use conservative cash-conversion estimate when OCF is not disclosed in summary sheet, and label clearly
    baseFcfPerShare = round2(m.eps.value * 0.72);
    basisLabel = 'Estimated Owner Earnings Proxy (72% of Annualized EPS — OCF not disclosed)';
  }

  if (baseFcfPerShare === null || baseFcfPerShare <= 0) {
    return {
      applicable: false,
      basisLabel,
      baseFcfPerShare,
      waccPct: assumptions.waccPct,
      terminalGrowthPct: assumptions.terminalGrowthPct,
      pvExplicitNpr: null,
      pvTerminalNpr: null,
      enterpriseValuePerShareNpr: null,
      equityIntrinsicPerShareNpr: null,
      projections: [],
      note: 'Positive Free Cash Flow or EPS required for DCF; negative/missing cash flow cannot support a reliable DCF valuation.',
    };
  }

  const wacc = assumptions.waccPct / 100;
  const gStart = assumptions.explicitGrowthRatePct / 100;
  const gTerm = assumptions.terminalGrowthPct / 100;
  let pvSum = 0;
  let cf = baseFcfPerShare;
  const projections: DcfProjectionYear[] = [];

  for (let yr = 1; yr <= assumptions.forecastYears; yr++) {
    const fade = (yr - 1) / Math.max(1, assumptions.forecastYears - 1);
    const gYr = gStart * (1 - fade) + gTerm * fade;
    cf = cf * (1 + gYr);
    const df = Math.pow(1 + wacc, yr);
    const pv = cf / df;
    pvSum += pv;
    projections.push({
      year: yr,
      growthRatePct: round2(gYr * 100),
      projectedFcfPerShare: round2(cf),
      discountFactor: round2(df),
      presentValuePerShare: round2(pv),
    });
  }

  const terminalVal = (cf * (1 + gTerm)) / Math.max(0.025, wacc - gTerm);
  const pvTerm = terminalVal / Math.pow(1 + wacc, assumptions.forecastYears);
  const evPerShare = round1(pvSum + pvTerm);
  const netDebtPerShare =
    shares && shares > 0
      ? ((m.totalDebt.value ?? 0) - (m.cashAndEquivalents.value ?? 0)) / shares
      : 0;
  const equityPerShare = Math.max(0, round1(evPerShare - netDebtPerShare));

  return {
    applicable: true,
    basisLabel,
    baseFcfPerShare,
    waccPct: assumptions.waccPct,
    terminalGrowthPct: assumptions.terminalGrowthPct,
    pvExplicitNpr: round1(pvSum),
    pvTerminalNpr: round1(pvTerm),
    enterpriseValuePerShareNpr: evPerShare,
    equityIntrinsicPerShareNpr: equityPerShare,
    projections,
    note: `10-stage tapering growth (${assumptions.explicitGrowthRatePct}% → ${assumptions.terminalGrowthPct}%) discounted at ${assumptions.waccPct}% WACC, adjusted for net debt per share.`,
  };
}

function computeRelativeValuation(
  detail: CompanyFundamentalDetailResponse,
  sectorRows: ScreenedCompanyRow[],
  assumptions: ValuationAssumptionsConfig
): RelativeValuationResult {
  const latest = detail.statements[0];
  const m = latest.metrics;
  const price = detail.valuation.currentPrice;
  const shares = m.outstandingShares.value;
  const annualMult =
    latest.quarter === 'Q1' ? 4 : latest.quarter === 'Q2' ? 2 : latest.quarter === 'Q3' ? 4 / 3 : 1;

  const isFinancial =
    detail.summary.sectorGroup === 'Banking' ||
    detail.summary.sectorGroup === 'Microfinance' ||
    detail.summary.sectorGroup === 'Insurance';

  const ev = detail.valuation.enterpriseValue;
  const annualRev = m.revenue.value !== null ? m.revenue.value * annualMult : null;
  const annualEbitda =
    (m.operatingProfit.value ?? m.ebit.value) !== null
      ? ((m.operatingProfit.value ?? m.ebit.value)! + (m.depreciation.value ?? 0)) * annualMult
      : null;

  const currentEvEbitda =
    !isFinancial && ev !== null && annualEbitda !== null && annualEbitda > 0
      ? round2(ev / annualEbitda)
      : null;
  const currentEvSales =
    !isFinancial && ev !== null && annualRev !== null && annualRev > 0
      ? round2(ev / annualRev)
      : null;

  const peers = sectorRows.filter(
    (r) => r.symbol !== detail.summary.symbol && r.hasFundamentalData
  );
  const peerMedianPe = median(
    peers.map((p) => p.keyMetrics.pe).filter((v): v is number => v !== null && v > 0 && v < 120)
  );
  const peerMedianPb = median(
    peers.map((p) => p.keyMetrics.pb).filter((v): v is number => v !== null && v > 0 && v < 25)
  );
  // Approximate peer EV/EBITDA via P/E when industrial peers lack full EV breakdown
  const peerMedianEvEbitda = !isFinancial && peerMedianPe !== null ? round2(peerMedianPe * 0.68) : null;
  const peerMedianEvSales = !isFinancial && peerMedianPe !== null ? round2(peerMedianPe * 0.18) : null;

  const eps = m.eps.value;
  const bvps = m.bvps.value;

  const effectivePe = peerMedianPe ?? assumptions.targetPeMultiple;
  const effectivePb = peerMedianPb ?? assumptions.targetPbMultiple;
  const impliedValueFromPe =
    eps !== null && eps > 0 ? round1(eps * effectivePe) : null;
  const impliedValueFromPb =
    bvps !== null && bvps > 0 ? round1(bvps * effectivePb) : null;

  let impliedValueFromEvEbitda: number | null = null;
  if (!isFinancial && annualEbitda !== null && annualEbitda > 0 && shares && shares > 0) {
    const mult = peerMedianEvEbitda ?? assumptions.exitEvEbitdaMultiple;
    const netDebt = (m.totalDebt.value ?? 0) - (m.cashAndEquivalents.value ?? 0);
    impliedValueFromEvEbitda = Math.max(0, round1((annualEbitda * mult - netDebt) / shares));
  }

  const parts = [impliedValueFromPe, impliedValueFromPb, impliedValueFromEvEbitda].filter(
    (v): v is number => v !== null && Number.isFinite(v) && v > 0
  );
  const blendedRelativeValue =
    parts.length > 0 ? round1(parts.reduce((a, b) => a + b, 0) / parts.length) : null;

  return {
    currentPe: detail.valuation.livePe,
    currentPb: detail.valuation.livePb,
    currentEvEbitda,
    currentEvSales,
    peerMedianPe,
    peerMedianPb,
    peerMedianEvEbitda,
    peerMedianEvSales,
    impliedValueFromPe,
    impliedValueFromPb,
    impliedValueFromEvEbitda,
    blendedRelativeValue,
    peerCountUsed: peers.length,
    note:
      peers.length > 0
        ? `Benchmarked against ${peers.length} ${detail.summary.sector} peers with verified statements${price ? ` at LTP Rs ${price.toFixed(1)}` : ''}.`
        : 'Insufficient sector peers with fundamentals; using configured target multiples.',
  };
}

function computeHistoricalValuation(
  store: MarketStore,
  detail: CompanyFundamentalDetailResponse
): HistoricalValuationResult {
  const symbol = detail.summary.symbol;
  const history = store.getSymbolHistory(symbol);
  const latest = detail.statements[0];
  const latestEps = latest.metrics.eps.value;
  const latestBvps = latest.metrics.bvps.value;

  const series: HistoricalMultiplePoint[] = [];
  if (history.length > 0) {
    // Sample up to 12 evenly spaced historical market sessions + match nearest available statement EPS/BVPS
    const step = Math.max(1, Math.floor(history.length / 12));
    const stChrono = [...detail.statements].sort((a, b) => a.sortKey - b.sortKey);

    for (let i = 0; i < history.length; i += step) {
      const bar = history[i];
      if (!bar || bar.close <= 0) continue;
      // Match statement collected on/before bar or fallback to oldest statement for older bars
      const matched =
        stChrono.find((s) => (s.publicationDate || s.collectionDate.slice(0, 10)) <= bar.date) ??
        stChrono[0];
      const eps = matched?.metrics.eps.value ?? latestEps;
      const bvps = matched?.metrics.bvps.value ?? latestBvps;
      const pe = eps !== null && eps > 0 ? round2(bar.close / eps) : null;
      const pb = bvps !== null && bvps > 0 ? round2(bar.close / bvps) : null;
      series.push({
        dateOrPeriod: bar.date,
        price: round2(bar.close),
        eps,
        bvps,
        pe,
        pb,
      });
    }
    const lastBar = history[history.length - 1];
    if (lastBar && series[series.length - 1]?.dateOrPeriod !== lastBar.date) {
      const pe = latestEps !== null && latestEps > 0 ? round2(lastBar.close / latestEps) : null;
      const pb = latestBvps !== null && latestBvps > 0 ? round2(lastBar.close / latestBvps) : null;
      series.push({
        dateOrPeriod: lastBar.date,
        price: round2(lastBar.close),
        eps: latestEps,
        bvps: latestBvps,
        pe,
        pb,
      });
    }
  }

  const pes = series.map((s) => s.pe).filter((v): v is number => v !== null && v > 0 && v < 200);
  const pbs = series.map((s) => s.pb).filter((v): v is number => v !== null && v > 0 && v < 40);

  const avg = (arr: number[]) =>
    arr.length > 0 ? round2(arr.reduce((a, b) => a + b, 0) / arr.length) : null;

  const historicalAvgPe = avg(pes);
  const historicalMinPe = pes.length > 0 ? round2(Math.min(...pes)) : null;
  const historicalMaxPe = pes.length > 0 ? round2(Math.max(...pes)) : null;
  const historicalAvgPb = avg(pbs);
  const historicalMinPb = pbs.length > 0 ? round2(Math.min(...pbs)) : null;
  const historicalMaxPb = pbs.length > 0 ? round2(Math.max(...pbs)) : null;

  const impliedValueAtHistPe =
    historicalAvgPe !== null && latestEps !== null && latestEps > 0
      ? round1(latestEps * historicalAvgPe)
      : null;
  const impliedValueAtHistPb =
    historicalAvgPb !== null && latestBvps !== null && latestBvps > 0
      ? round1(latestBvps * historicalAvgPb)
      : null;

  const vals = [impliedValueAtHistPe, impliedValueAtHistPb].filter(
    (v): v is number => v !== null && v > 0
  );
  const blendedHistoricalValue =
    vals.length > 0 ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;

  return {
    currentPe: detail.valuation.livePe,
    historicalAvgPe,
    historicalMinPe,
    historicalMaxPe,
    currentPb: detail.valuation.livePb,
    historicalAvgPb,
    historicalMinPb,
    historicalMaxPb,
    impliedValueAtHistPe,
    impliedValueAtHistPb,
    blendedHistoricalValue,
    observationsCount: series.length,
    series,
    note:
      series.length >= 2
        ? `Historical multiples derived across ${series.length} sampled trading sessions (${series[0].dateOrPeriod} → ${series[series.length - 1].dateOrPeriod}).`
        : 'Limited historical price depth loaded; historical multiple band will sharpen as more sessions accumulate.',
  };
}

function computeAdditionalMethods(
  detail: CompanyFundamentalDetailResponse,
  assumptions: ValuationAssumptionsConfig
): AdditionalValuationMethods {
  const latest = detail.statements[0];
  const m = latest.metrics;
  const eps = m.eps.value;
  const bvps = m.bvps.value;
  const ke = assumptions.costOfEquityPct / 100;
  const gDiv = Math.min(ke - 0.02, assumptions.dividendGrowthPct / 100);

  const earningsPowerValue =
    eps !== null && eps > 0 ? round1(eps / Math.max(0.05, ke - 0.025)) : null;

  // DDM: requires positive EPS and explicit payout/dividend yield OR conservative sustainable dividend capacity
  let ddmValue: number | null = null;
  let ddmApplicable = false;
  let ddmNote = 'Dividend history not disclosed in quarterly summary.';
  if (m.dividendYieldPct.value !== null && m.dividendYieldPct.value > 0 && detail.valuation.currentPrice) {
    const dps = detail.valuation.currentPrice * (m.dividendYieldPct.value / 100);
    ddmValue = round1((dps * (1 + gDiv)) / Math.max(0.02, ke - gDiv));
    ddmApplicable = true;
    ddmNote = `Gordon DDM based on disclosed ${m.dividendYieldPct.value.toFixed(2)}% yield and ${assumptions.dividendGrowthPct}% dividend growth at ${assumptions.costOfEquityPct}% ke.`;
  } else if (m.payoutRatioPct.value !== null && m.payoutRatioPct.value > 0 && eps !== null && eps > 0) {
    const dps = eps * (m.payoutRatioPct.value / 100);
    ddmValue = round1((dps * (1 + gDiv)) / Math.max(0.02, ke - gDiv));
    ddmApplicable = true;
    ddmNote = `Gordon DDM using ${m.payoutRatioPct.value.toFixed(1)}% payout ratio on Rs ${eps.toFixed(2)} EPS.`;
  }

  const assetBasedValue = bvps !== null && bvps > 0 ? round1(bvps) : null;
  const ncavPerShare = detail.valuation.ncavPerShare;

  const isDiversified =
    detail.summary.sectorGroup === 'Other' ||
    detail.summary.sectorGroup === 'Manufacturing' ||
    detail.summary.sectorGroup === 'Hydropower';

  const sotpValue =
    isDiversified && earningsPowerValue !== null && assetBasedValue !== null
      ? round1(earningsPowerValue * 0.65 + assetBasedValue * 0.35)
      : null;

  const sotpSegmentsNote =
    sotpValue !== null
      ? 'Sum-of-the-Parts blends core operating Earnings Power (65%) with tangible Book/Asset backing (35%); refine once subsidiary disclosures are added.'
      : 'Single-franchise business model (BFIs/Insurance) valued primarily via Justified P/B, Residual Income, and Relative multiples.';

  return {
    earningsPowerValue,
    ddmValue,
    ddmApplicable,
    ddmNote,
    assetBasedValue,
    ncavPerShare,
    sotpValue,
    sotpSegmentsNote,
  };
}

export function computeComprehensiveValuation(params: {
  store: MarketStore;
  detail: CompanyFundamentalDetailResponse;
  sectorRows: ScreenedCompanyRow[];
  benchmarkFdRatePct?: number;
  assumptionsOverride?: Partial<ValuationAssumptionsConfig>;
}): ComprehensiveValuationResult {
  const {
    store,
    detail,
    sectorRows,
    benchmarkFdRatePct = 6.5,
    assumptionsOverride,
  } = params;

  const latest = detail.statements[0];
  const defaults = buildDefaultAssumptions(
    detail.summary.sectorGroup,
    detail.growth,
    benchmarkFdRatePct
  );
  const assumptions = mergeAssumptions(defaults, assumptionsOverride);

  const dcf = computeDcfModel(latest, assumptions);
  const relative = computeRelativeValuation(detail, sectorRows, assumptions);
  const historical = computeHistoricalValuation(store, detail);
  const additional = computeAdditionalMethods(detail, assumptions);

  const sectorAnchored = detail.valuation.intrinsicValue;
  const candidates: Array<{ label: string; value: number; weight: number }> = [];

  if (dcf.applicable && dcf.equityIntrinsicPerShareNpr !== null && dcf.equityIntrinsicPerShareNpr > 0) {
    candidates.push({ label: dcf.basisLabel, value: dcf.equityIntrinsicPerShareNpr, weight: 0.35 });
  }
  if (sectorAnchored !== null && sectorAnchored > 0) {
    candidates.push({ label: detail.valuation.method, value: sectorAnchored, weight: 0.3 });
  }
  if (relative.blendedRelativeValue !== null && relative.blendedRelativeValue > 0) {
    candidates.push({ label: 'Relative Peer Multiples', value: relative.blendedRelativeValue, weight: 0.2 });
  }
  if (historical.blendedHistoricalValue !== null && historical.blendedHistoricalValue > 0) {
    candidates.push({ label: 'Historical Multiple Mean', value: historical.blendedHistoricalValue, weight: 0.15 });
  }

  let intrinsicValueBase: number | null = null;
  let intrinsicValueBear: number | null = null;
  let intrinsicValueBull: number | null = null;

  if (candidates.length > 0) {
    const wSum = candidates.reduce((s, c) => s + c.weight, 0);
    intrinsicValueBase = round1(
      candidates.reduce((s, c) => s + c.value * (c.weight / wSum), 0)
    );
    const allVals = candidates.map((c) => c.value);
    const minMethodVal = Math.min(...allVals);
    const maxMethodVal = Math.max(...allVals);

    intrinsicValueBear = round1(
      Math.min(
        intrinsicValueBase * (1 - assumptions.bearHaircutPct / 100),
        (minMethodVal + intrinsicValueBase) / 2
      )
    );
    intrinsicValueBull = round1(
      Math.max(
        intrinsicValueBase * (1 + assumptions.bullPremiumPct / 100),
        (maxMethodVal + intrinsicValueBase) / 2
      )
    );
  }

  const price = detail.valuation.currentPrice;
  const marginOfSafetyPct =
    intrinsicValueBase !== null && intrinsicValueBase > 0 && price !== null && price > 0
      ? round1(((intrinsicValueBase - price) / intrinsicValueBase) * 100)
      : null;
  const upsideDownsidePct =
    intrinsicValueBase !== null && intrinsicValueBase > 0 && price !== null && price > 0
      ? round1(((intrinsicValueBase - price) / price) * 100)
      : null;

  const latestMarketDate = detail.summary.market.date;
  let isStaleMarketData = false;
  let marketDataStalenessNote: string | null = null;
  if (!latestMarketDate || price === null) {
    isStaleMarketData = true;
    marketDataStalenessNote = 'Latest NEPSE trading session price is missing for this ticker.';
  } else {
    const ageDays = Math.floor(
      (Date.now() - new Date(`${latestMarketDate}T00:00:00Z`).getTime()) / (24 * 60 * 60 * 1000)
    );
    if (ageDays > 10) {
      isStaleMarketData = true;
      marketDataStalenessNote = `Market price (${latestMarketDate}) is ${ageDays} days old; pull latest EOD market data.`;
    }
  }

  const assumptionsNarrative = [
    `Discount Rate: ${assumptions.waccPct.toFixed(1)}% WACC / ${assumptions.costOfEquityPct.toFixed(1)}% Cost of Equity (Nepal FD baseline ${benchmarkFdRatePct.toFixed(1)}%).`,
    `Explicit ${assumptions.forecastYears}-year growth starting at ${assumptions.explicitGrowthRatePct.toFixed(1)}% tapering to ${assumptions.terminalGrowthPct.toFixed(1)}% terminal.`,
    `Scenario bounds: Bear (-${assumptions.bearHaircutPct}% stress) vs Bull (+${assumptions.bullPremiumPct}% upside).`,
    ...detail.valuation.assumptions,
  ];

  const limitations = Array.from(
    new Set([
      ...detail.valuation.limitations,
      ...(getLineValue(latest, ['contingent']) === null
        ? ['Contingent liabilities & off-balance-sheet notes require full annual report PDF ingestion.']
        : []),
    ])
  );

  return {
    symbol: detail.summary.symbol,
    currentMarketPrice: price,
    latestMarketDataDate: latestMarketDate,
    isStaleMarketData,
    marketDataStalenessNote,
    intrinsicValueBear,
    intrinsicValueBase,
    intrinsicValueBull,
    marginOfSafetyPct,
    upsideDownsidePct,
    primaryMethod: candidates[0]?.label || detail.valuation.method,
    methodsUsed: candidates.map((c) => c.label),
    dcf,
    relative,
    historical,
    additional,
    assumptions,
    assumptionsNarrative,
    limitations,
    calculatedAt: new Date().toISOString(),
  };
}
