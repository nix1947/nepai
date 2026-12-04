import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  FundamentalVault,
  normalizeShareSansarSnapshot,
} from '../server/fundamental/fundamentalVault.ts';
import { classifySectorGroup } from '../server/fundamental/nepalCalendar.ts';
import { evaluateScreenerUniverse } from '../server/fundamental/investorScoringEngine.ts';
import type { CompanyFinancialSnapshot } from '../server/financialScraper.ts';
import { MarketStore } from '../server/marketStore.ts';
import {
  classifyResearchVerdict,
  computeInvestmentIntelligenceScores,
  detectForensicRedFlags,
  synthesizeBaselineIntelligence,
} from '../server/valuation/forensicAndScoring.ts';
import {
  KnowledgeBaseManager,
  sanitizeSymbol,
} from '../server/valuation/knowledgeBase.ts';
import {
  classifyRatingTier,
  computeRegulatoryScore,
  getApplicableAgencies,
  parseCareNepalHtml,
  parseCdscPortalHtml,
  parseIcraNepalHtml,
  parseNepsePortalHtml,
  parseNiaPortalHtml,
  parseNrbPortalHtml,
  parseSebonPortalHtml,
  RegulatoryIntelligenceHub,
  validateAllowlistedAgencyUrl,
} from '../server/valuation/regulatoryHub.ts';
import {
  getGemScreeningResponse,
  validatePublicHttpUrl,
} from '../server/valuation/reportPipeline.ts';
import {
  buildPerformanceHistory,
  computeComprehensiveValuation,
} from '../server/valuation/valuationModels.ts';
import type { ForensicRedFlagItem } from '../src/types/valuation.ts';

function buildShivmSnapshot(
  fy: string,
  qtrLabel: string,
  eps: number,
  profitCr: number,
  revCr: number,
  ocfCr = profitCr * 1.1
): CompanyFinancialSnapshot {
  return {
    symbol: 'SHIVM',
    companyName: 'Shivam Cements Ltd.',
    sector: 'Manufacturing and Processing',
    companyId: '99',
    scrapedAt: '2026-11-15T06:00:00.000Z',
    sourceUrl: 'https://www.sharesansar.com/company/shivm',
    periods: [`${qtrLabel} ${fy}`],
    tabs: [
      {
        key: 'profit_loss',
        title: 'Profit and Loss',
        headers: ["Particulars (Rs. in '000)", `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Income',
            isSectionHeader: false,
            particulars: 'Revenue',
            values: [String(revCr * 10_000)],
            numericValues: [revCr * 10_000],
          },
          {
            section: 'Income',
            isSectionHeader: false,
            particulars: 'Operating Profit',
            values: [String(profitCr * 13_000)],
            numericValues: [profitCr * 13_000],
          },
          {
            section: 'Profit',
            isSectionHeader: false,
            particulars: 'Profit for the period',
            values: [String(profitCr * 10_000)],
            numericValues: [profitCr * 10_000],
          },
          {
            section: 'Cash',
            isSectionHeader: false,
            particulars: 'Cash Flow from Operating Activities',
            values: [String(ocfCr * 10_000)],
            numericValues: [ocfCr * 10_000],
          },
        ],
      },
      {
        key: 'balance_sheet',
        title: 'Balance Sheet',
        headers: ["Particulars (Rs. in '000)", `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Equity',
            isSectionHeader: false,
            particulars: "Total Shareholder's Equity",
            values: ['10000000'],
            numericValues: [10_000_000],
          },
          {
            section: 'Equity',
            isSectionHeader: false,
            particulars: 'Share Capital',
            values: ['5000000'],
            numericValues: [5_000_000],
          },
          {
            section: 'Equity',
            isSectionHeader: false,
            particulars: 'Reserves',
            values: ['5000000'],
            numericValues: [5_000_000],
          },
          {
            section: 'Debt',
            isSectionHeader: false,
            particulars: 'Long Term Debt',
            values: ['1200000'],
            numericValues: [1_200_000],
          },
          {
            section: 'Assets',
            isSectionHeader: false,
            particulars: 'Total Assets',
            values: ['13200000'],
            numericValues: [13_200_000],
          },
          {
            section: 'Liabilities',
            isSectionHeader: false,
            particulars: 'Total Liabilities',
            values: ['3200000'],
            numericValues: [3_200_000],
          },
        ],
      },
      {
        key: 'key_metrics',
        title: 'Key Metrics',
        headers: ['Particulars', `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Ratios',
            isSectionHeader: false,
            particulars: 'Basic Earnings Per Share',
            values: [String(eps)],
            numericValues: [eps],
          },
          {
            section: 'Ratios',
            isSectionHeader: false,
            particulars: 'Net Worth Per Share',
            values: ['200'],
            numericValues: [200],
          },
          {
            section: 'Ratios',
            isSectionHeader: false,
            particulars: 'Return on Equity',
            values: ['19.5'],
            numericValues: [19.5],
          },
        ],
      },
    ],
  };
}

function buildNabilSnapshot(fy: string, qtrLabel: string, eps: number): CompanyFinancialSnapshot {
  return {
    symbol: 'NABIL',
    companyName: 'Nabil Bank Limited',
    sector: 'Commercial Banks',
    companyId: '1',
    scrapedAt: '2026-11-15T06:00:00.000Z',
    sourceUrl: 'https://www.sharesansar.com/company/nabil',
    periods: [`${qtrLabel} ${fy}`],
    tabs: [
      {
        key: 'profit_loss',
        title: 'Profit and Loss',
        headers: ["Particulars (Rs. in '000)", `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Income',
            isSectionHeader: false,
            particulars: 'Net Interest Income',
            values: ['18000000'],
            numericValues: [18_000_000],
          },
          {
            section: 'Profit',
            isSectionHeader: false,
            particulars: 'Profit for the period',
            values: ['7200000'],
            numericValues: [7_200_000],
          },
        ],
      },
      {
        key: 'balance_sheet',
        title: 'Balance Sheet',
        headers: ["Particulars (Rs. in '000)", `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Equity',
            isSectionHeader: false,
            particulars: "Total Shareholder's Equity",
            values: ['62000000'],
            numericValues: [62_000_000],
          },
          {
            section: 'Equity',
            isSectionHeader: false,
            particulars: 'Share Capital',
            values: ['27000000'],
            numericValues: [27_000_000],
          },
          {
            section: 'Assets',
            isSectionHeader: false,
            particulars: 'Total Assets',
            values: ['580000000'],
            numericValues: [580_000_000],
          },
          {
            section: 'Liabilities',
            isSectionHeader: false,
            particulars: 'Total Liabilities',
            values: ['518000000'],
            numericValues: [518_000_000],
          },
        ],
      },
      {
        key: 'key_metrics',
        title: 'Key Metrics',
        headers: ['Particulars', `${qtrLabel} ${fy}`],
        rows: [
          {
            section: 'Valuation',
            isSectionHeader: false,
            particulars: 'Basic Earnings Per Share',
            values: [String(eps)],
            numericValues: [eps],
          },
          {
            section: 'Valuation',
            isSectionHeader: false,
            particulars: 'Net Worth Per Share',
            values: ['229'],
            numericValues: [229],
          },
          {
            section: 'Profitability',
            isSectionHeader: false,
            particulars: 'Return on Equity',
            values: ['14.8'],
            numericValues: [14.8],
          },
          {
            section: 'Quality',
            isSectionHeader: false,
            particulars: 'Non-Performing Loan (NPL) Ratio',
            values: ['1.8'],
            numericValues: [1.8],
          },
          {
            section: 'Capital',
            isSectionHeader: false,
            particulars: 'Capital Adequacy Ratio',
            values: ['13.1'],
            numericValues: [13.1],
          },
        ],
      },
    ],
  };
}

function setupMarketAndVault(tmpDir: string): { store: MarketStore; vault: FundamentalVault } {
  const sessions = [
    ['2026-11-10', 515, 505],
    ['2026-11-11', 518, 508],
    ['2026-11-12', 520, 502],
    ['2026-11-15', 522, 504],
  ] as const;
  for (const [dt, shivmPx, nabilPx] of sessions) {
    fs.writeFileSync(
      path.join(tmpDir, `${dt}.csv`),
      [
        'symbol,name,open,high,low,close,prev_close,diff,diff_pct,volume,turnover,ltp,w52_high,w52_low',
        `SHIVM,Shivam Cements Ltd.,${shivmPx - 5},${shivmPx + 5},${shivmPx - 8},${shivmPx},${shivmPx - 2},2,0.4,50000,26000000,${shivmPx},690,460`,
        `NABIL,Nabil Bank Limited,${nabilPx - 4},${nabilPx + 6},${nabilPx - 6},${nabilPx},${nabilPx - 1},1,0.2,40000,20000000,${nabilPx},560,440`,
      ].join('\n'),
      'utf8'
    );
  }

  const store = new MarketStore(tmpDir);
  const vault = new FundamentalVault(tmpDir);

  for (const [fy, qLabel, eps, pCr, rCr] of [
    ['2080/81', '4th Quarter', 26, 130, 640],
    ['2081/82', '4th Quarter', 31, 155, 760],
    ['2082/83', '4th Quarter', 35, 175, 840],
    ['2083/84', '1st Quarter', 38, 190, 910],
  ] as const) {
    for (const rec of normalizeShareSansarSnapshot(buildShivmSnapshot(fy, qLabel, eps, pCr, rCr))) {
      vault.upsertStatementRecord(rec);
    }
  }
  for (const [fy, qLabel, eps] of [
    ['2081/82', '4th Quarter', 24.5],
    ['2082/83', '4th Quarter', 27.1],
    ['2083/84', '1st Quarter', 29.0],
  ] as const) {
    for (const rec of normalizeShareSansarSnapshot(buildNabilSnapshot(fy, qLabel, eps))) {
      vault.upsertStatementRecord(rec);
    }
  }

  return { store, vault };
}

test('KnowledgeBaseManager preserves historical FY folders and rejects path traversal', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-data-'));
  const tmpFinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-fin-'));
  const prevFinEnv = process.env.NEPSE_FINANCIAL_DIR;
  process.env.NEPSE_FINANCIAL_DIR = tmpFinDir;

  try {
    const { store, vault } = setupMarketAndVault(tmpDataDir);
    const kb = new KnowledgeBaseManager(tmpDataDir);
    const universe = evaluateScreenerUniverse(store, vault, { equityOnly: true });
    const detail = universe.bySymbol.get('SHIVM')!;
    const sectorRows = universe.rows.filter((r) => r.sector === detail.summary.sector);
    const valuation = computeComprehensiveValuation({ store, detail, sectorRows });
    const redFlags = detectForensicRedFlags(detail.statements, detail.summary.market);
    const scores = computeInvestmentIntelligenceScores({
      detail,
      valuation,
      redFlags,
      hasAnnualReportCoverage: false,
    });
    const intelligence = synthesizeBaselineIntelligence({
      detail,
      valuation,
      redFlags,
      scores,
    });
    const perf = buildPerformanceHistory(detail.statements);

    // 1. Write FY 2080/81
    kb.writeCompanyDistillation({
      symbol: 'SHIVM',
      companyName: detail.summary.companyName,
      sector: detail.summary.sector,
      sectorGroup: detail.summary.sectorGroup,
      fiscalYear: '2080/81',
      recordsForFy: detail.statements.filter((s) => s.fiscalYear === '2080/81'),
      performanceRows: perf.rows,
      valuation,
      intelligence,
      sourceReferences: [],
      publicationDate: '2024-10-01',
      agmDate: '2024-12-15',
      overwriteCurrentFy: false,
      eventType: 'Initial Distillation',
      eventSummary: 'Initial FY 2080/81 archive',
    });

    const fy80SummaryPath = kb.safeSubPath('SHIVM', 'FY_2080_81/financial_summary.json');
    assert.equal(fs.existsSync(fy80SummaryPath), true);
    const original80Content = fs.readFileSync(fy80SummaryPath, 'utf8');

    // 2. Write newer FY 2081/82 -> must NOT mutate FY_2080_81
    kb.writeCompanyDistillation({
      symbol: 'SHIVM',
      companyName: detail.summary.companyName,
      sector: detail.summary.sector,
      sectorGroup: detail.summary.sectorGroup,
      fiscalYear: '2081/82',
      recordsForFy: detail.statements.filter((s) => s.fiscalYear === '2081/82'),
      performanceRows: perf.rows,
      valuation,
      intelligence,
      sourceReferences: [],
      publicationDate: '2025-10-01',
      agmDate: null,
      overwriteCurrentFy: false,
      eventType: 'New Report Processed',
      eventSummary: 'Added FY 2081/82 report',
    });

    // 3. Re-calling FY 2080/81 without overwriteCurrentFy=true must also leave FY_2080_81 untouched
    kb.writeCompanyDistillation({
      symbol: 'SHIVM',
      companyName: detail.summary.companyName,
      sector: detail.summary.sector,
      sectorGroup: detail.summary.sectorGroup,
      fiscalYear: '2080/81',
      recordsForFy: detail.statements.filter((s) => s.fiscalYear === '2080/81'),
      performanceRows: perf.rows,
      valuation,
      intelligence,
      sourceReferences: [],
      publicationDate: '2099-01-01',
      agmDate: null,
      overwriteCurrentFy: false,
      eventType: 'Manual Analysis',
      eventSummary: 'Should not overwrite FY 2080/81 summary',
    });

    assert.equal(fs.readFileSync(fy80SummaryPath, 'utf8'), original80Content);
    assert.equal(fs.existsSync(kb.safeSubPath('SHIVM', 'FY_2081_82/financial_summary.json')), true);

    const meta = kb.getCompanyMetadata('SHIVM')!;
    assert.ok(meta.fyDirectories.includes('FY_2080_81'));
    assert.ok(meta.fyDirectories.includes('FY_2081_82'));
    assert.ok(meta.versionHistory.length >= 2);

    // 4. Path traversal checks
    assert.throws(() => sanitizeSymbol('../etc'), /Invalid stock symbol/);
    assert.throws(() => kb.readCompanyFile('SHIVM', '../index/company_registry.json'), /traversal/i);
    assert.throws(() => kb.readCompanyFile('SHIVM', '../../package.json'), /traversal/i);
  } finally {
    if (prevFinEnv === undefined) delete process.env.NEPSE_FINANCIAL_DIR;
    else process.env.NEPSE_FINANCIAL_DIR = prevFinEnv;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFinDir, { recursive: true, force: true });
  }
});

test('computeComprehensiveValuation computes non-BFI FCFF DCF, BFI Residual Equity DCF, and Bear <= Base <= Bull', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-model-'));
  try {
    const { store, vault } = setupMarketAndVault(tmpDataDir);
    const universe = evaluateScreenerUniverse(store, vault, { equityOnly: true });

    const shivm = universe.bySymbol.get('SHIVM')!;
    const mfgPeers = universe.rows.filter((r) => r.sector === shivm.summary.sector);
    const shivmVal = computeComprehensiveValuation({
      store,
      detail: shivm,
      sectorRows: mfgPeers,
    });

    assert.equal(shivmVal.dcf.applicable, true);
    assert.match(shivmVal.dcf.basisLabel, /Free Cash Flow/i);
    assert.ok(shivmVal.intrinsicValueBase !== null && shivmVal.intrinsicValueBase > 0);
    assert.ok(shivmVal.intrinsicValueBear !== null && shivmVal.intrinsicValueBull !== null);
    assert.ok(shivmVal.intrinsicValueBear <= shivmVal.intrinsicValueBase);
    assert.ok(shivmVal.intrinsicValueBase <= shivmVal.intrinsicValueBull);
    assert.ok(shivmVal.relative.currentPe !== null);
    assert.ok(shivmVal.historical.observationsCount >= 1);

    // Higher discount rate / lower growth must strictly reduce base DCF value
    const conservative = computeComprehensiveValuation({
      store,
      detail: shivm,
      sectorRows: mfgPeers,
      assumptionsOverride: { waccPct: 16, explicitGrowthRatePct: 3, terminalGrowthPct: 2.5 },
    });
    assert.ok(
      conservative.dcf.equityIntrinsicPerShareNpr !== null &&
        shivmVal.dcf.equityIntrinsicPerShareNpr !== null &&
        conservative.dcf.equityIntrinsicPerShareNpr < shivmVal.dcf.equityIntrinsicPerShareNpr
    );

    const nabil = universe.bySymbol.get('NABIL')!;
    const bankPeers = universe.rows.filter((r) => r.sector === nabil.summary.sector);
    const nabilVal = computeComprehensiveValuation({
      store,
      detail: nabil,
      sectorRows: bankPeers,
    });
    assert.equal(nabilVal.dcf.applicable, true);
    assert.match(nabilVal.dcf.basisLabel, /Distributable Equity Flow/i);
    assert.ok(
      nabilVal.intrinsicValueBear !== null &&
        nabilVal.intrinsicValueBase !== null &&
        nabilVal.intrinsicValueBull !== null &&
        nabilVal.intrinsicValueBear <= nabilVal.intrinsicValueBase &&
        nabilVal.intrinsicValueBase <= nabilVal.intrinsicValueBull
    );
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('Anti-masking safeguards cap overall score on critical flags or missing data and classify value traps accurately', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-guard-'));
  try {
    const { store, vault } = setupMarketAndVault(tmpDataDir);
    const universe = evaluateScreenerUniverse(store, vault, { equityOnly: true });
    const shivm = universe.bySymbol.get('SHIVM')!;
    const mfgPeers = universe.rows.filter((r) => r.sector === shivm.summary.sector);
    const shivmVal = computeComprehensiveValuation({ store, detail: shivm, sectorRows: mfgPeers });

    // A: Critical forensic/governance red flag caps overall score <= 44 even with strong ROE/growth
    const criticalFlag: ForensicRedFlagItem = {
      id: 'SHIVM:crit-audit',
      title: 'Qualified Audit Opinion on Related-Party Advances',
      flagType: 'Related-Party Transactions',
      riskLevel: 'Critical',
      shortExplanation: 'Auditor highlighted unconfirmed related-party loans.',
      supportingEvidence: 'Note 18 of audited FY statement.',
      financialImplications: 'Potential capital impairment.',
      fiscalYear: '2083/84',
      reportingPeriod: 'Q1 FY 2083/84',
      sourceReport: 'Annual Report',
      pageOrSection: 'Audit Opinion',
      confidence: 'high',
      dateIdentified: '2026-11-15',
      verificationDisclaimer: 'Verify against official filing.',
    };
    const cappedScores = computeInvestmentIntelligenceScores({
      detail: shivm,
      valuation: shivmVal,
      redFlags: [criticalFlag],
      hasAnnualReportCoverage: true,
    });
    assert.ok(cappedScores.overallScore <= 44);
    assert.ok(cappedScores.safeguardsTriggered.some((s) => s.includes('Overall Intelligence Score capped at 44')));

    const criticalVerdict = classifyResearchVerdict({
      scores: cappedScores,
      valuation: shivmVal,
      redFlags: [criticalFlag],
      growth: shivm.growth,
    });
    assert.equal(criticalVerdict.verdict, 'High Risk – Avoid Further Consideration');

    // B: Missing statements/data produces low completeness and Insufficient Information verdict
    const emptyDetail = {
      ...shivm,
      statements: [],
    };
    const emptyScores = computeInvestmentIntelligenceScores({
      detail: emptyDetail,
      valuation: { ...shivmVal, intrinsicValueBase: null, marginOfSafetyPct: null },
      redFlags: [],
      hasAnnualReportCoverage: false,
    });
    assert.ok(emptyScores.dataCompletenessPct < 55);
    assert.ok(emptyScores.overallScore <= 52);
    const missingVerdict = classifyResearchVerdict({
      scores: emptyScores,
      valuation: { ...shivmVal, intrinsicValueBase: null, marginOfSafetyPct: null },
      redFlags: [],
      growth: shivm.growth,
    });
    assert.equal(missingVerdict.verdict, 'Insufficient Information – More Research Required');

    // C: Optically cheap (high MoS) with weak Business Quality -> Potential Value Trap
    const trapVerdict = classifyResearchVerdict({
      scores: {
        ...cappedScores,
        overallScore: 54,
        businessQuality: 38,
        financialStrength: 62,
        corporateGovernance: 68,
        riskExposure: 66,
        dataCompletenessPct: 87.5,
      },
      valuation: { ...shivmVal, marginOfSafetyPct: 32, intrinsicValueBase: 760 },
      redFlags: [],
      growth: shivm.growth,
    });
    assert.equal(trapVerdict.verdict, 'Potential Value Trap');

    // D: High MoS + solid quality & strength -> Potential Undervalued Opportunity
    const oppVerdict = classifyResearchVerdict({
      scores: {
        ...cappedScores,
        overallScore: 76,
        businessQuality: 78,
        financialStrength: 74,
        corporateGovernance: 76,
        riskExposure: 80,
        dataCompletenessPct: 100,
      },
      valuation: { ...shivmVal, marginOfSafetyPct: 28, intrinsicValueBase: 740 },
      redFlags: [],
      growth: shivm.growth,
    });
    assert.equal(oppVerdict.verdict, 'Potential Undervalued Opportunity');
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('validatePublicHttpUrl blocks SSRF private/loopback/metadata targets and non-HTTP schemes', async () => {
  const blockedUrls = [
    'http://127.0.0.1/admin',
    'http://localhost:3000/api/meta',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.12/internal.pdf',
    'http://192.168.1.50/report.pdf',
    'file:///etc/passwd',
    'ftp://example.com/report.pdf',
  ];
  for (const url of blockedUrls) {
    await assert.rejects(() => validatePublicHttpUrl(url));
  }

  const okUrl = await validatePublicHttpUrl('https://8.8.8.8/annual-report.pdf');
  assert.equal(okUrl.protocol, 'https:');
  assert.equal(okUrl.hostname, '8.8.8.8');
});

test('KnowledgeBaseManager.rebuildIndexes builds screening index and getGemScreeningResponse ranks opportunities', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-idx-data-'));
  const tmpFinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-idx-fin-'));
  const prevFinEnv = process.env.NEPSE_FINANCIAL_DIR;
  process.env.NEPSE_FINANCIAL_DIR = tmpFinDir;

  try {
    const { store, vault } = setupMarketAndVault(tmpDataDir);
    const kb = new KnowledgeBaseManager(tmpDataDir);
    const stats = kb.rebuildIndexes(store, vault, { seedTopN: 10 });
    assert.equal(stats.companyCount, 2);
    assert.equal(stats.screeningCount, 2);

    const gemsRes = getGemScreeningResponse(store, vault, kb, 6.5);
    assert.equal(gemsRes.totalIndexed, 2);
    assert.equal(gemsRes.items.length, 2);
    assert.ok(gemsRes.items.every((i) => Array.isArray(i.qualifyingReasons)));
  } finally {
    if (prevFinEnv === undefined) delete process.env.NEPSE_FINANCIAL_DIR;
    else process.env.NEPSE_FINANCIAL_DIR = prevFinEnv;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFinDir, { recursive: true, force: true });
  }
});

test('KnowledgeBaseManager manages automation status, notification filters, alert acknowledgement, and rejects malformed intelligence', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-auto-data-'));
  const tmpFinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-val-auto-fin-'));
  const prevFinEnv = process.env.NEPSE_FINANCIAL_DIR;
  process.env.NEPSE_FINANCIAL_DIR = tmpFinDir;

  try {
    const kb = new KnowledgeBaseManager(tmpDataDir);

    // 1. Seed execution_status.json with one critical risk and one major discovery alert
    fs.writeFileSync(
      path.join(kb.stagingDir, 'execution_status.json'),
      JSON.stringify(
        {
          timezone: 'Asia/Kathmandu',
          notificationSettings: {
            notifyCriticalRisks: true,
            notifyMajorDiscoveries: true,
          },
          alerts: [
            {
              id: 'alert-crit-1',
              timestamp: '2026-11-27T23:00:00+05:45',
              symbol: 'NABIL',
              severity: 'critical_risk',
              title: 'NABIL: Critical Risk Flag',
              summary: 'Tight CAR or NPL trigger',
              fiscalYear: '2083/84',
              verdict: 'High Risk – Avoid Further Consideration',
              acknowledged: false,
            },
            {
              id: 'alert-disc-1',
              timestamp: '2026-11-27T23:00:00+05:45',
              symbol: 'SHIVM',
              severity: 'major_discovery',
              title: 'SHIVM: Earnings Surge',
              summary: 'Profit expanded 28% YoY',
              fiscalYear: '2083/84',
              verdict: 'Potential Undervalued Opportunity',
              acknowledged: false,
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );

    const initialStatus = kb.getPipelineExecutionStatus();
    assert.equal(initialStatus.timezone, 'Asia/Kathmandu');
    assert.equal(initialStatus.alerts.length, 2);

    // 2. Disable major discovery alerts -> only critical_risk remains visible
    const filtered = kb.updateNotificationSettings({ notifyMajorDiscoveries: false });
    assert.equal(filtered.notificationSettings.notifyMajorDiscoveries, false);
    assert.equal(filtered.alerts.length, 1);
    assert.equal(filtered.alerts[0].id, 'alert-crit-1');

    // 3. Re-enable and acknowledge alert-crit-1
    kb.updateNotificationSettings({ notifyMajorDiscoveries: true });
    const acked = kb.acknowledgeAlert('alert-crit-1');
    assert.equal(acked.alerts.find((a) => a.id === 'alert-crit-1')?.acknowledged, true);
    assert.equal(acked.alerts.find((a) => a.id === 'alert-disc-1')?.acknowledged, false);

    // 4. Malformed intelligence file (missing redFlags/whatChangedMyMind arrays) returns null cleanly
    const badKbDir = path.join(kb.rootDir, 'TESTX', 'knowledge_base');
    fs.mkdirSync(badKbDir, { recursive: true });
    fs.writeFileSync(
      path.join(badKbDir, 'latest_research_verdict.json'),
      JSON.stringify({ intelligence: { symbol: 'TESTX', verdict: 'High-Quality Business at Fair Value' } }),
      'utf8'
    );
    assert.equal(kb.getCompanyIntelligence('TESTX'), null);
  } finally {
    if (prevFinEnv === undefined) delete process.env.NEPSE_FINANCIAL_DIR;
    else process.env.NEPSE_FINANCIAL_DIR = prevFinEnv;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFinDir, { recursive: true, force: true });
  }
});

test('ShareSansar normalization heals Hydropower, Reinsurance (NRIC), and 1000x Key Ratios equity distortion (SHL)', () => {
  // 1. Hydropower template (Reserve & Surplus, Loans & Long-Term Liabilities, Income from Sales of Electricity)
  const hydroSnap: CompanyFinancialSnapshot = {
    symbol: 'TPC',
    companyName: 'Terhathum Power Company Limited',
    sector: 'Hydropower',
    companyId: '201',
    scrapedAt: '2026-11-20T06:00:00.000Z',
    sourceUrl: 'https://www.sharesansar.com/company/tpc',
    periods: ['4th Quarter 2082/2083'],
    tabs: [
      {
        key: 'balance_sheet',
        title: 'BALANCE SHEET',
        headers: ["Particulars (Rs. in '000)", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Equity', isSectionHeader: false, particulars: 'Share Capital', values: ['400000'], numericValues: [400_000] },
          { section: 'Equity', isSectionHeader: false, particulars: 'Reserve & Surplus', values: ['120000'], numericValues: [120_000] },
          { section: 'Debt', isSectionHeader: false, particulars: 'Loans & Long-Term Liabilities', values: ['650000'], numericValues: [650_000] },
          { section: 'Assets', isSectionHeader: false, particulars: 'Application of Fund/Assets', values: ['1170000'], numericValues: [1_170_000] },
        ],
      },
      {
        key: 'profit_loss',
        title: 'PROFIT & LOSS ACCOUNT',
        headers: ["Particulars (Rs. in '000)", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Income', isSectionHeader: false, particulars: 'Income from Sales of Electricity', values: ['240000'], numericValues: [240_000] },
          { section: 'Income', isSectionHeader: false, particulars: 'Operating Income', values: ['140000'], numericValues: [140_000] },
          { section: 'Expense', isSectionHeader: false, particulars: 'Financial Expenses', values: ['45000'], numericValues: [45_000] },
          { section: 'Profit', isSectionHeader: false, particulars: 'Net Profit/(Loss) for The Year', values: ['85000'], numericValues: [85_000] },
        ],
      },
      {
        key: 'key_ratios',
        title: 'KEY RATIOS',
        headers: ['Particulars', '4th Quarter 2082/2083'],
        rows: [
          { section: 'Ratios', isSectionHeader: false, particulars: 'Annualized Earning Per Share (Rs.)', values: ['21.25'], numericValues: [21.25] },
          { section: 'Ratios', isSectionHeader: false, particulars: 'Networth Per Share (Rs.)', values: ['130.00'], numericValues: [130] },
        ],
      },
    ],
  };
  const hydroRecs = normalizeShareSansarSnapshot(hydroSnap);
  assert.equal(hydroRecs.length, 1);
  assert.equal(hydroRecs[0].metrics.revenue.value, 240_000_000);
  assert.equal(hydroRecs[0].metrics.netWorth.value, 520_000_000);
  assert.equal(hydroRecs[0].metrics.totalDebt.value, 650_000_000);
  assert.equal(hydroRecs[0].metrics.bvps.value, 130);
  assert.equal(hydroRecs[0].metrics.eps.value, 21.25);

  // 2. Reinsurance (NRIC) sector classification & Net Earned Premium vs ratio % guard
  assert.equal(classifySectorGroup('NRIC', 'Nepal Reinsurance Company Limited', 'Others').sectorGroup, 'Insurance');
  assert.equal(classifySectorGroup('CBBL', 'Chhimek Laghubitta', 'Microfinance').sectorGroup, 'Microfinance');

  const nricSnap: CompanyFinancialSnapshot = {
    symbol: 'NRIC',
    companyName: 'Nepal Reinsurance Company Limited',
    sector: 'Others',
    companyId: '301',
    scrapedAt: '2026-11-20T06:00:00.000Z',
    sourceUrl: 'https://www.sharesansar.com/company/nric',
    periods: ['4th Quarter 2082/2083'],
    tabs: [
      {
        key: 'profit_loss',
        title: 'PROFIT & LOSS ACCOUNT',
        headers: ["Particulars (Rs. in '000)", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Income', isSectionHeader: false, particulars: 'Net Earned Premiums', values: ['5837500'], numericValues: [5_837_500] },
          { section: 'Profit', isSectionHeader: false, particulars: 'Net Profit/(Loss) for The Year', values: ['1100000'], numericValues: [1_100_000] },
        ],
      },
      {
        key: 'ratio_analysis',
        title: 'RATIO ANALYSIS',
        headers: ['Particulars', '4th Quarter 2082/2083'],
        rows: [
          { section: 'Ratios', isSectionHeader: false, particulars: 'Net Premium/Gross Premium (%)', values: ['85.86'], numericValues: [85.86] },
          { section: 'Ratios', isSectionHeader: false, particulars: 'Solvency Ratio', values: ['2.45'], numericValues: [2.45] },
        ],
      },
      {
        key: 'balance_sheet',
        title: 'BALANCE SHEET',
        headers: ["Particulars (Rs. in '000)", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Equity', isSectionHeader: false, particulars: 'Share Capital', values: ['13422126'], numericValues: [13_422_126] },
          { section: 'Equity', isSectionHeader: false, particulars: 'Reserve & Surplus', values: ['1235200'], numericValues: [1_235_200] },
        ],
      },
    ],
  };
  const nricRecs = normalizeShareSansarSnapshot(nricSnap);
  assert.equal(nricRecs[0].sectorGroup, 'Insurance');
  assert.equal(nricRecs[0].metrics.revenue.value, 5_837_500_000);

  // 3. SHL 1000x unit anomaly guard in Key Ratios
  const shlSnap: CompanyFinancialSnapshot = {
    symbol: 'SHL',
    companyName: 'Soaltee Hotel Limited',
    sector: 'Hotels & Tourism',
    companyId: '401',
    scrapedAt: '2026-11-20T06:00:00.000Z',
    sourceUrl: 'https://www.sharesansar.com/company/shl',
    periods: ['4th Quarter 2082/2083'],
    tabs: [
      {
        key: 'balance_sheet',
        title: 'BALANCE SHEET',
        headers: ["Particulars (Rs. in '000)", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Equity', isSectionHeader: false, particulars: 'Share Capital', values: ['1175000'], numericValues: [1_175_000] },
          { section: 'Equity', isSectionHeader: false, particulars: 'Reserve & Surplus', values: ['2340000'], numericValues: [2_340_000] },
        ],
      },
      {
        key: 'key_ratios',
        title: 'KEY RATIOS',
        headers: ["Particulars (in Rs '000')", '4th Quarter 2082/2083'],
        rows: [
          { section: 'Equity', isSectionHeader: false, particulars: "Total Shareholder's Equity (in Rs '000')", values: ['3515526643'], numericValues: [3_515_526_643] },
          { section: 'Ratios', isSectionHeader: false, particulars: 'Networth Per Share (Rs.)', values: ['29.92'], numericValues: [29.92] },
        ],
      },
    ],
  };
  const shlRecs = normalizeShareSansarSnapshot(shlSnap);
  assert.ok(shlRecs[0].metrics.netWorth.value !== null);
  assert.ok(shlRecs[0].metrics.netWorth.value! < 5_000_000_000, 'Net worth must be ~Rs 351.5 Cr, not Rs 3.51T');
  assert.equal(shlRecs[0].metrics.bvps.value, 29.92);
});

test('Regulatory Hub routes sectors cleanly, enforces agency allowlist + SSRF guard, and parses official portals deterministically', async () => {
  assert.deepEqual(getApplicableAgencies('Banking'), ['NRB', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']);
  assert.deepEqual(getApplicableAgencies('Microfinance'), ['NRB', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']);
  assert.deepEqual(getApplicableAgencies('Insurance'), ['NIA', 'ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']);
  assert.deepEqual(getApplicableAgencies('Hydropower'), ['ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC']);

  // Allowlist & SSRF checks
  await assert.rejects(() => validateAllowlistedAgencyUrl('https://evil.example.com/ratings'));
  await assert.rejects(() => validateAllowlistedAgencyUrl('http://169.254.169.254/latest/meta-data/'));
  await assert.rejects(() => validateAllowlistedAgencyUrl('file:///etc/hosts'));

  // Pure HTML parsers
  const icraHtml = `<table><tr><th>Entity</th><th>Instrument</th><th>Rating</th><th>Date</th></tr>
    <tr><td><a href="/ratings/nabil">Nabil Bank Limited</a></td><td>Issuer Rating</td><td>[ICRANP-IR] AA- (Stable)</td><td>2026-09-12</td></tr></table>`;
  const icraRows = parseIcraNepalHtml(icraHtml);
  assert.equal(icraRows.length, 1);
  assert.equal(icraRows[0].ratingGrade, '[ICRANP-IR] AA-');
  assert.equal(icraRows[0].ratingOutlook, 'Stable');
  assert.equal(classifyRatingTier(icraRows[0].ratingGrade!), 'High Grade');

  const careHtml = `<table><tr><td>Sanima Bank Limited</td><td>Debenture</td><td>CARE-NP A (Stable)</td><td>2026-08-18</td></tr></table>`;
  const careRows = parseCareNepalHtml(careHtml);
  assert.equal(careRows.length, 1);
  assert.equal(careRows[0].ratingGrade, 'CARE-NP A');
  assert.equal(classifyRatingTier(careRows[0].ratingGrade!), 'Investment Grade');

  const nrbRows = parseNrbPortalHtml(`<ul><li><a href="/bfr/q4">NRB Monthly Banking Indicators &amp; CAR/NPL Report 2026-10-01</a></li></ul>`);
  assert.equal(nrbRows.length, 1);
  assert.equal(nrbRows[0].agency, 'NRB');

  const niaRows = parseNiaPortalHtml(`<ul><li><a href="/en/solvency">Nepal Insurance Authority Solvency &amp; Premium Directive 2026-09-20</a></li></ul>`);
  assert.equal(niaRows.length, 1);
  assert.equal(niaRows[0].agency, 'NIA');

  const sebonRows = parseSebonPortalHtml(`<ul><li><a href="/ipo">SEBON Approves Right Share Issue of Terhathum Power Company Limited 2026-10-15</a></li></ul>`);
  assert.equal(sebonRows.length, 1);
  assert.equal(sebonRows[0].sentiment, 'positive');

  const nepseRows = parseNepsePortalHtml(`<ul><li><a href="/news/agm">Nabil Bank Limited AGM &amp; Cash Dividend Book Closure Notice</a></li></ul>`);
  assert.equal(nepseRows.length, 1);

  const cdscRows = parseCdscPortalHtml(`<ul><li><a href="/lockin">CDSC Promoter Share Lock-in Expiry &amp; Demat Listing Notice</a></li></ul>`);
  assert.equal(cdscRows.length, 1);

  const regScore = computeRegulatoryScore({
    ratingTier: 'High Grade',
    ratingOutlook: 'Stable',
    nrbMetrics: { carPct: 13.8, nplPct: 1.7, cdRatioPct: 82, costOfFundsPct: 5.5, baseRatePct: 8.1 },
    coveredAgencies: ['NRB', 'ICRA_NEPAL', 'SEBON'],
    complianceFlagsCount: 0,
    evidenceCount: 3,
  });
  assert.ok(regScore !== null && regScore >= 90);
});

test('RegulatoryIntelligenceHub preserves FY_* folders and enriches GemScreeningResponse with KB + regulatory intelligence', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-reg-data-'));
  const tmpFinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-reg-fin-'));
  const prevFinEnv = process.env.NEPSE_FINANCIAL_DIR;
  process.env.NEPSE_FINANCIAL_DIR = tmpFinDir;

  try {
    const { store, vault } = setupMarketAndVault(tmpDataDir);
    const kb = new KnowledgeBaseManager(tmpDataDir);
    kb.ensureCompanyKnowledgeBase('SHIVM', store, vault, 6.5);

    const fyDir = kb.safeFyDir('SHIVM', '2082/83');
    const sentinelPath = path.join(fyDir, 'historical_sentinel.txt');
    fs.writeFileSync(sentinelPath, 'IMMUTABLE_FY_SENTINEL', 'utf8');

    const regHub = new RegulatoryIntelligenceHub(kb);
    regHub.saveCompanyRegulatoryProfile({
      symbol: 'SHIVM',
      companyName: 'Shivam Cements Ltd.',
      sector: 'Manufacturing and Processing',
      sectorGroup: 'Manufacturing',
      applicableAgencies: ['ICRA_NEPAL', 'CARE_NEPAL', 'SEBON', 'NEPSE', 'CDSC'],
      coveredAgencies: ['ICRA_NEPAL', 'NEPSE'],
      ratingGrade: '[ICRANP-IR] A+',
      ratingAgency: 'ICRA_NEPAL',
      ratingOutlook: 'Stable',
      ratingTier: 'Investment Grade',
      regulatoryScore: 76,
      complianceFlagsCount: 0,
      headline: '[ICRANP-IR] A+ (Stable)',
      evidence: [
        {
          id: 'SHIVM:icra:1',
          agency: 'ICRA_NEPAL',
          agencyName: 'ICRA Nepal',
          title: 'Shivam Cements Issuer Rating Reaffirmed',
          category: 'Credit Rating',
          summary: 'ICRA Nepal reaffirmed [ICRANP-IR] A+ with Stable outlook.',
          ratingGrade: '[ICRANP-IR] A+',
          ratingOutlook: 'Stable',
          publishedDate: '2026-10-10',
          sourceUrl: 'https://www.icranepal.com/ratings/shivm',
          sourceType: 'Official Portal Scrape',
          sentiment: 'positive',
        },
      ],
      lastFetchedAt: '2026-11-27T08:00:00.000Z',
      sourcesChecked: [],
    });

    // Historical FY folder & sentinel must remain completely untouched
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'IMMUTABLE_FY_SENTINEL');
    assert.equal(regHub.getRegulatoryIndex().length, 1);

    kb.rebuildIndexes(store, vault, { seedTopN: 5 });
    const screener = getGemScreeningResponse(store, vault, kb, 6.5);
    assert.equal(screener.ratedCompaniesCount, 1);
    assert.ok((screener.regulatoryCoverageCount ?? 0) >= 1);

    const shivmEntry = screener.items.find((i) => i.symbol === 'SHIVM');
    assert.ok(shivmEntry);
    assert.equal(shivmEntry.regulatorySummary?.ratingGrade, '[ICRANP-IR] A+');
    assert.ok(shivmEntry.gemConvictionScore !== undefined && shivmEntry.gemConvictionScore > 0);
    assert.ok(shivmEntry.discoveryArchetype);
    assert.ok(shivmEntry.kbSignals);
    assert.ok(shivmEntry.whatChangedMyMindSummary);
  } finally {
    if (prevFinEnv === undefined) delete process.env.NEPSE_FINANCIAL_DIR;
    else process.env.NEPSE_FINANCIAL_DIR = prevFinEnv;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFinDir, { recursive: true, force: true });
  }
});


