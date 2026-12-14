import type { MasterScreenerResponse, MasterScreenerRow } from '../../src/types/fundamental.ts';
import type {
  CompanyLockInEventEntry,
  CompanyNewsEntry,
  CompanyRegulatoryNoticeEntry,
  CompanyRiskFactor,
  CompanyRiskNewsResponse,
} from '../../src/types/tradeDeskIntel.ts';
import type { MarketStore } from '../marketStore.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import { loadCapitalAndFundamentalMetadata } from '../floorSheet/capitalMetadataLoader.ts';
import { buildNDayFloorsheetUniverse } from '../floorSheet/nDayFloorsheetEngine.ts';

function normalizeSentiment(raw: unknown): 'positive' | 'negative' | 'neutral' {
  const s = String(raw || '').trim().toLowerCase();
  if (s.includes('pos') || s.includes('bull')) return 'positive';
  if (s.includes('neg') || s.includes('bear') || s.includes('risk')) return 'negative';
  return 'neutral';
}

export function buildCompanyRiskNewsReport(params: {
  symbol: string;
  marketStore: MarketStore;
  floorSheetStore: FloorSheetStore;
  masterScreener?: MasterScreenerResponse | null;
  windowDays?: number;
}): CompanyRiskNewsResponse {
  const sym = params.symbol.trim().toUpperCase();
  const windowDays = Math.max(1, Math.min(90, Math.round(params.windowDays ?? 20)));
  const db = params.floorSheetStore.db;

  const masterRow: MasterScreenerRow | undefined = params.masterScreener?.rows.find(
    (r) => r.symbol.toUpperCase() === sym
  );
  const capitalMetaMap = loadCapitalAndFundamentalMetadata(db, params.masterScreener ?? null);
  const symMeta = capitalMetaMap.get(sym);

  const nDayResult = buildNDayFloorsheetUniverse({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    masterScreener: params.masterScreener ?? null,
    windowDays,
  });
  const nDayBrokerIntel = nDayResult.bySymbol.get(sym) ?? null;

  // Latest market quote & 20D turnover liquidity baseline
  const allDates = params.marketStore.getDates();
  const latestDate = allDates[allDates.length - 1] ?? '';
  let latestLtp: number | null = masterRow?.ltp ?? nDayBrokerIntel?.ltp ?? null;
  let latestChangePct: number | null = masterRow?.changePct ?? nDayBrokerIntel?.priceChangeWindowPct ?? null;
  let latestCompanyName = symMeta?.companyName ?? nDayBrokerIntel?.companyName ?? sym;
  let latestSector = symMeta?.sector ?? nDayBrokerIntel?.sector ?? 'Others';

  const recent20Dates = allDates.slice(-20);
  let turnoverSum20 = 0;
  let turnoverCnt20 = 0;
  let latestTurnover = 0;
  let latestW52High: number | null = null;
  let latestW52Low: number | null = null;
  let latestVwapPct: number | null = null;

  for (const d of recent20Dates) {
    const dayRows = params.marketStore.getDayPrices(d, false);
    const hit = dayRows.find((r) => r.symbol.toUpperCase() === sym);
    if (!hit) continue;
    turnoverSum20 += Math.max(0, hit.turnover || 0);
    turnoverCnt20++;
    if (d === latestDate) {
      latestLtp = hit.ltp || hit.close || latestLtp;
      latestChangePct = hit.diff_pct ?? latestChangePct;
      latestCompanyName = hit.name || latestCompanyName;
      latestTurnover = hit.turnover || 0;
      latestW52High = hit.w52_high ?? null;
      latestW52Low = hit.w52_low ?? null;
      latestVwapPct = hit.vwap_pct ?? null;
    }
  }

  const identifiedRisks: CompanyRiskFactor[] = [];
  const seenRiskTitle = new Set<string>();
  const pushRisk = (r: CompanyRiskFactor) => {
    const key = `${r.category}:${r.title.toLowerCase()}`;
    if (seenRiskTitle.has(key)) return;
    seenRiskTitle.add(key);
    identifiedRisks.push(r);
  };

  // 1. Fundamental availability & audit risks
  const hasFundamentalData =
    symMeta?.hasFundamentalData ?? nDayBrokerIntel?.hasFundamentalData ?? false;
  const fundamentalSnapshot =
    symMeta?.fundamentalSnapshot ?? nDayBrokerIntel?.fundamentalSnapshot ?? null;

  if (!hasFundamentalData) {
    pushRisk({
      category: 'Fundamental',
      severity: 'Medium',
      title: 'Missing Audited / Quarterly Financial Statements',
      detail:
        'Fundamental financial statement records are currently unavailable (Fundamental Data: No). Treat positions purely as technical/flow setups with tighter stop-loss discipline.',
      source: 'SQLite Fundamental Ledger',
    });
  } else if (fundamentalSnapshot) {
    if (fundamentalSnapshot.marginOfSafetyPct !== null && fundamentalSnapshot.marginOfSafetyPct < -15) {
      pushRisk({
        category: 'Fundamental',
        severity: 'Medium',
        title: `Overvalued Relative to Composite Fair Value (MOS ${fundamentalSnapshot.marginOfSafetyPct.toFixed(1)}%)`,
        detail: `Current price implies a negative Margin of Safety (${fundamentalSnapshot.marginOfSafetyPct.toFixed(1)}%). Valuation compression risk rises if earnings momentum stalls.`,
        source: 'Master Fundamental Valuation',
      });
    }
    if (fundamentalSnapshot.pe !== null && (fundamentalSnapshot.pe < 0 || fundamentalSnapshot.pe > 45)) {
      pushRisk({
        category: 'Fundamental',
        severity: fundamentalSnapshot.pe < 0 ? 'High' : 'Medium',
        title:
          fundamentalSnapshot.pe < 0
            ? `Negative Earnings / Loss-Making Profile (P/E ${fundamentalSnapshot.pe.toFixed(1)}x)`
            : `Elevated Earnings Multiple (P/E ${fundamentalSnapshot.pe.toFixed(1)}x)`,
        detail:
          fundamentalSnapshot.pe < 0
            ? 'Trailing EPS is negative, exposing equity holders to weak core profitability.'
            : 'High trailing P/E leaves limited room for quarterly earnings disappointments.',
        source: 'Master Fundamental Valuation',
      });
    }
    if (
      fundamentalSnapshot.nextQuarterDirection &&
      fundamentalSnapshot.nextQuarterDirection.toLowerCase().includes('weak')
    ) {
      pushRisk({
        category: 'Fundamental',
        severity: 'Medium',
        title: `Weak Next-Quarter Earnings Outlook (${fundamentalSnapshot.nextQuarterDirection})`,
        detail: 'Forward quarterly trend indicators suggest deceleration or margin compression risk.',
        source: 'Quarterly Earnings Engine',
      });
    }
  }

  try {
    const auditRow = db.get<{
      verdict: string | null;
      retrieved_at: string;
      payload_json: string;
    }>(
      'SELECT verdict, retrieved_at, payload_json FROM fundamental_audits WHERE UPPER(symbol) = ? LIMIT 1',
      [sym]
    );
    if (auditRow?.payload_json) {
      const a = JSON.parse(auditRow.payload_json) as Record<string, any>;
      if (Array.isArray(a.fundamentalRedFlags)) {
        for (const f of a.fundamentalRedFlags.slice(0, 4)) {
          if (typeof f === 'string' && f.trim()) {
            pushRisk({
              category: 'Fundamental',
              severity: a.recommendation === 'AVOID' ? 'High' : 'Medium',
              title: f.trim(),
              detail: a.summary ? String(a.summary) : 'Flagged in fundamental audit.',
              source: `Fundamental Audit (${auditRow.retrieved_at.slice(0, 10)})`,
            });
          }
        }
      }
      if (Array.isArray(a.governanceRegulatoryFlags)) {
        for (const gf of a.governanceRegulatoryFlags.slice(0, 3)) {
          if (typeof gf === 'string' && gf.trim()) {
            pushRisk({
              category: 'Regulatory',
              severity: 'High',
              title: gf.trim(),
              detail: 'Governance or regulatory alert recorded during company audit.',
              source: 'Fundamental Audit Governance',
            });
          }
        }
      }
    }
  } catch {
    // non-fatal
  }

  // 2. Regulatory KB flags
  try {
    const kbRow = db.get<{
      rating_grade: string | null;
      regulatory_standing: string;
      updated_at: string;
      payload_json: string;
    }>(
      'SELECT rating_grade, regulatory_standing, updated_at, payload_json FROM regulatory_company_kb WHERE UPPER(symbol) = ? LIMIT 1',
      [sym]
    );
    if (kbRow) {
      const kb = JSON.parse(kbRow.payload_json || '{}') as Record<string, any>;
      if (kbRow.regulatory_standing === 'Alert' || kbRow.regulatory_standing === 'Watch') {
        pushRisk({
          category: 'Regulatory',
          severity: kbRow.regulatory_standing === 'Alert' ? 'High' : 'Medium',
          title: `Regulatory Standing: ${kbRow.regulatory_standing}${kbRow.rating_grade ? ` · Rating ${kbRow.rating_grade}` : ''}`,
          detail:
            Array.isArray(kb.riskFlags) && kb.riskFlags.length > 0
              ? kb.riskFlags.join(' · ')
              : 'Listed under regulatory monitoring / watchlist disclosures.',
          source: 'Regulatory Knowledge Base',
        });
      }
      if (Array.isArray(kb.riskFlags)) {
        for (const rf of kb.riskFlags.slice(0, 4)) {
          if (typeof rf === 'string' && rf.trim()) {
            pushRisk({
              category: kb.lockInOverhangFlag && rf.toLowerCase().includes('lock') ? 'Lock-In' : 'Regulatory',
              severity: kbRow.regulatory_standing === 'Alert' ? 'High' : 'Medium',
              title: rf.trim(),
              detail: kb.creditRating ? `Credit rating context: ${String(kb.creditRating)}` : 'Flagged in corporate regulatory knowledge base.',
              source: 'Regulatory Knowledge Base',
            });
          }
        }
      }
    }
  } catch {
    // non-fatal
  }

  // 3. Lock-In Expiry Events
  const lockInEvents: CompanyLockInEventEntry[] = [];
  try {
    const lockRows = db.query<{
      id: string;
      unlock_date: string;
      category: string;
      headline: string;
      payload_json: string;
    }>(
      `SELECT id, unlock_date, category, headline, payload_json
       FROM lock_in_events
       WHERE UPPER(symbol) = ?
       ORDER BY unlock_date DESC
       LIMIT 12`,
      [sym]
    );
    for (const r of lockRows) {
      let lockedShares: number | null = null;
      let pctOfTotalShares: number | null = null;
      let sourceUrl: string | null = null;
      try {
        const p = JSON.parse(r.payload_json || '{}') as Record<string, any>;
        lockedShares = typeof p.lockedShares === 'number' ? p.lockedShares : null;
        pctOfTotalShares = typeof p.pctOfTotalShares === 'number' ? p.pctOfTotalShares : null;
        sourceUrl = typeof p.sourceUrl === 'string' ? p.sourceUrl : null;
      } catch {
        // ignore
      }
      lockInEvents.push({
        id: r.id,
        unlockDate: r.unlock_date || null,
        category: r.category,
        headline: r.headline,
        lockedShares,
        pctOfTotalShares,
        sourceUrl,
      });
    }
    if (lockInEvents.length > 0 || fundamentalSnapshot?.lockInOverhangFlag) {
      const latestEv = lockInEvents[0];
      pushRisk({
        category: 'Lock-In',
        severity:
          (latestEv?.pctOfTotalShares ?? 0) >= 15 || fundamentalSnapshot?.lockInOverhangFlag
            ? 'High'
            : 'Medium',
        title: latestEv
          ? `Lock-In Supply Watch (${latestEv.unlockDate ?? 'Scheduled'} · ${latestEv.category})`
          : 'Lock-In Supply Overhang Flagged',
        detail: latestEv
          ? `${latestEv.headline}${latestEv.lockedShares ? ` · ${latestEv.lockedShares.toLocaleString()} shares` : ''}${latestEv.pctOfTotalShares !== null ? ` (${latestEv.pctOfTotalShares.toFixed(1)}% of total capital)` : ''}.`
          : 'Upcoming or active promoter/employee/local lock-in expiry may increase tradable float supply.',
        source: 'CDSC / Corporate Lock-In Tracker',
      });
    }
  } catch {
    // non-fatal
  }

  // 4. Broker Flow & Distribution Risks from N-day floorsheet
  if (nDayBrokerIntel) {
    if (nDayBrokerIntel.stealthDistributionWarning || nDayBrokerIntel.distributionScore >= 62) {
      const leadSeller = nDayBrokerIntel.topDistributingBrokers[0];
      pushRisk({
        category: 'Distribution / Flows',
        severity: nDayBrokerIntel.stealthDistributionWarning ? 'High' : 'Medium',
        title: nDayBrokerIntel.stealthDistributionWarning
          ? `Stealth Distribution Alert (Dist Score ${nDayBrokerIntel.distributionScore}/100)`
          : `Elevated Net Broker Selling Pressure (DRS ${nDayBrokerIntel.avgDrs.toFixed(1)})`,
        detail: `${
          leadSeller
            ? `Top seller Broker #${leadSeller.brokerId} offloaded ${Math.abs(leadSeller.netQty).toLocaleString()} shares${leadSeller.pctOfFloatedShares !== null ? ` (${Math.abs(leadSeller.pctOfFloatedShares).toFixed(2)}% of public float)` : ''}. `
            : ''
        }Top-3 seller share ${nDayBrokerIntel.top3SellerConcentrationPct.toFixed(1)}%, avg NAS ${nDayBrokerIntel.avgNas.toFixed(1)}.`,
        source: `N-Day Floorsheet (${nDayBrokerIntel.sessionsPresent}D)`,
      });
    }
    if (nDayBrokerIntel.patternLabel === 'Active Two-Way Churn') {
      pushRisk({
        category: 'Distribution / Flows',
        severity: 'Low',
        title: 'Two-Way Broker Churn Without Net Trend Conviction',
        detail: `Active daily volume (${nDayBrokerIntel.avgDailyTurnoverCr.toFixed(2)} Cr/d) with near-neutral avg NAS (${nDayBrokerIntel.avgNas.toFixed(1)}), signaling intraday rotation rather than sustained accumulation.`,
        source: `N-Day Floorsheet (${nDayBrokerIntel.sessionsPresent}D)`,
      });
    }
  }

  // 5. Liquidity & Technical Risks
  const avgTurn20 = turnoverCnt20 > 0 ? turnoverSum20 / turnoverCnt20 : 0;
  if (avgTurn20 > 0 && avgTurn20 < 2_500_000) {
    pushRisk({
      category: 'Technical / Liquidity',
      severity: avgTurn20 < 800_000 ? 'High' : 'Medium',
      title: `Thin Average Daily Turnover (NPR ${(avgTurn20 / 1e5).toFixed(1)} Lakh/day)`,
      detail: 'Lower secondary liquidity increases bid-ask slippage and vulnerability to isolated large broker orders.',
      source: '20D Market Liquidity Scan',
    });
  } else if (latestTurnover > 0 && avgTurn20 > 0 && latestTurnover < avgTurn20 * 0.45) {
    pushRisk({
      category: 'Technical / Liquidity',
      severity: 'Low',
      title: 'Session Turnover Contraction Below 45% of 20D Norm',
      detail: 'Verify breakout confirmation with rising participation before scaling full position size.',
      source: 'Market Price & Volume Ledger',
    });
  }
  if (latestW52High && latestLtp && latestLtp >= latestW52High * 0.98) {
    pushRisk({
      category: 'Technical / Liquidity',
      severity: 'Low',
      title: 'Trading Near 52-Week High Supply Zone',
      detail: `LTP Rs ${latestLtp.toFixed(1)} sits within 2% of 52W High Rs ${latestW52High.toFixed(1)}; monitor for overhead profit booking unless volume confirms breakout.`,
      source: '52-Week Price Range',
    });
  }
  if (latestVwapPct !== null && latestVwapPct < -2.2) {
    pushRisk({
      category: 'Technical / Liquidity',
      severity: 'Low',
      title: `Weak Intraday Close Below VWAP (${latestVwapPct.toFixed(1)}%)`,
      detail: 'Latest closing price settled notably below session VWAP, indicating late-session supply pressure.',
      source: 'Latest Session Tape',
    });
  }

  // 6. Recent Relevant News (phase5_company_news + company_intel_snapshots article fallback)
  const recentNews: CompanyNewsEntry[] = [];
  const seenNewsTitle = new Set<string>();
  try {
    const newsRows = db.query<{
      news_id: string;
      source_portal: string;
      category: string;
      title: string;
      published_date_ad: string | null;
      source_url: string;
      summary: string;
      importance_score: number;
      sentiment_bias: string;
    }>(
      `SELECT news_id, source_portal, category, title, published_date_ad,
              source_url, summary, importance_score, sentiment_bias
       FROM phase5_company_news
       WHERE UPPER(symbol) = ?
       ORDER BY COALESCE(published_date_ad, '') DESC, importance_score DESC
       LIMIT 25`,
      [sym]
    );
    for (const nr of newsRows) {
      const key = nr.title.trim().toLowerCase();
      if (!key || seenNewsTitle.has(key)) continue;
      seenNewsTitle.add(key);
      recentNews.push({
        id: nr.news_id,
        date: nr.published_date_ad || '',
        sourcePortal: nr.source_portal || 'NEPSE News',
        category: nr.category || 'Company Update',
        title: nr.title,
        sentimentBias: normalizeSentiment(nr.sentiment_bias),
        importanceScore: nr.importance_score ?? 50,
        summary: nr.summary && nr.summary !== nr.title ? nr.summary : null,
        url: nr.source_url || null,
      });
    }
  } catch {
    // table may not exist in test DBs
  }

  try {
    if (recentNews.length < 8) {
      const snapRow = db.get<{ articles_cache_json: string | null }>(
        'SELECT articles_cache_json FROM company_intel_snapshots WHERE UPPER(symbol) = ? LIMIT 1',
        [sym]
      );
      if (snapRow?.articles_cache_json) {
        const arts = JSON.parse(snapRow.articles_cache_json) as Array<Record<string, any>>;
        if (Array.isArray(arts)) {
          for (let i = 0; i < arts.length && recentNews.length < 25; i++) {
            const art = arts[i];
            const title = String(art?.title || '').trim();
            if (!title || seenNewsTitle.has(title.toLowerCase())) continue;
            seenNewsTitle.add(title.toLowerCase());
            recentNews.push({
              id: `cache-${sym}-${i}`,
              date: String(art?.publishedDate || art?.date || ''),
              sourcePortal: String(art?.source || 'ShareSansar'),
              category: String(art?.category || 'Company News'),
              title,
              sentimentBias: normalizeSentiment(art?.sentiment),
              importanceScore: 55,
              summary: typeof art?.summary === 'string' ? art.summary : null,
              url: typeof art?.url === 'string' ? art.url : null,
            });
          }
        }
      }
    }
  } catch {
    // ignore
  }

  // 7. Regulatory Notices mentioning this symbol
  const regulatoryNotices: CompanyRegulatoryNoticeEntry[] = [];
  try {
    const noticeRows = db.query<{
      id: string;
      agency: string;
      title: string;
      published_date: string | null;
      summary: string;
      url: string | null;
      impact: string;
    }>(
      `SELECT id, agency, title, published_date, summary, url, impact
       FROM regulatory_notices
       WHERE UPPER(symbols_json) LIKE ? OR UPPER(title) LIKE ? OR UPPER(summary) LIKE ?
       ORDER BY COALESCE(published_date, '') DESC
       LIMIT 12`,
      [`%"${sym}"%`, `%${sym}%`, `%${sym}%`]
    );
    for (const n of noticeRows) {
      regulatoryNotices.push({
        id: n.id,
        agency: n.agency,
        date: n.published_date || '',
        title: n.title,
        impact: n.impact || null,
        summary: n.summary || null,
        url: n.url || null,
      });
    }
  } catch {
    // non-fatal
  }

  const severityOrder: Record<CompanyRiskFactor['severity'], number> = {
    High: 0,
    Medium: 1,
    Low: 2,
  };
  identifiedRisks.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  const capitalStructure = symMeta?.capitalStructure ?? {
    paidUpCapitalNpr: null,
    paidUpShares: null,
    floatedShares: null,
    promoterHoldingPct: null,
    publicHoldingPct: null,
    lockedHoldingPct: null,
    lockInEndDate: null,
    capitalSource: 'Unverified' as const,
    floatSource: 'Unverified' as const,
    isEstimatedFloat: false,
    verifiedTopBrokers1Y: [],
  };

  const verifiedVsEstimatedNote =
    nDayBrokerIntel?.verifiedVsEstimatedNote ??
    'Paid-up capital, public float, and 1Y Top Brokers are sourced from verified corporate disclosures; any N-day broker accumulation metrics are strictly estimated secondary-market flows.';

  return {
    symbol: sym,
    companyName: latestCompanyName,
    sector: latestSector,
    generatedAt: new Date().toISOString(),
    windowDays,
    ltp: latestLtp,
    changePct: latestChangePct,
    hasFundamentalData,
    fundamentalSnapshot,
    capitalStructure,
    verifiedVsEstimatedNote,
    nDayBrokerIntel,
    identifiedRisks,
    recentNews,
    regulatoryNotices,
    lockInEvents,
  };
}
