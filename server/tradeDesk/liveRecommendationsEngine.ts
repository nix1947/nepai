import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type { MasterScreenerResponse, MasterScreenerRow } from '../../src/types/fundamental.ts';
import type { LiveTerminalSnapshot } from '../../src/types/liveMarket.ts';
import type {
  ConsolidatedScoreBreakdown,
  DataFreshnessStatus,
  HistoricalPatternMatch,
  LiveRecommendationItem,
  RecommendationTabId,
  RsLeaderRow,
  ScannerHitItem,
  SectorRotationItem,
  SmartMoneyRadarItem,
  TradeDeskIntelligenceResponse,
} from '../../src/types/tradeDeskIntel.ts';
import { TradeDeskIntelRepository } from '../db/repositories/tradeDeskIntelRepository.ts';
import { buildNDayFloorsheetUniverse } from '../floorSheet/nDayFloorsheetEngine.ts';
import type { FloorSheetStore } from '../floorSheet/floorSheetStore.ts';
import {
  computeAfterCostRr,
  round2,
  roundToNepseTick,
} from '../live/nepseCostModel.ts';
import {
  calcEmaSeries,
  calcMacdSeries,
  calcVolatilityAndDryUp,
  calcWilderAdx,
  calcWilderRsiSeries,
} from '../live/technicalIndicators.ts';
import type { MarketStore } from '../marketStore.ts';
import { getNepseSector } from '../sectors.ts';
import { classifyConsolidatedBreakout } from './breakoutDetectionEngine.ts';
import { detectBullishBreakoutPatterns } from './patternBreakoutScanner.ts';
import type { BullishPatternCandidateRead } from '../../src/types/tradeDesk.ts';

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function determineDataFreshness(snap: LiveTerminalSnapshot | null): {
  freshness: DataFreshnessStatus;
  note: string;
} {
  if (!snap) {
    return {
      freshness: 'HISTORICAL_EOD',
      note: 'Using archived end-of-day NEPSE database (no live session active).',
    };
  }
  const dm = snap.summary.dataMode;
  if (dm === 'LIVE' && snap.summary.marketStatus === 'OPEN') {
    return {
      freshness: 'LIVE',
      note: `Live NEPSE market feed active as of ${snap.summary.observedAt}.`,
    };
  }
  if (dm === 'DELAYED' || dm === 'CACHED') {
    return {
      freshness: 'DELAYED',
      note: `Delayed / cached intraday snapshot (${snap.summary.marketStatus}, observed ${snap.summary.observedAt}). Not live tick-by-tick exchange stream.`,
    };
  }
  return {
    freshness: 'HISTORICAL_EOD',
    note: `Latest available End-of-Day / closed session data (${snap.summary.tradingDate}). Market is currently ${snap.summary.marketStatus}.`,
  };
}

export function buildTradeDeskIntelligence(params: {
  marketStore: MarketStore;
  floorSheetStore: FloorSheetStore;
  liveSnapshot: LiveTerminalSnapshot | null;
  masterScreener: MasterScreenerResponse;
  intelRepo?: TradeDeskIntelRepository;
  floorsheetWindowDays?: number;
  budgetNpr?: number;
}): TradeDeskIntelligenceResponse {
  const windowDays = clamp(Math.round(params.floorsheetWindowDays ?? 20), 5, 90);
  const budgetNpr = Math.max(25_000, Math.round(params.budgetNpr ?? 200_000));
  const snap = params.liveSnapshot;
  const allDates = params.marketStore.getDates();
  const latestEodDate = allDates[allDates.length - 1] ?? '';
  const tradingDate = snap?.summary.tradingDate || params.masterScreener.marketDate || latestEodDate;
  const latestDataTimestamp =
    snap?.summary.observedAt ||
    (tradingDate ? `${tradingDate}T15:00:00` : new Date().toISOString());
  const generatedAt = new Date().toISOString();

  const { freshness, note: dataFreshnessNote } = determineDataFreshness(snap);

  // Build historical bars map across last ~130 sessions (6 months) for bottom-base & trend-start detection
  const histDates = allDates.slice(-130);
  const barsBySym = new Map<string, AnalyzerBar[]>();
  const closeByDateEqualWeight: number[] = [];
  const equalWeightRetByDate = new Map<string, number>();

  for (const d of histDates) {
    const dayRows = params.marketStore.getDayPrices(d, false);
    let retSum = 0;
    let retCnt = 0;
    for (const r of dayRows) {
      if (r.close <= 0) continue;
      const sym = r.symbol.toUpperCase();
      let arr = barsBySym.get(sym);
      if (!arr) {
        arr = [];
        barsBySym.set(sym, arr);
      }
      arr.push({
        idx: arr.length,
        date: r.date,
        open: r.open > 0 ? r.open : r.close,
        high: r.high > 0 ? r.high : r.close,
        low: r.low > 0 ? r.low : r.close,
        close: r.close,
        volume: Math.max(0, r.volume || 0),
        turnover: Math.max(0, r.turnover || 0),
        trans: r.trans ?? 0,
        vwap: r.vwap ?? null,
        w52_high: r.w52_high ?? null,
        w52_low: r.w52_low ?? null,
        diff_pct: r.diff_pct ?? null,
        atr14: 0,
        isUpperCircuit: false,
        isLowerCircuit: false,
        possibleCorpActionGap: false,
        corpActionNote: null,
      });
      const rowChg =
        typeof r.diff_pct === 'number' && Number.isFinite(r.diff_pct)
          ? r.diff_pct
          : r.prev_close > 0
            ? ((r.close - r.prev_close) / r.prev_close) * 100
            : null;
      if (rowChg !== null && Number.isFinite(rowChg) && Math.abs(rowChg) <= 11) {
        retSum += rowChg;
        retCnt += 1;
      }
    }
    if (retCnt > 0) {
      const avgR = retSum / retCnt;
      closeByDateEqualWeight.push(avgR);
      equalWeightRetByDate.set(d, avgR);
    }
  }

  // Approximate 5D / 10D / 20D market benchmark return from equal-weight daily returns
  const nepse5dSlice = closeByDateEqualWeight.slice(-5);
  const nepse5dReturnPct =
    nepse5dSlice.length >= 3
      ? round2((nepse5dSlice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100)
      : null;
  const nepse10dSlice = closeByDateEqualWeight.slice(-10);
  const nepse10dReturnPct =
    nepse10dSlice.length >= 4
      ? round2((nepse10dSlice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100)
      : null;
  const nepse20dSlice = closeByDateEqualWeight.slice(-20);
  const nepse20dReturnPct =
    nepse20dSlice.length >= 5
      ? round2(
          (nepse20dSlice.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100
        )
      : null;

  // Map live/EOD quotes
  const masterMap = new Map<string, MasterScreenerRow>();
  for (const r of params.masterScreener.rows) {
    masterMap.set(r.symbol.toUpperCase(), r);
  }

  // N-Day floorsheet analytics
  const nDayFs = buildNDayFloorsheetUniverse({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    masterScreener: params.masterScreener,
    windowDays,
    endDate: tradingDate || undefined,
  });

  // Resolve prior signal snapshots against latest EOD / live bars
  if (params.intelRepo && tradingDate) {
    const latestQuotesForResolve = new Map<string, { close: number; high: number; low: number }>();
    if (snap && snap.stocks.length > 0) {
      for (const s of snap.stocks) {
        latestQuotesForResolve.set(s.symbol.toUpperCase(), {
          close: s.ltp,
          high: s.high || s.ltp,
          low: s.low || s.ltp,
        });
      }
    } else if (latestEodDate) {
      for (const r of params.marketStore.getDayPrices(latestEodDate, false)) {
        latestQuotesForResolve.set(r.symbol.toUpperCase(), {
          close: r.close,
          high: r.high || r.close,
          low: r.low || r.close,
        });
      }
    }
    params.intelRepo.resolveOpenSignalsAgainstQuotes(tradingDate, latestQuotesForResolve);
  }

  // Build universe of current quotes (prefer liveSnapshot, fallback to latest MarketStore day)
  interface RawQuote {
    symbol: string;
    companyName: string;
    sector: string;
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    changePct: number;
    volume: number;
    turnover: number;
    closePosPct: number;
    rvol20?: number;
    rto20?: number;
    avg20dVol?: number | null;
    avg20dTurn?: number | null;
  }

  const isNonEquitySecurity = (symbol: string, companyName: string): boolean =>
    /\b(Promoter|Debenture|Mutual Fund|Preference|Yojana|Bond|Rinpatra|Balanced Fund|Growth Fund|Growth Scheme|Investment Fund|Equity Fund|Hybrid Fund)\b/i.test(companyName) ||
    /^(?:[A-Z]{2,8}(?:20)?[89]\d(?:\/\d{2,4})?[A-Z/]*|[A-Z]{1,5}(?:MF|SY|EF|HF|BF|GF|SF|VF|GS|IF)\d+|C30MF|H8020|NMB50|RBBF40|LSH12)$|MF\d+$|DEB\d*$/i.test(symbol);

  const quoteUniverse: RawQuote[] = [];
  if (snap && snap.stocks.length > 0) {
    for (const s of snap.stocks) {
      if (s.ltp <= 0) continue;
      const sym = s.symbol.toUpperCase();
      const cname = s.companyName || sym;
      if (isNonEquitySecurity(sym, cname)) continue;
      quoteUniverse.push({
        symbol: sym,
        companyName: cname,
        sector: s.sector || getNepseSector(sym, cname),
        ltp: s.ltp,
        open: s.open || s.ltp,
        high: s.high || s.ltp,
        low: s.low || s.ltp,
        prevClose: s.prevClose || s.ltp,
        changePct: s.changePct,
        volume: s.volume,
        turnover: s.turnover,
        closePosPct: s.closePosPct,
        rvol20: s.rvol,
        rto20: s.rto,
        avg20dVol: s.avg20dVolume,
        avg20dTurn: s.avg20dTurnover,
      });
    }
  } else if (latestEodDate) {
    for (const r of params.marketStore.getDayPrices(latestEodDate, false)) {
      if (r.close <= 0) continue;
      const sym = r.symbol.toUpperCase();
      const cname = r.name || sym;
      if (isNonEquitySecurity(sym, cname)) continue;
      const range = Math.max(0.01, (r.high || r.close) - (r.low || r.close));
      const closePos = ((r.close - (r.low || r.close)) / range) * 100;
      quoteUniverse.push({
        symbol: sym,
        companyName: cname,
        sector: getNepseSector(sym, cname),
        ltp: r.ltp || r.close,
        open: r.open || r.close,
        high: r.high || r.close,
        low: r.low || r.close,
        prevClose: r.prev_close || r.close,
        changePct: r.diff_pct ?? 0,
        volume: r.volume,
        turnover: r.turnover,
        closePosPct: clamp(round2(closePos), 0, 100),
      });
    }
  }

  // First pass: sector 20D return and turnover for sector confirmation
  const sectorStats = new Map<
    string,
    {
      stocksCount: number;
      advancers: number;
      decliners: number;
      chgSum: number;
      ret20Sum: number;
      ret20Cnt: number;
      turnover: number;
      topSymbol: string | null;
      topTurn: number;
    }
  >();
  let totalMarketTurnover = 0;

  for (const q of quoteUniverse) {
    totalMarketTurnover += q.turnover;
    const bars = barsBySym.get(q.symbol) || [];
    let ret20: number | null = null;
    if (bars.length >= 21) {
      const c20 = bars[bars.length - 21].close;
      if (c20 > 0) ret20 = ((q.ltp - c20) / c20) * 100;
    }
    const sec = sectorStats.get(q.sector) ?? {
      stocksCount: 0,
      advancers: 0,
      decliners: 0,
      chgSum: 0,
      ret20Sum: 0,
      ret20Cnt: 0,
      turnover: 0,
      topSymbol: null,
      topTurn: 0,
    };
    sec.stocksCount += 1;
    if (q.changePct > 0) sec.advancers += 1;
    else if (q.changePct < 0) sec.decliners += 1;
    sec.chgSum += q.changePct;
    if (ret20 !== null) {
      sec.ret20Sum += ret20;
      sec.ret20Cnt += 1;
    }
    sec.turnover += q.turnover;
    if (q.turnover > sec.topTurn) {
      sec.topTurn = q.turnover;
      sec.topSymbol = q.symbol;
    }
    sectorStats.set(q.sector, sec);
  }

  const sectorAvg20dMap = new Map<string, number | null>();
  for (const [sec, s] of sectorStats.entries()) {
    sectorAvg20dMap.set(sec, s.ret20Cnt > 0 ? round2(s.ret20Sum / s.ret20Cnt) : null);
  }

  const snapSectorRotMap = new Map(
    (snap?.sectorRotations || []).map((sr) => [sr.sector, sr])
  );
  const sectorRotation: SectorRotationItem[] = Array.from(sectorStats.entries())
    .map(([sector, s]) => {
      const sr = snapSectorRotMap.get(sector);
      const avg20dReturnPct = sectorAvg20dMap.get(sector) ?? null;
      return {
        sector,
        stocksCount: s.stocksCount,
        advancers: s.advancers,
        decliners: s.decliners,
        avgChangePct: s.stocksCount > 0 ? round2(s.chgSum / s.stocksCount) : 0,
        avg20dReturnPct,
        turnoverCr: round2(s.turnover / 1e7),
        turnoverSharePct:
          totalMarketTurnover > 0 ? round2((s.turnover / totalMarketTurnover) * 100) : 0,
        shareDelta5dPct: sr ? round2(sr.shareDelta5dPct) : 0,
        rotationPhase:
          sr?.rotationPhase ??
          ((avg20dReturnPct ?? 0) > 1.5
            ? 'Rotating In (Leading)'
            : (avg20dReturnPct ?? 0) < -1.5
              ? 'Lagging'
              : 'Balanced'),
        topSymbol: s.topSymbol,
      };
    })
    .sort((a, b) => b.turnoverCr - a.turnoverCr);

  // Market regime
  const advancers = snap?.summary.advancers ?? quoteUniverse.filter((q) => q.changePct > 0).length;
  const decliners = snap?.summary.decliners ?? quoteUniverse.filter((q) => q.changePct < 0).length;
  const unchanged = Math.max(0, quoteUniverse.length - advancers - decliners);
  const nepseIdxVal = snap?.summary.nepseIndex?.currentValue ?? null;
  const nepseChgPct = snap?.summary.nepseIndex?.perChange ?? null;
  const marketRegimeLabel: 'Bullish' | 'Sideways' | 'Bearish' =
    (nepse20dReturnPct !== null && nepse20dReturnPct >= 2.0 && advancers >= decliners) ||
    (nepseChgPct !== null && nepseChgPct >= 0.7 && advancers > decliners)
      ? 'Bullish'
      : (nepse20dReturnPct !== null && nepse20dReturnPct <= -3.0) ||
          (decliners > advancers * 1.45 && (nepseChgPct ?? 0) < -0.5)
        ? 'Bearish'
        : 'Sideways';

  // Build scored items
  const allItems: LiveRecommendationItem[] = [];
  const patternMatches: HistoricalPatternMatch[] = [];
  const rsRows: RsLeaderRow[] = [];
  const preBreakoutScanner: ScannerHitItem[] = [];
  const volumeDryUpExpansionScanner: ScannerHitItem[] = [];
  const falseBreakoutTraps: ScannerHitItem[] = [];

  for (const q of quoteUniverse) {
    const bars = barsBySym.get(q.symbol) || [];
    const priorBars = bars.filter((b) => b.date < tradingDate);
    const effectiveBars =
      bars.length > 0 && bars[bars.length - 1].date === tradingDate
        ? bars
        : [
            ...priorBars,
            {
              idx: priorBars.length,
              date: tradingDate,
              open: q.open,
              high: q.high,
              low: q.low,
              close: q.ltp,
              volume: q.volume,
              turnover: q.turnover,
              trans: 0,
              vwap: q.ltp,
              w52_high: null,
              w52_low: null,
              diff_pct: q.changePct,
              atr14: 0,
              isUpperCircuit: false,
              isLowerCircuit: false,
              possibleCorpActionGap: false,
              corpActionNote: null,
            },
          ];

    // Historical baselines from priorBars
    const prior20 = priorBars.slice(-20);
    const prior60 = priorBars.slice(-60);
    const avg20dVol =
      q.avg20dVol ??
      (prior20.length >= 5
        ? prior20.reduce((s, b) => s + b.volume, 0) / prior20.length
        : null);
    const avg20dTurn =
      q.avg20dTurn ??
      (prior20.length >= 5
        ? prior20.reduce((s, b) => s + b.turnover, 0) / prior20.length
        : null);
    const rvol20 =
      q.rvol20 ?? (avg20dVol && avg20dVol > 0 ? round2(q.volume / avg20dVol) : 1);
    const rto20 =
      q.rto20 ?? (avg20dTurn && avg20dTurn > 0 ? round2(q.turnover / avg20dTurn) : rvol20);

    const prev20High = prior20.length >= 5 ? Math.max(...prior20.map((b) => b.high)) : null;
    const prev20Low = prior20.length >= 5 ? Math.min(...prior20.map((b) => b.low)) : null;
    const prev60High = prior60.length >= 25 ? Math.max(...prior60.map((b) => b.high)) : null;

    // Technicals
    const ema20Series = calcEmaSeries(effectiveBars, 20);
    const ema50Series = calcEmaSeries(effectiveBars, 50);
    const rsiSeries = calcWilderRsiSeries(effectiveBars, 14);
    const macdSeries = calcMacdSeries(effectiveBars, 12, 26, 9);
    const adxRes = calcWilderAdx(effectiveBars, 14);
    const volDryRes = calcVolatilityAndDryUp(effectiveBars);

    const ema20 = ema20Series.length > 0 ? ema20Series[ema20Series.length - 1].value : null;
    const ema50 = ema50Series.length > 0 ? ema50Series[ema50Series.length - 1].value : null;
    const rsi14 = rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1].value : null;
    const macdHist = macdSeries.length > 0 ? macdSeries[macdSeries.length - 1].histogram : null;

    const supportLevel =
      prev20Low && ema20
        ? roundToNepseTick(Math.max(prev20Low, Math.min(ema20, q.ltp * 0.96)))
        : prev20Low
          ? roundToNepseTick(prev20Low)
          : ema20
            ? roundToNepseTick(ema20 * 0.98)
            : roundToNepseTick(q.ltp * 0.95);
    const resistanceLevel = prev20High ? roundToNepseTick(prev20High) : null;

    // 5D, 10D, and 20D returns + RS vs NEPSE + Up/Down Volume & Upside Capture
    const ret5dPct =
      effectiveBars.length >= 6 && effectiveBars[effectiveBars.length - 6].close > 0
        ? round2(
            ((q.ltp - effectiveBars[effectiveBars.length - 6].close) /
              effectiveBars[effectiveBars.length - 6].close) *
              100
          )
        : null;
    const ret10dPct =
      effectiveBars.length >= 11 && effectiveBars[effectiveBars.length - 11].close > 0
        ? round2(
            ((q.ltp - effectiveBars[effectiveBars.length - 11].close) /
              effectiveBars[effectiveBars.length - 11].close) *
              100
          )
        : null;
    const ret20dPct =
      effectiveBars.length >= 21 && effectiveBars[effectiveBars.length - 21].close > 0
        ? round2(
            ((q.ltp - effectiveBars[effectiveBars.length - 21].close) /
              effectiveBars[effectiveBars.length - 21].close) *
              100
          )
        : null;
    const rsVsNepse5dPct =
      ret5dPct !== null && nepse5dReturnPct !== null
        ? round2(ret5dPct - nepse5dReturnPct)
        : ret5dPct;
    const rsVsNepse10dPct =
      ret10dPct !== null && nepse10dReturnPct !== null
        ? round2(ret10dPct - nepse10dReturnPct)
        : ret10dPct;
    const rsVsNepse20dPct =
      ret20dPct !== null && nepse20dReturnPct !== null
        ? round2(ret20dPct - nepse20dReturnPct)
        : ret20dPct;

    const effLast20 = effectiveBars.slice(-20);
    let upVol20 = 0;
    let downVol20 = 0;
    let absMoveSum20 = 0;
    for (let k = 0; k < effLast20.length; k++) {
      const b = effLast20[k];
      const prevBarClose = k > 0 ? effLast20[k - 1].close : (effectiveBars[effectiveBars.length - effLast20.length - 1]?.close ?? b.open);
      const bChg = b.diff_pct ?? (prevBarClose > 0 ? ((b.close - prevBarClose) / prevBarClose) * 100 : 0);
      if (bChg > 0.1) upVol20 += b.volume;
      else if (bChg < -0.1) downVol20 += b.volume;
      absMoveSum20 += Math.abs(bChg);
    }
    const effLast40 = effectiveBars.slice(-40);
    let upCapNepseSum = 0;
    let upCapSymSum = 0;
    let upCapDays = 0;
    for (let k = 0; k < effLast40.length; k++) {
      const b = effLast40[k];
      const prevBarClose = k > 0 ? effLast40[k - 1].close : (effectiveBars[effectiveBars.length - effLast40.length - 1]?.close ?? b.open);
      const bChg = b.diff_pct ?? (prevBarClose > 0 ? ((b.close - prevBarClose) / prevBarClose) * 100 : 0);
      const nepseDChg = equalWeightRetByDate.get(b.date) ?? (b.date === tradingDate ? nepseChgPct ?? 0 : 0);
      if (nepseDChg > 0.1) {
        upCapNepseSum += nepseDChg;
        upCapSymSum += bChg;
        upCapDays += 1;
      }
    }
    const upDownVol20Ratio = effLast20.length >= 8 ? round2(upVol20 / Math.max(1, downVol20)) : null;
    const avgAbsMove20 = effLast20.length > 0 ? absMoveSum20 / effLast20.length : 0;
    const upsideCaptureRatio =
      upCapDays >= 2 && upCapNepseSum > 0.2 ? round2(upCapSymSum / upCapNepseSum) : null;

    // Floorsheet N-day
    const fsIntel = nDayFs.bySymbol.get(q.symbol);
    const fsNasLatest = fsIntel?.latestNas ?? null;
    const fsNasAvg = fsIntel?.avgNas ?? null;
    const fsNetFlowCr = fsIntel?.netTop5FlowCr ?? null;
    const repeatedBuyersCount = fsIntel
      ? fsIntel.repeatedBuyers.filter((b) => b.netValueCr > 0).length
      : 0;
    const top3BuyerSharePct = fsIntel?.top3BuyerConcentrationPct ?? null;
    const top3SellerSharePct = fsIntel?.top3SellerConcentrationPct ?? null;
    const brokerAccumPrice = fsIntel?.brokerAccumWap ?? null;
    const brokerAccumSource = fsIntel?.brokerAccumSource ?? null;
    const distFromAccumPricePct =
      brokerAccumPrice && brokerAccumPrice > 0
        ? round2(((q.ltp - brokerAccumPrice) / brokerAccumPrice) * 100)
        : null;
    const stealthAccum = fsIntel?.preBreakoutAccumulation ?? false;
    const distWarn = fsIntel?.stealthDistributionWarning ?? false;

    // Multi-month Bottom Base Consolidation + Clustered Volume Ignition + Trend Start metrics
    const priorAll = effectiveBars.slice(0, -1);
    const baseWindow = priorAll.slice(-Math.min(60, Math.max(15, priorAll.length)));
    const macroBars = priorAll.slice(-130);
    const w52Lows = macroBars.map((b) => b.w52_low).filter((v): v is number => typeof v === 'number' && v > 0);
    const w52Highs = macroBars.map((b) => b.w52_high).filter((v): v is number => typeof v === 'number' && v > 0);
    const macroLow =
      macroBars.length >= 5
        ? Math.min(...macroBars.map((b) => b.low), ...(w52Lows.length > 0 ? [Math.min(...w52Lows)] : []))
        : null;
    const macroHigh =
      macroBars.length >= 5
        ? Math.max(...macroBars.map((b) => b.high), ...(w52Highs.length > 0 ? [Math.max(...w52Highs)] : []))
        : null;
    const preBreakoutAll = priorAll.length >= 14 ? priorAll.slice(0, -3) : priorAll;
    let quietBaseBars = preBreakoutAll.slice(-Math.min(20, preBreakoutAll.length));
    for (const candidateLen of [70, 50, 35, 25, 20]) {
      if (preBreakoutAll.length < candidateLen && candidateLen !== 20) continue;
      const cand = preBreakoutAll.slice(-Math.min(candidateLen, preBreakoutAll.length));
      if (cand.length < 5) continue;
      const cLo = Math.min(...cand.map((b) => b.low));
      const cHi = Math.max(...cand.map((b) => b.high));
      const cRng = cLo > 0 ? ((cHi - cLo) / cLo) * 100 : 999;
      if (cRng <= 24) {
        quietBaseBars = cand;
        break;
      }
    }
    const baseFloor = quietBaseBars.length >= 5 ? Math.min(...quietBaseBars.map((b) => b.low)) : null;
    const baseCeiling = quietBaseBars.length >= 5 ? Math.max(...quietBaseBars.map((b) => b.high)) : null;
    const baseBoxRangePct =
      baseFloor && baseCeiling && baseFloor > 0
        ? round2(((baseCeiling - baseFloor) / baseFloor) * 100)
        : null;
    const baseVolsSorted = quietBaseBars
      .map((b) => b.volume)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const baseMedianVol =
      baseVolsSorted.length > 0 ? baseVolsSorted[Math.floor(baseVolsSorted.length / 2)] : null;
    const recent3VolAvg =
      effectiveBars.slice(-3).reduce((s, b) => s + b.volume, 0) /
      Math.max(1, Math.min(3, effectiveBars.length));
    const volClusterSurgeRatio =
      baseMedianVol && baseMedianVol > 0
        ? round2(Math.max(q.volume, recent3VolAvg) / baseMedianVol)
        : null;
    const prevEma20 =
      ema20Series.length >= 6 ? ema20Series[ema20Series.length - 6].value : null;
    const ema20Rising = ema20 !== null && (prevEma20 === null || ema20 >= prevEma20 * 0.998);
    const isTrendStart =
      (ema20 === null || q.ltp >= ema20 * 0.992) &&
      ema20Rising &&
      (ema50 === null || ema20 === null || ema20 >= ema50 * 0.90 || q.ltp >= ema50 * 0.975);

    // Consolidated Breakout classification (including Support-Line & Bottom-Base Volume Breakouts)
    const sectorAvg20d = sectorAvg20dMap.get(q.sector) ?? null;
    const recent5Prior = prior20.slice(-5);
    const recentLow5d =
      recent5Prior.length > 0 ? Math.min(...recent5Prior.map((b) => b.low)) : null;
    const breakout = classifyConsolidatedBreakout({
      ltp: q.ltp,
      open: q.open,
      high: q.high,
      low: q.low,
      prevClose: q.prevClose,
      changePct: q.changePct,
      prev20High,
      prev20Low,
      prev60High,
      supportLevel,
      recentLow5d,
      rvol20,
      rto20,
      closePosPct: q.closePosPct,
      volatilityContractionRatio: volDryRes.volatilityContractionRatio,
      volumeDryUpThenExpand: volDryRes.volumeDryUpThenExpand,
      floorsheetNasAvg: fsNasAvg,
      floorsheetDistributionWarning: distWarn,
      nepse20dReturnPct,
      sectorAvg20dReturnPct: sectorAvg20d,
      macroLow,
      macroHigh,
      baseFloor,
      baseCeiling,
      baseBoxRangePct,
      volClusterSurgeRatio,
      isTrendStart,
    });

    // Fundamentals
    const mRow = masterMap.get(q.symbol);
    const fundHasData = Boolean(mRow?.hasFundamentalData);
    const fundScore = mRow ? clamp(Math.round(mRow.masterScore), 0, 100) : 45;
    const mosPct = mRow?.valuation.marginOfSafetyPct ?? null;
    const lockInOverhangFlag = Boolean(mRow?.fundamentals.lockInOverhangFlag);
    const regulatoryStanding = mRow?.fundamentals.regulatoryStanding ?? 'Normal';
    const nextQDir = mRow?.comingQuarterOutlook.direction ?? 'Neutral';
    const fundVerdict = mRow?.fundamentals.verdict ?? 'No Fundamental Data';

    // Score Breakdown (each subscore 0..100, weighted into Consolidated Opportunity Score)
    let techScore = 40;
    if (ema20 && q.ltp > ema20) techScore += 18;
    if (ema20 && ema50 && ema20 > ema50) techScore += 14;
    if (rsi14 !== null) {
      if (rsi14 >= 50 && rsi14 <= 68) techScore += 14;
      else if (rsi14 >= 42 && rsi14 < 50) techScore += 8;
      else if (rsi14 > 76) techScore -= 10;
    }
    if (macdHist !== null && macdHist > 0) techScore += 8;
    if (adxRes.adx14 !== null && adxRes.adx14 >= 22 && (adxRes.plusDi14 ?? 0) >= (adxRes.minusDi14 ?? 0)) {
      techScore += 8;
    }
    techScore = clamp(Math.round(techScore), 0, 100);

    const volTurnScore = clamp(
      Math.round(
        30 +
          Math.min(35, Math.max(0, (rvol20 - 0.8) * 28)) +
          Math.min(25, Math.max(0, (rto20 - 0.8) * 22)) +
          (q.closePosPct >= 65 ? 10 : 0)
      ),
      0,
      100
    );

    const fsScore = fsIntel ? fsIntel.accumulationScore : 48;

    const rsScore = clamp(
      Math.round(
        50 +
          (rsVsNepse20dPct !== null ? clamp(rsVsNepse20dPct * 2.4, -35, 35) : 0) +
          (ret5dPct !== null ? clamp(ret5dPct * 2.0, -15, 15) : 0)
      ),
      0,
      100
    );

    let riskPenalty = 0;
    const warnings: string[] = [];
    if (q.turnover < 1_000_000) {
      riskPenalty += 12;
      warnings.push(`Low session turnover (Rs ${(q.turnover / 1e5).toFixed(1)}L)`);
    } else if (q.turnover < 2_500_000) {
      riskPenalty += 5;
    }
    if (breakout.flags.failed) {
      riskPenalty += 18;
      warnings.push('Failed intraday breakout at resistance');
    }
    if (breakout.flags.distribution || distWarn) {
      riskPenalty += 16;
      warnings.push('Distribution / seller dominance detected');
    }
    if (lockInOverhangFlag) {
      riskPenalty += 10;
      warnings.push('Lock-in expiry overhang flagged');
    }
    if (regulatoryStanding === 'Alert') {
      riskPenalty += 14;
      warnings.push('Regulatory alert active');
    }
    if (fundVerdict === 'AVOID' || nextQDir === 'Blow Down') {
      riskPenalty += 12;
      warnings.push(`Fundamental / Qtr risk (${nextQDir})`);
    }
    if (rsi14 !== null && rsi14 >= 78) {
      riskPenalty += 7;
      warnings.push(`Overbought RSI (${rsi14.toFixed(0)})`);
    }
    riskPenalty = clamp(riskPenalty, 0, 30);

    const weightedRaw =
      techScore * 0.2 +
      breakout.breakoutScore * 0.22 +
      volTurnScore * 0.16 +
      fsScore * (fsIntel ? 0.18 : 0.08) +
      rsScore * 0.12 +
      fundScore * (fsIntel ? 0.12 : 0.22);

    const consolidatedScore = clamp(Math.round(weightedRaw - riskPenalty), 0, 100);

    const scores: ConsolidatedScoreBreakdown = {
      technicalTrendScore: techScore,
      breakoutScore: breakout.breakoutScore,
      volumeTurnoverScore: volTurnScore,
      floorsheetScore: fsScore,
      relativeStrengthScore: rsScore,
      fundamentalScore: fundScore,
      riskLiquidityPenalty: riskPenalty,
      consolidatedOpportunityScore: consolidatedScore,
    };

    // Trade plan (SL, entry zone, T1, T2, Net R:R after NEPSE brokerage + CGT)
    const idealEntry = roundToNepseTick(q.ltp);
    const atrStop = volDryRes.atr14 ? q.ltp - volDryRes.atr14 * 1.65 : q.ltp * 0.955;
    const rawSl = Math.max(q.ltp * 0.91, Math.min(q.ltp * 0.968, Math.max(supportLevel * 0.992, atrStop)));
    const stopLoss = roundToNepseTick(rawSl);
    const riskPerShare = Math.max(idealEntry * 0.025, idealEntry - stopLoss);
    const target1 = roundToNepseTick(idealEntry + riskPerShare * 2.1);
    const target2 = roundToNepseTick(idealEntry + riskPerShare * 3.4);
    const rrCheck = computeAfterCostRr({
      entryPrice: idealEntry,
      stopLoss,
      targetPrice: target1,
      sampleCapitalNpr: Math.max(10_000, budgetNpr * 0.2),
    });
    const allocCap = Math.min(budgetNpr * 0.25, 80_000);
    const suggestedShares = Math.max(10, Math.floor(allocCap / Math.max(1, idealEntry) / 10) * 10);

    // Determine independent matching tabs among all 11 tabs
    const matchingTabs: RecommendationTabId[] = [];
    const isRisky =
      breakout.flags.failed ||
      breakout.flags.distribution ||
      distWarn ||
      regulatoryStanding === 'Watch' ||
      String(regulatoryStanding) === 'Alert' ||
      fundVerdict === 'AVOID' ||
      nextQDir === 'Blow Down' ||
      (riskPenalty >= 18 && q.turnover < 1_000_000);

    const sec20Ret = sectorAvg20d ?? 0;
    const bullishPatterns = detectBullishBreakoutPatterns({
      symbol: q.symbol,
      bars: priorBars,
      ltp: q.ltp,
      prevClose: q.prevClose,
      open: q.open,
      high: q.high,
      low: q.low,
      volume: q.volume,
      turnoverCr: round2(q.turnover / 1e7),
      tradingDate,
      ema20,
      ema50,
      atr14: volDryRes.atr14,
      nas: fsNasAvg,
      cai: null,
      cdi: null,
      windowNetAccCr: fsNetFlowCr,
      sectorPositiveOrLeading: sec20Ret >= 0 || q.changePct >= 0.4,
      dumpAlertActive: breakout.flags.distribution || distWarn,
      sampleCapitalNpr: Math.max(10_000, budgetNpr * 0.2),
      rsVsNepse20dPct,
      rsVsNepse5dPct,
      upsideCaptureRatio,
    });

    const primaryPatternSetup: BullishPatternCandidateRead | null =
      bullishPatterns.primaryPattern === 'accum_explosive'
        ? bullishPatterns.accumExplosive
        : bullishPatterns.primaryPattern === 'downtrend_reversal'
          ? bullishPatterns.downtrendReversal
          : null;

    const sectorRs20 =
      sectorAvg20d !== null && nepse20dReturnPct !== null
        ? sectorAvg20d - nepse20dReturnPct
        : sectorAvg20d ?? 0;
    const coilAboveEma =
      ema20 !== null && q.ltp >= ema20 * 0.975 && q.ltp <= ema20 * 1.045;
    const alphaRaw =
      (ema20 !== null && ema50 !== null && ema20 > ema50 ? 20 : ema20 !== null && q.ltp >= ema20 ? 10 : 0) +
      (coilAboveEma ? 14 : ema20 !== null && q.ltp > ema20 * 1.045 ? 4 : 0) +
      clamp(((rsVsNepse20dPct ?? 0) * 1.5) + ((rsVsNepse5dPct ?? 0) * 1.2), -8, 24) +
      (upDownVol20Ratio !== null ? clamp((upDownVol20Ratio - 0.9) * 16, 0, 16) : 6) +
      (upsideCaptureRatio !== null ? clamp(upsideCaptureRatio * 10, 0, 18) : 8) +
      (sectorRs20 >= -0.5 ? clamp((sectorRs20 + 0.5) * 2, 2, 6) : 0) +
      (avgAbsMove20 <= 1.7 ? 4 : 0) +
      ((avg20dTurn ?? q.turnover) >= 10_000_000 ? 4 : 0) -
      (q.changePct > 4.2 ? 8 : 0) -
      (ema20 !== null && q.ltp > ema20 * 1.07 ? 10 : 0);
    const alphaOutperformerScore = clamp(Math.round(alphaRaw), 0, 100);

    if (isRisky) {
      matchingTabs.push('high_risk_avoid');
    } else {
      if (
        (ema20 === null || ema50 === null || ema20 > ema50) &&
        (ema20 === null || (q.ltp >= ema20 * 0.975 && q.ltp <= ema20 * 1.055)) &&
        (rsVsNepse20dPct ?? -99) >= 1.8 &&
        (rsVsNepse5dPct ?? 0) >= -0.6 &&
        (upDownVol20Ratio ?? 1.2) >= 1.15 &&
        sectorRs20 >= -0.5 &&
        q.changePct >= -2.2 &&
        q.changePct <= 3.5 &&
        q.turnover >= 1_500_000
      ) {
        matchingTabs.push('nepse_alpha_leaders');
      }
      if (
        bullishPatterns.accumExplosive &&
        bullishPatterns.accumExplosive.scores.compositeScore >= 50 &&
        bullishPatterns.accumExplosive.stage !== 'Extended' &&
        q.turnover >= 400_000
      ) {
        matchingTabs.push('accum_explosive');
      }
      if (
        bullishPatterns.downtrendReversal &&
        bullishPatterns.downtrendReversal.scores.compositeScore >= 50 &&
        bullishPatterns.downtrendReversal.stage !== 'Extended' &&
        q.turnover >= 400_000
      ) {
        matchingTabs.push('downtrend_reversal');
      }
      if (consolidatedScore >= 60 && q.turnover >= 1_500_000) {
        matchingTabs.push('top_picks');
      }
      if (
        (fsIntel && (fsIntel.preBreakoutAccumulation || (fsIntel.accumulationScore >= 62 && (fsIntel.priceChangeWindowPct ?? 0) <= 5))) ||
        (rvol20 >= 1.35 && q.changePct >= -1 && q.changePct <= 2.4 && q.closePosPct >= 55)
      ) {
        matchingTabs.push('early_accumulation');
      }
      if (breakout.flags.earlySetup && q.turnover >= 1_000_000) {
        matchingTabs.push('breakout_candidates');
      }
      if ((breakout.flags.strong || breakout.flags.confirmed) && q.turnover >= 1_500_000) {
        matchingTabs.push('confirmed_breakouts');
      }
      if (rvol20 >= 1.6 && rto20 >= 1.4 && q.turnover >= 1_500_000 && q.closePosPct >= 50) {
        matchingTabs.push('volume_surge');
      }
      if (
        fsIntel &&
        fsIntel.accumulationScore >= 60 &&
        fsIntel.avgNas >= 10 &&
        !fsIntel.stealthDistributionWarning
      ) {
        matchingTabs.push('floorsheet_intelligence');
      }
      if (
        rsScore >= 62 &&
        (rsVsNepse20dPct ?? 0) > 1.5 &&
        (ema20 === null || q.ltp >= ema20) &&
        q.turnover >= 1_500_000
      ) {
        matchingTabs.push('momentum_leaders');
      }
      if (
        (breakout.flags.bottomBaseTrendStart ||
          breakout.flags.supportBreakout ||
          (volDryRes.volatilityContractionRatio !== null &&
            volDryRes.volatilityContractionRatio <= 0.88) ||
          volDryRes.volumeDryUpThenExpand ||
          (breakout.consolidationRangePct !== null && breakout.consolidationRangePct <= 13)) &&
        q.changePct >= 0 &&
        q.turnover >= 1_000_000
      ) {
        matchingTabs.push('consolidation_breakouts');
      }
      if (
        ema20 !== null &&
        ema50 !== null &&
        ema20 > ema50 &&
        q.ltp >= ema50 &&
        Math.abs((q.ltp - ema20) / ema20) <= 0.032 &&
        q.closePosPct >= 52 &&
        (rsi14 === null || (rsi14 >= 42 && rsi14 <= 64))
      ) {
        matchingTabs.push('pullback_opportunities');
      }
      if (
        fundHasData &&
        fundScore >= 62 &&
        (mosPct === null || mosPct >= 5) &&
        !lockInOverhangFlag &&
        regulatoryStanding !== 'Alert'
      ) {
        matchingTabs.push('fundamentally_strong');
      }
    }

    const primaryTab: RecommendationTabId =
      matchingTabs[0] ?? (consolidatedScore >= 55 ? 'top_picks' : 'pullback_opportunities');

    const expParts: string[] = [];
    if (breakout.reasons[0]) expParts.push(breakout.reasons[0]);
    if (alphaOutperformerScore >= 65) {
      expParts.push(
        `NEPSE Alpha ${alphaOutperformerScore}/100${upDownVol20Ratio !== null ? ` (UDV ${upDownVol20Ratio.toFixed(2)}x` : ''}${upsideCaptureRatio !== null ? `, UpCap ${upsideCaptureRatio.toFixed(2)}x)` : upDownVol20Ratio !== null ? ')' : ''}`
      );
    }
    if (fsIntel && fsIntel.accumulationScore >= 58) {
      expParts.push(
        `Floorsheet ${fsIntel.sessionsPresent}D NAS ${fsIntel.avgNas.toFixed(1)}, ${repeatedBuyersCount} repeated net buyer(s)`
      );
    }
    if (rsVsNepse20dPct !== null) {
      expParts.push(
        `RS vs NEPSE 20D ${rsVsNepse20dPct >= 0 ? '+' : ''}${rsVsNepse20dPct.toFixed(1)}%`
      );
    }
    if (fundHasData) {
      expParts.push(
        `Fundamental ${fundScore}/100${mosPct !== null ? `, MOS ${mosPct >= 0 ? '+' : ''}${mosPct.toFixed(0)}%` : ''}`
      );
    }
    if (warnings.length > 0 && isRisky) {
      expParts.unshift(warnings[0]);
    }

    const item: LiveRecommendationItem = {
      symbol: q.symbol,
      companyName: q.companyName,
      sector: q.sector,
      ltp: q.ltp,
      prevClose: q.prevClose,
      changePct: round2(q.changePct),
      volume: q.volume,
      turnoverCr: round2(q.turnover / 1e7),
      avg20dVolume: avg20dVol ? Math.round(avg20dVol) : null,
      avg20dTurnoverCr: avg20dTurn ? round2(avg20dTurn / 1e7) : null,
      rvol20: round2(rvol20),
      rto20: round2(rto20),
      closePosPct: round2(q.closePosPct),
      breakoutClassification: breakout.classification,
      breakoutReasons: breakout.reasons,
      floorsheet: {
        sessionsAnalyzed: nDayFs.response.sessionsAnalyzed,
        nasLatest: fsNasLatest,
        nasNDayAvg: fsNasAvg,
        netFlowWindowCr: fsNetFlowCr,
        repeatedBuyersCount,
        top3BuyerSharePct,
        top3SellerSharePct,
        brokerAccumPrice,
        brokerAccumSource,
        distFromAccumPricePct,
        stealthAccumulation: stealthAccum,
        distributionWarning: distWarn,
        topAccumPctOfPaidUp: fsIntel?.topAccumPctOfPaidUp ?? null,
        topAccumPctOfFloat: fsIntel?.topAccumPctOfFloat ?? null,
        leadAccumBrokerId: fsIntel?.leadAccumBrokerId ?? null,
        leadAccumBrokerPctOfFloat: fsIntel?.leadAccumBrokerPctOfFloat ?? null,
        summaryNote:
          fsIntel?.explanation ??
          'No archived floorsheet session available for this symbol yet.',
      },
      technicals: {
        rsi14,
        macdHist,
        adx14: adxRes.adx14,
        adxTrendLabel: adxRes.trendStrengthLabel,
        atr14: volDryRes.atr14,
        atrPct: volDryRes.atrPct,
        volatilityContractionRatio: volDryRes.volatilityContractionRatio,
        ema20,
        ema50,
        supportLevel,
        resistanceLevel,
        rsVsNepse20dPct,
        rsVsNepse5dPct,
        rsVsNepse10dPct,
        upDownVol20Ratio,
        upsideCaptureRatio,
        alphaOutperformerScore,
      },
      fundamentals: {
        hasData: fundHasData,
        fundamentalScore: fundScore,
        verdict: fundVerdict,
        marginOfSafetyPct: mosPct,
        pe: mRow?.valuation.pe ?? null,
        roePct: mRow?.fundamentals.roePct ?? null,
        nextQuarterDirection: nextQDir,
        lockInOverhangFlag,
        regulatoryStanding,
      },
      scores,
      tradePlan: {
        entryZoneLow: roundToNepseTick(idealEntry * 0.99),
        entryZoneHigh: roundToNepseTick(idealEntry * 1.008),
        idealEntry,
        stopLoss,
        target1,
        target2,
        netAfterCostRr: rrCheck.netRr,
        suggestedShares,
        allocatedCapitalNpr: round2(suggestedShares * idealEntry),
      },
      matchingTabs,
      primaryTab,
      explanation: expParts.join(' · ') || 'Balanced multi-factor quantitative profile.',
      warnings,
      patternSetup: primaryPatternSetup,
      accumExplosiveSetup: bullishPatterns.accumExplosive,
      downtrendReversalSetup: bullishPatterns.downtrendReversal,
      signalGeneratedAt: generatedAt,
      latestDataTimestamp,
      dataFreshness: freshness,
    };

    allItems.push(item);

    // Populate scanners
    if (!isRisky && breakout.flags.earlySetup && q.turnover >= 1_000_000) {
      preBreakoutScanner.push({
        symbol: q.symbol,
        companyName: q.companyName,
        sector: q.sector,
        ltp: q.ltp,
        changePct: round2(q.changePct),
        rvol20: round2(rvol20),
        volatilityContractionRatio: volDryRes.volatilityContractionRatio,
        dryUpRatio: volDryRes.priorDryUpRatio,
        distTo20dHighPct: breakout.distTo20dHighPct,
        breakoutClassification: breakout.classification,
        consolidatedScore,
        reason: breakout.reasons.join(' · ') || 'Coiling near 20D resistance',
      });
    }

    if (!isRisky && volDryRes.volumeDryUpThenExpand && q.turnover >= 800_000) {
      volumeDryUpExpansionScanner.push({
        symbol: q.symbol,
        companyName: q.companyName,
        sector: q.sector,
        ltp: q.ltp,
        changePct: round2(q.changePct),
        rvol20: round2(rvol20),
        volatilityContractionRatio: volDryRes.volatilityContractionRatio,
        dryUpRatio: volDryRes.priorDryUpRatio,
        distTo20dHighPct: breakout.distTo20dHighPct,
        breakoutClassification: breakout.classification,
        consolidatedScore,
        reason: `Prior 3D volume dry-up (${volDryRes.priorDryUpRatio?.toFixed(2)}x) followed by ${rvol20.toFixed(2)}x expansion`,
      });
    }

    if (breakout.flags.failed || breakout.flags.distribution) {
      falseBreakoutTraps.push({
        symbol: q.symbol,
        companyName: q.companyName,
        sector: q.sector,
        ltp: q.ltp,
        changePct: round2(q.changePct),
        rvol20: round2(rvol20),
        volatilityContractionRatio: volDryRes.volatilityContractionRatio,
        dryUpRatio: volDryRes.priorDryUpRatio,
        distTo20dHighPct: breakout.distTo20dHighPct,
        breakoutClassification: breakout.classification,
        consolidatedScore,
        reason: breakout.reasons[0] || warnings[0] || 'Weak close on elevated volume',
      });
    }

    if (q.turnover >= 1_000_000 && ret20dPct !== null) {
      rsRows.push({
        symbol: q.symbol,
        companyName: q.companyName,
        sector: q.sector,
        ltp: q.ltp,
        ret5dPct,
        ret20dPct,
        rsVsNepse20dPct,
        rsVsNepse5dPct,
        upDownVol20Ratio,
        upsideCaptureRatio,
        alphaOutperformerScore,
        rvol20: round2(rvol20),
        consolidatedScore,
        rank: 0,
      });
    }

    // Historical 10D return-vector pattern match for top liquid names
    if (effectiveBars.length >= 45 && q.turnover >= 2_500_000 && patternMatches.length < 25) {
      const vecNow: number[] = [];
      for (let k = effectiveBars.length - 10; k < effectiveBars.length; k++) {
        const prevC = effectiveBars[k - 1]?.close || effectiveBars[k].open;
        vecNow.push(prevC > 0 ? (effectiveBars[k].close - prevC) / prevC : 0);
      }
      let bestSim = 0;
      let bestIdx = -1;
      for (let i = 11; i <= effectiveBars.length - 22; i++) {
        const vecHist: number[] = [];
        for (let k = i - 9; k <= i; k++) {
          const prevC = effectiveBars[k - 1]?.close || effectiveBars[k].open;
          vecHist.push(prevC > 0 ? (effectiveBars[k].close - prevC) / prevC : 0);
        }
        const sim = cosineSimilarity(vecNow, vecHist);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = i;
        }
      }
      if (bestSim >= 0.78 && bestIdx !== -1) {
        const endC = effectiveBars[bestIdx].close;
        const c5 = effectiveBars[bestIdx + 5]?.close;
        const c10 = effectiveBars[bestIdx + 10]?.close;
        const ret5 = c5 && endC > 0 ? round2(((c5 - endC) / endC) * 100) : null;
        const ret10 = c10 && endC > 0 ? round2(((c10 - endC) / endC) * 100) : null;
        patternMatches.push({
          symbol: q.symbol,
          currentWindowEnd: effectiveBars[effectiveBars.length - 1].date,
          matchedStartDate: effectiveBars[bestIdx - 9].date,
          matchedEndDate: effectiveBars[bestIdx].date,
          similarityScore: Math.round(bestSim * 100),
          subsequent5dReturnPct: ret5,
          subsequent10dReturnPct: ret10,
          summary: `10D price structure ${(bestSim * 100).toFixed(0)}% similar to ${effectiveBars[bestIdx - 9].date}–${effectiveBars[bestIdx].date} (${ret5 !== null ? `next 5D ${ret5 >= 0 ? '+' : ''}${ret5.toFixed(1)}%` : 'n/a'}).`,
        });
      }
    }
  }

  // Sort and assign all 11 tabs cleanly (top_picks strictly prioritizes high-probability leading-sector consolidation breakouts near 2–3% above broker accum)
  const leadingSectorNames = new Set(
    sectorRotation
      .filter((s) => (s.avg20dReturnPct ?? 0) >= 0 || s.avgChangePct >= 0.2)
      .slice(0, 4)
      .map((s) => s.sector)
  );
  const sniperRankBoost = (x: LiveRecommendationItem): number => {
    const accumSweetSpot =
      x.floorsheet.distFromAccumPricePct !== null &&
      x.floorsheet.distFromAccumPricePct >= 1.5 &&
      x.floorsheet.distFromAccumPricePct <= 3.5
        ? 14
        : x.floorsheet.distFromAccumPricePct !== null &&
            x.floorsheet.distFromAccumPricePct >= 0.5 &&
            x.floorsheet.distFromAccumPricePct <= 4.5
          ? 7
          : 0;
    const leadSec = leadingSectorNames.has(x.sector) ? 6 : 0;
    const tightVolBo =
      (x.breakoutClassification === 'Strong Breakout' ||
        x.breakoutClassification === 'Breakout Confirmation') &&
      x.rvol20 >= 1.35
        ? 8
        : 0;
    const bottomTrendBoost = x.breakoutReasons.some((r) => r.includes('Bottom base trend-start'))
      ? 10
      : 0;
    return x.scores.consolidatedOpportunityScore + accumSweetSpot + leadSec + tightVolBo + bottomTrendBoost;
  };

  const tabs: Record<RecommendationTabId, LiveRecommendationItem[]> = {
    top_picks: allItems
      .filter((x) => x.matchingTabs.includes('top_picks'))
      .sort((a, b) => sniperRankBoost(b) - sniperRankBoost(a))
      .slice(0, 15),
    nepse_alpha_leaders: allItems
      .filter((x) => x.matchingTabs.includes('nepse_alpha_leaders'))
      .sort(
        (a, b) =>
          (b.technicals.alphaOutperformerScore ?? 0) - (a.technicals.alphaOutperformerScore ?? 0) ||
          (b.technicals.rsVsNepse20dPct ?? -99) - (a.technicals.rsVsNepse20dPct ?? -99)
      )
      .slice(0, 25),
    early_accumulation: allItems
      .filter((x) => x.matchingTabs.includes('early_accumulation'))
      .sort(
        (a, b) =>
          b.scores.floorsheetScore +
          b.rvol20 * 10 -
          (a.scores.floorsheetScore + a.rvol20 * 10)
      )
      .slice(0, 25),
    breakout_candidates: allItems
      .filter((x) => x.matchingTabs.includes('breakout_candidates'))
      .sort((a, b) => b.scores.breakoutScore - a.scores.breakoutScore)
      .slice(0, 25),
    confirmed_breakouts: allItems
      .filter((x) => x.matchingTabs.includes('confirmed_breakouts'))
      .sort(
        (a, b) =>
          b.scores.breakoutScore +
          b.rvol20 * 8 -
          (a.scores.breakoutScore + a.rvol20 * 8)
      )
      .slice(0, 25),
    volume_surge: allItems
      .filter((x) => x.matchingTabs.includes('volume_surge'))
      .sort((a, b) => b.rvol20 - a.rvol20 || b.rto20 - a.rto20)
      .slice(0, 25),
    floorsheet_intelligence: allItems
      .filter((x) => x.matchingTabs.includes('floorsheet_intelligence'))
      .sort((a, b) => b.scores.floorsheetScore - a.scores.floorsheetScore)
      .slice(0, 25),
    momentum_leaders: allItems
      .filter((x) => x.matchingTabs.includes('momentum_leaders'))
      .sort(
        (a, b) =>
          (b.technicals.rsVsNepse20dPct ?? -99) - (a.technicals.rsVsNepse20dPct ?? -99)
      )
      .slice(0, 25),
    consolidation_breakouts: allItems
      .filter((x) => x.matchingTabs.includes('consolidation_breakouts'))
      .sort((a, b) => b.scores.breakoutScore - a.scores.breakoutScore)
      .slice(0, 25),
    pullback_opportunities: allItems
      .filter((x) => x.matchingTabs.includes('pullback_opportunities'))
      .sort(
        (a, b) =>
          b.scores.technicalTrendScore +
          b.scores.fundamentalScore -
          (a.scores.technicalTrendScore + a.scores.fundamentalScore)
      )
      .slice(0, 25),
    fundamentally_strong: allItems
      .filter((x) => x.matchingTabs.includes('fundamentally_strong'))
      .sort((a, b) => b.scores.fundamentalScore - a.scores.fundamentalScore)
      .slice(0, 25),
    high_risk_avoid: allItems
      .filter((x) => x.matchingTabs.includes('high_risk_avoid'))
      .sort((a, b) => b.scores.riskLiquidityPenalty - a.scores.riskLiquidityPenalty)
      .slice(0, 25),
    accum_explosive: allItems
      .filter((x) => x.matchingTabs.includes('accum_explosive') && x.accumExplosiveSetup)
      .sort((a, b) => {
        const pa = a.accumExplosiveSetup!;
        const pb = b.accumExplosiveSetup!;
        return (
          (pb.isPreSurge ? 1 : 0) - (pa.isPreSurge ? 1 : 0) ||
          pb.scores.compositeScore - pa.scores.compositeScore ||
          pb.scores.breakoutPotential - pa.scores.breakoutPotential
        );
      })
      .slice(0, 25),
    downtrend_reversal: allItems
      .filter((x) => x.matchingTabs.includes('downtrend_reversal') && x.downtrendReversalSetup)
      .sort((a, b) => {
        const pa = a.downtrendReversalSetup!;
        const pb = b.downtrendReversalSetup!;
        return (
          (pb.isPreSurge ? 1 : 0) - (pa.isPreSurge ? 1 : 0) ||
          pb.scores.compositeScore - pa.scores.compositeScore ||
          pb.scores.breakoutPotential - pa.scores.breakoutPotential
        );
      })
      .slice(0, 25),
  };

  const allRanked = [...allItems]
    .filter((x) => !x.matchingTabs.includes('high_risk_avoid'))
    .sort((a, b) => b.scores.consolidatedOpportunityScore - a.scores.consolidatedOpportunityScore)
    .slice(0, 60);

  // Smart money radar combining top N-day accumulation & distribution alerts
  const smartMoneyRadar: SmartMoneyRadarItem[] = [
    ...nDayFs.response.topAccumulation.slice(0, 12).map((s) => ({
      symbol: s.symbol,
      companyName: s.companyName,
      sector: s.sector,
      ltp: s.ltp,
      changePct: s.priceChangeWindowPct ?? 0,
      nasWindowAvg: s.avgNas,
      netFlowWindowCr: s.netTop5FlowCr,
      repeatedBuyersCount: s.repeatedBuyers.filter((b) => b.netValueCr > 0).length,
      top3BuyerSharePct: s.top3BuyerConcentrationPct,
      avgBuyPriceShiftPct: s.avgBuyPriceShiftPct,
      priceChangeWindowPct: s.priceChangeWindowPct,
      convictionScore: s.accumulationScore,
      signalLabel: (s.preBreakoutAccumulation
        ? 'Pre-Breakout Absorption'
        : 'Persistent Broker Accumulation') as SmartMoneyRadarItem['signalLabel'],
      topBrokers: s.repeatedBuyers.slice(0, 3).map((b) => ({
        brokerId: b.brokerId,
        netValueCr: b.netValueCr,
        buyDays: b.buyDays,
        sharePct: b.sharePct,
      })),
      explanation: s.explanation,
    })),
    ...nDayFs.response.stealthDistributionAlerts.slice(0, 6).map((s) => ({
      symbol: s.symbol,
      companyName: s.companyName,
      sector: s.sector,
      ltp: s.ltp,
      changePct: s.priceChangeWindowPct ?? 0,
      nasWindowAvg: s.avgNas,
      netFlowWindowCr: s.netTop5FlowCr,
      repeatedBuyersCount: s.repeatedBuyers.filter((b) => b.netValueCr > 0).length,
      top3BuyerSharePct: s.top3BuyerConcentrationPct,
      avgBuyPriceShiftPct: s.avgBuyPriceShiftPct,
      priceChangeWindowPct: s.priceChangeWindowPct,
      convictionScore: s.distributionScore,
      signalLabel: 'Stealth Distribution Risk' as const,
      topBrokers: s.repeatedBuyers.slice(0, 3).map((b) => ({
        brokerId: b.brokerId,
        netValueCr: b.netValueCr,
        buyDays: b.buyDays,
        sharePct: b.sharePct,
      })),
      explanation: s.explanation,
    })),
  ];

  rsRows.sort((a, b) => (b.rsVsNepse20dPct ?? -99) - (a.rsVsNepse20dPct ?? -99));
  const rsLeaderboard = rsRows.slice(0, 20).map((r, idx) => ({ ...r, rank: idx + 1 }));

  preBreakoutScanner.sort((a, b) => b.consolidatedScore - a.consolidatedScore);
  volumeDryUpExpansionScanner.sort((a, b) => b.rvol20 - a.rvol20);
  falseBreakoutTraps.sort((a, b) => b.rvol20 - a.rvol20);
  patternMatches.sort((a, b) => b.similarityScore - a.similarityScore);

  // Persist recommendation snapshots into SQLite & read effectiveness summary
  if (params.intelRepo && tradingDate) {
    params.intelRepo.logRecommendationSnapshots(
      tradingDate,
      latestDataTimestamp,
      freshness,
      tabs
    );
  }
  const signalEffectiveness = params.intelRepo
    ? params.intelRepo.getSignalEffectivenessSummary()
    : {
        totalSnapshotsLogged: 0,
        pendingCount: 0,
        approvedOrTradedCount: 0,
        rejectedOrSkippedCount: 0,
        resolvedCount: 0,
        minSampleForWinRate: 5,
        winRatePct: null,
        avgNetReturnPct: null,
        validationStatus: 'insufficient_history' as const,
        validationNote: 'Signal ledger repository not attached.',
        byTab: [],
      };

  return {
    generatedAt,
    tradingDate,
    latestDataTimestamp,
    dataFreshness: freshness,
    dataFreshnessNote,
    marketRegime: {
      label: marketRegimeLabel,
      nepseIndexValue: nepseIdxVal,
      nepseChangePct: nepseChgPct,
      nepse20dReturnPct,
      advancers,
      decliners,
      unchanged,
      totalTurnoverCr: round2(totalMarketTurnover / 1e7),
      marketSummary: `${marketRegimeLabel} regime: ${advancers} advancers vs ${decliners} decliners · Total turnover Rs ${(totalMarketTurnover / 1e7).toFixed(2)} Cr${nepse20dReturnPct !== null ? ` · 20D benchmark ${nepse20dReturnPct >= 0 ? '+' : ''}${nepse20dReturnPct.toFixed(1)}%` : ''}.`,
    },
    floorsheetCoverage: {
      requestedDays: windowDays,
      availableSessions: nDayFs.response.sessionsAnalyzed,
      datesUsed: nDayFs.response.datesUsed,
      coverageNote: nDayFs.response.dataCoverageNote,
    },
    tabs,
    allRanked,
    smartMoneyRadar,
    preBreakoutScanner: preBreakoutScanner.slice(0, 18),
    volumeDryUpExpansionScanner: volumeDryUpExpansionScanner.slice(0, 18),
    falseBreakoutTraps: falseBreakoutTraps.slice(0, 15),
    rsLeaderboard,
    sectorRotation: sectorRotation.slice(0, 12),
    patternMatches: patternMatches.slice(0, 14),
    signalEffectiveness,
  };
}
