import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildDistilledBaseDocument,
  classifyRegulatoryCategory,
  classifyRegulatoryStatus,
  convertBsToAdIso,
  extractGenuineDeadlines,
  inferAffectedSectors,
  scoreRegulatoryDocumentDeterministic,
  type ArchivedRawRecord,
} from '../server/regulatory/regulatoryDistillerAndScorer.ts';
import {
  buildCompanyRegulatoryProfiles,
  computeCausalEventImpactHistory,
  mapDocumentCompaniesAndOpportunities,
  type CompanyFeatureSnapshot,
} from '../server/regulatory/companyImpactMapper.ts';
import { MarketStore } from '../server/marketStore.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-phase4-reg-test-'));
}

function makeCsvRow(
  date: string,
  symbol: string,
  close: number,
  prevClose: number,
  companyLabel: string,
  volume = 50_000
): PriceRow {
  return {
    date,
    symbol,
    name: `${symbol} ${companyLabel}`,
    conf: 1,
    open: prevClose,
    high: Math.max(close, prevClose) * 1.01,
    low: Math.min(close, prevClose) * 0.99,
    close,
    ltp: close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: (close + prevClose) / 2,
    volume,
    prev_close: prevClose,
    turnover: volume * close,
    trans: 120,
    diff: close - prevClose,
    price_range: 5,
    diff_pct: prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0,
    range_pct: 1,
    vwap_pct: 0,
    d120: close * 0.95,
    d180: close * 0.92,
    w52_high: close * 1.1,
    w52_low: close * 0.85,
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

test('Phase 4 classification separates substantive directives from procurement notices', () => {
  const procCat = classifyRegulatoryCategory(
    'nrb',
    'Notices',
    'शिलबन्दी दरभाउपत्र आह्वान सम्बन्धी सूचना (Invitation for Sealed Quotation)',
    'Sealed quotation notice for office stationery procurement.'
  );
  assert.equal(procCat, 'Other Notice');

  const procStatus = classifyRegulatoryStatus(
    'Notices',
    'Invitation for Bids — Sealed Quotation',
    'Tender notice',
    false
  );
  assert.equal(procStatus, 'Operational');

  const procScores = scoreRegulatoryDocumentDeterministic({
    sourceId: 'nrb',
    category: procCat,
    status: procStatus,
    title: 'Invitation for Bids — Sealed Quotation',
    body: 'Tender notice',
    hasRevision: false,
    deadlineCount: 0,
  });
  assert.equal(procScores.riskScore, 12);
  assert.equal(procScores.opportunityScore, 10);
  assert.equal(procScores.directionBias, 'Operational / Neutral');

  const nplCat = classifyRegulatoryCategory(
    'nrb',
    'Circulars',
    'Unified Directive Amendment on Loan Loss Provisioning & NPL Rules',
    'Class A banks must raise general provisioning to 1.25% on pass loans and tighten NPL rules.'
  );
  assert.equal(nplCat, 'Provisioning & NPL Rules');
});

test('Phase 4 honest deadline extraction detects genuine BS/AD/relative deadlines without fabrication', () => {
  const conv = convertBsToAdIso(2083, 1, 1);
  assert.ok(conv && conv.startsWith('2026-'));

  // No dates present -> returns zero deadlines (never fabricates)
  const none = extractGenuineDeadlines({
    docId: 'nrb-empty',
    sourceId: 'nrb',
    agencyName: 'Nepal Rastra Bank',
    title: 'General Policy Discussion Paper',
    text: 'Banks are encouraged to maintain prudent underwriting standards.',
    publishedDateAd: '2026-12-01',
    detailUrl: 'https://www.nrb.org.np/',
    affectedSectorGroups: ['Banking'],
    affectedSymbols: [],
  });
  assert.equal(none.length, 0);

  // Explicit AD deadline + relative "within 15 days" backed by known publishedDateAd
  const found = extractGenuineDeadlines({
    docId: 'sebon-dl',
    sourceId: 'sebon',
    agencyName: 'SEBON',
    title: 'Reporting Compliance Circular',
    text: 'All listed companies must submit compliance disclosures by 2026-12-25.\nBroker margin audit must be filed within 15 days.',
    publishedDateAd: '2026-12-01',
    detailUrl: 'https://www.sebon.gov.np/',
    affectedSectorGroups: ['Other'],
    affectedSymbols: [],
  });
  assert.equal(found.length, 2);
  assert.equal(found[0].deadlineDateAd, '2026-12-25');
  assert.equal(found[1].deadlineDateAd, '2026-12-16');
});

test('Phase 4 company impact mapper & Event-to-Opportunity Finder split weak vs strong peers', () => {
  const tmp = makeTempDir();
  try {
    const raw: ArchivedRawRecord = {
      doc_id: 'nrb-test-tightening',
      source_id: 'nrb',
      agency_name: 'Nepal Rastra Bank',
      sub_category: 'Banking Directives',
      title: 'NRB tightens Capital Adequacy & Loan Loss Provisioning for BFIs including NABIL mention',
      detail_url: 'https://www.nrb.org.np/circulars/test',
      published_date_ad: '2026-11-20',
      published_date_bs: '2083-08-04',
      date_source: 'explicit_gregorian',
      language: 'en',
      archive_rel_dir: 'nrb/2026/11/test',
      latest_version: 'v1',
      latest_sha256: 'abc123',
      raw_snippet: 'Tightening CAR compliance and provisioning rules. NABIL compliance note included.',
      versions: [
        {
          version: 'v1',
          collected_at: '2026-11-20T06:00:00+05:45',
          content_sha256: 'abc123',
        },
      ],
    };

    const doc = buildDistilledBaseDocument(raw, tmp);
    assert.equal(doc.category, 'Provisioning & NPL Rules');
    assert.ok(doc.scores.riskScore >= 50);

    const universe: CompanyFeatureSnapshot[] = [
      {
        symbol: 'NABIL',
        companyName: 'Nabil Bank Limited',
        sector: 'Commercial Banks',
        sectorGroup: 'Banking',
        ltp: 520,
        pe: 12,
        pb: 1.6,
        roePct: 15,
        carPct: 13.4,
        nplPct: 2.1,
        solvencyRatio: null,
        debtToEquity: null,
        eps: 43,
        bvps: 325,
        marginOfSafetyPct: 18,
        keywords: ['nabil'],
      },
      {
        symbol: 'WEAKB',
        companyName: 'Weak Capital Bank Limited',
        sector: 'Commercial Banks',
        sectorGroup: 'Banking',
        ltp: 280,
        pe: 28,
        pb: 1.9,
        roePct: 6,
        carPct: 10.4,
        nplPct: 5.9,
        solvencyRatio: null,
        debtToEquity: null,
        eps: 10,
        bvps: 147,
        marginOfSafetyPct: -20,
        keywords: ['weak', 'capital'],
      },
    ];

    const mapped = mapDocumentCompaniesAndOpportunities(doc, universe);
    assert.ok(mapped.opportunityCase);
    assert.ok(mapped.opportunityCase!.beneficiaries.some((b) => b.symbol === 'NABIL'));
    assert.ok(mapped.opportunityCase!.riskExposures.some((r) => r.symbol === 'WEAKB'));

    const profiles = buildCompanyRegulatoryProfiles({
      docs: [mapped.doc],
      universe,
    });
    const nabilProf = profiles.get('NABIL')!;
    const weakProf = profiles.get('WEAKB')!;
    assert.ok(weakProf.regulatoryFundamentalRiskScore > nabilProf.regulatoryFundamentalRiskScore);
    assert.ok(nabilProf.linkedDocumentIds.includes('nrb-test-tightening'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4 causal Event Impact History uses strictly prior anchor session and marks future horizons pending', () => {
  const tmp = makeTempDir();
  try {
    // 5 trading sessions: Nov 18, 19, 20, 21, 22
    writeMarketCsv(tmp, '2026-11-18', [
      makeCsvRow('2026-11-18', 'NABIL', 500, 495, 'Bank Limited'),
      makeCsvRow('2026-11-18', 'UPPER', 200, 200, 'Hydropower Company Limited'),
    ]);
    writeMarketCsv(tmp, '2026-11-19', [
      makeCsvRow('2026-11-19', 'NABIL', 500, 500, 'Bank Limited'),
      makeCsvRow('2026-11-19', 'UPPER', 200, 200, 'Hydropower Company Limited'),
    ]);
    writeMarketCsv(tmp, '2026-11-20', [
      makeCsvRow('2026-11-20', 'NABIL', 525, 500, 'Bank Limited'), // +5% on event day
      makeCsvRow('2026-11-20', 'UPPER', 200, 200, 'Hydropower Company Limited'), // 0%
    ]);
    writeMarketCsv(tmp, '2026-11-21', [
      makeCsvRow('2026-11-21', 'NABIL', 530, 525, 'Bank Limited'),
      makeCsvRow('2026-11-21', 'UPPER', 200, 200, 'Hydropower Company Limited'),
    ]);
    writeMarketCsv(tmp, '2026-11-22', [
      makeCsvRow('2026-11-22', 'NABIL', 540, 530, 'Bank Limited'),
      makeCsvRow('2026-11-22', 'UPPER', 202, 200, 'Hydropower Company Limited'),
    ]);

    const store = new MarketStore(tmp);
    const sectors = inferAffectedSectors('nrb', 'Monetary Policy', 'NRB cuts policy rate for banks', '', 'Opportunity / Tailwind');
    assert.ok(sectors.some((s) => s.sectorGroup === 'Banking'));

    const doc = buildDistilledBaseDocument(
      {
        doc_id: 'nrb-rate-cut',
        source_id: 'nrb',
        agency_name: 'Nepal Rastra Bank',
        sub_category: 'Monetary Policy',
        title: 'NRB cuts policy rate easing BFI liquidity',
        detail_url: 'https://www.nrb.org.np/policy-cut',
        published_date_ad: '2026-11-20',
        published_date_bs: '2083-08-04',
        archive_rel_dir: 'nrb/2026/11/rate-cut',
        latest_version: 'v1',
        latest_sha256: 'xyz',
      },
      tmp
    );

    const studies = computeCausalEventImpactHistory([doc], store);
    assert.equal(studies.length, 1);
    const study = studies[0];
    assert.equal(study.eventTradingSession, '2026-11-20');

    // 1D horizon completed (Nov 19 anchor -> Nov 20 session: Banking +5%, Market avg +2.5%, Excess +2.5%)
    const h1 = study.horizons.find((h) => h.horizonDays === 1)!;
    assert.equal(h1.status, 'Completed');
    assert.equal(h1.endDate, '2026-11-20');
    assert.equal(h1.affectedSectorAvgReturnPct, 5);
    assert.equal(h1.marketAvgReturnPct, 2.5);
    assert.equal(h1.excessReturnPct, 2.5);

    // 5D, 10D, 20D, 60D must be strictly marked 'Horizon Pending' (only 3 post-event sessions available)
    const h5 = study.horizons.find((h) => h.horizonDays === 5)!;
    assert.equal(h5.status, 'Horizon Pending');
    assert.equal(h5.excessReturnPct, null);
    assert.equal(study.reactionVerdict, 'Confirmed Positive Reaction');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
