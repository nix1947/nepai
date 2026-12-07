import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import type {
  Phase5CorporateActionRecord,
  Phase5EventCategory,
  Phase5EventHorizonWindow,
  Phase5EventStudyRecord,
  Phase5EventTypeAggregate,
  Phase5FinancialStatement,
  Phase5NewsItem,
} from '../../src/types/phase5.ts';
import {
  Phase5ArchiveStore,
  sha256Text,
} from './archiveStore.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? round2((sorted[mid - 1] + sorted[mid]) / 2)
    : round2(sorted[mid]);
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return round2(values.reduce((s, v) => s + v, 0) / values.length);
}

const HORIZONS: Array<1 | 3 | 5 | 10 | 20 | 60> = [1, 3, 5, 10, 20, 60];

function classifyNewsToEventCategory(n: Phase5NewsItem): Phase5EventCategory {
  const lower = `${n.category} ${n.title}`.toLowerCase();
  if (n.category === 'annual_report' || /annual\s+report/i.test(lower)) return 'Annual Report';
  if (n.category === 'quarterly_report' || /q[1-4]|quarterly|unaudited/i.test(lower)) return 'Quarterly Earnings';
  if (n.category === 'dividend' || /dividend|bonus/i.test(lower)) return 'Dividend / Bonus Announcement';
  if (/right\s*share/i.test(lower)) return 'Right Share / Dilution';
  if (n.category === 'agm' || /\bagm\b|\bsgm\b/i.test(lower)) return 'AGM / SGM Notice';
  if (n.category === 'ipo_fpo' || n.category === 'debenture_bond' || /\bipo\b|\bfpo\b|debenture/i.test(lower)) {
    return 'IPO / FPO / Debenture';
  }
  if (/merger|acquisition|amalgamation/i.test(lower)) return 'Merger / Acquisition';
  if (/auditor|ceo|director|management\s+change/i.test(lower)) return 'Management / Auditor Change';
  if (/nrb|sebon|nia|rating|icra|care/i.test(lower)) return 'Regulatory / Rating';
  return 'Corporate News';
}

function classifyActionToEventCategory(a: Phase5CorporateActionRecord): Phase5EventCategory {
  switch (a.actionType) {
    case 'Dividend':
    case 'Bonus Share':
      return 'Dividend / Bonus Announcement';
    case 'Right Share':
      return 'Right Share / Dilution';
    case 'AGM':
    case 'SGM':
      return 'AGM / SGM Notice';
    case 'IPO/FPO':
    case 'Debenture/Bond':
      return 'IPO / FPO / Debenture';
    case 'Merger/Acquisition':
      return 'Merger / Acquisition';
    case 'Management/Auditor Change':
      return 'Management / Auditor Change';
    default:
      return 'Corporate News';
  }
}

export function computeCompanyHistoricalEventStudies(params: {
  symbol: string;
  store: MarketStore;
  archive: Phase5ArchiveStore;
}): {
  studies: Phase5EventStudyRecord[];
  summaries: Phase5EventTypeAggregate[];
} {
  const sym = params.symbol.trim().toUpperCase();
  const { store, archive } = params;

  const allDates = store.getDates();
  const news = archive.getCompanyNews(sym, 80);
  const actions = archive.getCompanyCorporateActions(sym);
  const statements = archive.getCompanyFinancialStatements(sym);

  interface CandidateEvent {
    eventCategory: Phase5EventCategory;
    title: string;
    eventDateAd: string;
    sourcePortal: Phase5EventStudyRecord['sourcePortal'];
    sourceUrl: string | null;
  }

  const candidateEvents: CandidateEvent[] = [];
  const seenKey = new Set<string>();

  const pushUnique = (e: CandidateEvent) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.eventDateAd)) return;
    const k = `${e.eventCategory}::${e.eventDateAd}::${e.title.slice(0, 40).toLowerCase()}`;
    if (seenKey.has(k)) return;
    seenKey.add(k);
    candidateEvents.push(e);
  };

  for (const st of statements) {
    if (!st.publicationDate) continue;
    pushUnique({
      eventCategory: st.quarter === 'Annual' ? 'Annual Report' : 'Quarterly Earnings',
      title: `${st.periodLabel} Statement (${st.statementScope})`,
      eventDateAd: st.publicationDate.slice(0, 10),
      sourcePortal: st.sourcePortal,
      sourceUrl: st.sourceUrl,
    });
  }

  for (const act of actions) {
    const dt = act.announcedDateAd || act.bookClosureDateAd || act.meetingDateAd;
    if (!dt) continue;
    pushUnique({
      eventCategory: classifyActionToEventCategory(act),
      title: act.headline,
      eventDateAd: dt.slice(0, 10),
      sourcePortal: act.sourcePortal,
      sourceUrl: act.sourceUrl,
    });
  }

  for (const n of news) {
    if (!n.publishedDateAd) continue;
    pushUnique({
      eventCategory: classifyNewsToEventCategory(n),
      title: n.title,
      eventDateAd: n.publishedDateAd.slice(0, 10),
      sourcePortal: n.sourcePortal,
      sourceUrl: n.sourceUrl,
    });
  }

  candidateEvents.sort((a, b) => b.eventDateAd.localeCompare(a.eventDateAd));

  // Build price lookup maps lazily for dates needed
  const dayCache = new Map<string, Map<string, { close: number; high: number; low: number; volume: number; sector: string }>>();
  const getDayMap = (d: string) => {
    let m = dayCache.get(d);
    if (!m) {
      m = new Map();
      for (const row of store.getDayPrices(d, true)) {
        const c = row.close > 0 ? row.close : row.ltp;
        if (c <= 0) continue;
        m.set(row.symbol.toUpperCase(), {
          close: c,
          high: row.high > 0 ? row.high : c,
          low: row.low > 0 ? row.low : c,
          volume: row.volume || 0,
          sector: getNepseSector(row.symbol, row.name),
        });
      }
      dayCache.set(d, m);
    }
    return m;
  };

  const targetSector = getNepseSector(sym);
  const studies: Phase5EventStudyRecord[] = [];

  for (const ev of candidateEvents.slice(0, 40)) {
    const studyId = sha256Text(`${sym}::${ev.eventCategory}::${ev.eventDateAd}::${ev.title}`).slice(0, 24);
    const firstReactionIdx = allDates.findIndex((d) => d >= ev.eventDateAd);

    // Strictly causal: baseline anchor MUST be prior trading session strictly BEFORE first reaction session
    if (allDates.length < 2 || firstReactionIdx <= 0) {
      studies.push({
        studyId,
        symbol: sym,
        eventCategory: ev.eventCategory,
        title: ev.title,
        eventDateAd: ev.eventDateAd,
        baselineAnchorDate: null,
        firstReactionSession: firstReactionIdx >= 0 ? allDates[firstReactionIdx] : null,
        sourcePortal: ev.sourcePortal,
        sourceUrl: ev.sourceUrl,
        horizons: HORIZONS.map((sessions) => ({
          sessions,
          status: 'Pending',
          endDate: null,
          stockReturnPct: null,
          marketReturnPct: null,
          sectorReturnPct: null,
          marketAdjustedReturnPct: null,
          sectorAdjustedReturnPct: null,
          maxFavorableExcursionPct: null,
          maxAdverseExcursionPct: null,
          volumeMultiplier: null,
        })),
        strictlyCausalVerified: true,
      });
      continue;
    }

    const anchorIdx = firstReactionIdx - 1;
    const anchorDate = allDates[anchorIdx];
    const firstSessionDate = allDates[firstReactionIdx];
    const anchorMap = getDayMap(anchorDate);
    const anchorStock = anchorMap.get(sym);

    if (!anchorStock || anchorStock.close <= 0) {
      continue;
    }

    // Average pre-event 10-day baseline volume strictly before event date
    const preVolStart = Math.max(0, anchorIdx - 9);
    let preVolSum = 0;
    let preVolDays = 0;
    for (let i = preVolStart; i <= anchorIdx; i++) {
      const b = getDayMap(allDates[i]).get(sym);
      if (b && b.volume > 0) {
        preVolSum += b.volume;
        preVolDays++;
      }
    }
    const baselineAvgVol = preVolDays > 0 ? preVolSum / preVolDays : null;

    const horizons: Phase5EventHorizonWindow[] = HORIZONS.map((sessions) => {
      const endIdx = firstReactionIdx + sessions - 1;
      if (endIdx >= allDates.length) {
        return {
          sessions,
          status: 'Pending',
          endDate: null,
          stockReturnPct: null,
          marketReturnPct: null,
          sectorReturnPct: null,
          marketAdjustedReturnPct: null,
          sectorAdjustedReturnPct: null,
          maxFavorableExcursionPct: null,
          maxAdverseExcursionPct: null,
          volumeMultiplier: null,
        };
      }

      const endDate = allDates[endIdx];
      const endMap = getDayMap(endDate);
      const endStock = endMap.get(sym);
      const stockReturnPct =
        endStock && endStock.close > 0
          ? round2(((endStock.close - anchorStock.close) / anchorStock.close) * 100)
          : null;

      // Equal-weight market & sector benchmarks across same window [anchorDate -> endDate]
      let mSum = 0;
      let mCnt = 0;
      let sSum = 0;
      let sCnt = 0;
      for (const [otherSym, aBar] of anchorMap.entries()) {
        const eBar = endMap.get(otherSym);
        if (!eBar || aBar.close <= 0) continue;
        const r = ((eBar.close - aBar.close) / aBar.close) * 100;
        if (!Number.isFinite(r) || Math.abs(r) > 90) continue;
        mSum += r;
        mCnt++;
        if (aBar.sector === targetSector) {
          sSum += r;
          sCnt++;
        }
      }

      const marketReturnPct = mCnt > 0 ? round2(mSum / mCnt) : null;
      const sectorReturnPct = sCnt > 0 ? round2(sSum / sCnt) : null;
      const marketAdjustedReturnPct =
        stockReturnPct !== null && marketReturnPct !== null ? round2(stockReturnPct - marketReturnPct) : null;
      const sectorAdjustedReturnPct =
        stockReturnPct !== null && sectorReturnPct !== null ? round2(stockReturnPct - sectorReturnPct) : null;

      // Path MAE / MFE and average post-event volume across [firstReactionIdx .. endIdx]
      let maxHigh = -Infinity;
      let minLow = Infinity;
      let postVolSum = 0;
      let postVolCnt = 0;
      for (let i = firstReactionIdx; i <= endIdx; i++) {
        const b = getDayMap(allDates[i]).get(sym);
        if (!b) continue;
        if (b.high > maxHigh) maxHigh = b.high;
        if (b.low < minLow) minLow = b.low;
        if (b.volume > 0) {
          postVolSum += b.volume;
          postVolCnt++;
        }
      }
      const maxFavorableExcursionPct =
        Number.isFinite(maxHigh) && maxHigh > 0
          ? round2(((maxHigh - anchorStock.close) / anchorStock.close) * 100)
          : null;
      const maxAdverseExcursionPct =
        Number.isFinite(minLow) && minLow > 0
          ? round2(((minLow - anchorStock.close) / anchorStock.close) * 100)
          : null;
      const volumeMultiplier =
        baselineAvgVol && baselineAvgVol > 0 && postVolCnt > 0
          ? round2(postVolSum / postVolCnt / baselineAvgVol)
          : null;

      return {
        sessions,
        status: 'Completed',
        endDate,
        stockReturnPct,
        marketReturnPct,
        sectorReturnPct,
        marketAdjustedReturnPct,
        sectorAdjustedReturnPct,
        maxFavorableExcursionPct,
        maxAdverseExcursionPct,
        volumeMultiplier,
      };
    });

    studies.push({
      studyId,
      symbol: sym,
      eventCategory: ev.eventCategory,
      title: ev.title,
      eventDateAd: ev.eventDateAd,
      baselineAnchorDate: anchorDate,
      firstReactionSession: firstSessionDate,
      sourcePortal: ev.sourcePortal,
      sourceUrl: ev.sourceUrl,
      horizons,
      strictlyCausalVerified: anchorDate < ev.eventDateAd || anchorDate < firstSessionDate,
    });
  }

  if (studies.length > 0) {
    archive.saveEventStudies(studies);
  }

  // Aggregate by Event Category
  const grouped = new Map<Phase5EventCategory, Phase5EventStudyRecord[]>();
  for (const s of studies) {
    const arr = grouped.get(s.eventCategory) || [];
    arr.push(s);
    grouped.set(s.eventCategory, arr);
  }

  const summaries: Phase5EventTypeAggregate[] = [];
  for (const [eventCategory, list] of grouped.entries()) {
    const byHorizon = {} as Phase5EventTypeAggregate['byHorizon'];
    for (const h of HORIZONS) {
      const wins = list
        .map((s) => s.horizons.find((w) => w.sessions === h))
        .filter((w): w is Phase5EventHorizonWindow => Boolean(w && w.status === 'Completed' && w.marketAdjustedReturnPct !== null));

      const excess = wins.map((w) => w.marketAdjustedReturnPct!);
      const maes = wins.map((w) => w.maxAdverseExcursionPct).filter((v): v is number => v !== null);
      const mfes = wins.map((w) => w.maxFavorableExcursionPct).filter((v): v is number => v !== null);
      const vols = wins.map((w) => w.volumeMultiplier).filter((v): v is number => v !== null);
      const posCount = excess.filter((x) => x > 0).length;

      byHorizon[String(h) as keyof Phase5EventTypeAggregate['byHorizon']] = {
        completedSamples: wins.length,
        meanExcessPct: mean(excess),
        medianExcessPct: median(excess),
        positiveFreqPct: wins.length > 0 ? round2((posCount / wins.length) * 100) : null,
        avgMaePct: mean(maes),
        avgMfePct: mean(mfes),
        avgVolumeMult: mean(vols),
      };
    }

    summaries.push({
      eventCategory,
      sampleCount: list.length,
      byHorizon,
    });
  }

  return { studies, summaries };
}
