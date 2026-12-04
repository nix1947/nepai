import type {
  CompanyFundamentalDetailResponse,
  GrowthComparisons,
  MarketOverlay,
  QuarterlyStatementRecord,
  ScreenedCompanyRow,
  SectorGroup,
} from '../../src/types/fundamental.ts';
import type { StockResearchResponse } from '../../src/types/market.ts';
import type {
  AnnualReportIntelligenceRecord,
  CompanyRegulatoryProfile,
  ComprehensiveValuationResult,
  ForensicRedFlagItem,
  ForensicRiskLevel,
  IntelligenceFindingItem,
  InvestmentIntelligenceScores,
  KnowledgeBaseCompanyMetadata,
  ReportRegistryEntry,
  ScreeningIndexEntry,
  ValuationImpactAssessmentItem,
  ValuationResearchVerdict,
  WhatChangedMyMindItem,
  WhatMarketMightBeMissing,
} from '../../src/types/valuation.ts';

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

const STANDARD_VERIFICATION_DISCLAIMER =
  'Quantitative anomaly or disclosure signal identified for deeper due diligence; requires verification against audited footnotes and auditor reports—not a claim of wrongdoing.';

function findLineNumber(rec: QuarterlyStatementRecord | undefined, patterns: string[]): number | null {
  if (!rec) return null;
  for (const item of rec.rawLineItems || []) {
    const low = item.particulars.toLowerCase();
    if (patterns.some((p) => low.includes(p)) && item.numericValue !== null) {
      return item.numericValue;
    }
  }
  return null;
}

function isFinancialGroup(sectorGroup: SectorGroup): boolean {
  return (
    sectorGroup === 'Banking' ||
    sectorGroup === 'Microfinance' ||
    sectorGroup === 'Insurance'
  );
}

export function detectForensicRedFlags(
  recordsDesc: QuarterlyStatementRecord[],
  marketOverlay: MarketOverlay,
  audit?: StockResearchResponse | null
): ForensicRedFlagItem[] {
  const flags: ForensicRedFlagItem[] = [];
  const latest = recordsDesc[0];
  if (!latest) return flags;

  const prev = recordsDesc[1];
  const m = latest.metrics;
  const isFin = isFinancialGroup(latest.sectorGroup);
  const srcName = `${latest.dataSource} (${latest.periodLabel})`;
  const pubDate = latest.publicationDate || latest.collectionDate.slice(0, 10) || todayIsoDate();

  // 1. Accounting / Balance sheet identity discrepancy
  if (latest.validationStatus === 'Discrepancy' || latest.dataQualityFlags.includes('inconsistent')) {
    flags.push({
      id: `${latest.symbol}:bs-discrepancy`,
      title: 'Balance Sheet Accounting Discrepancy Detected',
      flagType: 'Internal Control / Disclosure Gap',
      riskLevel: 'High',
      shortExplanation:
        latest.validationNotes.find((n) => n.toLowerCase().includes('mismatch')) ||
        'Reported Total Assets diverge from Total Liabilities + Equity beyond 3% tolerance.',
      supportingEvidence: latest.validationNotes.join(' | ') || 'Accounting identity check failed.',
      financialImplications: 'Reported BVPS or leverage ratios may contain unit mismatches or unadjusted restatements.',
      fiscalYear: latest.fiscalYear,
      reportingPeriod: latest.periodLabel,
      sourceReport: srcName,
      pageOrSection: 'Balance Sheet',
      confidence: 'high',
      dateIdentified: pubDate,
      verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
    });
  }

  // 2. Profit vs Operating Cash Flow divergence (non-financials)
  if (!isFin && m.netProfit.value !== null && m.operatingCashFlow.value !== null && m.netProfit.value > 0) {
    const ocfRatio = m.operatingCashFlow.value / m.netProfit.value;
    if (ocfRatio < 0) {
      flags.push({
        id: `${latest.symbol}:negative-ocf-profit`,
        title: 'Negative Operating Cash Flow Despite Reported Net Profit',
        flagType: 'Cash Conversion Divergence',
        riskLevel: 'High',
        shortExplanation: `Reported net profit of Rs ${(m.netProfit.value / 1e7).toFixed(2)} Cr while Operating Cash Flow was negative (Rs ${(m.operatingCashFlow.value / 1e7).toFixed(2)} Cr).`,
        supportingEvidence: `OCF / Net Profit ratio = ${ocfRatio.toFixed(2)}x in ${latest.periodLabel}.`,
        financialImplications: 'Earnings are tied up in working capital or non-cash accruals rather than distributable cash.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: latest.periodLabel,
        sourceReport: srcName,
        pageOrSection: 'Cash Flow Statement vs P&L',
        confidence: 'high',
        dateIdentified: pubDate,
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    } else if (ocfRatio < 0.65) {
      flags.push({
        id: `${latest.symbol}:weak-ocf-conversion`,
        title: 'Weak Earnings-to-Cash Conversion (< 0.65x)',
        flagType: 'Cash Conversion Divergence',
        riskLevel: 'Medium',
        shortExplanation: `Operating Cash Flow covers only ${(ocfRatio * 100).toFixed(0)}% of reported net profit in ${latest.periodLabel}.`,
        supportingEvidence: `OCF Rs ${(m.operatingCashFlow.value / 1e7).toFixed(2)} Cr vs Net Profit Rs ${(m.netProfit.value / 1e7).toFixed(2)} Cr.`,
        financialImplications: 'Reduces free cash flow available for debt reduction or cash dividends.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: latest.periodLabel,
        sourceReport: srcName,
        pageOrSection: 'Cash Flow Statement',
        confidence: 'high',
        dateIdentified: pubDate,
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    }
  }

  // 3. Receivables & Inventory vs Revenue growth (when raw line items expose them)
  if (!isFin && prev && m.revenue.value !== null && prev.metrics.revenue.value !== null && prev.metrics.revenue.value > 0) {
    const revGrow = (m.revenue.value - prev.metrics.revenue.value) / Math.abs(prev.metrics.revenue.value);
    const curRec = findLineNumber(latest, ['trade receivable', 'accounts receivable', 'receivables']);
    const prevRec = findLineNumber(prev, ['trade receivable', 'accounts receivable', 'receivables']);
    if (curRec !== null && prevRec !== null && prevRec > 0) {
      const recGrow = (curRec - prevRec) / Math.abs(prevRec);
      if (recGrow - revGrow > 0.25 && recGrow > 0.15) {
        flags.push({
          id: `${latest.symbol}:receivables-spike`,
          title: 'Receivables Growing Faster Than Revenue',
          flagType: 'Receivables / Working Capital',
          riskLevel: recGrow - revGrow > 0.5 ? 'High' : 'Medium',
          shortExplanation: `Receivables expanded +${(recGrow * 100).toFixed(1)}% vs revenue growth of ${(revGrow * 100).toFixed(1)}%.`,
          supportingEvidence: `Comparing ${latest.periodLabel} against ${prev.periodLabel} line items.`,
          financialImplications: 'Potential working capital stretch, slower customer collections, or channel stuffing risk.',
          fiscalYear: latest.fiscalYear,
          reportingPeriod: latest.periodLabel,
          sourceReport: srcName,
          pageOrSection: 'Balance Sheet Current Assets',
          confidence: 'medium',
          dateIdentified: pubDate,
          verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
        });
      }
    }

    const curInv = findLineNumber(latest, ['inventories', 'inventory', 'stock in trade']);
    const prevInv = findLineNumber(prev, ['inventories', 'inventory', 'stock in trade']);
    if (curInv !== null && prevInv !== null && prevInv > 0) {
      const invGrow = (curInv - prevInv) / Math.abs(prevInv);
      if (invGrow - revGrow > 0.28 && invGrow > 0.2) {
        flags.push({
          id: `${latest.symbol}:inventory-buildup`,
          title: 'Inventory Expanding Ahead of Revenue',
          flagType: 'Inventory Anomaly',
          riskLevel: 'Medium',
          shortExplanation: `Inventory grew +${(invGrow * 100).toFixed(1)}% vs revenue change of ${(revGrow * 100).toFixed(1)}%.`,
          supportingEvidence: `Comparing ${latest.periodLabel} against ${prev.periodLabel} inventories.`,
          financialImplications: 'Could signal slower demand, obsolescence risk, or margin discounting ahead.',
          fiscalYear: latest.fiscalYear,
          reportingPeriod: latest.periodLabel,
          sourceReport: srcName,
          pageOrSection: 'Balance Sheet Current Assets',
          confidence: 'medium',
          dateIdentified: pubDate,
          verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
        });
      }
    }
  }

  // 4. Leverage & Interest Coverage stress (non-financials)
  if (!isFin && m.debtToEquity.value !== null && m.debtToEquity.value > 1.8) {
    flags.push({
      id: `${latest.symbol}:high-leverage`,
      title: 'Elevated Debt-to-Equity Leverage',
      flagType: 'Leverage & Coverage Stress',
      riskLevel: m.debtToEquity.value >= 3.0 ? 'Critical' : 'High',
      shortExplanation: `Debt-to-Equity stands at ${m.debtToEquity.value.toFixed(2)}x, above conservative thresholds.`,
      supportingEvidence: `Total Debt / Net Worth reported in ${latest.periodLabel}.`,
      financialImplications: 'High fixed debt service magnifies downside during interest-rate tightening or demand dips.',
      fiscalYear: latest.fiscalYear,
      reportingPeriod: latest.periodLabel,
      sourceReport: srcName,
      pageOrSection: 'Balance Sheet Leverage',
      confidence: 'high',
      dateIdentified: pubDate,
      verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
    });
  }

  const opProf = m.operatingProfit.value ?? m.ebit.value;
  if (!isFin && opProf !== null && m.interestExpense.value !== null && m.interestExpense.value > 0) {
    const cov = opProf / m.interestExpense.value;
    if (cov < 1.8) {
      flags.push({
        id: `${latest.symbol}:low-interest-coverage`,
        title: 'Tight Interest Coverage Ratio',
        flagType: 'Leverage & Coverage Stress',
        riskLevel: cov < 1.1 ? 'Critical' : 'High',
        shortExplanation: `Operating profit covers interest expense only ${cov.toFixed(2)}x.`,
        supportingEvidence: `EBIT/Operating Profit Rs ${(opProf / 1e7).toFixed(2)} Cr vs Interest Rs ${(m.interestExpense.value / 1e7).toFixed(2)} Cr.`,
        financialImplications: 'Leaves narrow solvency cushion; equity holders face elevated refinancing or dilution risk.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: latest.periodLabel,
        sourceReport: srcName,
        pageOrSection: 'Profit & Loss Statement',
        confidence: 'high',
        dateIdentified: pubDate,
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    }
  }

  // 5. BFI Asset Quality & Capital Adequacy (NPL & CAR)
  if (isFin && m.nplPct.value !== null && m.nplPct.value >= 3.8) {
    const level: ForensicRiskLevel =
      m.nplPct.value >= 6.0 ? 'Critical' : m.nplPct.value >= 4.75 ? 'High' : 'Medium';
    flags.push({
      id: `${latest.symbol}:elevated-npl`,
      title: 'Elevated Non-Performing Loans (NPL)',
      flagType: 'Asset Quality / Credit Risk',
      riskLevel: level,
      shortExplanation: `Reported NPL ratio is ${m.nplPct.value.toFixed(2)}%, putting pressure on provisioning and distributable profit.`,
      supportingEvidence: `Disclosed NPL ratio in ${latest.periodLabel}.`,
      financialImplications: 'Higher loan-loss provisions reduce ROE, dividend capacity, and regulatory CAR headroom.',
      fiscalYear: latest.fiscalYear,
      reportingPeriod: latest.periodLabel,
      sourceReport: srcName,
      pageOrSection: 'Key Ratios / Asset Quality',
      confidence: 'high',
      dateIdentified: pubDate,
      verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
    });
  }

  if (isFin && m.carPct.value !== null && m.carPct.value < 11.2) {
    flags.push({
      id: `${latest.symbol}:tight-car`,
      title: 'Tight Regulatory Capital Adequacy (CAR)',
      flagType: 'Leverage & Coverage Stress',
      riskLevel: m.carPct.value < 10.5 ? 'Critical' : 'High',
      shortExplanation: `Capital Adequacy Ratio (${m.carPct.value.toFixed(2)}%) sits near NRB regulatory minimum floors.`,
      supportingEvidence: `Capital Fund to RWA reported in ${latest.periodLabel}.`,
      financialImplications: 'Constrains loan book growth and restricts cash dividend distribution until capital buffers rebuild.',
      fiscalYear: latest.fiscalYear,
      reportingPeriod: latest.periodLabel,
      sourceReport: srcName,
      pageOrSection: 'Key Ratios / Capital Adequacy',
      confidence: 'high',
      dateIdentified: pubDate,
      verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
    });
  }

  // 6. Other / non-operating income reliance
  const otherIncome = findLineNumber(latest, ['other operating income', 'other income', 'non-operating income']);
  if (otherIncome !== null && m.netProfit.value !== null && m.netProfit.value > 0) {
    const share = otherIncome / m.netProfit.value;
    if (share > 0.6) {
      flags.push({
        id: `${latest.symbol}:other-income-reliance`,
        title: 'High Reliance on Non-Core / Other Income',
        flagType: 'Exceptional Income Dependence',
        riskLevel: share > 0.9 ? 'High' : 'Medium',
        shortExplanation: `Other/non-operating income equals ${(share * 100).toFixed(0)}% of net profit in ${latest.periodLabel}.`,
        supportingEvidence: `Other income line item Rs ${(otherIncome / 1e7).toFixed(2)} Cr vs Net Profit Rs ${(m.netProfit.value / 1e7).toFixed(2)} Cr.`,
        financialImplications: 'Headline EPS may overstate recurring core operating profitability if one-off gains normalize.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: latest.periodLabel,
        sourceReport: srcName,
        pageOrSection: 'Profit & Loss Statement',
        confidence: 'medium',
        dateIdentified: pubDate,
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    }
  }

  // 7. Governance / Regulatory / Audit flags from grounded AI audit if present
  if (audit) {
    for (let i = 0; i < (audit.governanceRegulatoryFlags || []).length; i++) {
      const gf = audit.governanceRegulatoryFlags[i];
      if (!gf || gf.toLowerCase().includes('none verified')) continue;
      const low = gf.toLowerCase();
      const isCrit =
        low.includes('qualified') ||
        low.includes('adverse') ||
        low.includes('enforcement') ||
        low.includes('fraud') ||
        low.includes('related-party') ||
        low.includes('sebon') ||
        low.includes('suspension');
      flags.push({
        id: `${latest.symbol}:gov-audit-${i}`,
        title: `Governance / Regulatory Audit Note`,
        flagType: low.includes('related')
          ? 'Related-Party Transactions'
          : low.includes('auditor') || low.includes('qualified')
            ? 'Auditor / Governance Churn'
            : 'Internal Control / Disclosure Gap',
        riskLevel: isCrit ? 'Critical' : 'High',
        shortExplanation: gf,
        supportingEvidence: `Identified in ${audit.reportingPeriod || latest.periodLabel} grounded regulatory/filing review.`,
        financialImplications: 'Governance or compliance friction increases risk premium and caps institutional multiple expansion.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: audit.reportingPeriod || latest.periodLabel,
        sourceReport: audit.sources?.[0]?.title || 'Regulatory / Filing Search',
        pageOrSection: 'Governance & Compliance Disclosures',
        confidence: audit.searchGrounded ? 'medium' : 'low',
        dateIdentified: (audit.retrievedAt || audit.generatedAt || todayIsoDate()).slice(0, 10),
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    }

    for (let i = 0; i < (audit.fundamentalRedFlags || []).length; i++) {
      const rf = audit.fundamentalRedFlags[i];
      if (!rf) continue;
      // Avoid duplicating simple NPL mention if already caught deterministically
      if (rf.toLowerCase().includes('npl') && flags.some((f) => f.id.endsWith(':elevated-npl'))) {
        continue;
      }
      const low = rf.toLowerCase();
      const riskLevel: ForensicRiskLevel =
        low.includes('negative equity') || low.includes('insolven') || low.includes('default')
          ? 'Critical'
          : low.includes('contingent') || low.includes('pledg') || low.includes('subsidiar')
            ? 'High'
            : 'Medium';
      flags.push({
        id: `${latest.symbol}:audit-rf-${i}`,
        title: 'Disclosed Fundamental Warning',
        flagType: low.includes('contingent')
          ? 'Contingent Liabilities / Litigation'
          : low.includes('pledg')
            ? 'Promoter Pledging / Encumbrance'
            : low.includes('subsidiar')
              ? 'Loss-Making Subsidiaries'
              : 'Internal Control / Disclosure Gap',
        riskLevel,
        shortExplanation: rf,
        supportingEvidence: `Audit / Search disclosure (${audit.reportingPeriod || latest.periodLabel}).`,
        financialImplications: 'Requires conservative haircut or verification before committing long-term capital.',
        fiscalYear: latest.fiscalYear,
        reportingPeriod: audit.reportingPeriod || latest.periodLabel,
        sourceReport: audit.sources?.[0]?.title || 'Filing Research',
        pageOrSection: 'Notes to Accounts / Risk Disclosures',
        confidence: audit.searchGrounded ? 'medium' : 'low',
        dateIdentified: (audit.retrievedAt || audit.generatedAt || todayIsoDate()).slice(0, 10),
        verificationDisclaimer: STANDARD_VERIFICATION_DISCLAIMER,
      });
    }
  }

  // 8. Market liquidity warning (only flagged cleanly as Low/Medium trading friction)
  if (marketOverlay.liquidityTier === 'Low') {
    flags.push({
      id: `${latest.symbol}:thin-liquidity`,
      title: 'Thin Secondary Market Liquidity',
      flagType: 'Internal Control / Disclosure Gap',
      riskLevel: 'Low',
      shortExplanation: `Average daily turnover ranks in the Low liquidity tier (20D Avg Rs ${((marketOverlay.avgTurnoverN ?? 0) / 1e5).toFixed(1)}L).`,
      supportingEvidence: `Derived from loaded NEPSE daily turnover history (${marketOverlay.date || 'latest'}).`,
      financialImplications: 'Increases execution slippage and entry/exit difficulty for larger positions.',
      fiscalYear: latest.fiscalYear,
      reportingPeriod: latest.periodLabel,
      sourceReport: 'NEPSE Market Store',
      pageOrSection: 'Daily Turnover Series',
      confidence: 'high',
      dateIdentified: marketOverlay.date || todayIsoDate(),
      verificationDisclaimer: 'Liquidity observation based strictly on exchange EOD turnover.',
    });
  }

  const order: Record<ForensicRiskLevel, number> = {
    Critical: 0,
    High: 1,
    Medium: 2,
    Low: 3,
  };
  return flags.sort((a, b) => order[a.riskLevel] - order[b.riskLevel]);
}

export function computeInvestmentIntelligenceScores(params: {
  detail: CompanyFundamentalDetailResponse;
  valuation: ComprehensiveValuationResult;
  redFlags: ForensicRedFlagItem[];
  audit?: StockResearchResponse | null;
  hasAnnualReportCoverage: boolean;
}): InvestmentIntelligenceScores {
  const { detail, valuation, redFlags, audit, hasAnnualReportCoverage } = params;
  const latest = detail.statements[0];
  const m = latest?.metrics;
  const isFin = isFinancialGroup(detail.summary.sectorGroup);
  const safeguardsTriggered: string[] = [];

  // Strict rule: Missing data never receives a positive score.
  let missingSignals = 0;
  let totalSignals = 8;

  // 1. Business Quality (ROE/ROIC, Margins, OCF conversion)
  let businessQuality = 0;
  if (m) {
    const roe = m.roePct.value;
    const roic = m.roicPct.value;
    const capRet = isFin ? roe : roic ?? roe;
    const margin = m.netProfitMarginPct.value;
    if (capRet === null && margin === null) {
      missingSignals++;
      businessQuality = 0;
    } else {
      const capScore =
        capRet !== null
          ? clip(capRet >= 20 ? 92 : capRet >= 14 ? 75 : capRet >= 9 ? 55 : capRet > 0 ? 32 : 10, 0, 100)
          : 0;
      const marginScore =
        margin !== null
          ? clip(margin >= 22 ? 90 : margin >= 12 ? 72 : margin >= 6 ? 52 : margin > 0 ? 28 : 8, 0, 100)
          : 0;
      const parts = [capRet !== null ? capScore : null, margin !== null ? marginScore : null].filter(
        (x): x is number => x !== null
      );
      businessQuality = parts.length > 0 ? round1(parts.reduce((a, b) => a + b, 0) / parts.length) : 0;

      // Weak OCF conversion safeguard
      if (!isFin && m.operatingCashFlow.value !== null && m.netProfit.value !== null && m.netProfit.value > 0) {
        const conv = m.operatingCashFlow.value / m.netProfit.value;
        if (conv < 0.5) {
          businessQuality = Math.min(businessQuality, 48);
          safeguardsTriggered.push('Weak cash conversion (<0.50x OCF/Net Profit) capped Business Quality at 48.');
        }
      }
    }
  } else {
    missingSignals++;
  }

  // 2. Financial Strength (Leverage, Interest Coverage, NPL/CAR, or Insurance Solvency & Reserves)
  let financialStrength = 0;
  if (m) {
    if (detail.summary.sectorGroup === 'Insurance') {
      const solvency = findLineNumber(latest, ['solvency ratio', 'solvency']);
      const resToCap =
        m.reserves.value !== null && m.shareCapital.value !== null && m.shareCapital.value > 0
          ? m.reserves.value / m.shareCapital.value
          : null;
      const de = m.debtToEquity.value;
      if (solvency === null && resToCap === null && m.netWorth.value === null) {
        missingSignals++;
        financialStrength = 0;
      } else {
        const solScore =
          solvency !== null
            ? clip(solvency >= 2.0 ? 92 : solvency >= 1.5 ? 78 : solvency >= 1.25 ? 58 : 28, 0, 100)
            : null;
        const resScore =
          resToCap !== null
            ? clip(resToCap >= 1.0 ? 86 : resToCap >= 0.5 ? 72 : resToCap >= 0.2 ? 56 : 36, 0, 100)
            : null;
        const deScore =
          de !== null ? clip(de <= 0.5 ? 85 : de <= 1.2 ? 70 : 42, 0, 100) : null;
        const arr = [solScore, resScore, deScore].filter((x): x is number => x !== null);
        financialStrength =
          arr.length > 0
            ? round1(arr.reduce((a, b) => a + b, 0) / arr.length)
            : m.netWorth.value !== null && m.netWorth.value > 0
              ? 56
              : 0;
        if (solvency !== null && solvency < 1.3) {
          financialStrength = Math.min(financialStrength, 42);
          safeguardsTriggered.push('Low Insurance Solvency Ratio (<1.30x) capped Financial Strength at 42.');
        }
      }
    } else if (isFin) {
      const npl = m.nplPct.value;
      const car = m.carPct.value;
      if (npl === null && car === null) {
        missingSignals++;
        financialStrength = 0;
      } else {
        const nplScore =
          npl !== null ? clip(npl <= 1.5 ? 92 : npl <= 3.0 ? 78 : npl <= 4.5 ? 58 : npl <= 6.0 ? 35 : 15, 0, 100) : null;
        const carScore =
          car !== null ? clip(car >= 14 ? 90 : car >= 12 ? 76 : car >= 10.5 ? 56 : 24, 0, 100) : null;
        const arr = [nplScore, carScore].filter((x): x is number => x !== null);
        financialStrength = round1(arr.reduce((a, b) => a + b, 0) / arr.length);
        if ((npl !== null && npl >= 5.5) || (car !== null && car < 10.5)) {
          financialStrength = Math.min(financialStrength, 38);
          safeguardsTriggered.push('Elevated NPL or tight CAR capped Financial Strength.');
        }
      }
    } else {
      const de = m.debtToEquity.value;
      const op = m.operatingProfit.value ?? m.ebit.value;
      const cov =
        op !== null && m.interestExpense.value !== null && m.interestExpense.value > 0
          ? op / m.interestExpense.value
          : null;
      if (de === null && cov === null && m.netWorth.value === null) {
        missingSignals++;
        financialStrength = 0;
      } else {
        const deScore =
          de !== null ? clip(de <= 0.4 ? 92 : de <= 1.0 ? 78 : de <= 1.8 ? 55 : 22, 0, 100) : null;
        const covScore =
          cov !== null ? clip(cov >= 5 ? 92 : cov >= 2.5 ? 74 : cov >= 1.5 ? 50 : 18, 0, 100) : null;
        const arr = [deScore, covScore].filter((x): x is number => x !== null);
        financialStrength =
          arr.length > 0
            ? round1(arr.reduce((a, b) => a + b, 0) / arr.length)
            : m.netWorth.value !== null && m.netWorth.value > 0
              ? 42
              : 0;
        if (de !== null && de > 2.2) {
          financialStrength = Math.min(financialStrength, 40);
          safeguardsTriggered.push(`High Debt-to-Equity (${de.toFixed(2)}x) capped Financial Strength at 40.`);
        }
      }
    }
  } else {
    missingSignals++;
  }

  // 3. Management Quality (Capital allocation, multi-period execution, guidance record)
  let managementQuality = 0;
  if (m && (m.roePct.value !== null || m.reserves.value !== null || audit)) {
    const baseAlloc =
      m.roePct.value !== null
        ? clip(m.roePct.value >= 16 ? 78 : m.roePct.value >= 10 ? 64 : 42, 0, 90)
        : 0;
    const growthBonus =
      detail.growth.epsCagr3yPct !== null && detail.growth.epsCagr3yPct > 8 ? 8 : 0;
    const govPenalty = (audit?.governanceRegulatoryFlags?.length ?? 0) * 12;
    managementQuality = round1(clip(baseAlloc + growthBonus - govPenalty, 0, 95));
  } else {
    missingSignals++;
  }

  // 4. Corporate Governance (Strict: unverified/missing audit cannot get high score; critical flags cap sharply)
  let corporateGovernance = 0;
  const criticalCount = redFlags.filter((f) => f.riskLevel === 'Critical').length;
  const highCount = redFlags.filter((f) => f.riskLevel === 'High').length;
  if (hasAnnualReportCoverage || audit || latest?.validationStatus === 'CrossChecked' || latest?.validationStatus === 'Verified') {
    let baseGov = latest?.validationStatus === 'Discrepancy' ? 35 : hasAnnualReportCoverage || audit?.searchGrounded ? 76 : 62;
    baseGov -= criticalCount * 28 + highCount * 10;
    corporateGovernance = round1(clip(baseGov, 5, 92));
  } else {
    // Missing governance disclosures -> stays neutral/low, never a positive bonus
    missingSignals++;
    corporateGovernance = latest ? Math.max(0, 35 - criticalCount * 20 - highCount * 10) : 0;
  }

  // 5. Growth Potential (Revenue/EPS YoY & 3Y CAGR)
  let growthPotential = 0;
  const epsG = detail.growth.epsCagr3yPct ?? detail.growth.epsYoyPct ?? detail.growth.q4Benchmark.epsVsAvgPct;
  const revG = detail.growth.revenueCagr3yPct ?? detail.growth.revenueYoyPct ?? detail.growth.q4Benchmark.revenueVsAvgPct;
  if (epsG === null && revG === null) {
    missingSignals++;
    growthPotential = 0;
  } else {
    const scoreG = (g: number | null) =>
      g === null ? null : clip(g >= 25 ? 90 : g >= 12 ? 75 : g >= 4 ? 56 : g >= 0 ? 40 : 18, 0, 100);
    const parts = [scoreG(epsG), scoreG(revG)].filter((x): x is number => x !== null);
    growthPotential = round1(parts.reduce((a, b) => a + b, 0) / parts.length);
  }

  // 6. Competitive Advantage / Moat (Sustained ROE/Margin vs peers & reserves backing)
  let competitiveAdvantage = 0;
  if (m && (m.roePct.value !== null || m.netProfitMarginPct.value !== null)) {
    const peerBonus =
      valuation.relative.peerMedianPe !== null && detail.summary.scores.fundamentalQualityScore >= 62 ? 12 : 0;
    const roePart = m.roePct.value !== null ? clip((m.roePct.value / 20) * 75, 10, 82) : 35;
    competitiveAdvantage = round1(clip(roePart + peerBonus, 0, 95));
  } else {
    missingSignals++;
    competitiveAdvantage = 0;
  }

  // 7. Risk Exposure (Higher = safer / better controlled risk)
  let riskExposure = 0;
  if (latest) {
    const penalty =
      criticalCount * 26 +
      highCount * 14 +
      redFlags.filter((f) => f.riskLevel === 'Medium').length * 6 +
      redFlags.filter((f) => f.riskLevel === 'Low').length * 2;
    riskExposure = round1(clip(84 - penalty, 5, 95));
  } else {
    missingSignals++;
    riskExposure = 0;
  }

  // 8. Valuation Attractiveness (Margin of Safety + Peer/Historical Discount)
  let valuationAttractiveness = 0;
  if (valuation.marginOfSafetyPct !== null) {
    const mos = valuation.marginOfSafetyPct;
    valuationAttractiveness = round1(
      clip(mos >= 35 ? 94 : mos >= 20 ? 80 : mos >= 5 ? 62 : mos >= -10 ? 42 : 18, 0, 100)
    );
  } else if (valuation.relative.currentPe !== null && valuation.relative.currentPe > 0) {
    valuationAttractiveness = round1(
      clip(valuation.relative.currentPe <= 12 ? 75 : valuation.relative.currentPe <= 20 ? 55 : 28, 0, 85)
    );
  } else {
    missingSignals++;
    valuationAttractiveness = 0;
  }

  const weights = {
    businessQuality: 0.16,
    financialStrength: 0.16,
    managementQuality: 0.1,
    corporateGovernance: 0.12,
    growthPotential: 0.12,
    competitiveAdvantage: 0.1,
    riskExposure: 0.1,
    valuationAttractiveness: 0.14,
  };

  let overallScore = round1(
    businessQuality * weights.businessQuality +
      financialStrength * weights.financialStrength +
      managementQuality * weights.managementQuality +
      corporateGovernance * weights.corporateGovernance +
      growthPotential * weights.growthPotential +
      competitiveAdvantage * weights.competitiveAdvantage +
      riskExposure * weights.riskExposure +
      valuationAttractiveness * weights.valuationAttractiveness
  );

  // Critical governance / forensic safeguard: strong growth cannot mask critical governance or forensic failures
  if (criticalCount > 0) {
    overallScore = Math.min(overallScore, 44);
    safeguardsTriggered.push(
      `${criticalCount} critical risk/governance flag(s) detected: Overall Intelligence Score capped at 44.`
    );
  } else if (highCount >= 2) {
    overallScore = Math.min(overallScore, 58);
    safeguardsTriggered.push('Multiple high-severity red flags capped Overall Intelligence Score at 58.');
  }

  const dataCompletenessPct = round1(((totalSignals - missingSignals) / totalSignals) * 100);
  if (dataCompletenessPct < 55) {
    overallScore = Math.min(overallScore, 52);
    safeguardsTriggered.push(
      `Low data completeness (${dataCompletenessPct}%): missing disclosures cannot score positively; overall score capped.`
    );
  }

  return {
    businessQuality,
    financialStrength,
    managementQuality,
    corporateGovernance,
    growthPotential,
    competitiveAdvantage,
    riskExposure,
    valuationAttractiveness,
    overallScore,
    dataCompletenessPct,
    safeguardsTriggered,
    weights,
  };
}

export function classifyResearchVerdict(params: {
  scores: InvestmentIntelligenceScores;
  valuation: ComprehensiveValuationResult;
  redFlags: ForensicRedFlagItem[];
  growth: GrowthComparisons;
}): { verdict: ValuationResearchVerdict; rationale: string } {
  const { scores, valuation, redFlags, growth } = params;
  const criticalFlags = redFlags.filter((f) => f.riskLevel === 'Critical').length;
  const highFlags = redFlags.filter((f) => f.riskLevel === 'High').length;
  const mos = valuation.marginOfSafetyPct;
  const epsG = growth.epsCagr3yPct ?? growth.epsYoyPct ?? 0;

  if (scores.dataCompletenessPct < 45 || valuation.intrinsicValueBase === null) {
    return {
      verdict: 'Insufficient Information – More Research Required',
      rationale: `Data completeness is ${scores.dataCompletenessPct}% and verified inputs do not yet support a high-confidence intrinsic range. Ingest the latest Annual Report PDF or run Gemini Live Research.`,
    };
  }

  if (criticalFlags > 0 || scores.corporateGovernance < 38 || scores.riskExposure < 35) {
    return {
      verdict: 'High Risk – Avoid Further Consideration',
      rationale: `Triggered ${criticalFlags} critical risk/governance flag(s) with Risk Control ${scores.riskExposure}/100 and Governance ${scores.corporateGovernance}/100. Downside capital impairment risk outweighs valuation appeal.`,
    };
  }

  if (
    (mos !== null && mos >= 15 && (scores.businessQuality < 50 || scores.financialStrength < 48 || highFlags >= 2)) ||
    (epsG < -15 && (valuation.relative.currentPe ?? 99) < 12)
  ) {
    return {
      verdict: 'Potential Value Trap',
      rationale: `Appears optically cheap (${mos !== null ? `${mos.toFixed(1)}% MoS` : 'low multiple'}), but weak Business Quality (${scores.businessQuality}/100), Financial Strength (${scores.financialStrength}/100), or ${highFlags} high-severity flags warn against assuming mean reversion.`,
    };
  }

  if (mos !== null && mos >= 18 && scores.overallScore >= 60 && scores.financialStrength >= 55) {
    return {
      verdict: 'Potential Undervalued Opportunity',
      rationale: `Trades at ${mos.toFixed(1)}% estimated Margin of Safety below Base Intrinsic Value (Rs ${valuation.intrinsicValueBase}) alongside solid Quality (${scores.businessQuality}/100) and Financial Strength (${scores.financialStrength}/100).`,
    };
  }

  if (
    (scores.growthPotential >= 65 || epsG >= 12) &&
    mos !== null &&
    mos < 0
  ) {
    return {
      verdict: 'Growth Opportunity – Expensive Valuation',
      rationale: `Strong growth profile (${scores.growthPotential}/100) is already priced into the stock, trading ${Math.abs(mos).toFixed(1)}% above Base Intrinsic Value.`,
    };
  }

  return {
    verdict: 'High-Quality Business at Fair Value',
    rationale: `Overall Intelligence Score ${scores.overallScore}/100 reflects sound business execution, while current pricing (${mos !== null ? `${mos.toFixed(1)}% MoS` : 'near peer multiples'}) sits within fair-value range.`,
  };
}

export function synthesizeBaselineIntelligence(params: {
  detail: CompanyFundamentalDetailResponse;
  valuation: ComprehensiveValuationResult;
  redFlags: ForensicRedFlagItem[];
  scores: InvestmentIntelligenceScores;
  audit?: StockResearchResponse | null;
  existingIntel?: AnnualReportIntelligenceRecord | null;
}): AnnualReportIntelligenceRecord {
  const { detail, valuation, redFlags, scores, audit, existingIntel } = params;
  const sym = detail.summary.symbol;
  const latest = detail.statements[0];
  const prev = detail.statements[1];
  const fy = latest?.fiscalYear || 'Latest';
  const periodLabel = latest?.periodLabel || fy;
  const pubDate = latest?.publicationDate || latest?.collectionDate?.slice(0, 10) || todayIsoDate();
  const srcReport = `${latest?.dataSource || 'ShareSansar'} (${periodLabel})`;

  // If persisted Gemini Annual Report Intelligence already exists for the SAME FY and has rich items, keep & refresh verdict/redFlags
  const hasRichExisting = existingIntel && existingIntel.latestFiscalYear === fy && existingIntel.modelUsed;

  const majorSurprises: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.majorSurprises
    : [];
  const hiddenOpportunities: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.hiddenOpportunities
    : [];
  const criticalInformation: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.criticalInformation
    : [];
  const managementInsights: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.managementInsights
    : [];
  const competitiveAdvantages: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.competitiveAdvantages
    : [];
  const yoyChanges: IntelligenceFindingItem[] = hasRichExisting
    ? existingIntel.yoyChanges
    : [];
  const whatChangedMyMind: WhatChangedMyMindItem[] = hasRichExisting
    ? existingIntel.whatChangedMyMind
    : [];

  if (!hasRichExisting && latest) {
    const g = detail.growth;
    if (g.epsYoyPct !== null && Math.abs(g.epsYoyPct) >= 18) {
      majorSurprises.push({
        id: `${sym}:eps-yoy-shift`,
        title:
          g.epsYoyPct > 0
            ? `Strong YoY EPS Expansion (+${g.epsYoyPct.toFixed(1)}%)`
            : `Material YoY EPS Contraction (${g.epsYoyPct.toFixed(1)}%)`,
        category: 'major_surprise',
        sentiment: g.epsYoyPct > 0 ? 'positive' : 'negative',
        severity: Math.abs(g.epsYoyPct) >= 35 ? 'high' : 'medium',
        shortExplanation: `Reported EPS moved ${g.epsYoyPct >= 0 ? '+' : ''}${g.epsYoyPct.toFixed(1)}% YoY to Rs ${latest.metrics.eps.value?.toFixed(2) ?? 'N/A'}.`,
        whyInvestorsCare: 'Sharp earnings inflection often drives re-rating or signals cyclical margin reset.',
        fiscalYear: fy,
        reportingPeriod: periodLabel,
        sourceReport: srcReport,
        pageOrSection: 'Key Ratios / Profit & Loss',
        supportingEvidence: `${periodLabel} vs prior year comparable statement.`,
        financialImpact: 'Directly alters P/E valuation and sustainable dividend payout capacity.',
        valuationImpact: g.epsYoyPct > 0 ? 'Supports higher earnings-power intrinsic value.' : 'Pressures forward cash flow multiple.',
        confidence: 'high',
        dateIdentified: pubDate,
        factType: 'Calculated Figure',
        isNewVsPriorYear: true,
      });
    }

    if (g.q4Benchmark.epsVsAvgPct !== null && Math.abs(g.q4Benchmark.epsVsAvgPct) >= 20) {
      majorSurprises.push({
        id: `${sym}:q4-3y-divergence`,
        title: `Run-Rate EPS ${g.q4Benchmark.epsVsAvgPct >= 0 ? 'Above' : 'Below'} 3-Year Q4 Norm (${g.q4Benchmark.epsVsAvgPct >= 0 ? '+' : ''}${g.q4Benchmark.epsVsAvgPct.toFixed(1)}%)`,
        category: 'major_surprise',
        sentiment: g.q4Benchmark.epsVsAvgPct >= 0 ? 'positive' : 'negative',
        severity: 'medium',
        shortExplanation: `Current annualized EPS compares ${g.q4Benchmark.epsVsAvgPct.toFixed(1)}% vs the ${g.q4Benchmark.basisLabel} baseline.`,
        whyInvestorsCare: 'Distinguishes structural earnings breakouts or deterioration from noisy single-quarter moves.',
        fiscalYear: fy,
        reportingPeriod: periodLabel,
        sourceReport: srcReport,
        pageOrSection: 'Multi-Year Q4 Benchmark',
        supportingEvidence: `3Y Q4 avg EPS Rs ${g.q4Benchmark.avgEps ?? 'N/A'} vs current Rs ${g.q4Benchmark.currentAnnualizedEps ?? 'N/A'}.`,
        financialImpact: 'Signals cycle normalization or new profitability plateau.',
        valuationImpact: 'Informs normalized earnings power multiple.',
        confidence: 'high',
        dateIdentified: pubDate,
        factType: 'Calculated Figure',
      });
    }

    // Opportunities from grounded audit or valuation MOS
    if (valuation.marginOfSafetyPct !== null && valuation.marginOfSafetyPct >= 15) {
      hiddenOpportunities.push({
        id: `${sym}:mos-discount`,
        title: `Intrinsic Discount Signal (${valuation.marginOfSafetyPct.toFixed(1)}% Margin of Safety)`,
        category: 'hidden_opportunity',
        sentiment: 'positive',
        severity: valuation.marginOfSafetyPct >= 28 ? 'high' : 'medium',
        shortExplanation: `Current LTP (Rs ${valuation.currentMarketPrice?.toFixed(1) ?? 'N/A'}) sits ${valuation.marginOfSafetyPct.toFixed(1)}% below blended Base Intrinsic Value (Rs ${valuation.intrinsicValueBase?.toFixed(1) ?? 'N/A'}).`,
        whyInvestorsCare: 'Wide Margin of Safety cushions modeling uncertainty if asset quality holds.',
        fiscalYear: fy,
        reportingPeriod: periodLabel,
        sourceReport: 'Valuation Engine (Multi-Method)',
        pageOrSection: 'Valuation Summary',
        supportingEvidence: `Methods blended: ${valuation.methodsUsed.join(', ')}.`,
        financialImpact: 'Asymmetric upside potential toward base intrinsic value.',
        valuationImpact: `Base upside: ${valuation.upsideDownsidePct?.toFixed(1) ?? 'N/A'}%.`,
        confidence: 'medium',
        dateIdentified: todayIsoDate(),
        factType: 'Calculated Figure',
      });
    }

    for (let i = 0; i < (audit?.opportunities || []).length; i++) {
      const opp = audit!.opportunities[i];
      hiddenOpportunities.push({
        id: `${sym}:audit-opp-${i}`,
        title: opp.title,
        category: 'hidden_opportunity',
        sentiment: 'positive',
        severity: opp.impact === 'High' ? 'high' : opp.impact === 'Low' ? 'low' : 'medium',
        shortExplanation: opp.detail,
        whyInvestorsCare: 'Potential fundamental catalyst identified in company filings and sector disclosures.',
        fiscalYear: fy,
        reportingPeriod: audit?.reportingPeriod || periodLabel,
        sourceReport: audit?.sources?.[0]?.title || 'Filing Search',
        pageOrSection: opp.evidence || 'Management / Sector Catalyst',
        supportingEvidence: opp.evidence || 'Search-grounded filing discovery.',
        financialImpact: 'Can expand future revenue or asset utilization.',
        valuationImpact: 'Upside optionality if execution materializes.',
        confidence: audit?.searchGrounded ? 'medium' : 'low',
        dateIdentified: (audit?.retrievedAt || pubDate).slice(0, 10),
        factType: 'AI Interpretation',
      });
    }

    // Critical info
    if (latest.metrics.nplPct.value !== null || latest.metrics.carPct.value !== null) {
      criticalInformation.push({
        id: `${sym}:regulatory-capital-npl`,
        title: 'Regulatory Capital & Credit Quality Snapshot',
        category: 'critical_info',
        sentiment:
          (latest.metrics.nplPct.value ?? 0) > 4.5 || (latest.metrics.carPct.value ?? 99) < 11
            ? 'negative'
            : 'neutral',
        severity: 'high',
        shortExplanation: `Reported NPL: ${latest.metrics.nplPct.value !== null ? `${latest.metrics.nplPct.value.toFixed(2)}%` : 'Unavailable'} · CAR: ${latest.metrics.carPct.value !== null ? `${latest.metrics.carPct.value.toFixed(2)}%` : 'Unavailable'}.`,
        whyInvestorsCare: 'NRB capital adequacy and NPL directly govern BFI dividend approvals and loan growth capacity.',
        fiscalYear: fy,
        reportingPeriod: periodLabel,
        sourceReport: srcReport,
        pageOrSection: 'NRB Regulatory Key Ratios',
        supportingEvidence: `ShareSansar quarterly ratio disclosure.`,
        financialImpact: 'Dictates loan-loss provisioning and distributable retained earnings.',
        valuationImpact: 'Key driver for P/B multiple expansion or discount.',
        confidence: 'high',
        dateIdentified: pubDate,
        factType: 'Reported Fact',
      });
    }

    if (latest.metrics.reserves.value !== null && latest.metrics.shareCapital.value !== null && latest.metrics.shareCapital.value > 0) {
      const resRatio = latest.metrics.reserves.value / latest.metrics.shareCapital.value;
      competitiveAdvantages.push({
        id: `${sym}:reserves-cushion`,
        title: `Reserve Compounding Cushion (${resRatio.toFixed(2)}x Paid-Up Capital)`,
        category: 'competitive_advantage',
        sentiment: resRatio >= 0.7 ? 'positive' : 'neutral',
        severity: 'medium',
        shortExplanation: `Accumulated reserves of Rs ${(latest.metrics.reserves.value / 1e7).toFixed(2)} Cr against Rs ${(latest.metrics.shareCapital.value / 1e7).toFixed(2)} Cr paid-up capital.`,
        whyInvestorsCare: 'Strong reserves support bonus/cash dividends and absorb cyclical shocks without equity dilution.',
        fiscalYear: fy,
        reportingPeriod: periodLabel,
        sourceReport: srcReport,
        pageOrSection: 'Balance Sheet Equity',
        supportingEvidence: 'Reported Balance Sheet Reserves & Share Capital.',
        financialImpact: 'Enhances book value per share resilience.',
        valuationImpact: 'Supports Book Value floor.',
        confidence: 'high',
        dateIdentified: pubDate,
        factType: 'Reported Fact',
      });
    }

    if (audit?.assessment9Part?.businessHealth) {
      managementInsights.push({
        id: `${sym}:mgmt-execution`,
        title: 'Operating Execution & Capital Stewardship Overview',
        category: 'management_insight',
        sentiment: scores.managementQuality >= 65 ? 'positive' : 'neutral',
        severity: 'medium',
        shortExplanation: audit.assessment9Part.businessHealth,
        whyInvestorsCare: 'Management capital allocation discipline governs whether ROE compounds per share.',
        fiscalYear: fy,
        reportingPeriod: audit.reportingPeriod || periodLabel,
        sourceReport: audit.sources?.[0]?.title || 'Filing Research',
        pageOrSection: 'Management Discussion',
        supportingEvidence: audit.periodComparisons?.annual || audit.summary,
        financialImpact: 'Governs cost efficiency and reinvestment returns.',
        valuationImpact: 'Affects long-term compounding confidence.',
        confidence: audit.searchGrounded ? 'medium' : 'low',
        dateIdentified: (audit.retrievedAt || pubDate).slice(0, 10),
        factType: 'AI Interpretation',
      });
    }

    if (prev) {
      const changes: string[] = [];
      if (latest.metrics.eps.value !== null && prev.metrics.eps.value !== null) {
        changes.push(`EPS ${prev.metrics.eps.value.toFixed(2)} → ${latest.metrics.eps.value.toFixed(2)}`);
      }
      if (latest.metrics.roePct.value !== null && prev.metrics.roePct.value !== null) {
        changes.push(`ROE ${prev.metrics.roePct.value.toFixed(2)}% → ${latest.metrics.roePct.value.toFixed(2)}%`);
      }
      if (latest.metrics.nplPct.value !== null && prev.metrics.nplPct.value !== null) {
        changes.push(`NPL ${prev.metrics.nplPct.value.toFixed(2)}% → ${latest.metrics.nplPct.value.toFixed(2)}%`);
      }
      if (changes.length > 0) {
        yoyChanges.push({
          id: `${sym}:period-shift`,
          title: `Financial Shift (${prev.periodLabel} → ${periodLabel})`,
          category: 'yoy_change',
          sentiment:
            (g.netProfitYoyPct ?? g.netProfitQoqPct ?? 0) >= 0 ? 'positive' : 'negative',
          severity: 'medium',
          shortExplanation: changes.join(' | '),
          whyInvestorsCare: 'Tracks sequential & YoY momentum across profitability, capital return, and asset quality.',
          fiscalYear: fy,
          reportingPeriod: periodLabel,
          sourceReport: srcReport,
          pageOrSection: 'Multi-Period Ledger',
          supportingEvidence: `Compared ${periodLabel} vs ${prev.periodLabel}.`,
          financialImpact: 'Updates run-rate earnings base.',
          valuationImpact: 'Refreshes intrinsic value multiples.',
          confidence: 'high',
          dateIdentified: pubDate,
          factType: 'Reported Fact',
        });
      }
    }

    // What Changed My Mind? (Baseline deterministic items when full annual PDF hasn't been ingested yet)
    if (prev && latest.metrics.nplPct.value !== null && prev.metrics.nplPct.value !== null) {
      const d = latest.metrics.nplPct.value - prev.metrics.nplPct.value;
      if (Math.abs(d) >= 0.4) {
        whatChangedMyMind.push({
          id: `${sym}:wcmm-npl`,
          topic: d > 0 ? 'Credit Asset Quality Deterioration' : 'Asset Quality Recovery Trend',
          previousBelief: `Prior period (${prev.periodLabel}) reflected ${prev.metrics.nplPct.value.toFixed(2)}% NPL.`,
          newDiscovery: `${periodLabel} reported NPL shifted ${d > 0 ? '+' : ''}${d.toFixed(2)}pp to ${latest.metrics.nplPct.value.toFixed(2)}%.`,
          whyItMatters:
            d > 0
              ? 'Rising NPL signals upcoming impairment charges and constrains dividend capacity.'
              : 'Falling NPL frees regulatory provisions and expands distributable earnings.',
          thesisImpact: d > 0 ? 'Weakens' : 'Strengthens',
          intrinsicValueImpact: d > 0 ? 'Applies higher risk discount on justified P/B.' : 'Supports normalized ROE recovery.',
          fiscalYear: fy,
          sourceReport: srcReport,
          pageOrSection: 'Key Ratios',
          confidence: 'high',
          dateIdentified: pubDate,
        });
      }
    }

    if (redFlags.some((f) => f.flagType === 'Cash Conversion Divergence')) {
      const rf = redFlags.find((f) => f.flagType === 'Cash Conversion Divergence')!;
      whatChangedMyMind.push({
        id: `${sym}:wcmm-ocf`,
        topic: 'Earnings Quality vs Cash Collection Gap',
        previousBelief: 'Headline P&L earnings suggested smooth cash generation.',
        newDiscovery: rf.shortExplanation,
        whyItMatters: 'Accrual earnings without operating cash conversion restrict dividend sustainability and self-funded growth.',
        thesisImpact: 'Weakens',
        intrinsicValueImpact: 'Prevents using unadjusted EPS as free cash flow in DCF.',
        fiscalYear: fy,
        sourceReport: rf.sourceReport,
        pageOrSection: rf.pageOrSection,
        confidence: rf.confidence,
        dateIdentified: rf.dateIdentified,
      });
    }

    if (whatChangedMyMind.length === 0) {
      whatChangedMyMind.push({
        id: `${sym}:wcmm-baseline`,
        topic: 'Annual Report Footnotes Needed for Thesis Shift Check',
        previousBelief: 'Quantitative ShareSansar ratios provide quarterly earnings and balance-sheet baselines.',
        newDiscovery:
          audit?.summary ||
          `No full audited Annual Report PDF has been ingested for ${fy} yet; automated comparative thesis tracking is primed once a report PDF/URL is analyzed.`,
        whyItMatters:
          'Subsidiary profit/loss, contingent liabilities, related-party transactions, and auditor notes live in full Annual Report PDFs.',
        thesisImpact: 'Mixed / Reassess',
        intrinsicValueImpact: 'No valuation override applied pending full annual disclosure ingestion.',
        fiscalYear: fy,
        sourceReport: srcReport,
        pageOrSection: 'Knowledge Base Baseline',
        confidence: 'medium',
        dateIdentified: todayIsoDate(),
      });
    }
  }

  // 10-Point Valuation Impact Assessments derived from top findings & red flags
  const valuationImpacts: ValuationImpactAssessmentItem[] = hasRichExisting && existingIntel.valuationImpacts.length > 0
    ? existingIntel.valuationImpacts
    : [
        ...majorSurprises.slice(0, 2).map((f) => ({
          findingId: f.id,
          findingTitle: f.title,
          whatWasDiscovered: f.shortExplanation,
          whereFound: `${f.sourceReport} · ${f.pageOrSection}`,
          whyImportant: f.whyInvestorsCare,
          sentiment: f.sentiment,
          recurrence: (f.isNewVsPriorYear ? 'New' : 'Recurring') as 'New' | 'Recurring',
          potentialFinancialImpact: f.financialImpact,
          affectedDrivers: ['Revenue', 'Margins'] as Array<'Revenue' | 'Margins' | 'Cash Flow' | 'Debt' | 'Growth'>,
          changesIntrinsicValue: f.factType !== 'AI Interpretation',
          affectsMarginOfSafety: true,
          monitorNext: `Verify persistence in next quarterly/annual filing after ${f.reportingPeriod}.`,
          speculativeNote: 'Grounded in reported/calculated quarterly metrics; does not extrapolate unverified management guidance.',
        })),
        ...redFlags.slice(0, 3).map((rf) => ({
          findingId: rf.id,
          findingTitle: rf.title,
          whatWasDiscovered: rf.shortExplanation,
          whereFound: `${rf.sourceReport} · ${rf.pageOrSection}`,
          whyImportant: rf.financialImplications,
          sentiment: 'negative' as const,
          recurrence: 'Recurring' as const,
          potentialFinancialImpact: rf.financialImplications,
          affectedDrivers: [
            rf.flagType.includes('Cash') ? 'Cash Flow' : rf.flagType.includes('Leverage') ? 'Debt' : 'Margins',
          ] as Array<'Revenue' | 'Margins' | 'Cash Flow' | 'Debt' | 'Growth'>,
          changesIntrinsicValue: rf.riskLevel === 'Critical' || rf.riskLevel === 'High',
          affectsMarginOfSafety: true,
          monitorNext: `Inspect audited notes for ${rf.flagType} before assuming intrinsic discount.`,
          speculativeNote: rf.verificationDisclaimer,
        })),
      ];

  const moatTrajectory: AnnualReportIntelligenceRecord['moatTrajectory'] = hasRichExisting
    ? existingIntel.moatTrajectory
    : detail.growth.q4Benchmark.roeVsAvgDeltaPp === null && latest?.metrics.roePct.value === null
      ? 'Insufficient Data'
      : (detail.growth.q4Benchmark.roeVsAvgDeltaPp ?? 0) >= 1.5
        ? 'Improving'
        : (detail.growth.q4Benchmark.roeVsAvgDeltaPp ?? 0) <= -2.0
          ? 'Deteriorating'
          : 'Stable';

  const whatMarketMightBeMissing: WhatMarketMightBeMissing = hasRichExisting
    ? existingIntel.whatMarketMightBeMissing
    : {
        mostOverlooked:
          valuation.marginOfSafetyPct !== null && valuation.marginOfSafetyPct >= 15
            ? `Multi-method intrinsic blend (Rs ${valuation.intrinsicValueBase}) implies ${valuation.marginOfSafetyPct.toFixed(1)}% discount despite ${scores.businessQuality}/100 Business Quality.`
            : redFlags.length > 0
              ? `${redFlags[0].title}: ${redFlags[0].shortExplanation}`
              : 'Full audited annual footnotes (contingent claims, subsidiary performance) are not yet reflected in summary ratios.',
        biggestUpsideCatalyst:
          audit?.catalysts?.[0]?.headline ||
          (isFinancialGroup(detail.summary.sectorGroup)
            ? 'NPL normalization + interest rate easing expanding net interest margin and distributable profit.'
            : 'Capacity expansion, margin improvement, or cash-flow deleveraging.'),
        biggestHiddenRisk:
          redFlags[0]?.shortExplanation ||
          'Unaudited quarterly disclosures can be revised in audited annual reports or AGM bonus adjustments.',
        multibaggerPath:
          scores.growthPotential >= 65 && scores.businessQuality >= 65
            ? 'Sustaining >15% earnings compounding at high ROIC/ROE while valuation multiples re-rate.'
            : 'Requires step-change in capital efficiency and verified revenue growth acceleration before qualifying as a compounder.',
        permanentImpairmentRisk:
          redFlags.some((f) => f.riskLevel === 'Critical')
            ? 'Elevated: Critical balance-sheet, NPL/CAR, or governance warnings could permanently impair equity value.'
            : 'Moderate/Contained based on currently disclosed capital and leverage ratios, pending full annual audit verification.',
        pricedInAssessment:
          valuation.marginOfSafetyPct === null
            ? 'Insufficient verified data to assess what is priced in.'
            : valuation.marginOfSafetyPct >= 15
              ? 'Market appears overly cautious relative to normalized earning power.'
              : valuation.marginOfSafetyPct < -10
                ? 'Optimistic growth assumptions appear already priced into current multiples.'
                : 'Current price largely discounts base-case trajectory.',
        thesisInvalidationEvidence:
          'Consecutive contraction in core ROE/operating margin, rising NPL/leverage breach, or adverse auditor qualification.',
      };

  const verdictRes = classifyResearchVerdict({
    scores,
    valuation,
    redFlags,
    growth: detail.growth,
  });

  return {
    symbol: sym,
    latestFiscalYear: fy,
    generatedAt: existingIntel?.generatedAt || new Date().toISOString(),
    modelUsed: existingIntel?.modelUsed || audit?.model || null,
    searchGrounded: Boolean(existingIntel?.searchGrounded || audit?.searchGrounded),
    majorSurprises,
    hiddenOpportunities,
    criticalInformation,
    redFlags,
    managementInsights,
    competitiveAdvantages,
    moatTrajectory,
    yoyChanges,
    whatChangedMyMind,
    valuationImpacts,
    whatMarketMightBeMissing,
    verdict: verdictRes.verdict,
    verdictRationale: verdictRes.rationale,
    verdictAssumptions: valuation.assumptionsNarrative.slice(0, 5),
    verdictSources: Array.from(
      new Set([
        srcReport,
        ...(audit?.sources?.map((s) => s.title).slice(0, 4) || []),
        ...(existingIntel?.verdictSources || []),
      ])
    ),
  };
}

export function buildScreeningIndexEntry(params: {
  row: ScreenedCompanyRow;
  detail: CompanyFundamentalDetailResponse;
  valuation: ComprehensiveValuationResult;
  scores: InvestmentIntelligenceScores;
  intelligence: AnnualReportIntelligenceRecord;
  metadata?: KnowledgeBaseCompanyMetadata | null;
  regulatoryProfile?: CompanyRegulatoryProfile | null;
}): ScreeningIndexEntry {
  const { row, detail, valuation, scores, intelligence, metadata, regulatoryProfile } = params;
  const latest = detail.statements[0];
  const m = latest?.metrics;

  const shares = m?.outstandingShares.value ?? null;
  const price = valuation.currentMarketPrice;
  const marketCapNpr = shares && price ? Math.round(shares * price) : null;
  const marketCapTier: ScreeningIndexEntry['marketCapTier'] =
    marketCapNpr === null
      ? 'Micro / Unknown'
      : marketCapNpr >= 25_000_000_000
        ? 'Large Cap'
        : marketCapNpr >= 5_000_000_000
          ? 'Mid Cap'
          : 'Small Cap';

  const ocfToNetProfit =
    m?.operatingCashFlow.value !== null &&
    m?.operatingCashFlow.value !== undefined &&
    m?.netProfit.value !== null &&
    m?.netProfit.value !== undefined &&
    m.netProfit.value > 0
      ? round2(m.operatingCashFlow.value / m.netProfit.value)
      : null;

  const criticalFlagCount = intelligence.redFlags.filter((f) => f.riskLevel === 'Critical').length;
  const highFlagCount = intelligence.redFlags.filter((f) => f.riskLevel === 'High').length;
  const riskTier: ScreeningIndexEntry['riskTier'] =
    criticalFlagCount > 0 || scores.riskExposure < 35
      ? 'Critical Risk'
      : highFlagCount >= 2 || scores.riskExposure < 55
        ? 'High Risk'
        : highFlagCount === 1 || scores.riskExposure < 72
          ? 'Moderate Risk'
          : 'Low Risk';

  const qualifyingReasons: string[] = [];
  const valueTrapReasons: string[] = [];

  const mos = valuation.marginOfSafetyPct;
  const revGrowth = detail.growth.revenueCagr3yPct ?? detail.growth.revenueYoyPct ?? null;
  const earnGrowth = detail.growth.epsCagr3yPct ?? detail.growth.epsYoyPct ?? null;

  const isUndervaluedGem =
    mos !== null &&
    mos >= 15 &&
    scores.overallScore >= 58 &&
    scores.businessQuality >= 55 &&
    scores.financialStrength >= 52 &&
    criticalFlagCount === 0 &&
    intelligence.verdict !== 'Potential Value Trap' &&
    intelligence.verdict !== 'High Risk – Avoid Further Consideration';

  if (isUndervaluedGem) {
    qualifyingReasons.push(`${mos!.toFixed(1)}% estimated Margin of Safety vs Base Intrinsic Value (Rs ${valuation.intrinsicValueBase}).`);
    if (scores.businessQuality >= 68) {
      qualifyingReasons.push(`Strong Business Quality (${scores.businessQuality}/100) with ROE ${m?.roePct.value?.toFixed(1) ?? 'N/A'}%.`);
    }
    if (scores.financialStrength >= 65) {
      qualifyingReasons.push(`Solid Financial Strength (${scores.financialStrength}/100) and contained risk flags.`);
    }
    if ((earnGrowth ?? 0) >= 8) {
      qualifyingReasons.push(`Positive earnings growth (+${earnGrowth!.toFixed(1)}%).`);
    }
  }

  const isValueTrapCandidate =
    intelligence.verdict === 'Potential Value Trap' ||
    ((mos !== null && mos >= 12) &&
      (criticalFlagCount > 0 ||
        scores.financialStrength < 48 ||
        scores.businessQuality < 48 ||
        (ocfToNetProfit !== null && ocfToNetProfit < 0.45) ||
        (earnGrowth !== null && earnGrowth < -20)));

  if (isValueTrapCandidate) {
    if (mos !== null && mos >= 12) {
      valueTrapReasons.push(`Optically cheap (${mos.toFixed(1)}% discount to baseline model), masking underlying deterioration.`);
    }
    if (criticalFlagCount > 0 || highFlagCount >= 1) {
      valueTrapReasons.push(
        `${criticalFlagCount} critical and ${highFlagCount} high-severity forensic/risk flags.`
      );
    }
    if (scores.financialStrength < 48) {
      valueTrapReasons.push(`Weak Financial Strength (${scores.financialStrength}/100).`);
    }
    if (ocfToNetProfit !== null && ocfToNetProfit < 0.45) {
      valueTrapReasons.push(`Poor cash conversion (${ocfToNetProfit.toFixed(2)}x OCF/Net Profit).`);
    }
    if (earnGrowth !== null && earnGrowth < -15) {
      valueTrapReasons.push(`Contracting earnings (${earnGrowth.toFixed(1)}%).`);
    }
  }

  // Enrich with Knowledge Base & Multi-Agency Regulatory Intelligence
  const strengthensList = intelligence.whatChangedMyMind.filter((w) => w.thesisImpact === 'Strengthens');
  const weakensList = intelligence.whatChangedMyMind.filter((w) => w.thesisImpact === 'Weakens');
  const mixedList = intelligence.whatChangedMyMind.filter((w) => w.thesisImpact === 'Mixed / Reassess');
  const topShift = strengthensList[0] ?? weakensList[0] ?? intelligence.whatChangedMyMind[0] ?? null;

  const whatChangedMyMindSummary: ScreeningIndexEntry['whatChangedMyMindSummary'] = {
    strengthensCount: strengthensList.length,
    weakensCount: weakensList.length,
    mixedCount: mixedList.length,
    topShiftTopic: topShift?.topic ?? null,
    topShiftImpact: topShift?.thesisImpact ?? null,
    topShiftDiscovery: topShift?.newDiscovery ?? null,
  };

  const reserveToCapitalRatio =
    m?.reserves.value !== null &&
    m?.reserves.value !== undefined &&
    m?.shareCapital.value !== null &&
    m?.shareCapital.value !== undefined &&
    m.shareCapital.value > 0
      ? round2(m.reserves.value / m.shareCapital.value)
      : null;

  const solvencyFromRaw =
    regulatoryProfile?.niaMetrics?.solvencyRatio ??
    findLineNumber(latest, ['solvency ratio', 'solvency']);

  const kbSignals: ScreeningIndexEntry['kbSignals'] = {
    majorSurprisesCount: intelligence.majorSurprises.length,
    hiddenOpportunitiesCount: intelligence.hiddenOpportunities.length,
    topSurpriseTitle: intelligence.majorSurprises[0]?.title ?? null,
    topOpportunityTitle: intelligence.hiddenOpportunities[0]?.title ?? null,
    reserveToCapitalRatio,
    dividendYieldPct: m?.dividendYieldPct.value ?? null,
    nplPct: m?.nplPct.value ?? null,
    carPct: m?.carPct.value ?? null,
    solvencyRatio: solvencyFromRaw,
    hasAiIntelligence: Boolean(intelligence.modelUsed || intelligence.searchGrounded),
    hasAnnualReportKb: Boolean(metadata && metadata.fyDirectories.length > 0),
    latestFyAnalyzed: metadata?.latestAvailableFy ?? latest?.fiscalYear ?? null,
  };

  const isBfi = row.sectorGroup === 'Banking' || row.sectorGroup === 'Microfinance';

  const applicableAgencies: ScreeningIndexEntry['regulatorySummary'] extends infer T
    ? T extends { applicableAgencies: infer A }
      ? A
      : never
    : never =
    isBfi
      ? ['NRB', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']
      : row.sectorGroup === 'Insurance'
        ? ['NIA', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']
        : ['ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC'];

  let regulatorySummary: ScreeningIndexEntry['regulatorySummary'];
  if (regulatoryProfile) {
    regulatorySummary = {
      ratingGrade: regulatoryProfile.ratingGrade,
      ratingAgency: regulatoryProfile.ratingAgency,
      ratingOutlook: regulatoryProfile.ratingOutlook,
      ratingTier: regulatoryProfile.ratingTier,
      applicableAgencies: regulatoryProfile.applicableAgencies,
      coveredAgencies: regulatoryProfile.coveredAgencies,
      regulatoryScore: regulatoryProfile.regulatoryScore,
      complianceFlagsCount: regulatoryProfile.complianceFlagsCount,
      lastFetchedAt: regulatoryProfile.lastFetchedAt,
      headline: regulatoryProfile.headline,
    };
  } else {
    const syncCovered: typeof applicableAgencies = [];
    let syncScore: number | null = null;
    let syncHeadline: string | null = null;
    if (isBfi && (m?.carPct.value !== null || m?.nplPct.value !== null)) {
      syncCovered.push('NRB');
      let s = 56;
      const car = m?.carPct.value ?? null;
      const npl = m?.nplPct.value ?? null;
      if (car !== null) s += car >= 13 ? 12 : car >= 11.5 ? 6 : car < 10.5 ? -18 : 0;
      if (npl !== null) s += npl <= 2 ? 12 : npl <= 3.5 ? 6 : npl >= 5 ? -15 : 0;
      syncScore = Math.max(5, Math.min(100, Math.round(s)));
      const parts: string[] = [];
      if (car !== null) parts.push(`NRB CAR ${car.toFixed(1)}%`);
      if (npl !== null) parts.push(`NPL ${npl.toFixed(2)}%`);
      syncHeadline = parts.join(' · ');
    } else if (row.sectorGroup === 'Insurance' && (solvencyFromRaw !== null || (m?.revenue.value ?? null) !== null)) {
      syncCovered.push('NIA');
      let s = 56;
      if (solvencyFromRaw !== null) {
        s += solvencyFromRaw >= 2.0 ? 18 : solvencyFromRaw >= 1.5 ? 10 : solvencyFromRaw < 1.3 ? -15 : 0;
      } else if ((reserveToCapitalRatio ?? 0) >= 0.7) {
        s += 8;
      }
      syncScore = Math.max(5, Math.min(100, Math.round(s)));
      syncHeadline =
        solvencyFromRaw !== null
          ? `NIA Solvency ${solvencyFromRaw.toFixed(2)}x`
          : `NIA Regulated · Reserve/Cap ${reserveToCapitalRatio !== null ? reserveToCapitalRatio.toFixed(2) + 'x' : 'Disclosed'}`;
    }
    regulatorySummary = {
      ratingGrade: null,
      ratingAgency: null,
      ratingOutlook: null,
      ratingTier: 'Unrated',
      applicableAgencies,
      coveredAgencies: syncCovered,
      regulatoryScore: syncScore,
      complianceFlagsCount: 0,
      lastFetchedAt: null,
      headline: syncHeadline,
    };
  }

  if (regulatoryProfile?.ratingGrade) {
    qualifyingReasons.push(
      `Credit rating ${regulatoryProfile.ratingGrade}${regulatoryProfile.ratingOutlook ? ` (${regulatoryProfile.ratingOutlook})` : ''}.`
    );
  }
  if (strengthensList.length > 0) {
    qualifyingReasons.push(`KB Thesis Shift: ${strengthensList[0].topic}.`);
  }

  // Composite Multi-Factor Gem Conviction Score (0-100) honoring anti-masking safeguards
  const mosNormalized = mos !== null ? clip(((mos + 20) / 65) * 100, 0, 100) : 25;
  const kbBonus =
    (strengthensList.length > 0 ? 4 : 0) -
    (weakensList.length > 0 ? 5 : 0) +
    (intelligence.moatTrajectory === 'Improving' ? 4 : intelligence.moatTrajectory === 'Deteriorating' ? -5 : 0) +
    Math.min(4, intelligence.hiddenOpportunities.length * 1.5) +
    (reserveToCapitalRatio !== null && reserveToCapitalRatio >= 0.75 ? 3 : 0);
  const effectiveRegScore = regulatorySummary.regulatoryScore;
  const regBonus =
    (regulatorySummary.ratingTier === 'High Grade'
      ? 6
      : regulatorySummary.ratingTier === 'Investment Grade'
        ? 3
        : regulatorySummary.ratingTier === 'Moderate / Speculative'
          ? -4
          : 0) +
    (effectiveRegScore !== null && effectiveRegScore >= 72 ? 4 : 0) -
    regulatorySummary.complianceFlagsCount * 6;

  let gemConvictionScore = round1(
    clip(scores.overallScore * 0.62 + mosNormalized * 0.28 + kbBonus + regBonus, 0, 100)
  );
  if (criticalFlagCount > 0 || scores.dataCompletenessPct < 55) {
    gemConvictionScore = Math.min(gemConvictionScore, 44);
  } else if (isValueTrapCandidate) {
    gemConvictionScore = Math.min(gemConvictionScore, 49);
  }

  const discoveryArchetype: ScreeningIndexEntry['discoveryArchetype'] =
    criticalFlagCount > 0 || intelligence.verdict === 'High Risk – Avoid Further Consideration'
      ? 'High Risk'
      : isValueTrapCandidate
        ? 'Value Trap Risk'
        : scores.dataCompletenessPct < 55 || valuation.intrinsicValueBase === null
          ? 'Speculative / Incomplete'
          : isBfi &&
              (m?.carPct.value ?? 0) >= 12.0 &&
              (m?.nplPct.value ?? 99) <= 3.2 &&
              ((mos ?? -99) >= 5 || (valuation.relative.currentPb ?? 99) <= 1.6)
            ? 'Fortress BFI'
            : row.sectorGroup === 'Insurance' &&
                (m?.roePct.value ?? 0) >= 11 &&
                ((solvencyFromRaw ?? 0) >= 1.5 || (reserveToCapitalRatio ?? 0) >= 0.6)
              ? 'Solvency Compounder'
              : strengthensList.length > 0 && intelligence.moatTrajectory === 'Improving'
                ? 'Thesis Inflection'
                : (regulatorySummary?.ratingTier === 'High Grade' ||
                      regulatorySummary?.ratingTier === 'Investment Grade') &&
                    (mos ?? -99) >= 10
                  ? 'Credit-Backed Bargain'
                  : isUndervaluedGem
                    ? 'Deep Value Compounder'
                    : 'Fair Value Quality';

  return {
    symbol: row.symbol,
    companyName: row.companyName,
    sector: row.sector,
    sectorGroup: row.sectorGroup,
    latestAvailableFy: latest?.fiscalYear ?? null,
    latestMarketPrice: price,
    marketCapNpr,
    marketCapTier,
    intrinsicValueBase: valuation.intrinsicValueBase,
    intrinsicValueBear: valuation.intrinsicValueBear,
    intrinsicValueBull: valuation.intrinsicValueBull,
    marginOfSafetyPct: valuation.marginOfSafetyPct,
    upsideDownsidePct: valuation.upsideDownsidePct,
    pe: valuation.relative.currentPe,
    pb: valuation.relative.currentPb,
    evEbitda: valuation.relative.currentEvEbitda,
    roePct: m?.roePct.value ?? null,
    roicPct: m?.roicPct.value ?? null,
    revenueGrowthPct: revGrowth,
    earningsGrowthPct: earnGrowth,
    debtToEquity: m?.debtToEquity.value ?? null,
    ocfToNetProfit,
    scores,
    riskTier,
    redFlagCount: intelligence.redFlags.length,
    criticalFlagCount,
    verdict: intelligence.verdict,
    isUndervaluedGem,
    isValueTrapCandidate,
    qualifyingReasons,
    valueTrapReasons,
    lastUpdated: new Date().toISOString(),
    moatTrajectory: intelligence.moatTrajectory,
    whatChangedMyMindSummary,
    kbSignals,
    regulatorySummary,
    gemConvictionScore,
    discoveryArchetype,
  };
}
