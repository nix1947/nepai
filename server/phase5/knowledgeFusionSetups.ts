import fs from 'fs';
import path from 'path';
import type {
  CompanyIntelIndexEntry,
  LockInEventRecord,
  ScreenedCompanyRow,
} from '../../src/types/fundamental.ts';
import type {
  KnowledgeFusionArchiveSnippet,
  KnowledgeFusionProofRail,
  KnowledgeFusionRadarResponse,
  KnowledgeFusionSetupArchetype,
  KnowledgeFusionSetupCard,
  KnowledgeFusionTradePlan,
} from '../../src/types/phase5.ts';
import {
  calcNepseBuyCost,
  calcNepseSellProceeds,
  solvePriceForNetProceeds,
} from '../../src/utils/nepseFees.ts';
import { computeNepseCircuitLimits } from '../live/nepseCostModel.ts';
import { getAppDb } from '../db/bootstrap.ts';
import { FundamentalsRepository } from '../db/repositories/fundamentalsRepository.ts';
import { buildFloorSheetSessionContext } from '../floorSheet/floorSheetAnalytics.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import type { MarketStore } from '../marketStore.ts';
import type { Phase5ArchiveStore } from './archiveStore.ts';
import { computeCompanyHistoricalEventStudies } from './eventStudyEngine.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function tickRound(price: number): number {
  return Math.round(Math.max(0.1, price) * 10) / 10;
}

function daysSince(isoDate: string | null | undefined, refDate: string | null): number | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return null;
  const baseMs =
    refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? Date.parse(`${refDate}T00:00:00Z`) : Date.now();
  const evMs = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(baseMs) || Number.isNaN(evMs)) return null;
  return Math.round((baseMs - evMs) / 86_400_000);
}

function loadCompanyIntelMap(dataDir: string): Map<string, CompanyIntelIndexEntry> {
  const out = new Map<string, CompanyIntelIndexEntry>();
  try {
    const repo = new FundamentalsRepository(getAppDb(dataDir));
    const fromDb = repo.getArchiveMisc<{
      companies?: CompanyIntelIndexEntry[] | Record<string, CompanyIntelIndexEntry>;
    }>('company_intel_index');
    let raw = fromDb;
    if (!raw) {
      const filePath = path.join(dataDir, 'knowledge-archive', 'company-intel-index.json');
      if (!fs.existsSync(filePath)) return out;
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        companies?: CompanyIntelIndexEntry[] | Record<string, CompanyIntelIndexEntry>;
      };
    }
    const entries = Array.isArray(raw.companies)
      ? raw.companies
      : raw.companies && typeof raw.companies === 'object'
        ? Object.values(raw.companies)
        : [];
    for (const entry of entries) {
      if (entry?.symbol) {
        out.set(entry.symbol.toUpperCase(), entry);
      }
    }
  } catch {
    // Index is optional
  }
  return out;
}

interface PriceStructureStats {
  ltp: number;
  changePct: number | null;
  atr14: number;
  atrCompressionRatio: number | null;
  rangePos60Pct: number;
  swingLow20: number;
  swingHigh20: number;
  resistance60: number;
  support60: number;
  ret5dPct: number | null;
  avgTurnover20Cr: number;
  upperCircuit: number;
  lowerCircuit: number;
  barsCount: number;
}

function computePriceStructure(
  store: MarketStore,
  symbol: string,
  marketDate?: string | null
): PriceStructureStats | null {
  const history = store.getSymbolHistory(symbol, marketDate || undefined, 90);
  if (!history || history.length < 15) return null;
  const recent = history.slice(-60);
  const last = recent[recent.length - 1];
  const ltp = last.close > 0 ? last.close : last.ltp;
  if (ltp <= 0) return null;

  const trs: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    const cur = recent[i];
    const prev = recent[i - 1];
    const prevClose = prev.close > 0 ? prev.close : prev.ltp;
    const h = cur.high > 0 ? cur.high : Math.max(cur.close, prevClose);
    const l = cur.low > 0 ? cur.low : Math.min(cur.close, prevClose);
    const tr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
    if (Number.isFinite(tr) && tr > 0) trs.push(tr);
  }
  const atrSlice = trs.slice(-14);
  const atr14 =
    atrSlice.length > 0
      ? round2(atrSlice.reduce((s, v) => s + v, 0) / atrSlice.length)
      : round2(ltp * 0.025);

  let atrCompressionRatio: number | null = null;
  if (trs.length >= 25) {
    const atr10 = trs.slice(-10).reduce((s, v) => s + v, 0) / 10;
    const atr40Slice = trs.slice(-40);
    const atr40 = atr40Slice.reduce((s, v) => s + v, 0) / atr40Slice.length;
    if (atr40 > 0) {
      atrCompressionRatio = round2(atr10 / atr40);
    }
  }

  const last20 = recent.slice(-20);
  const swingLow20 = Math.min(...last20.map((b) => (b.low > 0 ? b.low : b.close)));
  const swingHigh20 = Math.max(...last20.map((b) => (b.high > 0 ? b.high : b.close)));
  const support60 = Math.min(...recent.map((b) => (b.low > 0 ? b.low : b.close)));
  const resistance60 = Math.max(...recent.map((b) => (b.high > 0 ? b.high : b.close)));
  const span60 = Math.max(1, resistance60 - support60);
  const rangePos60Pct = round1(((ltp - support60) / span60) * 100);

  const prev5 = recent.length >= 6 ? recent[recent.length - 6] : null;
  const prev5Close = prev5 && prev5.close > 0 ? prev5.close : prev5?.ltp || null;
  const ret5dPct = prev5Close && prev5Close > 0 ? round2(((ltp - prev5Close) / prev5Close) * 100) : null;

  const avgTurnover20Cr = round2(
    last20.reduce((s, b) => s + (b.turnover || 0), 0) / Math.max(1, last20.length) / 1e7
  );

  const circuits = computeNepseCircuitLimits(ltp);

  return {
    ltp,
    changePct: last.diff_pct !== null && Number.isFinite(last.diff_pct) ? round2(last.diff_pct) : null,
    atr14: Math.max(0.5, atr14),
    atrCompressionRatio,
    rangePos60Pct: clip(rangePos60Pct, 0, 100),
    swingLow20,
    swingHigh20,
    resistance60,
    support60,
    ret5dPct,
    avgTurnover20Cr,
    upperCircuit: circuits.upperCircuit,
    lowerCircuit: circuits.lowerCircuit,
    barsCount: recent.length,
  };
}

function buildNepseTradePlan(params: {
  direction: 'long' | 'avoid_warning';
  stats: PriceStructureStats;
  intrinsicValue: number | null;
  holdingHorizon: string;
  executionTrigger: string;
}): KnowledgeFusionTradePlan {
  const { direction, stats, intrinsicValue, holdingHorizon, executionTrigger } = params;
  const { ltp, atr14, swingLow20, swingHigh20, resistance60 } = stats;

  if (direction === 'avoid_warning') {
    const entryLow = tickRound(ltp * 0.99);
    const entryHigh = tickRound(ltp * 1.015);
    const entryMid = tickRound(ltp);
    const stopLoss = tickRound(Math.min(swingHigh20 + atr14 * 0.8, ltp * 1.07));
    const target1 = tickRound(Math.max(stats.support60, ltp - atr14 * 2.2));
    const target2 = tickRound(Math.max(stats.support60 * 0.96, ltp - atr14 * 4.0));
    const riskPct = round2(((stopLoss - entryMid) / entryMid) * 100);
    return {
      direction,
      entryLow,
      entryHigh,
      entryMid,
      stopLoss,
      riskPct,
      target1,
      target2,
      netTarget1Pct: round2(((entryMid - target1) / entryMid) * 100),
      netTarget2Pct: round2(((entryMid - target2) / entryMid) * 100),
      afterCostRrT1: 1.2,
      afterCostRrT2: 2.0,
      atr14,
      holdingHorizon,
      executionTrigger,
    };
  }

  const entryLow = tickRound(Math.max(swingLow20 + atr14 * 0.25, ltp - atr14 * 0.75));
  const entryHigh = tickRound(Math.min(ltp + atr14 * 0.2, ltp * 1.015));
  const entryMid = tickRound((entryLow + entryHigh) / 2);

  const rawStop = Math.min(swingLow20 - atr14 * 0.35, entryLow - atr14 * 1.35);
  const stopLoss = tickRound(Math.max(entryMid * 0.87, Math.min(entryLow * 0.97, rawStop)));
  const riskPerShare = Math.max(0.5, entryMid - stopLoss);
  const riskPct = round2((riskPerShare / entryMid) * 100);

  const structuralT1 = Math.min(entryMid * 1.25, Math.max(swingHigh20, entryMid + riskPerShare * 1.9));
  const intrinsicAnchor =
    intrinsicValue && intrinsicValue > entryMid * 1.08
      ? Math.min(intrinsicValue, entryMid * 1.42)
      : entryMid + riskPerShare * 3.1;
  const structuralT2 = Math.min(
    entryMid * 1.42,
    Math.max(resistance60 * 1.03, structuralT1 + riskPerShare * 1.1, intrinsicAnchor)
  );

  const target1 = tickRound(structuralT1);
  const target2 = tickRound(Math.min(entryMid * 1.45, Math.max(target1 + riskPerShare * 0.7, structuralT2)));

  const buy = calcNepseBuyCost(100, entryMid, 0.15);
  const c1 = calcNepseSellProceeds(100, target1, buy.total, 0.15, 0.075);
  const c2 = calcNepseSellProceeds(100, target2, buy.total, 0.15, 0.075);
  const stopCost = calcNepseSellProceeds(100, stopLoss, buy.total, 0.15, 0.075);

  const netLossPerShare = Math.max(0.5, Math.abs(stopCost.netProfit) / 100);
  const netGain1PerShare = Math.max(0, c1.netProfit / 100);
  const netGain2PerShare = Math.max(0, c2.netProfit / 100);
  const breakevenStop = tickRound(solvePriceForNetProceeds(100, buy.total, 0.075, buy.total));

  return {
    direction: 'long',
    entryLow,
    entryHigh,
    entryMid,
    stopLoss,
    riskPct,
    target1,
    target2,
    netTarget1Pct: round2((netGain1PerShare / entryMid) * 100),
    netTarget2Pct: round2((netGain2PerShare / entryMid) * 100),
    afterCostRrT1: round2(netGain1PerShare / netLossPerShare),
    afterCostRrT2: round2(netGain2PerShare / netLossPerShare),
    atr14,
    holdingHorizon,
    executionTrigger,
    stagedPlan: {
      tranche1Pct: 60,
      tranche1Zone: `Rs ${entryLow.toFixed(1)}–${entryMid.toFixed(1)}`,
      tranche2Pct: 40,
      tranche2Trigger: `Add on close/volume break above Rs ${entryHigh.toFixed(1)}`,
      scaleOutT1Pct: 50,
      trailingStopAfterT1: breakevenStop,
    },
  };
}

export function buildKnowledgeFusionAlphaSetups(params: {
  store: MarketStore;
  archive: Phase5ArchiveStore;
  floorSheetStore: FloorSheetStore;
  screenedRows: ScreenedCompanyRow[];
  marketDate?: string | null;
  lockInEvents: LockInEventRecord[];
  limit?: number;
}): KnowledgeFusionRadarResponse {
  const { store, archive, floorSheetStore, screenedRows, lockInEvents } = params;
  const limit = Math.max(8, Math.min(80, params.limit ?? 40));
  const dates = store.getDates();
  const marketDate = params.marketDate || dates[dates.length - 1] || null;
  const intelMap = loadCompanyIntelMap(store.dataDir);

  const fsDates = floorSheetStore.getAvailableDates();
  const latestFsDate = fsDates[fsDates.length - 1] || null;
  const fsBySymbol = new Map<string, NonNullable<KnowledgeFusionSetupCard['floorSheetSupport']>>();

  if (latestFsDate) {
    try {
      const fsCtx = buildFloorSheetSessionContext({
        floorSheetStore,
        marketStore: store,
        date: latestFsDate,
      });
      if (fsCtx) {
        for (const st of fsCtx.stocks) {
          fsBySymbol.set(st.symbol.toUpperCase(), {
            tradingDate: latestFsDate,
            nas: round1(st.metrics.nas),
            bsi: round1(st.metrics.bsi),
            smap: round1(st.metrics.smap),
            drs: round1(st.metrics.drs),
            aps: st.metrics.aps !== null ? round1(st.metrics.aps) : null,
            top5BuyerPct: round1(st.concentration.top5BuyerPct),
            top5SellerPct: round1(st.concentration.top5SellerPct),
            deltaTop5BuyerPctVsPrev:
              st.concentration.deltaTop5BuyerPctVsPrev !== null
                ? round1(st.concentration.deltaTop5BuyerPctVsPrev)
                : null,
            netTop5Cr: round2(st.netTop5FlowValue / 1e7),
            topBuyBrokers: st.topBuyBrokers.slice(0, 3).map((b) => ({
              brokerId: b.brokerId,
              sharePct: round1(b.sharePct),
              netValueCr: round2(b.netValue / 1e7),
            })),
            regimeLabel: st.concentration.concentrationFlag,
          });
        }
      }
    } catch {
      // Optional floor sheet overlay degrades cleanly
    }
  }

  const lockInBySymbol = new Map<string, LockInEventRecord>();
  for (const li of lockInEvents) {
    if (typeof li.daysRemaining === 'number' && li.daysRemaining >= 0 && li.daysRemaining <= 90) {
      const sym = li.symbol.toUpperCase();
      if (!lockInBySymbol.has(sym)) lockInBySymbol.set(sym, li);
    }
  }

  const candidateRows = screenedRows.filter(
    (r) => r.market.ltp !== null && r.market.ltp > 0 && r.market.liquidityTier !== 'Unavailable'
  );

  const setups: KnowledgeFusionSetupCard[] = [];
  const trapGuards: KnowledgeFusionSetupCard[] = [];

  for (const row of candidateRows) {
    const sym = row.symbol.toUpperCase();
    const km = row.keyMetrics;
    const stats = computePriceStructure(store, sym, marketDate);
    if (!stats || stats.avgTurnover20Cr < 0.05) continue;

    const fsInfo = fsBySymbol.get(sym) || null;
    const nearLock = lockInBySymbol.get(sym) || null;
    const intel = intelMap.get(sym) || null;
    const eq = km.earningsQuality;

    const news = archive.getCompanyNews(sym, 20);
    const actions = archive.getCompanyCorporateActions(sym);
    const stmts = archive.getCompanyFinancialStatements(sym);
    const facts = archive.getCompanyKnowledgeFacts(sym);
    const evidenceTotal = news.length + actions.length + stmts.length + facts.length;

    const { studies, summaries } =
      news.length + actions.length > 0
        ? computeCompanyHistoricalEventStudies({ symbol: sym, store, archive })
        : { studies: [], summaries: [] };

    const latestEvent = studies[0] || null;
    const matchingAgg = latestEvent
      ? summaries.find((s) => s.eventCategory === latestEvent.eventCategory) || null
      : summaries[0] || null;
    const h5Agg = matchingAgg?.byHorizon['5'] || null;
    const h10Agg = matchingAgg?.byHorizon['10'] || null;
    const bestEventEdge =
      latestEvent && (h5Agg?.completedSamples || 0) >= 1
        ? {
            eventTitle: latestEvent.title,
            eventDateAd: latestEvent.eventDateAd,
            meanExcess5dPct: h5Agg?.meanExcessPct ?? h10Agg?.meanExcessPct ?? null,
            winRate5dPct: h5Agg?.positiveFreqPct ?? h10Agg?.positiveFreqPct ?? null,
            completedSamples: Math.max(h5Agg?.completedSamples ?? 0, h10Agg?.completedSamples ?? 0),
          }
        : null;

    const latestEventAgeDays = latestEvent ? daysSince(latestEvent.eventDateAd, marketDate) : null;
    const hasRecentEvent = latestEventAgeDays !== null && latestEventAgeDays >= 0 && latestEventAgeDays <= 35;

    const opYoy = km.operatingProfitYoyPct;
    const epsVsQ4 = km.epsVsQ4Avg3yPct;
    const opVsQ4 = km.operatingProfitVsQ4Avg3yPct;
    const mosPct = km.marginOfSafetyPct;
    const roe = km.roePct;
    const isBfi = row.sectorGroup === 'Banking' || row.sectorGroup === 'Microfinance';

    const peCurrent = km.pe ?? intel?.peTtm ?? null;
    const pbCurrent = km.pb ?? intel?.pbRatio ?? null;
    const peAvg = intel?.peAvg3to5Yr ?? null;
    const pbAvg = intel?.pbAvg3to5Yr ?? null;
    const lockedPct = intel?.lockedPct ?? null;

    const valuationAnchor =
      peCurrent !== null || pbCurrent !== null || mosPct !== null || lockedPct !== null
        ? {
            peCurrent: peCurrent !== null ? round2(peCurrent) : null,
            peAvg3to5Yr: peAvg !== null ? round2(peAvg) : null,
            pbCurrent: pbCurrent !== null ? round2(pbCurrent) : null,
            pbAvg3to5Yr: pbAvg !== null ? round2(pbAvg) : null,
            marginOfSafetyPct: mosPct !== null ? round1(mosPct) : null,
            lockedPct: lockedPct !== null ? round1(lockedPct) : null,
          }
        : null;

    const archiveSnippets: KnowledgeFusionArchiveSnippet[] = [
      ...facts.slice(0, 2).map((f) => ({
        sourcePortal: 'Knowledge Extractor',
        date: null,
        title: f.statement.slice(0, 120),
        kind: 'Knowledge Fact' as const,
      })),
      ...actions.slice(0, 2).map((a) => ({
        sourcePortal: a.sourcePortal,
        date: a.announcedDateAd,
        title: a.headline.slice(0, 120),
        kind: 'Corporate Action' as const,
      })),
      ...news.slice(0, 3).map((n) => ({
        sourcePortal: n.sourcePortal,
        date: n.publishedDateAd,
        title: n.title.slice(0, 120),
        kind: 'News' as const,
      })),
      ...stmts.slice(0, 1).map((st) => ({
        sourcePortal: st.sourcePortal,
        date: st.publicationDate,
        title: `${st.periodLabel} (${st.statementScope} · ${st.extractionMethod})`,
        kind: 'Financial Statement' as const,
      })),
    ].slice(0, 4);

    const priceStructureContext = {
      support60: round1(stats.support60),
      swingLow20: round1(stats.swingLow20),
      swingHigh20: round1(stats.swingHigh20),
      resistance60: round1(stats.resistance60),
      rangePos60Pct: stats.rangePos60Pct,
      atrCompressionRatio: stats.atrCompressionRatio,
      ret5dPct: stats.ret5dPct,
      avgTurnover20Cr: stats.avgTurnover20Cr,
      upperCircuit: stats.upperCircuit,
      lowerCircuit: stats.lowerCircuit,
    };

    // ------------------------------------------------------------------
    // ARCHETYPE 6: One-Off & Dilution Trap Guard (Runs FIRST to block unsafe longs)
    // ------------------------------------------------------------------
    const hasOneOffCaution = Boolean(eq?.hasNonOperatingCaution);
    const isPriceStretched = (stats.ret5dPct ?? 0) >= 5.5 || stats.rangePos60Pct >= 80;
    const isExtremeNegativeMos = mosPct !== null && mosPct <= -100;
    const isDistributing = Boolean(fsInfo && fsInfo.drs >= 64 && (fsInfo.bsi <= -16 || fsInfo.top5SellerPct >= 55));
    const hasOcfDivergence =
      !isBfi && km.netProfitCr !== null && km.netProfitCr > 0 && km.ocfCr !== null && km.ocfCr < 0;
    const hasLockOverhang = Boolean(
      (nearLock && (nearLock.daysRemaining ?? 99) <= 45) ||
        (lockedPct !== null && lockedPct >= 55 && isPriceStretched)
    );

    if (
      hasOneOffCaution ||
      (hasOcfDivergence && (isPriceStretched || isExtremeNegativeMos)) ||
      hasLockOverhang ||
      (isDistributing && (stats.ret5dPct ?? 0) >= 3)
    ) {
      const reasons: string[] = [];
      if (hasOneOffCaution) {
        reasons.push(
          eq.cautionMessage ||
            'Net Profit jumped via non-operating/investment gains while Core Operating Profit lagged.'
        );
      }
      if (isExtremeNegativeMos && mosPct !== null) {
        reasons.push(`Trades far above composite fair value (MOS ${mosPct.toFixed(0)}%).`);
      }
      if (hasOcfDivergence) {
        reasons.push(
          `Net Profit (Rs ${km.netProfitCr?.toFixed(1)} Cr) not converting to OCF (Rs ${km.ocfCr?.toFixed(1)} Cr).`
        );
      }
      if (nearLock) {
        reasons.push(
          `${nearLock.shareholderCategory} lock-in unlocks in ${nearLock.daysRemaining}d (${nearLock.unlockDate}).`
        );
      } else if (lockedPct !== null && lockedPct >= 55) {
        reasons.push(`${lockedPct.toFixed(1)}% promoter/locked share overhang per NEPSE Alpha archive.`);
      }
      if (isDistributing && fsInfo) {
        reasons.push(
          `Floor Sheet hidden distribution (DRS ${fsInfo.drs}, Top-5 Sell ${fsInfo.top5SellerPct}%, BSI ${fsInfo.bsi}).`
        );
      }

      const guardScore = round1(
        clip(
          60 +
            (hasOneOffCaution ? 18 : 0) +
            (isExtremeNegativeMos ? 8 : 0) +
            (hasLockOverhang ? 10 : 0) +
            (isPriceStretched ? 6 : 0) +
            (isDistributing ? 10 : 0),
          58,
          97
        )
      );

      const trapProofs: KnowledgeFusionProofRail[] = [
        {
          domain: 'Operating Fundamentals',
          status: hasOneOffCaution || hasOcfDivergence || isExtremeNegativeMos ? 'Warning' : 'Supportive',
          summary: hasOneOffCaution
            ? eq.cautionTitle || 'Non-operating profit distortion flagged'
            : hasOcfDivergence
              ? `OCF Rs ${km.ocfCr?.toFixed(1) ?? 'N/A'} Cr vs NP Rs ${km.netProfitCr?.toFixed(1) ?? 'N/A'} Cr`
              : `Composite Margin of Safety ${mosPct !== null ? `${mosPct.toFixed(1)}%` : 'N/A'}`,
          metricDisplay:
            opYoy !== null
              ? `Op. Profit YoY ${opYoy >= 0 ? '+' : ''}${opYoy.toFixed(1)}%`
              : mosPct !== null
                ? `MOS ${mosPct.toFixed(0)}%`
                : 'Core Ops Check',
        },
        {
          domain: 'Knowledge Archive',
          status: hasLockOverhang ? 'Warning' : 'Supportive',
          summary: nearLock
            ? `Lock-in unlock in ${nearLock.daysRemaining}d may release supply`
            : lockedPct !== null && lockedPct >= 55
              ? `${lockedPct.toFixed(1)}% locked supply concentration tracked`
              : `${news.length} archived news · ${stmts.length} statements`,
          metricDisplay: `${evidenceTotal} Archived Docs`,
        },
        {
          domain: 'Price Structure',
          status: isPriceStretched ? 'Warning' : 'Supportive',
          summary: `60D Range Position ${stats.rangePos60Pct}% · 5D Move ${stats.ret5dPct !== null ? `${stats.ret5dPct >= 0 ? '+' : ''}${stats.ret5dPct}%` : 'N/A'}`,
          metricDisplay: `LTP Rs ${stats.ltp.toFixed(1)}`,
        },
        {
          domain: 'Smart Money & Events',
          status: isDistributing ? 'Warning' : 'Supportive',
          summary: fsInfo
            ? `Floor Sheet (${fsInfo.tradingDate}): DRS ${fsInfo.drs} · ${fsInfo.regimeLabel}`
            : 'Monitor turnover spikes near resistance',
          metricDisplay: fsInfo ? `DRS ${fsInfo.drs} · BSI ${fsInfo.bsi}` : `${studies.length} Events`,
        },
      ];

      const trapPlan = buildNepseTradePlan({
        direction: 'avoid_warning',
        stats,
        intrinsicValue: km.intrinsicValue,
        holdingHorizon: 'Capital Preservation Watch (1-4W)',
        executionTrigger:
          'Avoid chasing highs; wait for audited Core Operating Profit or post-supply absorption.',
      });

      trapGuards.push({
        setupId: `kf_trap_${sym}`,
        symbol: sym,
        companyName: row.companyName,
        sector: row.sector,
        sectorGroup: row.sectorGroup,
        archetype: 'One-Off & Dilution Trap Guard',
        actionBias: 'Trap Guard (Avoid Chase)',
        fusionScore: guardScore,
        confidencePct: 86,
        profitEdge: {
          estWinProbPct: 0,
          expectedValuePct: -round2(Math.max(1, trapPlan.riskPct)),
          cgtLongTermAlphaPct: 0,
        },
        ltp: stats.ltp,
        changePct: stats.changePct,
        date: marketDate,
        headlineThesis: reasons.slice(0, 2).join(' '),
        operatingProfitSafetyNote: hasOneOffCaution
          ? eq.cautionMessage || 'Focus strictly on Core Operating Profit before assigning a higher multiple.'
          : null,
        proofRails: trapProofs,
        tradePlan: trapPlan,
        priceStructureContext,
        invalidationRules: [
          'Trap guard clears only if next audited quarter shows genuine Core Operating Profit + positive OCF conversion.',
          'For distribution/lock-in overhang, wait until seller concentration normalizes below 45% on support.',
        ],
        historicalEventEdge: bestEventEdge,
        floorSheetSupport: fsInfo,
        valuationAnchor,
        archiveSnippets,
        archivedEvidenceCount: evidenceTotal,
        researchOnlyDisclaimer:
          'Research-only risk guard; NEPSE does not allow retail short-selling — use to protect existing capital.',
      });
      continue;
    }

    // ------------------------------------------------------------------
    // Evaluate 5 Cross-Archive Bullish Setups (Zero Non-Operating Caution)
    // ------------------------------------------------------------------
    let matchedArchetype: KnowledgeFusionSetupArchetype | null = null;
    let thesis = '';
    let horizon = 'Medium-Term Swing (3-10W)';
    let trigger = '';
    let baseBoost = 0;

    const topBrokerLabel = fsInfo?.topBuyBrokers[0]
      ? `#${fsInfo.topBuyBrokers[0].brokerId} (${fsInfo.topBuyBrokers[0].sharePct.toFixed(0)}%)`
      : 'Top-5 Brokers';

    const isMultiDayCampaign = Boolean(
      fsInfo &&
        fsInfo.aps !== null &&
        fsInfo.aps >= 62 &&
        fsInfo.nas >= 60 &&
        fsInfo.bsi >= 12 &&
        fsInfo.top5BuyerPct >= 52 &&
        stats.avgTurnover20Cr >= 0.2 &&
        stats.rangePos60Pct <= 75
    );

    const isStealthWhale = Boolean(
      fsInfo &&
        fsInfo.top5BuyerPct >= 54 &&
        (fsInfo.smap >= 62 || fsInfo.nas >= 62) &&
        fsInfo.bsi >= 10 &&
        stats.avgTurnover20Cr >= 0.2 &&
        (stats.changePct === null || (stats.changePct >= -2.8 && stats.changePct <= 1.8)) &&
        stats.rangePos60Pct <= 78
    );

    const isBrokerFlipSqueeze = Boolean(
      fsInfo &&
        stats.atrCompressionRatio !== null &&
        stats.atrCompressionRatio <= 0.84 &&
        stats.rangePos60Pct <= 78 &&
        ((fsInfo.deltaTop5BuyerPctVsPrev !== null && fsInfo.deltaTop5BuyerPctVsPrev >= 7 && fsInfo.bsi >= 8) ||
          (fsInfo.nas >= 64 && fsInfo.bsi >= 18))
    );

    const isBfiTurnaround = Boolean(
      isBfi &&
        ((km.nplQoqDeltaPct !== null && km.nplQoqDeltaPct <= -0.1) || (km.nplPct !== null && km.nplPct <= 2.2)) &&
        (km.carPct === null || km.carPct >= 11.2) &&
        ((roe ?? 0) >= 7.5 || (opYoy ?? 0) >= 5 || (km.eps ?? 0) >= 12) &&
        ((fsInfo && fsInfo.nas >= 56 && fsInfo.bsi >= 8) || stats.rangePos60Pct <= 74)
    );

    const isCausalEvent = Boolean(
      hasRecentEvent &&
        bestEventEdge &&
        (bestEventEdge.meanExcess5dPct ?? 0) > 0.5 &&
        (bestEventEdge.winRate5dPct ?? 0) >= 55 &&
        stats.rangePos60Pct <= 78
    );

    const hasMultipleDiscount = Boolean(
      (peCurrent !== null && peAvg !== null && peAvg > 0 && peCurrent <= peAvg * 0.85) ||
        (pbCurrent !== null && pbAvg !== null && pbAvg > 0 && pbCurrent <= pbAvg * 0.85)
    );

    const isCoreReRating = Boolean(
      ((mosPct !== null && mosPct >= 15) ||
        (hasMultipleDiscount && (roe ?? 0) >= 10) ||
        ((opYoy ?? 0) >= 12 || (opVsQ4 ?? 0) >= 8)) &&
        (epsVsQ4 === null || epsVsQ4 >= -2) &&
        stats.rangePos60Pct <= 72
    );

    if (isMultiDayCampaign && fsInfo) {
      matchedArchetype = 'Multi-Day Institutional Campaign';
      thesis = `Multi-session Floor Sheet accumulation confirmed: APS ${fsInfo.aps}, NAS ${fsInfo.nas}, BSI +${fsInfo.bsi} with ${fsInfo.top5BuyerPct}% Top-5 Buy concentration led by ${topBrokerLabel} inside ${stats.rangePos60Pct}% of 60D range.`;
      horizon = 'Multi-Session Campaign (2-8W)';
      trigger = `Stage 60% inside Rs ${(stats.ltp - stats.atr14 * 0.5).toFixed(1)}–${stats.ltp.toFixed(1)} and add 40% above Rs ${stats.swingHigh20.toFixed(1)} if APS holds >=60.`;
      baseBoost += 18;
    } else if (isStealthWhale && fsInfo) {
      matchedArchetype = 'Stealth Whale Absorption';
      thesis = `Floor Sheet divergence: ${topBrokerLabel} drove ${fsInfo.top5BuyerPct}% Top-5 Buy concentration (SMAP ${fsInfo.smap}, NAS ${fsInfo.nas}, BSI +${fsInfo.bsi}) while tape stayed muted (${stats.changePct !== null ? `${stats.changePct >= 0 ? '+' : ''}${stats.changePct.toFixed(2)}%` : 'flat'}) at ${stats.rangePos60Pct}% of 60D range.`;
      horizon = 'Smart-Money Breakout (2-6W)';
      trigger = `Enter inside Rs ${(stats.ltp - stats.atr14 * 0.5).toFixed(1)}–${stats.ltp.toFixed(1)} absorption band while Top-5 buyers hold >50% share.`;
      baseBoost += 16;
    } else if (isBrokerFlipSqueeze && fsInfo) {
      matchedArchetype = 'Broker Flip & Volatility Squeeze';
      thesis = `Coiled 10D/40D ATR volatility (${stats.atrCompressionRatio}x compression) paired with Floor Sheet sponsor shift (NAS ${fsInfo.nas}, BSI +${fsInfo.bsi}${fsInfo.deltaTop5BuyerPctVsPrev !== null ? `, Top-5 Buy ${fsInfo.deltaTop5BuyerPctVsPrev >= 0 ? '+' : ''}${fsInfo.deltaTop5BuyerPctVsPrev}pp` : ''}) led by ${topBrokerLabel}.`;
      horizon = 'Volatility Expansion (1-4W)';
      trigger = `Trigger on high-volume expansion above Rs ${stats.swingHigh20.toFixed(1)} or accumulate lower squeeze band Rs ${stats.ltp.toFixed(1)}.`;
      baseBoost += 15;
    } else if (isBfiTurnaround) {
      matchedArchetype = 'BFI Credit Turnaround';
      thesis = `BFI asset-quality setup: NPL ${km.nplPct?.toFixed(2) ?? 'healthy'}%${km.nplQoqDeltaPct !== null ? ` (${km.nplQoqDeltaPct >= 0 ? '+' : ''}${km.nplQoqDeltaPct.toFixed(2)}pp QoQ)` : ''}, ROE ${roe?.toFixed(1) ?? 'N/A'}%, P/B ${km.pb?.toFixed(2) ?? 'N/A'}x${fsInfo && fsInfo.bsi > 0 ? ` with Floor Sheet NAS ${fsInfo.nas} / BSI +${fsInfo.bsi}` : ` in ${stats.rangePos60Pct}% value zone`}.`;
      horizon = 'Position Swing (4-12W)';
      trigger = 'Accumulate near demand support; watch NRB CD-ratio & credit-cost normalization.';
      baseBoost += fsInfo && fsInfo.nas >= 60 ? 15 : 11;
    } else if (isCausalEvent && bestEventEdge) {
      matchedArchetype = 'Causal Event Drift';
      thesis = `Recent archived catalyst ("${bestEventEdge.eventTitle.slice(0, 72)}") backed by ${bestEventEdge.winRate5dPct?.toFixed(0)}% historical 5d post-event win rate (+${bestEventEdge.meanExcess5dPct?.toFixed(1)}% excess) while price sits at ${stats.rangePos60Pct}% of 60D range.`;
      horizon = 'Event Swing (5-20 Sessions)';
      trigger = `Enter inside Rs ${(stats.ltp - stats.atr14 * 0.5).toFixed(1)}–${stats.ltp.toFixed(1)} pullback zone with stop below Rs ${stats.swingLow20.toFixed(1)}.`;
      baseBoost += fsInfo && fsInfo.bsi > 0 ? 15 : 11;
    } else if (isCoreReRating) {
      matchedArchetype = 'Core Inflection & Discount Re-Rating';
      const anchorReason =
        mosPct !== null && mosPct >= 15
          ? `${mosPct.toFixed(1)}% Margin of Safety below intrinsic Rs ${km.intrinsicValue?.toFixed(0) ?? 'N/A'}`
          : hasMultipleDiscount && peCurrent && peAvg
            ? `P/E ${peCurrent.toFixed(1)}x vs ${peAvg.toFixed(1)}x 3-5Y historical norm`
            : `Core Operating Profit ${opYoy !== null ? `+${opYoy.toFixed(1)}% YoY` : `+${opVsQ4?.toFixed(1)}% vs 3Y Q4`}`;
      thesis = `Clean core fundamentals trading on discount re-rating: ${anchorReason} with ${roe !== null ? `${roe.toFixed(1)}% ROE` : 'verified operating quality'} at ${stats.rangePos60Pct}% 60D range positioning.`;
      horizon = 'Fundamental Re-Rating (1-6M)';
      trigger = 'Stage entries near demand support; hold through upcoming quarterly/dividend window.';
      baseBoost += 11;
    }

    if (!matchedArchetype) continue;

    const plan = buildNepseTradePlan({
      direction: 'long',
      stats,
      intrinsicValue: km.intrinsicValue,
      holdingHorizon: horizon,
      executionTrigger: trigger,
    });

    if (plan.afterCostRrT2 < 1.5) continue;

    const rawFusion =
      (row.scores.overallScore || 55) * 0.36 +
      Math.min(16, evidenceTotal * 0.85) +
      (fsInfo && fsInfo.nas >= 62 && fsInfo.bsi >= 15 ? 14 : fsInfo && fsInfo.bsi > 0 ? 7 : 0) +
      (bestEventEdge && (bestEventEdge.winRate5dPct ?? 0) >= 55 ? 8 : 0) +
      Math.min(10, plan.afterCostRrT2 * 2.8) +
      baseBoost * 0.65;
    const fusionScore = round1(clip(rawFusion, 50, 96));

    const proofRails: KnowledgeFusionProofRail[] = [
      {
        domain: 'Knowledge Archive',
        status: evidenceTotal >= 4 ? 'Confirmed' : 'Supportive',
        summary:
          facts[0]?.statement.slice(0, 95) ||
          actions[0]?.headline.slice(0, 95) ||
          news[0]?.title.slice(0, 95) ||
          `${stmts.length} financial ledger snapshot(s) · ${row.hasFundamentalData ? 'Vault verified' : 'Market tracked'}`,
        metricDisplay: `${news.length} News · ${stmts.length} Fin · ${actions.length} Act`,
      },
      {
        domain: 'Operating Fundamentals',
        status: (opYoy ?? 0) >= 10 || (opVsQ4 ?? 0) >= 8 || (roe ?? 0) >= 12 || (mosPct ?? 0) >= 15 ? 'Confirmed' : 'Supportive',
        summary: isBfi
          ? `NPL ${km.nplPct?.toFixed(2) ?? 'N/A'}%${km.nplQoqDeltaPct !== null ? ` (${km.nplQoqDeltaPct >= 0 ? '+' : ''}${km.nplQoqDeltaPct.toFixed(2)}pp QoQ)` : ''} · CAR ${km.carPct?.toFixed(1) ?? 'N/A'}%`
          : `Core Ops ${opYoy !== null ? `${opYoy >= 0 ? '+' : ''}${opYoy.toFixed(1)}% YoY` : 'Clean'} · vs 3Y Q4 ${opVsQ4 !== null ? `${opVsQ4 >= 0 ? '+' : ''}${opVsQ4.toFixed(1)}%` : 'Tracked'}`,
        metricDisplay:
          roe !== null
            ? `ROE ${roe.toFixed(1)}% · P/B ${km.pb?.toFixed(2) ?? 'N/A'}x`
            : `Score ${(row.scores.overallScore ?? 0).toFixed(0)}/100`,
      },
      {
        domain: 'Price Structure',
        status: stats.rangePos60Pct <= 50 || (stats.atrCompressionRatio ?? 1) <= 0.82 ? 'Confirmed' : 'Supportive',
        summary: `ATR14 Rs ${stats.atr14.toFixed(1)}${stats.atrCompressionRatio !== null ? ` (${stats.atrCompressionRatio}x 40D)` : ''} · Avg Turn Rs ${stats.avgTurnover20Cr.toFixed(2)} Cr`,
        metricDisplay: `Range ${stats.rangePos60Pct}% · R:R 1:${plan.afterCostRrT2.toFixed(1)}`,
      },
      {
        domain: 'Smart Money & Events',
        status:
          (fsInfo && fsInfo.nas >= 60 && fsInfo.bsi >= 12) || (bestEventEdge && (bestEventEdge.winRate5dPct ?? 0) >= 60)
            ? 'Confirmed'
            : 'Supportive',
        summary: fsInfo
          ? `Top-5 Buy ${fsInfo.top5BuyerPct}% (${topBrokerLabel}) · SMAP ${fsInfo.smap} · ${fsInfo.regimeLabel}`
          : bestEventEdge
            ? `Post-${latestEvent?.eventCategory || 'Event'} 5d excess: ${bestEventEdge.meanExcess5dPct?.toFixed(1) ?? 'N/A'}%`
            : `${studies.length} archived historical event(s)`,
        metricDisplay: fsInfo ? `NAS ${fsInfo.nas} · BSI +${fsInfo.bsi}` : `${studies.length} Events`,
      },
    ];

    const actionBias: KnowledgeFusionSetupCard['actionBias'] =
      fusionScore >= 66 && plan.afterCostRrT2 >= 1.9
        ? 'High-Conviction Setup'
        : stats.rangePos60Pct <= 60
          ? 'Tactical Setup'
          : 'Watch Breakout';

    const rawWinProb =
      48 +
      (fsInfo && fsInfo.aps !== null && fsInfo.aps >= 62 && fsInfo.nas >= 62
        ? 8
        : fsInfo && fsInfo.nas >= 60 && fsInfo.bsi >= 10
          ? 5
          : 0) +
      (bestEventEdge && (bestEventEdge.winRate5dPct ?? 0) >= 55
        ? Math.min(8, ((bestEventEdge.winRate5dPct ?? 55) - 50) * 0.25)
        : 0) +
      ((opYoy ?? 0) >= 10 || (mosPct ?? 0) >= 15 ? 5 : 0) +
      (stats.atrCompressionRatio !== null && stats.atrCompressionRatio <= 0.84 ? 4 : 0) +
      (plan.afterCostRrT2 >= 2.2 ? 3 : 0);
    const estWinProbPct = round1(clip(rawWinProb, 48, 76));
    const winDec = estWinProbPct / 100;
    const blendedNetRewardPct = plan.netTarget1Pct * 0.6 + plan.netTarget2Pct * 0.4;
    const expectedValuePct = round2(winDec * blendedNetRewardPct - (1 - winDec) * plan.riskPct);

    const baseBuy100 = calcNepseBuyCost(100, plan.entryMid, 0.15);
    const sellT2Lt = calcNepseSellProceeds(100, plan.target2, baseBuy100.total, 0.15, 0.05);
    const sellT2St = calcNepseSellProceeds(100, plan.target2, baseBuy100.total, 0.15, 0.075);
    const cgtLongTermAlphaPct = round2(
      Math.max(0, ((sellT2Lt.netProfit - sellT2St.netProfit) / 100 / plan.entryMid) * 100)
    );

    setups.push({
      setupId: `kf_${matchedArchetype.replace(/[^a-z0-9]/gi, '').toLowerCase()}_${sym}`,
      symbol: sym,
      companyName: row.companyName,
      sector: row.sector,
      sectorGroup: row.sectorGroup,
      archetype: matchedArchetype,
      actionBias,
      fusionScore,
      confidencePct: Math.round(
        clip(56 + Math.min(22, evidenceTotal * 1.3) + (fsInfo ? 12 : 0) + (studies.length >= 2 ? 6 : 0), 54, 95)
      ),
      profitEdge: {
        estWinProbPct,
        expectedValuePct,
        cgtLongTermAlphaPct,
      },
      ltp: stats.ltp,
      changePct: stats.changePct,
      date: marketDate,
      headlineThesis: thesis,
      operatingProfitSafetyNote:
        eq?.status === 'Core-Driven'
          ? 'Core Operating Profit verified as primary earnings driver (zero non-operating skew detected).'
          : null,
      proofRails,
      tradePlan: plan,
      priceStructureContext,
      invalidationRules: [
        `Daily close below stop loss Rs ${plan.stopLoss.toFixed(1)} (-${plan.riskPct.toFixed(1)}%) invalidates setup structure.`,
        fsInfo
          ? 'Monitor Floor Sheet next session: exit watchlist if BSI turns negative (<-15) with rising seller HHI.'
          : 'Re-evaluate if upcoming quarterly filing shows Core Operating Profit contraction.',
      ],
      historicalEventEdge: bestEventEdge,
      floorSheetSupport: fsInfo,
      valuationAnchor,
      archiveSnippets,
      archivedEvidenceCount: evidenceTotal,
      researchOnlyDisclaimer:
        'For institutional & educational research only — verify live market depth & brokerage liquidity before placing orders.',
    });
  }

  setups.sort((a, b) => {
    const scoreB = b.profitEdge.expectedValuePct * 3.5 + b.fusionScore * 0.6;
    const scoreA = a.profitEdge.expectedValuePct * 3.5 + a.fusionScore * 0.6;
    return scoreB - scoreA;
  });
  trapGuards.sort((a, b) => b.fusionScore - a.fusionScore);

  // Ensure balanced archetype diversity in top `limit` while keeping Expected-Value + Fusion Score order
  const limitedSetups = setups.slice(0, limit);
  const limitedTraps = trapGuards.slice(0, 15);
  const topExpectancySymbols = limitedSetups.slice(0, 3).map((s) => s.symbol);

  const archetypeCounts: Record<KnowledgeFusionSetupArchetype, number> = {
    'Multi-Day Institutional Campaign': 0,
    'Stealth Whale Absorption': 0,
    'Broker Flip & Volatility Squeeze': 0,
    'BFI Credit Turnaround': 0,
    'Causal Event Drift': 0,
    'Core Inflection & Discount Re-Rating': 0,
    'One-Off & Dilution Trap Guard': limitedTraps.length,
  };
  for (const s of limitedSetups) {
    archetypeCounts[s.archetype] = (archetypeCounts[s.archetype] || 0) + 1;
  }

  return {
    generatedAt: new Date().toISOString(),
    marketDate,
    floorSheetDate: latestFsDate,
    archiveTotals: archive.getDashboardCounts(),
    universeScanned: candidateRows.length,
    setups: limitedSetups,
    trapGuards: limitedTraps,
    topExpectancySymbols,
    archetypeCounts,
    disclaimer:
      'Knowledge-Fusion Alpha Setups synthesize permanent portal archives, Core Operating Profit ledgers, EOD OHLCV structure, and archived Floor Sheet flows strictly for research — never personalized investment advice.',
  };
}
