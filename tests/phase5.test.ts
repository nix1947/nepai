import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FloorSheetStore } from '../server/floorSheet/floorSheetStore.ts';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { MarketStore } from '../server/marketStore.ts';
import {
  Phase5ArchiveStore,
  resolveSafeArchivePath,
  sanitizeSymbolForPath,
  sha256Text,
} from '../server/phase5/archiveStore.ts';
import { Phase5BackgroundArchiveWatcher } from '../server/phase5/backgroundWatcher.ts';
import { Phase5EntityResolver } from '../server/phase5/entityResolver.ts';
import { computeCompanyHistoricalEventStudies } from '../server/phase5/eventStudyEngine.ts';
import { extractAndPersistCompanyKnowledgeFacts } from '../server/phase5/knowledgeExtractor.ts';
import { buildKnowledgeFusionAlphaSetups } from '../server/phase5/knowledgeFusionSetups.ts';
import {
  buildPhase5FundamentalDossier,
  detectCompanyChangeRadar,
} from '../server/phase5/metricsEngine.ts';
import {
  parseMeroLaganiCompanyHtml,
  parseShareSansarCategoryListHtml,
  validateAllowedPhase5Url,
} from '../server/phase5/multiSourceHarvester.ts';
import type {
  CompanyFundamentalDetailResponse,
  ScreenedCompanyRow,
} from '../src/types/fundamental.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-phase5-test-'));
}

function makePriceRow(
  date: string,
  symbol: string,
  close: number,
  prevClose: number,
  name: string,
  volume = 25_000
): PriceRow {
  return {
    date,
    symbol,
    name,
    conf: 1,
    open: prevClose,
    high: Math.max(close, prevClose) * 1.015,
    low: Math.min(close, prevClose) * 0.985,
    close,
    ltp: close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: (close + prevClose) / 2,
    volume,
    prev_close: prevClose,
    turnover: volume * close,
    trans: 95,
    diff: close - prevClose,
    price_range: 10,
    diff_pct: prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0,
    range_pct: 2,
    vwap_pct: 0,
    d120: close * 0.94,
    d180: close * 0.91,
    w52_high: close * 1.15,
    w52_low: close * 0.82,
  };
}

function writeMarketCsv(dir: string, date: string, rows: PriceRow[]): void {
  const header =
    'symbol,name,conf,open,high,low,close,ltp,close_ltp,close_ltp_pct,vwap,vol,prev_close,turnover,trans,diff,range,diff_pct,range_pct,vwap_pct,d120,d180,w52_high,w52_low\n';
  const body = rows
    .map(
      (r) =>
        `${r.symbol},"${r.name}",${r.conf},${r.open},${r.high},${r.low},${r.close},${r.ltp},${r.close_ltp},${r.close_ltp_pct},${r.vwap},${r.volume},${r.prev_close},${r.turnover},${r.trans},${r.diff},${r.price_range},${r.diff_pct},${r.range_pct},${r.vwap_pct},${r.d120},${r.d180},${r.w52_high},${r.w52_low}`
    )
    .join('\n');
  fs.writeFileSync(path.join(dir, `${date}.csv`), header + body, 'utf8');
}

function makeMockFundamentalDetail(overrides?: {
  hasNonOperatingCaution?: boolean;
  operatingProfitCr?: number | null;
  netProfitCr?: number | null;
  ocfCr?: number | null;
}): CompanyFundamentalDetailResponse {
  const hasCaution = overrides?.hasNonOperatingCaution ?? false;
  const opCr = overrides?.operatingProfitCr !== undefined ? overrides.operatingProfitCr : 18.5;
  const npCr = overrides?.netProfitCr !== undefined ? overrides.netProfitCr : hasCaution ? 42.0 : 21.0;
  const ocfCr = overrides?.ocfCr !== undefined ? overrides.ocfCr : 24.0;

  const summary: ScreenedCompanyRow = {
    symbol: 'NABIL',
    companyName: 'Nabil Bank Limited',
    sector: 'Commercial Banks',
    sectorGroup: 'Banking',
    reportingStatus: 'Published',
    hasFundamentalData: true,
    latestPeriod: {
      fiscalYear: '2083/84',
      quarter: 'Q1',
      periodLabel: 'Q1 FY 2083/84',
      publicationDate: '2026-11-12',
      collectionDate: '2026-11-12',
      dataSource: 'ShareSansar',
      validationStatus: 'Verified',
      freshnessDays: 21,
      dataQualityFlags: [],
    },
    keyMetrics: {
      eps: 32.4,
      netProfitCr: npCr,
      operatingProfitCr: opCr,
      revenueCr: 68.0,
      netMarginPct: 26.5,
      operatingMarginPct: 24.1,
      roePct: 16.4,
      roaPct: 1.45,
      roicPct: null,
      pe: 15.8,
      pb: 2.1,
      peg: 0.95,
      bvps: 244.0,
      debtToEquity: null,
      nplPct: 1.38,
      carPct: 12.9,
      ocfCr,
      fcfCr: 19.2,
      intrinsicValue: 615,
      intrinsicValueLow: 540,
      intrinsicValueHigh: 690,
      marginOfSafetyPct: 16.5,
      earningsYieldPct: 6.32,
      epsQoqPct: 11.2,
      epsYoyPct: 28.4,
      epsCagr3yPct: 16.8,
      epsCagr5yPct: 14.2,
      netProfitQoqPct: 12.0,
      netProfitYoyPct: 30.0,
      netProfitCagr3yPct: 17.5,
      operatingProfitQoqPct: 9.8,
      operatingProfitYoyPct: 21.5,
      operatingProfitCagr3yPct: 15.1,
      revenueQoqPct: 7.4,
      revenueYoyPct: 16.2,
      revenueCagr3yPct: 13.4,
      bvpsYoyPct: 10.5,
      prevPeriodLabel: 'Q4 FY 2082/83',
      prevEps: 29.1,
      prevNetProfitCr: 18.8,
      prevOperatingProfitCr: 16.9,
      prevRevenueCr: 63.3,
      prevRoePct: 15.6,
      roeQoqDeltaPct: 0.8,
      prevNplPct: 1.78,
      nplQoqDeltaPct: -0.4,
      yoyPeriodLabel: 'Q1 FY 2082/83',
      yoyEps: 25.2,
      yoyNetProfitCr: 16.1,
      yoyOperatingProfitCr: 15.2,
      yoyRevenueCr: 58.5,
      epsVsQ4Avg3yPct: 18.2,
      netProfitVsQ4Avg3yPct: 22.0,
      operatingProfitVsQ4Avg3yPct: 16.4,
      revenueVsQ4Avg3yPct: 14.8,
      roeVsQ4Avg3yDelta: 1.2,
      q4AvgEps3y: 27.4,
      q4AvgNetProfitCr3y: 68.5,
      q4AvgOperatingProfitCr3y: 63.0,
      q4AvgRevenueCr3y: 235.0,
      q4AvgRoePct3y: 15.2,
      q4AnnualizedOpProfitCr: 74.0,
      q4AnnualizedNetProfitCr: 84.0,
      q4AnnualizedRevenueCr: 272.0,
      q4AvgYearsCount: 3,
      periodsAvailable: 9,
      earningsQuality: {
        status: hasCaution ? 'One-Off Caution' : 'Core-Driven',
        hasNonOperatingCaution: hasCaution,
        cautionTitle: hasCaution ? 'Non-Operating Gain Skew Detected' : null,
        cautionMessage: hasCaution
          ? 'Net Profit surged well above Core Operating Profit; check one-off investment/property sale gains.'
          : null,
        focusMetric: hasCaution ? 'Operating Profit' : 'EPS / Net Profit',
        operatingProfitCr: opCr,
        operatingMarginPct: 24.1,
        netToOperatingProfitRatioPct: hasCaution ? 227 : 113.5,
        nonOperatingGapPp: hasCaution ? 44 : 4,
        nonOperatingIncomeCr: hasCaution ? 23.5 : 2.5,
        operatingGrowthBestPct: 21.5,
        reasons: hasCaution
          ? ['Non-operating income elevated net profit beyond core banking operations.']
          : ['Core operating profit tracks reported net profit cleanly.'],
      },
      trends: {
        periods: ['Q3 FY 2082/83', 'Q4 FY 2082/83', 'Q1 FY 2083/84'],
        eps: [26.8, 29.1, 32.4],
        revenueCr: [60.2, 63.3, 68.0],
        netProfitCr: [17.1, 18.8, npCr],
        operatingProfitCr: [15.8, 16.9, opCr],
      },
    },
    market: {
      date: '2026-12-03',
      ltp: 512,
      changePct: 1.2,
      turnover: 52_000_000,
      volume: 101_500,
      avgTurnoverN: 44_000_000,
      turnoverMultN: 1.18,
      periodReturnNPct: 4.5,
      vsD120Pct: 6.2,
      vsD180Pct: 8.8,
      w52High: 565,
      w52Low: 445,
      gap52hPct: -9.38,
      momentumScore: 71,
      liquidityTier: 'High',
    },
    scores: {
      fundamentalQualityScore: 76,
      valueScore: 70,
      growthScore: 74,
      riskManagementScore: 78,
      valuationAttractivenessScore: 72,
      longTermCompoundingScore: 75,
      overallScore: 75,
    },
    investorScores: {
      buffett: 74,
      munger: 72,
      graham: 68,
      lynch: 76,
      marks: 75,
      fisher: 73,
      greenblatt: 70,
      templeton: 69,
      pabrai: 71,
    },
    passedInvestorCount: 6,
    passedInvestors: ['buffett', 'munger', 'lynch', 'marks', 'fisher', 'pabrai'],
    consensusMatches: [],
    rankingQualifiers: ['overall_top', 'quality_compounders'],
    greenblatt: {
      earningsYieldPct: 6.32,
      roicOrRoePct: 16.4,
      roicMetricLabel: 'ROE',
      earningsYieldRank: 18,
      roicRank: 12,
      combinedRank: 15,
      totalRanked: 120,
    },
    reportWeighting: {
      annualWeightPct: 60,
      interimWeightPct: 40,
      basis: 'blended',
      annualPeriodLabel: 'Q4 FY 2082/83',
      interimPeriodLabel: 'Q1 FY 2083/84',
      annualOverallScore: 73,
      interimOverallScore: 76,
      hasAnnualReport: true,
    },
    recommendation: {
      verdict: 'BUY',
      whyQualifies: 'Consistent core profitability with improving asset quality.',
      passedPhilosophies: ['Buffett', 'Lynch'],
      supportingMetrics: ['ROE 16.4%', 'NPL 1.38%'],
      strengths: ['Improving NPL ratio'],
      weaknesses: [],
      downsideRisks: ['Credit cycle pressure'],
      missingOrUnverified: [],
    },
    comingQuarterOutlook: {
      direction: 'Moderate Upside',
      score: 62,
      signalStrength: 70,
      confidence: 'Moderate',
      isCurrentFyQuarter: true,
      currentFy: '2083/84',
      currentQuarter: 'Q1',
      currentPeriodLabel: 'Q1 FY 2083/84',
      comingQuarter: 'Q2',
      comingFiscalYear: '2083/84',
      comingQuarterLabel: 'Q2 FY 2083/84',
      headline: 'Steady NII and credit-cost tailwinds',
      reasons: ['Operating profit up YoY'],
      catalysts: ['Falling NPL'],
      risks: ['NIM compression'],
      references: [],
    },
  };

  return {
    summary,
    valuation: {
      method: 'BFI Dividend & Residual Equity Valuation',
      sectorMethodologyNote: 'Banking valuation anchors on P/B vs ROE.',
      currentPrice: 512,
      livePe: 15.8,
      livePb: 2.1,
      livePeg: 0.95,
      marketCap: 138_000_000_000,
      enterpriseValue: null,
      earningsYieldPct: 6.32,
      earningsYieldBasis: 'Trailing Annualized EPS',
      ncavPerShare: null,
      intrinsicValue: 615,
      intrinsicValueLow: 540,
      intrinsicValueHigh: 690,
      marginOfSafetyPct: 16.5,
      provenance: 'Calculated',
      formulaInputs: [{ label: 'BVPS', value: 'Rs 244.00', provenance: 'Reported' }],
      assumptions: ['Sustainable ROE 16%'],
      limitations: ['Sensitive to NRB provisioning changes'],
    },
    growth: {
      epsQoqPct: 11.2,
      epsYoyPct: 28.4,
      epsCagr3yPct: 16.8,
      epsCagr5yPct: 14.2,
      netProfitQoqPct: 12.0,
      netProfitYoyPct: 30.0,
      netProfitCagr3yPct: 17.5,
      netProfitCagr5yPct: 15.0,
      operatingProfitQoqPct: 9.8,
      operatingProfitYoyPct: 21.5,
      operatingProfitCagr3yPct: 15.1,
      operatingProfitCagr5yPct: 13.0,
      operatingMarginPct: 24.1,
      revenueQoqPct: 7.4,
      revenueYoyPct: 16.2,
      revenueCagr3yPct: 13.4,
      revenueCagr5yPct: 11.8,
      bvpsYoyPct: 10.5,
      bvpsCagr3yPct: 9.4,
      bvpsCagr5yPct: 8.9,
      periodsAvailable: 9,
      fiscalYearsAvailable: 4,
      q4Benchmark: summary.keyMetrics.q4AvgYearsCount
        ? {
            basisLabel: '3-Year Audited Q4 Average',
            yearsCount: 3,
            yearsUsed: ['2080/81', '2081/82', '2082/83'],
            annualizedFactorApplied: 4,
            currentAnnualizedEps: 32.4,
            currentAnnualizedNetProfitCr: 84.0,
            currentAnnualizedOperatingProfitCr: 74.0,
            currentAnnualizedRevenueCr: 272.0,
            currentRoePct: 16.4,
            currentNetMarginPct: 26.5,
            currentBvps: 244.0,
            currentOcfCr: 24.0,
            currentNplPct: 1.38,
            avgEps: 27.4,
            avgNetProfitCr: 68.5,
            avgOperatingProfitCr: 63.0,
            avgRevenueCr: 235.0,
            avgRoePct: 15.2,
            avgNetMarginPct: 24.0,
            avgBvps: 221.0,
            avgOcfCr: 20.5,
            avgNplPct: 1.72,
            epsVsAvgPct: 18.2,
            netProfitVsAvgPct: 22.0,
            operatingProfitVsAvgPct: 16.4,
            revenueVsAvgPct: 14.8,
            roeVsAvgDeltaPp: 1.2,
            marginVsAvgDeltaPp: 2.5,
            bvpsVsAvgPct: 10.4,
            nplVsAvgDeltaPp: -0.34,
            historyPoints: [],
          }
        : (null as never),
      earningsQuality: summary.keyMetrics.earningsQuality,
    },
    investorDetails: {} as CompanyFundamentalDetailResponse['investorDetails'],
    statements: [],
    officialSources: [],
  };
}

test('Phase5ArchiveStore enforces path safety, immutable SHA-256 versioning, restatements, and withdrawn tracking', () => {
  const dir = makeTempDir();
  try {
    const store = new Phase5ArchiveStore(dir);
    store.init();

    // Path safety checks
    assert.throws(() => resolveSafeArchivePath(store.archiveRootDir, '..', '..', 'etc', 'passwd'));
    assert.throws(() => sanitizeSymbolForPath('../../bad'));
    assert.equal(sanitizeSymbolForPath(' nabil '), 'NABIL');

    // Check initial company folders created safely
    const companyRoot = store.ensureCompanyFolders('NABIL');
    assert.ok(fs.existsSync(path.join(companyRoot, 'historical_versions')));
    assert.ok(fs.existsSync(path.join(companyRoot, 'financial_statements')));

    // 1st ingestion -> inserted (v1)
    const first = store.upsertSourceDocumentWithVersioning({
      sourcePortal: 'sharesansar',
      category: 'quarterly_report',
      symbol: 'NABIL',
      companyName: 'Nabil Bank Limited',
      matchConfidence: 1.0,
      matchStatus: 'matched',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/nabil-q1-2083',
      title: 'Nabil Bank Q1 2083/84 Report',
      publishedDateAd: '2026-11-12',
      rawContent: '<html><body>Initial Q1 Report: EPS 32.40</body></html>',
      rawExtension: 'html',
      extractedText: 'Initial Q1 Report: EPS 32.40',
    });
    assert.equal(first.outcome, 'inserted');
    assert.equal(first.doc.versionNumber, 1);
    assert.ok(first.doc.rawFilePath && fs.existsSync(path.join(dir, first.doc.rawFilePath)));

    // Exact duplicate content -> unchanged, version stays 1
    const dup = store.upsertSourceDocumentWithVersioning({
      sourcePortal: 'sharesansar',
      category: 'quarterly_report',
      symbol: 'NABIL',
      companyName: 'Nabil Bank Limited',
      matchConfidence: 1.0,
      matchStatus: 'matched',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/nabil-q1-2083',
      title: 'Nabil Bank Q1 2083/84 Report',
      publishedDateAd: '2026-11-12',
      rawContent: '<html><body>Initial Q1 Report: EPS 32.40</body></html>',
      rawExtension: 'html',
    });
    assert.equal(dup.outcome, 'unchanged');
    assert.equal(dup.doc.versionNumber, 1);

    // Content revised -> updated_version (v2), immutable v1 preserved in historical_versions/
    const revised = store.upsertSourceDocumentWithVersioning({
      sourcePortal: 'sharesansar',
      category: 'quarterly_report',
      symbol: 'NABIL',
      companyName: 'Nabil Bank Limited',
      matchConfidence: 1.0,
      matchStatus: 'matched',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/nabil-q1-2083',
      title: 'Nabil Bank Q1 2083/84 Revised Report',
      publishedDateAd: '2026-11-14',
      rawContent: '<html><body>Revised Q1 Report: EPS 31.80</body></html>',
      rawExtension: 'html',
      changeReason: 'Revised unaudited EPS notice',
    });
    assert.equal(revised.outcome, 'updated_version');
    assert.equal(revised.doc.versionNumber, 2);

    // Mark withdrawn -> creates v3 preserving prior versions
    store.markDocumentStatus(first.doc.docId, 'withdrawn', 'Superseded by regulator correction');
    const versions = store.getDocumentVersions(first.doc.docId);
    assert.equal(versions.length, 3);
    assert.equal(versions[0].status, 'withdrawn');
    assert.equal(versions[0].versionNumber, 3);

    const histMetaFiles = fs.readdirSync(path.join(companyRoot, 'historical_versions'));
    assert.ok(histMetaFiles.some((f) => f.includes('_v1_')));

    // Financial statement restatement versioning
    const stmt1 = store.upsertFinancialStatement({
      symbol: 'NABIL',
      sourcePortal: 'merolagani',
      fiscalYear: '2083/84',
      quarter: 'Q1',
      periodLabel: 'Q1 FY 2083/84',
      statementScope: 'Standalone',
      periodBasis: 'Standalone Quarter',
      extractionMethod: 'Reported',
      restated: false,
      publicationDate: '2026-11-12',
      sourceUrl: 'https://merolagani.com/CompanyDetail.aspx?symbol=NABIL',
      contentHash: sha256Text('stmt_v1'),
      metricsJson: { eps: 32.4, operatingProfit: 185_000_000 },
      notes: [],
    });
    assert.equal(stmt1.versionNumber, 1);
    assert.equal(stmt1.restated, false);

    const stmt2 = store.upsertFinancialStatement({
      symbol: 'NABIL',
      sourcePortal: 'merolagani',
      fiscalYear: '2083/84',
      quarter: 'Q1',
      periodLabel: 'Q1 FY 2083/84',
      statementScope: 'Standalone',
      periodBasis: 'Standalone Quarter',
      extractionMethod: 'Reported',
      restated: false,
      publicationDate: '2026-11-15',
      sourceUrl: 'https://merolagani.com/CompanyDetail.aspx?symbol=NABIL',
      contentHash: sha256Text('stmt_v2'),
      metricsJson: { eps: 31.8, operatingProfit: 180_000_000 },
      notes: ['Audited revision'],
    });
    assert.equal(stmt2.versionNumber, 2);
    assert.equal(stmt2.restated, true);

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase5EntityResolver accurately maps symbols, queues uncertain financial matches, and learns human aliases', () => {
  const dir = makeTempDir();
  try {
    const store = new Phase5ArchiveStore(dir);
    store.init();

    store.upsertCompany({
      symbol: 'NABIL',
      companyName: 'Nabil Bank Limited',
      sector: 'Commercial Banks',
    });
    store.upsertCompany({
      symbol: 'GBIME',
      companyName: 'Global IME Bank Limited',
      sector: 'Commercial Banks',
    });
    store.upsertCompany({
      symbol: 'NLIC',
      companyName: 'Nepal Life Insurance Co. Ltd.',
      sector: 'Life Insurance',
    });
    store.upsertCompany({
      symbol: 'HDL',
      companyName: 'Himalayan Distillery Limited',
      sector: 'Manufacturing & Processing',
    });
    store.upsertCompany({
      symbol: 'HBL',
      companyName: 'Himalayan Bank Limited',
      sector: 'Commercial Banks',
    });

    const resolver = new Phase5EntityResolver(store);
    resolver.refreshCatalog();

    const exact = resolver.resolve({
      title: 'Nabil Bank (NABIL) announces 10% cash dividend for FY 2082/83',
    });
    assert.equal(exact.matchedSymbol, 'NABIL');
    assert.ok(exact.confidence >= 0.9);

    const hdlMatch = resolver.resolve({
      title: 'Himalayan Distillery’s Q1 Net Profit Jumps After Core Volume Rebound',
    });
    assert.equal(hdlMatch.matchedSymbol, 'HDL');
    assert.equal(hdlMatch.method, 'exact_name');

    // Uncertain / low-confidence financial report should NOT guess; must return unmatched
    const uncertainFin = resolver.resolve({
      companyNameHint: 'Himalayan Everest Generic Trust',
      title: 'Quarterly Financial Statement Published',
      isFinancialStatement: true,
    });
    assert.equal(uncertainFin.matchedSymbol, null);

    // Queue & resolve via unmatched review -> persists alias so resolver learns immediately
    const q = store.enqueueUnmatched({
      sourcePortal: 'sharesansar',
      category: 'quarterly_report',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/former-bangladesh-bank-merger',
      title: 'Former Nepal Bangladesh Bank division posts Q1 note',
      detectedCompanyName: 'Nepal Bangladesh Bank Legacy Unit',
      candidateSymbols: [{ symbol: 'NABIL', companyName: 'Nabil Bank Limited', score: 62 }],
      reason: 'Below strict threshold',
      publishedDateAd: '2026-11-10',
      excerpt: 'Merged legacy portfolio details.',
    });
    const resolvedItem = store.resolveUnmatchedItem(q.queueId, 'NABIL', 'resolved', true);
    assert.equal(resolvedItem?.status, 'resolved');
    assert.equal(resolvedItem?.resolvedSymbol, 'NABIL');

    resolver.refreshCatalog();
    const viaAlias = resolver.resolve({
      companyNameHint: 'Nepal Bangladesh Bank Legacy Unit',
      isFinancialStatement: true,
    });
    assert.equal(viaAlias.matchedSymbol, 'NABIL');
    assert.equal(viaAlias.method, 'alias_table');

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Multi-source HTML parsers enforce SSRF allowlists and preserve missing cells as null without zero-coercion', () => {
  // SSRF / Allowlist checks
  assert.throws(() => validateAllowedPhase5Url('http://localhost:3000/secret'));
  assert.throws(() => validateAllowedPhase5Url('http://127.0.0.1/admin'));
  assert.throws(() => validateAllowedPhase5Url('http://169.254.169.254/latest/meta-data'));
  assert.throws(() => validateAllowedPhase5Url('https://evil.example.org/payload'));
  assert.doesNotThrow(() => validateAllowedPhase5Url('https://www.sharesansar.com/company/nabil'));
  assert.doesNotThrow(() => validateAllowedPhase5Url('https://merolagani.com/CompanyDetail.aspx?symbol=NABIL'));

  const mockMeroHtml = `
    <html><body>
      <span id="ctl00_ContentPlaceHolder1_CompanyDetail1_lblCompanyName">Nabil Bank Limited</span>
      <div>Consolidated Financial Highlights</div>
      <table>
        <tr><th>LTP</th><td>512.00</td></tr>
        <tr><th>EPS</th><td>32.40</td></tr>
        <tr><th>Sector</th><td>Commercial Banks</td></tr>
      </table>
      <table>
        <thead>
          <tr><th>Particulars</th><th>1st Quarter 2083/2084</th><th>4th Quarter 2082/2083</th></tr>
        </thead>
        <tbody>
          <tr><td>EPS</td><td>32.40</td><td>29.10</td></tr>
          <tr><td>Operating Profit</td><td>-</td><td>6,300,000</td></tr>
          <tr><td>Net Profit</td><td>2,100,000</td><td>N/A</td></tr>
          <tr><td>NPL</td><td>1.38%</td><td>1.78%</td></tr>
        </tbody>
      </table>
      <table>
        <thead><tr><th>Fiscal Year</th><th>Bonus %</th><th>Cash %</th></tr></thead>
        <tbody><tr><td>2081/82</td><td>10</td><td>15</td></tr></tbody>
      </table>
      <a href="/NewsDetail.aspx?id=991">Nabil Bank calls 40th AGM on Poush 28 (2026-11-20)</a>
    </body></html>
  `;

  const parsedMero = parseMeroLaganiCompanyHtml(mockMeroHtml, 'NABIL');
  assert.equal(parsedMero.companyName, 'Nabil Bank Limited');
  assert.equal(parsedMero.statementScope, 'Consolidated');
  assert.equal(parsedMero.financialRows.length, 2);
  // Missing '-' or 'N/A' MUST stay null, NEVER 0
  assert.equal(parsedMero.financialRows[0].metrics.operatingProfit, null);
  assert.equal(parsedMero.financialRows[1].metrics.netProfit, null);
  assert.equal(parsedMero.financialRows[0].metrics.eps, 32.4);
  assert.equal(parsedMero.dividends.length, 1);
  assert.equal(parsedMero.dividends[0].bonusPct, 10);
  assert.equal(parsedMero.newsLinks.length, 1);

  const mockSsCategoryHtml = `
    <html><body>
      <div class="featured-news-list">
        <a href="/newsdetail/nabil-q1-earnings-2083">Nabil Bank (NABIL) posts Q1 net profit rise on 2026-11-12</a>
      </div>
      <div class="featured-news-list">
        <a href="https://evil.example.com/phish">External Untrusted Link Title Longer Than 15 Chars</a>
      </div>
      <a rel="next" href="/category/company-news?page=2">Next</a>
    </body></html>
  `;
  const parsedSs = parseShareSansarCategoryListHtml(
    mockSsCategoryHtml,
    'https://www.sharesansar.com/category/company-news',
    'sharesansar'
  );
  assert.equal(parsedSs.items.length, 1);
  assert.equal(parsedSs.items[0].symbolHint, 'NABIL');
  assert.equal(parsedSs.hasNextPage, true);
  assert.equal(parsedSs.nextPageUrl, 'https://www.sharesansar.com/category/company-news?page=2');
});

test('Phase 5 Dossier produces all 20 explainable metrics, flags non-operating caution, and detects Change Radar', () => {
  const fundamentalCaution = makeMockFundamentalDetail({
    hasNonOperatingCaution: true,
    operatingProfitCr: 12.0,
    netProfitCr: 42.0,
    ocfCr: -4.5,
  });

  const dossier = buildPhase5FundamentalDossier({
    symbol: 'NABIL',
    companyName: 'Nabil Bank Limited',
    sector: 'Commercial Banks',
    sectorGroup: 'Banking',
    marketPriceDate: '2026-12-03',
    benchmarkFdRatePct: 6.5,
    fundamental: fundamentalCaution,
    sectorBenchmark: {
      rankInSector: 3,
      rankedTotal: 19,
      averages: {
        sector: 'Commercial Banks',
        sectorGroup: 'Banking',
        peerCountWithFundamentals: 19,
        totalSectorPeers: 19,
        avgOverallScore: 68,
        avgEps: 26.4,
        avgRoePct: 13.8,
        avgPe: 17.5,
        avgPb: 2.3,
        avgNetMarginPct: 22.0,
        avgMosPct: 10.5,
        avgNplPct: 2.4,
      },
      topPeers: [],
    },
    technical: null,
    kbEntry: null,
    companyIntel: null,
    regProfile: null,
    lockInEvents: [],
    statements: [],
    news: [],
    corporateActions: [],
    knowledgeFacts: [],
    eventStudies: [],
    eventTypeSummaries: [],
  });

  assert.equal(dossier.metrics.length, 20);
  assert.deepEqual(
    dossier.metrics.map((m) => m.number),
    Array.from({ length: 20 }, (_, i) => i + 1)
  );
  assert.ok(
    dossier.operatingProfitFocusNote &&
      /non-operating|one-off|core operating profit/i.test(dossier.operatingProfitFocusNote)
  );
  assert.equal(dossier.horizonAssessments.length, 3);
  assert.ok(dossier.researchOnlyDisclaimer.length > 20);

  const radar = detectCompanyChangeRadar({
    symbol: 'NABIL',
    companyName: 'Nabil Bank Limited',
    sectorGroup: 'Banking',
    fundamental: fundamentalCaution,
    news: [],
    corporateActions: [],
    statements: [
      {
        statementId: 'st_restated',
        symbol: 'NABIL',
        sourcePortal: 'sharesansar',
        fiscalYear: '2083/84',
        quarter: 'Q1',
        periodLabel: 'Q1 FY 2083/84',
        statementScope: 'Standalone',
        periodBasis: 'Standalone Quarter',
        extractionMethod: 'Reported',
        restated: true,
        versionNumber: 2,
        publicationDate: '2026-11-15',
        sourceUrl: null,
        contentHash: 'abc',
        metricsJson: {},
        notes: [],
        recordedAt: new Date().toISOString(),
      },
    ],
    lockInEvents: [],
  });

  assert.ok(radar.some((r) => r.category === 'Earnings-Cashflow Divergence'));
  assert.ok(radar.some((r) => r.category === 'Audit / Governance Flag'));
});

test('Phase 5 Historical Event Study enforces strictly causal pre-event anchor with zero look-ahead', () => {
  const dir = makeTempDir();
  const marketDir = path.join(dir, 'nepse-daily');
  fs.mkdirSync(marketDir, { recursive: true });

  // Build 12 synthetic trading days
  const dates = [
    '2026-11-02',
    '2026-11-03',
    '2026-11-04',
    '2026-11-05',
    '2026-11-08',
    '2026-11-09',
    '2026-11-10',
    '2026-11-11',
    '2026-11-12',
    '2026-11-15',
    '2026-11-16',
    '2026-11-17',
  ];

  let prevNabil = 500;
  let prevPeer = 400;
  dates.forEach((d, idx) => {
    const nabilClose = idx >= 4 ? prevNabil + 8 : prevNabil + 1;
    const peerClose = prevPeer + 1;
    writeMarketCsv(marketDir, d, [
      makePriceRow(d, 'NABIL', nabilClose, prevNabil, 'Nabil Bank Limited', idx === 4 ? 95_000 : 25_000),
      makePriceRow(d, 'GBIME', peerClose, prevPeer, 'Global IME Bank Limited', 20_000),
    ]);
    prevNabil = nabilClose;
    prevPeer = peerClose;
  });

  try {
    const marketStore = new MarketStore(marketDir);
    const archive = new Phase5ArchiveStore(dir);
    archive.init();

    const docRes = archive.upsertSourceDocumentWithVersioning({
      sourcePortal: 'sharesansar',
      category: 'dividend',
      symbol: 'NABIL',
      companyName: 'Nabil Bank Limited',
      matchConfidence: 1.0,
      matchStatus: 'matched',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/nabil-dividend-2083',
      title: 'Nabil Bank announces 25% dividend for FY 2082/83',
      publishedDateAd: '2026-11-08',
      rawContent: '<html><body>Nabil dividend announcement</body></html>',
      rawExtension: 'html',
    });

    archive.upsertNewsItem({
      docId: docRes.doc.docId,
      symbol: 'NABIL',
      sourcePortal: 'sharesansar',
      category: 'dividend',
      title: 'Nabil Bank announces 25% dividend for FY 2082/83',
      publishedDateAd: '2026-11-08',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/nabil-dividend-2083',
      summary: 'Board proposed 10% bonus and 15% cash dividend.',
      provenance: 'Company Statement',
      importanceScore: 86,
      sentimentBias: 'Positive',
      tags: ['dividend'],
      attachmentUrls: [],
      contentHash: docRes.doc.contentHash,
    });

    const { studies, summaries } = computeCompanyHistoricalEventStudies({
      symbol: 'NABIL',
      store: marketStore,
      archive,
    });

    assert.equal(studies.length, 1);
    const st = studies[0];
    // Anchor must strictly precede event date 2026-11-08 -> 2026-11-05
    assert.equal(st.baselineAnchorDate, '2026-11-05');
    assert.equal(st.firstReactionSession, '2026-11-08');
    assert.equal(st.strictlyCausalVerified, true);
    assert.ok(st.baselineAnchorDate! < st.eventDateAd);

    const h1 = st.horizons.find((h) => h.sessions === 1)!;
    const h5 = st.horizons.find((h) => h.sessions === 5)!;
    const h20 = st.horizons.find((h) => h.sessions === 20)!;
    assert.equal(h1.status, 'Completed');
    assert.equal(h5.status, 'Completed');
    assert.ok((h5.marketAdjustedReturnPct ?? 0) > 0);
    // 20-day window has insufficient future sessions -> MUST stay Pending cleanly
    assert.equal(h20.status, 'Pending');
    assert.equal(h20.stockReturnPct, null);
    assert.ok(summaries.some((s) => s.eventCategory === 'Dividend / Bonus Announcement'));

    archive.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 5 Knowledge Extractor produces deterministic provenance-tagged facts without API key dependency', async () => {
  const dir = makeTempDir();
  try {
    const archive = new Phase5ArchiveStore(dir);
    archive.init();

    const docRes = archive.upsertSourceDocumentWithVersioning({
      sourcePortal: 'sharesansar',
      category: 'announcement',
      symbol: 'SAHAS',
      companyName: 'Sahas Urja Limited',
      matchConfidence: 1.0,
      matchStatus: 'matched',
      sourceUrl: 'https://www.sharesansar.com/newsdetail/sahas-cod-86mw',
      title: 'Sahas Urja 86 MW Solu Khola completes COD commercial operation',
      publishedDateAd: '2026-10-18',
      rawContent: '<html><body>Commercial operation started.</body></html>',
      rawExtension: 'html',
    });

    archive.upsertNewsItem({
      docId: docRes.doc.docId,
      symbol: 'SAHAS',
      sourcePortal: 'sharesansar',
      category: 'announcement',
      title: 'Sahas Urja 86 MW Solu Khola completes COD commercial operation',
      publishedDateAd: '2026-10-18',
      sourceUrl: docRes.doc.sourceUrl,
      summary: '86 MW hydroelectric project achieved commercial operation milestone.',
      provenance: 'Company Statement',
      importanceScore: 84,
      sentimentBias: 'Positive',
      tags: ['cod', 'hydropower'],
      attachmentUrls: [],
      contentHash: docRes.doc.contentHash,
    });

    const extracted = await extractAndPersistCompanyKnowledgeFacts({
      archive,
      symbol: 'SAHAS',
      companyName: 'Sahas Urja Limited',
      useAi: false,
    });

    assert.equal(extracted.aiUsed, false);
    assert.ok(extracted.facts.some((f) => f.topic === 'Expansion & Pipeline'));
    assert.ok(extracted.facts.every((f) => f.provenance !== 'AI Inference'));

    archive.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('KnowledgeFusionAlphaSetups builds core long setups and separates One-Off / Lock-in Trap Guards', () => {
  const dir = makeTempDir();
  const marketDir = path.join(dir, 'nepse-daily');
  fs.mkdirSync(marketDir, { recursive: true });

  // Build 25 trading days so 14d ATR & 20d swing structures compute cleanly
  let prevCore = 480;
  let prevTrap = 400;
  for (let i = 0; i < 25; i++) {
    const dayNum = i + 1;
    const d = `2026-11-${String(dayNum).padStart(2, '0')}`;
    const coreClose = i < 15 ? prevCore + 4 : prevCore - 2; // pullback into discount zone
    const trapClose = i >= 18 ? prevTrap + 10 : prevTrap + 1; // stretched +17% spike
    writeMarketCsv(marketDir, d, [
      makePriceRow(d, 'NABIL', coreClose, prevCore, 'Nabil Bank Limited', 35_000),
      makePriceRow(d, 'TRAPX', trapClose, prevTrap, 'Trap Holdings Limited', 30_000),
    ]);
    prevCore = coreClose;
    prevTrap = trapClose;
  }

  try {
    const marketStore = new MarketStore(marketDir);
    const fsStore = new FloorSheetStore(dir);
    const archive = new Phase5ArchiveStore(dir);
    archive.init();

    const baseCore = makeMockFundamentalDetail({ hasNonOperatingCaution: false }).summary;
    const baseTrap = makeMockFundamentalDetail({
      hasNonOperatingCaution: true,
      operatingProfitCr: 8,
      netProfitCr: 36,
      ocfCr: -5,
    }).summary;
    baseTrap.symbol = 'TRAPX';
    baseTrap.companyName = 'Trap Holdings Limited';

    const radar = buildKnowledgeFusionAlphaSetups({
      store: marketStore,
      archive,
      floorSheetStore: fsStore,
      screenedRows: [baseCore, baseTrap],
      marketDate: '2026-11-25',
      lockInEvents: [],
      limit: 20,
    });

    assert.ok(radar.setups.some((s) => s.symbol === 'NABIL'));
    const nabilSetup = radar.setups.find((s) => s.symbol === 'NABIL')!;
    assert.ok(nabilSetup.tradePlan.afterCostRrT2 >= 1.5);
    assert.ok(nabilSetup.tradePlan.stagedPlan);
    assert.equal(nabilSetup.tradePlan.stagedPlan.tranche1Pct + nabilSetup.tradePlan.stagedPlan.tranche2Pct, 100);
    assert.equal(nabilSetup.tradePlan.stagedPlan.scaleOutT1Pct, 50);
    assert.ok(nabilSetup.profitEdge.estWinProbPct >= 48 && nabilSetup.profitEdge.estWinProbPct <= 76);
    assert.ok(nabilSetup.profitEdge.cgtLongTermAlphaPct >= 0);
    assert.ok(radar.topExpectancySymbols.includes('NABIL'));
    assert.ok(typeof radar.archetypeCounts['Multi-Day Institutional Campaign'] === 'number');
    assert.equal(nabilSetup.proofRails.length, 4);
    assert.ok(nabilSetup.priceStructureContext.upperCircuit > nabilSetup.ltp);
    assert.ok(nabilSetup.priceStructureContext.lowerCircuit < nabilSetup.ltp);
    assert.ok(Array.isArray(nabilSetup.archiveSnippets));

    assert.ok(radar.trapGuards.some((t) => t.symbol === 'TRAPX'));
    assert.ok(!radar.setups.some((s) => s.symbol === 'TRAPX'));
    assert.equal(radar.archetypeCounts['One-Off & Dilution Trap Guard'], radar.trapGuards.length);

    archive.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase5BackgroundArchiveWatcher skips startup/background scans and syncs lazily on demand when browsing a symbol', async () => {
  const dir = makeTempDir();
  try {
    const ssDir = path.join(dir, 'knowledge-archive', 'sharesansar-raw', 'NABIL');
    fs.mkdirSync(ssDir, { recursive: true });
    fs.writeFileSync(path.join(ssDir, 'company-feed.json'), '{"ok":true}', 'utf-8');

    const marketStore = new MarketStore(dir);
    const vault = new FundamentalVault(dir);
    const archive = new Phase5ArchiveStore(dir);
    archive.init();
    const resolver = new Phase5EntityResolver(archive);

    let titleVersion = 1;
    let callbackCount = 0;
    let intelReads = 0;

    const watcher = new Phase5BackgroundArchiveWatcher({
      dataDir: dir,
      archive,
      resolver,
      store: marketStore,
      vault,
      getCompanyIntel: (sym) => {
        if (sym !== 'NABIL') return null;
        intelReads++;
        return {
          symbol: 'NABIL',
          companyName: 'Nabil Bank Limited',
          sector: 'Commercial Banks',
          lastRefreshedAt: new Date().toISOString(),
          shareSansar: {
            symbol: 'NABIL',
            companyName: 'Nabil Bank Limited',
            sourceUrl: 'https://www.sharesansar.com/company/nabil',
            fetchedAt: new Date().toISOString(),
            news: [
              {
                id: 'n1',
                title: `NABIL Lazy Browse Update v${titleVersion}`,
                category: 'news',
                publishedDate: '2026-12-01',
                url: 'https://www.sharesansar.com/newsdetail/nabil-bg-test',
                bodyText: `Browse update body v${titleVersion}`,
                attachedFileUrls: [],
              },
            ],
            announcements: [],
            events: [],
            dividends: [],
            agms: [],
            financialReports: [],
          },
          nepseAlpha: null,
        } as never;
      },
      onArchiveUpdated: () => {
        callbackCount++;
      },
      browseCheckTtlMs: 50,
      itemDelayMs: 5,
    });

    // Startup must not watch files or scan anything
    watcher.start();
    assert.equal(watcher.getStatus().mode, 'on_demand_browse');
    assert.equal(watcher.getStatus().watcherCount, 0);
    assert.equal(watcher.getStatus().hydrating, false);
    assert.equal(intelReads, 0);

    // 1st browse of NABIL syncs it into SQLite on demand
    const synced1 = await watcher.ensureSymbolSyncedOnBrowseAsync('NABIL');
    assert.ok(synced1 >= 1);
    assert.equal(intelReads, 1);
    assert.ok(archive.getCompanyNews('NABIL', 10).some((n) => n.title.includes('v1')));

    // Immediate 2nd browse within TTL skips even stat checks
    const syncedTtl = await watcher.ensureSymbolSyncedOnBrowseAsync('NABIL');
    assert.equal(syncedTtl, 0);
    assert.equal(intelReads, 1);

    // After TTL expires, unchanged mtime skips JSON read/re-sync
    await new Promise((r) => setTimeout(r, 60));
    const syncedUnchanged = await watcher.ensureSymbolSyncedOnBrowseAsync('NABIL');
    assert.equal(syncedUnchanged, 0);
    assert.equal(intelReads, 1);

    // When archive file on disk actually updates, next browse after TTL catches it immediately
    titleVersion = 2;
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(ssDir, 'company-feed.json'), futureTime, futureTime);
    await new Promise((r) => setTimeout(r, 60));

    const syncedChanged = await watcher.ensureSymbolSyncedOnBrowseAsync('NABIL');
    assert.ok(syncedChanged >= 1);
    assert.equal(intelReads, 2);
    assert.ok(archive.getCompanyNews('NABIL', 10).some((n) => n.title.includes('v2')));
    assert.ok(callbackCount >= 2);

    watcher.stop();
    archive.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


