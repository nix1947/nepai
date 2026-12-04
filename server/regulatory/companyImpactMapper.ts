import type { SectorGroup } from '../../src/types/fundamental.ts';
import type {
  AffectedCompanyMapping,
  CompanyRegulatoryProfileV4,
  DistilledRegulatoryDocument,
  EventImpactHorizonMetric,
  EventImpactStudy,
  EventOpportunityEntity,
  EventToOpportunityCase,
} from '../../src/types/regulatory.ts';
import type { FundamentalVault } from '../fundamental/fundamentalVault.ts';
import { classifySectorGroup } from '../fundamental/nepalCalendar.ts';
import type { RegulatoryKnowledgeBase } from '../fundamental/regulatoryKnowledgeBase.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';

function clip(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface CompanyFeatureSnapshot {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  pe: number | null;
  pb: number | null;
  roePct: number | null;
  carPct: number | null;
  nplPct: number | null;
  solvencyRatio: number | null;
  debtToEquity: number | null;
  eps: number | null;
  bvps: number | null;
  marginOfSafetyPct: number | null;
  keywords: string[];
}

export function buildCompanyFeatureSnapshots(
  store: MarketStore,
  vault: FundamentalVault
): CompanyFeatureSnapshot[] {
  vault.initIfNeeded();
  const dates = store.getDates();
  const latestDate = dates[dates.length - 1] || null;
  const priceRows = latestDate ? store.getDayPrices(latestDate, true) : [];
  const priceMap = new Map(priceRows.map((r) => [r.symbol.toUpperCase(), r]));

  const symbolsSet = new Set<string>(priceRows.map((r) => r.symbol.toUpperCase()));
  for (const ledger of vault.getAllLedgers()) {
    symbolsSet.add(ledger.symbol.toUpperCase());
  }

  const out: CompanyFeatureSnapshot[] = [];
  for (const sym of symbolsSet) {
    const pr = priceMap.get(sym);
    const ledger = vault.getCompanyLedger(sym);
    const latestRec = ledger?.records?.[0] ?? null;
    const companyName = pr?.name || ledger?.companyName || sym;
    const sector = ledger?.sector || getNepseSector(sym, companyName);
    const { sectorGroup } = classifySectorGroup(sector, companyName, sym);
    const ltp = pr?.ltp || pr?.close || null;
    const m = latestRec?.metrics;
    const eps = m?.eps?.value ?? null;
    const bvps = m?.bvps?.value ?? null;
    const roePct = m?.roePct?.value ?? null;
    const carPct = m?.carPct?.value ?? null;
    const nplPct = m?.nplPct?.value ?? null;
    const solvencyRatio = m?.solvencyRatio?.value ?? null;
    const debtToEquity = m?.debtToEquity?.value ?? null;

    const pe = ltp && eps && eps > 0 ? round1(ltp / eps) : m?.reportedPe?.value ?? null;
    const pb = ltp && bvps && bvps > 0 ? round2(ltp / bvps) : m?.reportedPb?.value ?? null;

    // Simple conservative intrinsic anchor for cross-checking regulatory sensitivity
    let marginOfSafetyPct: number | null = null;
    if (ltp && ltp > 0 && (eps || bvps)) {
      const fairEps = eps && eps > 0 ? eps * 15 : null;
      const fairBv = bvps && bvps > 0 ? bvps * (roePct && roePct >= 14 ? 1.85 : 1.3) : null;
      const anchor = fairEps && fairBv ? (fairEps + fairBv) / 2 : fairEps ?? fairBv;
      if (anchor && anchor > 0) {
        marginOfSafetyPct = round1(((anchor - ltp) / anchor) * 100);
      }
    }

    const cleanWords = companyName
      .replace(/\b(Limited|Ltd\.?|Pvt\.?|Nepal|Company|Co\.?|Bank|Hydropower|Development|Microfinance|Laghubitta|Bittiya|Sanstha|Insurance|Reinsurance|Finance)\b/gi, ' ')
      .replace(/[^a-zA-Z\s]/g, ' ')
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4);

    out.push({
      symbol: sym,
      companyName,
      sector,
      sectorGroup,
      ltp,
      pe,
      pb,
      roePct,
      carPct,
      nplPct,
      solvencyRatio,
      debtToEquity,
      eps,
      bvps,
      marginOfSafetyPct,
      keywords: cleanWords.slice(0, 3),
    });
  }
  return out;
}

export function mapDocumentCompaniesAndOpportunities(
  doc: DistilledRegulatoryDocument,
  universe: CompanyFeatureSnapshot[]
): {
  doc: DistilledRegulatoryDocument;
  opportunityCase: EventToOpportunityCase | null;
} {
  const searchBlob = `${doc.title}\n${doc.englishTitle}\n${doc.rawExtractedExcerpt}\n${doc.nepaliOriginalText}`;
  const upperBlob = searchBlob.toUpperCase();
  const lowerBlob = searchBlob.toLowerCase();

  const sectorMap = new Map(doc.affectedSectors.map((s) => [s.sectorGroup, s]));
  const mappings: AffectedCompanyMapping[] = [];
  const oppEntities: EventOpportunityEntity[] = [];

  for (const co of universe) {
    const tickerMention =
      co.symbol.length >= 3 && new RegExp(`\\b${co.symbol}\\b`).test(upperBlob);
    const nameMention =
      co.keywords.length >= 2 && co.keywords.every((kw) => lowerBlob.includes(kw));
    const directMention = tickerMention || nameMention;

    const sectorSens = sectorMap.get(co.sectorGroup);
    if (!directMention && !sectorSens) continue;

    // Cross-check real balance sheet metrics against regulatory direction
    let entityBias: AffectedCompanyMapping['impactDirection'] =
      sectorSens?.impactDirection || 'Neutral';
    let entityScore = directMention
      ? Math.max(75, doc.scores.marketImpactScore)
      : Math.round((sectorSens?.sensitivityScore || 50) * (doc.scores.marketImpactScore / 100));

    let bucket: EventOpportunityEntity['bucket'] = 'Neutral';
    const metricReasons: string[] = [];

    const isBankingRule =
      co.sectorGroup === 'Banking' || co.sectorGroup === 'Microfinance';
    const isInsuranceRule = co.sectorGroup === 'Insurance';

    if (isBankingRule) {
      const strongCapital = (co.carPct ?? 12) >= 12.2 && (co.nplPct ?? 3.5) <= 3.8;
      const weakCapital = (co.carPct !== null && co.carPct < 11) || (co.nplPct !== null && co.nplPct > 4.8);
      if (doc.scores.directionBias === 'Risk / Tightening' || doc.category === 'Provisioning & NPL Rules' || doc.category === 'Capital Adequacy & Solvency') {
        if (weakCapital) {
          entityBias = 'Negative';
          bucket = 'Risk Exposure';
          entityScore = clip(entityScore + 18, 25, 98);
          metricReasons.push(`Tight buffer (CAR ${co.carPct?.toFixed(1) ?? 'N/A'}%, NPL ${co.nplPct?.toFixed(1) ?? 'N/A'}%) raises sensitivity to tighter BFI norms.`);
        } else if (strongCapital && (co.marginOfSafetyPct ?? 0) >= 5) {
          entityBias = 'Mixed';
          bucket = 'Beneficiary';
          metricReasons.push(`Strong capital cushion (CAR ${co.carPct?.toFixed(1) ?? 'N/A'}%, NPL ${co.nplPct?.toFixed(1) ?? 'N/A'}%) positions for market-share gains.`);
        } else {
          bucket = directMention ? 'Investigation Needed' : 'Neutral';
          metricReasons.push(`Standard BFI prudential exposure (ROE ${co.roePct?.toFixed(1) ?? 'N/A'}%).`);
        }
      } else if (doc.scores.directionBias === 'Opportunity / Tailwind') {
        if ((co.roePct ?? 0) >= 10 && ((co.marginOfSafetyPct ?? 0) >= 0 || (co.pe ?? 99) <= 22)) {
          entityBias = 'Positive';
          bucket = 'Beneficiary';
          entityScore = clip(entityScore + 14, 25, 98);
          metricReasons.push(`Constructive easing tailwind meets healthy ROE (${co.roePct?.toFixed(1)}%) & valuation (P/E ${co.pe?.toFixed(1) ?? '—'}x).`);
        } else {
          bucket = directMention ? 'Investigation Needed' : 'Neutral';
        }
      }
    } else if (isInsuranceRule) {
      const strongIns = (co.solvencyRatio ?? 1.8) >= 1.6 && (co.roePct ?? 11) >= 11;
      const tightIns = co.solvencyRatio !== null && co.solvencyRatio < 1.5;
      if (doc.scores.riskScore >= 55 && tightIns) {
        entityBias = 'Negative';
        bucket = 'Risk Exposure';
        entityScore = clip(entityScore + 16, 25, 98);
        metricReasons.push(`Tight solvency (${co.solvencyRatio?.toFixed(2)}x) faces higher NIA capital/reserve compliance pressure.`);
      } else if ((doc.scores.opportunityScore >= 45 || doc.scores.marketImpactScore >= 55) && strongIns) {
        entityBias = doc.scores.opportunityScore >= doc.scores.riskScore ? 'Positive' : 'Mixed';
        bucket = 'Beneficiary';
        metricReasons.push(`Well-capitalized insurer (Solvency ${co.solvencyRatio?.toFixed(2) ?? 'Adequate'}, ROE ${co.roePct?.toFixed(1) ?? '—'}%) poised to adapt smoothly.`);
      } else if (directMention) {
        bucket = 'Investigation Needed';
      }
    } else {
      // Capital market / CDSC / SEBON cross-sector rules
      if (directMention && doc.scores.riskScore >= 60) {
        entityBias = 'Negative';
        bucket = 'Risk Exposure';
        metricReasons.push(`Directly referenced in ${doc.agencyCode} ${doc.category} notice.`);
      } else if ((co.marginOfSafetyPct ?? -10) >= 12 && (co.roePct ?? 0) >= 12 && doc.scores.opportunityScore >= 45) {
        entityBias = 'Positive';
        bucket = 'Beneficiary';
        metricReasons.push(`Favorable valuation cushion (+${co.marginOfSafetyPct?.toFixed(0)}% MoS, ROE ${co.roePct?.toFixed(1)}%).`);
      } else if (directMention) {
        bucket = 'Investigation Needed';
        metricReasons.push(`Directly cited in ${doc.agencyCode} release; verify filing terms.`);
      }
    }

    // Keep company list focused on direct mentions + highest-conviction fundamental cross-checks
    if (!directMention && bucket === 'Neutral' && entityScore < 42) continue;

    const reasonText =
      metricReasons[0] ||
      (directMention
        ? `Explicitly named in ${doc.agencyCode} ${doc.subCategory}.`
        : sectorSens?.mechanism || `Sector sensitivity via ${co.sectorGroup}.`);

    mappings.push({
      symbol: co.symbol,
      companyName: co.companyName,
      sector: co.sector,
      sectorGroup: co.sectorGroup,
      matchBasis: directMention ? 'Direct Mention' : 'Sector & Metric Sensitivity',
      impactDirection: entityBias,
      impactScore: clip(Math.round(entityScore), 10, 99),
      reason: reasonText,
    });

    if (bucket !== 'Neutral' || directMention) {
      oppEntities.push({
        symbol: co.symbol,
        companyName: co.companyName,
        sector: co.sector,
        sectorGroup: co.sectorGroup,
        bucket,
        convictionScore: clip(Math.round(entityScore), 15, 99),
        ltp: co.ltp,
        pe: co.pe,
        pb: co.pb,
        roePct: co.roePct,
        carPct: co.carPct,
        nplPct: co.nplPct,
        marginOfSafetyPct: co.marginOfSafetyPct,
        evidenceSummary: reasonText,
      });
    }
  }

  mappings.sort((a, b) => {
    if (a.matchBasis !== b.matchBasis) return a.matchBasis === 'Direct Mention' ? -1 : 1;
    return b.impactScore - a.impactScore;
  });

  const matchedSymbols = mappings.map((m) => m.symbol).slice(0, 12);
  const updatedDeadlines = doc.deadlines.map((d) => ({
    ...d,
    affectedSymbols: matchedSymbols.slice(0, 8),
  }));

  const updatedDoc: DistilledRegulatoryDocument = {
    ...doc,
    deadlines: updatedDeadlines,
    affectedCompanies: mappings.slice(0, 120),
    impactedSymbolsCount: mappings.length,
  };

  let opportunityCase: EventToOpportunityCase | null = null;
  if (doc.scores.marketImpactScore >= 38 && oppEntities.length > 0) {
    oppEntities.sort((a, b) => b.convictionScore - a.convictionScore);
    const beneficiaries = oppEntities.filter((e) => e.bucket === 'Beneficiary').slice(0, 6);
    const riskExposures = oppEntities.filter((e) => e.bucket === 'Risk Exposure').slice(0, 6);
    const needsInvestigation = oppEntities.filter((e) => e.bucket === 'Investigation Needed').slice(0, 6);

    if (beneficiaries.length > 0 || riskExposures.length > 0 || needsInvestigation.length > 0) {
      opportunityCase = {
        docId: doc.docId,
        sourceId: doc.sourceId,
        agencyName: doc.agencyName,
        title: doc.englishTitle,
        category: doc.category,
        publishedDateAd: doc.publishedDateAd,
        marketImpactScore: doc.scores.marketImpactScore,
        transmissionThesis:
          doc.affectedSectors[0]?.mechanism ||
          `${doc.agencyCode} policy impact across affected NEPSE equity cohorts.`,
        beneficiaries,
        riskExposures,
        needsInvestigation,
        neutralPeersCount: Math.max(0, mappings.length - beneficiaries.length - riskExposures.length - needsInvestigation.length),
      };
    }
  }

  return { doc: updatedDoc, opportunityCase };
}

export function computeCausalEventImpactHistory(
  docs: DistilledRegulatoryDocument[],
  store: MarketStore
): EventImpactStudy[] {
  const allDates = store.getDates();
  if (allDates.length < 3) return [];

  // Cache equal-weight day closes per date cleanly for fast multi-horizon sector & market return comparisons
  const dayDataCache = new Map<
    string,
    Map<string, { close: number; turnover: number; sectorGroup: SectorGroup }>
  >();

  const getDayMap = (dateStr: string) => {
    let m = dayDataCache.get(dateStr);
    if (!m) {
      m = new Map();
      for (const r of store.getDayPrices(dateStr, true)) {
        const c = r.close > 0 ? r.close : r.ltp;
        if (c > 0) {
          m.set(r.symbol.toUpperCase(), {
            close: c,
            turnover: r.turnover || 0,
            sectorGroup: classifySectorGroup(getNepseSector(r.symbol, r.name), r.name, r.symbol).sectorGroup,
          });
        }
      }
      dayDataCache.set(dateStr, m);
    }
    return m;
  };

  const studies: EventImpactStudy[] = [];
  const horizonsList: Array<1 | 5 | 10 | 20 | 60> = [1, 5, 10, 20, 60];

  const datedDocs = docs
    .filter((d) => Boolean(d.publishedDateAd) && d.scores.marketImpactScore >= 35)
    .sort((a, b) => (b.publishedDateAd || '').localeCompare(a.publishedDateAd || ''))
    .slice(0, 30);

  for (const doc of datedDocs) {
    const pubAd = doc.publishedDateAd!;
    // Find first trading session on or after verified publication date (strictly causal: zero look-ahead)
    const startIdx = allDates.findIndex((d) => d >= pubAd);
    const targetSectorGroups = doc.affectedSectors.map((s) => s.sectorGroup);
    const targetSymbols = doc.affectedCompanies
      .filter((c) => c.matchBasis === 'Direct Mention')
      .map((c) => c.symbol)
      .slice(0, 4);

    if (startIdx === -1 || startIdx === 0) {
      // Event occurred after latest available market date in store
      studies.push({
        docId: doc.docId,
        sourceId: doc.sourceId,
        agencyName: doc.agencyName,
        title: doc.englishTitle,
        category: doc.category,
        publishedDateAd: pubAd,
        publishedDateBs: doc.publishedDateBs,
        eventTradingSession: startIdx >= 0 ? allDates[startIdx] : null,
        targetSectorGroups,
        targetSymbols,
        marketImpactScore: doc.scores.marketImpactScore,
        directionBias: doc.scores.directionBias,
        horizons: horizonsList.map((h) => ({
          horizonDays: h,
          status: 'Horizon Pending',
          endDate: null,
          affectedSectorAvgReturnPct: null,
          marketAvgReturnPct: null,
          excessReturnPct: null,
          topMentionedStockReturnPct: null,
          turnoverSpikeMult: null,
        })),
        reactionVerdict: 'Pending Post-Event Sessions',
      });
      continue;
    }

    // Anchor baseline strictly at prior close BEFORE/AT event window open (`startIdx - 1`)
    const anchorDate = allDates[startIdx - 1];
    const eventSession = allDates[startIdx];
    const anchorMap = getDayMap(anchorDate);
    const eventMap = getDayMap(eventSession);

    const sectorSet = new Set(targetSectorGroups);
    const horizons: EventImpactHorizonMetric[] = horizonsList.map((h) => {
      const endIdx = startIdx + h - 1;
      if (endIdx >= allDates.length) {
        return {
          horizonDays: h,
          status: 'Horizon Pending',
          endDate: null,
          affectedSectorAvgReturnPct: null,
          marketAvgReturnPct: null,
          excessReturnPct: null,
          topMentionedStockReturnPct: null,
          turnoverSpikeMult: null,
        };
      }

      const endDate = allDates[endIdx];
      const endMap = getDayMap(endDate);
      let mktSum = 0;
      let mktCount = 0;
      let secSum = 0;
      let secCount = 0;

      for (const [sym, aBar] of anchorMap.entries()) {
        const eBar = endMap.get(sym);
        if (!eBar || aBar.close <= 0) continue;
        const ret = ((eBar.close - aBar.close) / aBar.close) * 100;
        if (!Number.isFinite(ret) || Math.abs(ret) > 85) continue;
        mktSum += ret;
        mktCount++;
        if (sectorSet.has(aBar.sectorGroup)) {
          secSum += ret;
          secCount++;
        }
      }

      const mktAvg = mktCount > 0 ? round2(mktSum / mktCount) : null;
      const secAvg = secCount > 0 ? round2(secSum / secCount) : null;
      const excess = secAvg !== null && mktAvg !== null ? round2(secAvg - mktAvg) : null;

      let topMentionedRet: number | null = null;
      if (targetSymbols.length > 0) {
        const firstMentioned = targetSymbols[0];
        const aBar = anchorMap.get(firstMentioned);
        const eBar = endMap.get(firstMentioned);
        if (aBar && eBar && aBar.close > 0) {
          topMentionedRet = round2(((eBar.close - aBar.close) / aBar.close) * 100);
        }
      }

      let anchorSecTurnover = 0;
      let eventSecTurnover = 0;
      for (const b of anchorMap.values()) {
        if (sectorSet.has(b.sectorGroup)) anchorSecTurnover += b.turnover;
      }
      for (const b of eventMap.values()) {
        if (sectorSet.has(b.sectorGroup)) eventSecTurnover += b.turnover;
      }
      const turnoverMult =
        anchorSecTurnover > 0 ? round2(eventSecTurnover / anchorSecTurnover) : null;

      return {
        horizonDays: h,
        status: 'Completed',
        endDate,
        affectedSectorAvgReturnPct: secAvg,
        marketAvgReturnPct: mktAvg,
        excessReturnPct: excess,
        topMentionedStockReturnPct: topMentionedRet,
        turnoverSpikeMult: turnoverMult,
      };
    });

    const completed5 = horizons.find((x) => x.horizonDays === 5 && x.status === 'Completed');
    const completed1 = horizons.find((x) => x.horizonDays === 1 && x.status === 'Completed');
    const refExcess = completed5?.excessReturnPct ?? completed1?.excessReturnPct ?? null;

    let verdict: EventImpactStudy['reactionVerdict'] = 'Pending Post-Event Sessions';
    if (refExcess !== null) {
      if (refExcess >= 1.25) verdict = 'Confirmed Positive Reaction';
      else if (refExcess <= -1.25) verdict = 'Confirmed Negative Reaction';
      else verdict = 'Muted / Absorbed';
    }

    studies.push({
      docId: doc.docId,
      sourceId: doc.sourceId,
      agencyName: doc.agencyName,
      title: doc.englishTitle,
      category: doc.category,
      publishedDateAd: pubAd,
      publishedDateBs: doc.publishedDateBs,
      eventTradingSession: eventSession,
      targetSectorGroups,
      targetSymbols,
      marketImpactScore: doc.scores.marketImpactScore,
      directionBias: doc.scores.directionBias,
      horizons,
      reactionVerdict: verdict,
    });
  }

  return studies;
}

export function buildCompanyRegulatoryProfiles(params: {
  docs: DistilledRegulatoryDocument[];
  universe: CompanyFeatureSnapshot[];
  kb?: RegulatoryKnowledgeBase | null;
}): Map<string, CompanyRegulatoryProfileV4> {
  const { docs, universe, kb } = params;
  const profiles = new Map<string, CompanyRegulatoryProfileV4>();

  // Index doc links by symbol
  const bySymbol = new Map<
    string,
    Array<{
      doc: DistilledRegulatoryDocument;
      match: AffectedCompanyMapping;
    }>
  >();

  for (const doc of docs) {
    for (const m of doc.affectedCompanies) {
      const arr = bySymbol.get(m.symbol) || [];
      arr.push({ doc, match: m });
      bySymbol.set(m.symbol, arr);
    }
  }

  for (const co of universe) {
    const links = bySymbol.get(co.symbol) || [];
    const kbEntry = kb?.getCompanyEntry(co.symbol) ?? null;

    let riskAccum = 12;
    let oppAccum = 12;
    let complianceAccum = 15;
    let policySupportAccum = 35;
    let activeAlerts = 0;
    let pendingChanges = 0;
    let posCatalysts = 0;
    let earliestDeadline: string | null = null;

    // Anti-double-counting: cap per-source contribution + decay over document rank
    const sortedLinks = [...links].sort((a, b) => b.match.impactScore - a.match.impactScore).slice(0, 8);
    sortedLinks.forEach(({ doc, match }, idx) => {
      const decay = Math.pow(0.75, idx);
      const weight = match.matchBasis === 'Direct Mention' ? 0.52 : 0.28;
      const isNegative = match.impactDirection === 'Negative';
      const isPositive = match.impactDirection === 'Positive';
      const isMixed = match.impactDirection === 'Mixed';

      if (isNegative || (doc.scores.riskScore >= 55 && !isPositive)) {
        const riskFactor = isNegative ? 1.0 : isMixed ? 0.45 : 0.6;
        riskAccum += doc.scores.riskScore * weight * riskFactor * decay;
        complianceAccum += doc.scores.complianceSeverityScore * weight * riskFactor * decay;
        if (isNegative || doc.scores.riskScore >= 60) activeAlerts++;
      }
      if (isPositive || isMixed || (doc.scores.opportunityScore >= 48 && !isNegative)) {
        const oppFactor = isPositive ? 1.0 : isMixed ? 0.65 : 0.5;
        oppAccum += doc.scores.opportunityScore * weight * oppFactor * decay;
        policySupportAccum += doc.scores.opportunityScore * weight * oppFactor * 0.65 * decay;
        if (doc.scores.opportunityScore >= 45 && !isNegative) posCatalysts++;
      }
      if (doc.changeDiff.hasRevision || doc.status === 'Draft Proposal' || doc.status === 'Consultation') {
        pendingChanges++;
      }
      for (const dl of doc.deadlines) {
        if (dl.daysRemaining >= 0 && (!earliestDeadline || dl.deadlineDateAd < earliestDeadline)) {
          earliestDeadline = dl.deadlineDateAd;
        }
      }
    });

    // Factor in existing RegulatoryKnowledgeBase standing without double-counting notices
    if (kbEntry) {
      if (kbEntry.regulatoryStanding === 'Alert') {
        riskAccum += 18;
        complianceAccum += 20;
        activeAlerts++;
      } else if (kbEntry.regulatoryStanding === 'Watch') {
        riskAccum += 9;
        complianceAccum += 10;
      } else if (kbEntry.regulatoryStanding === 'Positive') {
        oppAccum += 10;
        policySupportAccum += 12;
      }
      if (kbEntry.lockInOverhangFlag) {
        riskAccum += 8;
        activeAlerts++;
      }
    }

    const regulatoryFundamentalRiskScore = round1(clip(riskAccum, 0, 100));
    const regulatoryOpportunityScore = round1(clip(oppAccum, 0, 100));
    const complianceRiskScore = round1(clip(complianceAccum, 0, 100));
    const sectorPolicySupportScore = round1(clip(policySupportAccum, 0, 100));
    const regulatoryEarningsImpactScore = round1(
      clip((regulatoryOpportunityScore - regulatoryFundamentalRiskScore) * 0.6, -50, 50)
    );

    const topAlerts = sortedLinks.slice(0, 5).map(({ doc, match }) => ({
      docId: doc.docId,
      sourceId: doc.sourceId,
      title: doc.englishTitle,
      category: doc.category,
      riskScore: doc.scores.riskScore,
      opportunityScore: doc.scores.opportunityScore,
      publishedDateAd: doc.publishedDateAd,
      matchBasis: match.matchBasis,
    }));

    const summary =
      topAlerts.length > 0
        ? `Tracked across ${links.length} CDSC/NRB/NIA/SEBON notice(s). Risk ${regulatoryFundamentalRiskScore}/100 · Opportunity ${regulatoryOpportunityScore}/100. Latest: ${topAlerts[0].title.slice(0, 110)}.`
        : `No direct adverse CDSC/NRB/NIA/SEBON notices flagged; baseline ${co.sectorGroup} policy sensitivity applies.`;

    profiles.set(co.symbol, {
      symbol: co.symbol,
      companyName: co.companyName,
      sectorGroup: co.sectorGroup,
      regulatoryFundamentalRiskScore,
      regulatoryOpportunityScore,
      regulatoryEarningsImpactScore,
      complianceRiskScore,
      sectorPolicySupportScore,
      activeRegulatoryAlertCount: activeAlerts,
      pendingRegulatoryChangeCount: pendingChanges,
      positiveRegulatoryCatalystsCount: posCatalysts,
      upcomingComplianceDeadline: earliestDeadline,
      regulatorySummary: summary,
      linkedDocumentIds: sortedLinks.map((l) => l.doc.docId),
      topAlerts,
    });
  }

  return profiles;
}
