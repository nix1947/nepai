import fs from 'fs';
import path from 'path';
import type {
  MarketMemoryArchetypeStat,
  MarketMemoryResponse,
  PatternDnaAnalogue,
  PatternDnaHorizonStat,
  PatternDnaMatchResult,
  Phase2StockAnalysisRow,
} from '../../src/types/phase2.ts';
import type { MarketStore } from '../marketStore.ts';
import { loadOrderedFloorSheetSessions } from './floorSheetAnalytics.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';
import { buildPhase2StockUniverse } from './phase2ConfigAndMetrics.ts';

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val =
    sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return round2(val);
}

interface PatternFeatureVec {
  date: string;
  symbol: string;
  nas: number;
  bsi: number;
  bci: number;
  drs: number;
  continuousAccum5: number;
  priceReturn5d: number;
  volRatio20d: number;
  closePosPct: number;
  regime: 'Bullish' | 'Neutral' | 'Bearish';
}

const PATTERN_DNA_DISCLAIMER =
  'Pattern DNA measures historical floor-sheet & price-volume similarity using strictly prior trading sessions. High similarity never guarantees future returns and can break down during liquidity shocks or macro shifts.';

function getMarketRegimeOnDate(
  marketStore: MarketStore,
  date: string
): 'Bullish' | 'Neutral' | 'Bearish' {
  if (!marketStore.hasDate(date)) return 'Neutral';
  const rows = marketStore.getDayPrices(date, true);
  if (rows.length === 0) return 'Neutral';
  const adv = rows.filter((r) => r.diff > 0).length;
  const dec = rows.filter((r) => r.diff < 0).length;
  const ratio = adv / Math.max(adv + dec, 1);
  if (ratio >= 0.56) return 'Bullish';
  if (ratio <= 0.44) return 'Bearish';
  return 'Neutral';
}

function buildFeatureArchive(
  floorSheetStore: FloorSheetStore,
  marketStore: MarketStore,
  upToDate: string,
  maxSessions = 60
): PatternFeatureVec[] {
  const loaded = loadOrderedFloorSheetSessions({
    floorSheetStore,
    marketStore,
    targetDate: upToDate,
    maxSessions,
  });
  if (!loaded || loaded.sessions.length === 0) return [];

  const marketWindow = marketStore.repo.getRecentWindowPrices(
    upToDate,
    maxSessions + 30,
    false
  );
  const equityWindow = marketStore.repo.getRecentWindowPrices(
    upToDate,
    maxSessions + 5,
    true
  );

  const features: PatternFeatureVec[] = [];
  const rollingNasBySym = new Map<string, number[]>();

  for (const sess of loaded.sessions) {
    const eqRows = equityWindow.byDate.get(sess.tradingDate) ?? [];
    let regime: 'Bullish' | 'Neutral' | 'Bearish' = 'Neutral';
    if (eqRows.length > 0) {
      const adv = eqRows.filter((r) => r.diff > 0).length;
      const dec = eqRows.filter((r) => r.diff < 0).length;
      const ratio = adv / Math.max(adv + dec, 1);
      if (ratio >= 0.56) regime = 'Bullish';
      else if (ratio <= 0.44) regime = 'Bearish';
    }

    for (const stock of sess.stocks) {
      const nasArr = rollingNasBySym.get(stock.symbol) ?? [];
      nasArr.push(stock.metrics.nas);
      if (nasArr.length > 5) nasArr.shift();
      rollingNasBySym.set(stock.symbol, nasArr);
      const continuousAccum5 = nasArr.reduce((a, b) => a + b, 0) / nasArr.length;

      const fullSymHist = marketWindow.bySymbol.get(stock.symbol) ?? [];
      const hist = fullSymHist.filter((r) => r.date <= sess.tradingDate).slice(-22);
      const last = hist[hist.length - 1];
      const base5 = hist.length >= 6 ? hist[hist.length - 6] : hist[0];
      const priceReturn5d =
        last && base5 && base5.close > 0
          ? ((last.close - base5.close) / base5.close) * 100
          : stock.changePct ?? 0;
      const prior20 = hist.slice(0, -1).slice(-20);
      const avgVol =
        prior20.length > 0
          ? prior20.reduce((s, r) => s + r.volume, 0) / prior20.length
          : stock.totalQty;
      const volRatio20d = avgVol > 0 ? stock.totalQty / avgVol : 1;
      const closePosPct =
        last && last.high > last.low
          ? clip(((last.close - last.low) / (last.high - last.low)) * 100, 0, 100)
          : 50;

      features.push({
        date: sess.tradingDate,
        symbol: stock.symbol,
        nas: stock.metrics.nas,
        bsi: stock.metrics.bsi,
        bci: stock.metrics.bci,
        drs: stock.metrics.drs,
        continuousAccum5: round1(continuousAccum5),
        priceReturn5d: round2(priceReturn5d),
        volRatio20d: round2(volRatio20d),
        closePosPct: round1(closePosPct),
        regime,
      });
    }
  }
  return features;
}

function computeSimilarity(a: PatternFeatureVec, b: PatternFeatureVec): number {
  const dNas = Math.abs(a.nas - b.nas) / 100;
  const dBsi = Math.abs(a.bsi - b.bsi) / 200;
  const dBci = Math.abs(a.bci - b.bci) / 100;
  const dDrs = Math.abs(a.drs - b.drs) / 100;
  const dCai = Math.abs(a.continuousAccum5 - b.continuousAccum5) / 100;
  const dRet = Math.abs(clip(a.priceReturn5d, -25, 25) - clip(b.priceReturn5d, -25, 25)) / 50;
  const dVol = Math.abs(clip(a.volRatio20d, 0.2, 5) - clip(b.volRatio20d, 0.2, 5)) / 4.8;
  const dClose = Math.abs(a.closePosPct - b.closePosPct) / 100;
  const regimePenalty = a.regime === b.regime ? 0 : 0.08;

  const dist =
    0.22 * dNas +
    0.16 * dBsi +
    0.12 * dBci +
    0.14 * dDrs +
    0.14 * dCai +
    0.09 * dRet +
    0.07 * dVol +
    0.06 * dClose +
    regimePenalty;

  return round1(clip((1 - dist) * 100, 0, 100));
}

function measureForwardWindow(params: {
  marketStore: MarketStore;
  symbol: string;
  entryDate: string;
  horizonDays: number;
  maxObservableDate: string;
  allMarketDates: string[];
  histCache?: Map<string, ReturnType<MarketStore['getSymbolHistory']>>;
}): { retPct: number; mfePct: number; maePct: number } | null {
  const { marketStore, symbol, entryDate, horizonDays, maxObservableDate, allMarketDates, histCache } = params;
  const idx = allMarketDates.indexOf(entryDate);
  if (idx === -1 || idx + horizonDays >= allMarketDates.length) return null;

  const endDate = allMarketDates[idx + horizonDays];
  if (endDate > maxObservableDate) return null;

  let fullHist = histCache?.get(symbol);
  if (!fullHist) {
    fullHist = marketStore.getSymbolHistory(symbol, maxObservableDate);
    histCache?.set(symbol, fullHist);
  }
  const entryRow = fullHist.find((r) => r.date === entryDate);
  if (!entryRow || entryRow.close <= 0) return null;

  const exitRow = fullHist.find((r) => r.date === endDate);
  if (!exitRow || exitRow.close <= 0) return null;

  let maxHigh = entryRow.close;
  let minLow = entryRow.close;
  for (const r of fullHist) {
    if (r.date > entryDate && r.date <= endDate) {
      if (r.high > 0) maxHigh = Math.max(maxHigh, r.high);
      if (r.low > 0) minLow = Math.min(minLow, r.low);
    }
  }

  return {
    retPct: round2(((exitRow.close - entryRow.close) / entryRow.close) * 100),
    mfePct: round2(((maxHigh - entryRow.close) / entryRow.close) * 100),
    maePct: round2(((minLow - entryRow.close) / entryRow.close) * 100),
  };
}

export function evaluatePatternDnaForStock(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  symbol: string;
  targetDate?: string;
  featureArchive?: PatternFeatureVec[];
}): PatternDnaMatchResult | null {
  const sym = params.symbol.trim().toUpperCase();
  const availableDates = params.floorSheetStore.getAvailableDates();
  if (availableDates.length === 0) return null;

  const tradingDate =
    params.targetDate && availableDates.includes(params.targetDate)
      ? params.targetDate
      : availableDates[availableDates.length - 1];

  const archive =
    params.featureArchive ?? buildFeatureArchive(params.floorSheetStore, params.marketStore, tradingDate, 60);

  const currentVec = archive.find((v) => v.date === tradingDate && v.symbol === sym);
  if (!currentVec) return null;

  const allMarketDates = params.marketStore.getDates();

  // Strictly causal: match ONLY strictly earlier dates (< tradingDate)
  const scoredMatches: Array<{
    vec: PatternFeatureVec;
    similarityPct: number;
    fwd1: { retPct: number; mfePct: number; maePct: number } | null;
    fwd3: { retPct: number; mfePct: number; maePct: number } | null;
    fwd5: { retPct: number; mfePct: number; maePct: number } | null;
    fwd10: { retPct: number; mfePct: number; maePct: number } | null;
    fwd20: { retPct: number; mfePct: number; maePct: number } | null;
  }> = [];

  const histCache = new Map<string, ReturnType<MarketStore['getSymbolHistory']>>();
  for (const cand of archive) {
    if (cand.date >= tradingDate) continue;
    const sim = computeSimilarity(currentVec, cand);
    if (sim < 58) continue;
    scoredMatches.push({
      vec: cand,
      similarityPct: sim,
      fwd1: measureForwardWindow({ marketStore: params.marketStore, symbol: cand.symbol, entryDate: cand.date, horizonDays: 1, maxObservableDate: tradingDate, allMarketDates, histCache }),
      fwd3: measureForwardWindow({ marketStore: params.marketStore, symbol: cand.symbol, entryDate: cand.date, horizonDays: 3, maxObservableDate: tradingDate, allMarketDates, histCache }),
      fwd5: measureForwardWindow({ marketStore: params.marketStore, symbol: cand.symbol, entryDate: cand.date, horizonDays: 5, maxObservableDate: tradingDate, allMarketDates, histCache }),
      fwd10: measureForwardWindow({ marketStore: params.marketStore, symbol: cand.symbol, entryDate: cand.date, horizonDays: 10, maxObservableDate: tradingDate, allMarketDates, histCache }),
      fwd20: measureForwardWindow({ marketStore: params.marketStore, symbol: cand.symbol, entryDate: cand.date, horizonDays: 20, maxObservableDate: tradingDate, allMarketDates, histCache }),
    });
  }

  scoredMatches.sort((a, b) => b.similarityPct - a.similarityPct);
  const comparable = scoredMatches.slice(0, 60);

  const horizonsList: Array<1 | 3 | 5 | 10 | 20> = [1, 3, 5, 10, 20];
  const horizons: PatternDnaHorizonStat[] = horizonsList.map((h) => {
    const obs = comparable
      .map((m) =>
        h === 1 ? m.fwd1 : h === 3 ? m.fwd3 : h === 5 ? m.fwd5 : h === 10 ? m.fwd10 : m.fwd20
      )
      .filter((x): x is { retPct: number; mfePct: number; maePct: number } => x !== null);

    if (obs.length === 0) {
      return {
        horizonDays: h,
        sampleCount: 0,
        medianReturnPct: null,
        positiveOutcomeFreqPct: null,
        mfePct: null,
        maePct: null,
        historicalDrawdownPct: null,
      };
    }

    const rets = obs.map((o) => o.retPct);
    const mfes = obs.map((o) => o.mfePct);
    const maes = obs.map((o) => o.maePct);
    return {
      horizonDays: h,
      sampleCount: obs.length,
      medianReturnPct: median(rets),
      positiveOutcomeFreqPct: round1((rets.filter((r) => r > 0).length / obs.length) * 100),
      mfePct: median(mfes),
      maePct: median(maes),
      historicalDrawdownPct: round2(Math.min(...maes)),
    };
  });

  // Chronological train / validation OOS split on 5D matches
  const chrono5 = [...comparable]
    .filter((m) => m.fwd5 !== null)
    .sort((a, b) => a.vec.date.localeCompare(b.vec.date));
  const splitIdx = Math.floor(chrono5.length * 0.6);
  const trainSamples = splitIdx;
  const valSlice = chrono5.slice(splitIdx);
  const validationSamples = valSlice.length;
  const validationHitRate5dPct =
    validationSamples > 0
      ? round1((valSlice.filter((m) => m.fwd5!.retPct > 0).length / validationSamples) * 100)
      : null;
  const validationMedian5dPct =
    validationSamples > 0 ? median(valSlice.map((m) => m.fwd5!.retPct)) : null;

  const avgSim =
    comparable.length > 0
      ? round1(comparable.reduce((s, m) => s + m.similarityPct, 0) / comparable.length)
      : 0;

  const confidenceLabel: PatternDnaMatchResult['confidenceLabel'] =
    comparable.length >= 20 && (horizons[2]?.sampleCount ?? 0) >= 12
      ? 'High Sample'
      : comparable.length >= 6 && (horizons[2]?.sampleCount ?? 0) >= 4
        ? 'Moderate Sample'
        : 'Low Sample / Limited History';

  const limitations: string[] = [];
  if (availableDates.length < 10) {
    limitations.push(
      `Only ${availableDates.length} archived floor-sheet session(s) exist so far; expanding daily collections increases historical comparable depth.`
    );
  }
  if ((horizons[2]?.sampleCount ?? 0) < 5) {
    limitations.push(
      `Few comparable patterns have reached a full 5-session forward window by ${tradingDate}.`
    );
  }
  if (currentVec.regime === 'Bearish') {
    limitations.push('Current market breadth regime is Bearish; historical bullish analogs carry higher failure risk.');
  }

  const topAnalogues: PatternDnaAnalogue[] = comparable.slice(0, 10).map((m) => ({
    date: m.vec.date,
    symbol: m.vec.symbol,
    similarityPct: m.similarityPct,
    regime: m.vec.regime,
    nas: m.vec.nas,
    bsi: m.vec.bsi,
    fwd5dReturnPct: m.fwd5?.retPct ?? null,
    fwd10dReturnPct: m.fwd10?.retPct ?? null,
  }));

  return {
    symbol: sym,
    tradingDate,
    comparableObservationsCount: comparable.length,
    patternSimilarityPct: avgSim,
    confidenceLabel,
    outOfSampleValidation: {
      trainSamples,
      validationSamples,
      validationHitRate5dPct,
      validationMedian5dPct,
    },
    horizons,
    topAnalogues,
    limitations,
    disclaimer: PATTERN_DNA_DISCLAIMER,
  };
}

export function attachPatternDnaSummaries(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  stocks: Phase2StockAnalysisRow[];
  tradingDate: string;
}): void {
  if (params.floorSheetStore.getAvailableDates().length < 2) return;
  const archive = buildFeatureArchive(
    params.floorSheetStore,
    params.marketStore,
    params.tradingDate,
    50
  );
  for (const s of params.stocks.slice(0, 80)) {
    const dna = evaluatePatternDnaForStock({
      floorSheetStore: params.floorSheetStore,
      marketStore: params.marketStore,
      symbol: s.symbol,
      targetDate: params.tradingDate,
      featureArchive: archive,
    });
    if (dna && dna.comparableObservationsCount > 0) {
      s.patternMatchCount = dna.comparableObservationsCount;
      s.patternMedian5dPct = dna.horizons.find((h) => h.horizonDays === 5)?.medianReturnPct ?? null;
      if (
        dna.comparableObservationsCount >= 3 &&
        dna.patternSimilarityPct >= 68 &&
        !s.matchedCategories.includes('Pattern Match')
      ) {
        s.matchedCategories.push('Pattern Match');
      }
    }
  }
}

// ================================================================ Module 12: Market Memory Engine

interface StoredMemorySnapshot {
  id: string;
  date: string;
  symbol: string;
  archetype: string;
  isBearishWarning: boolean;
  score: number;
  nas: number;
  drs: number;
  bsi: number;
  entryClose: number | null;
  fwd5dReturnPct: number | null;
  fwd10dReturnPct: number | null;
  fwd20dReturnPct: number | null;
  evaluatedOutcome: 'Hit' | 'Failed / False Positive' | 'Pending Horizon';
  failureReason: string | null;
}

interface StoredMemoryFile {
  version: 1;
  updatedAt: string;
  snapshots: StoredMemorySnapshot[];
}

const ARCHETYPE_LIST = [
  'Continuous Accumulation',
  'Supply Absorption',
  'Early Breakout Coil',
  'Broker Rotation Buy',
  'Seller Exhaustion',
  'Distribution Warning',
];

function classifyStockArchetypes(row: Phase2StockAnalysisRow): Array<{
  archetype: string;
  score: number;
  isBearishWarning: boolean;
}> {
  const out: Array<{ archetype: string; score: number; isBearishWarning: boolean }> = [];
  if (row.metrics12.continuousAccumIndex >= 60) {
    out.push({
      archetype: 'Continuous Accumulation',
      score: row.metrics12.continuousAccumIndex,
      isBearishWarning: false,
    });
  }
  if (row.absorption.genuineAbsorption && row.metrics12.supplyAbsorptionIndex >= 62) {
    out.push({
      archetype: 'Supply Absorption',
      score: row.metrics12.supplyAbsorptionIndex,
      isBearishWarning: false,
    });
  }
  if (row.earlyBreakoutStage === 'Breakout Ready' || row.metrics12.breakoutReadinessScore >= 65) {
    out.push({
      archetype: 'Early Breakout Coil',
      score: row.metrics12.breakoutReadinessScore,
      isBearishWarning: false,
    });
  }
  if (row.metrics12.brokerRotationIndex >= 62 && row.sessionSummary.metrics.bsi > 0) {
    out.push({
      archetype: 'Broker Rotation Buy',
      score: row.metrics12.brokerRotationIndex,
      isBearishWarning: false,
    });
  }
  if (row.metrics12.sellerExhaustionIndex >= 62) {
    out.push({
      archetype: 'Seller Exhaustion',
      score: row.metrics12.sellerExhaustionIndex,
      isBearishWarning: false,
    });
  }
  if (row.dumpAlert.active || row.metrics12.dumpProbabilityScore >= 65) {
    out.push({
      archetype: 'Distribution Warning',
      score: row.metrics12.dumpProbabilityScore,
      isBearishWarning: true,
    });
  }
  return out;
}

export class MarketMemoryEngine {
  private readonly floorSheetStore: FloorSheetStore;
  private readonly filePath: string;

  constructor(floorSheetStore: FloorSheetStore) {
    this.floorSheetStore = floorSheetStore;
    const root = path.resolve(floorSheetStore.floorSheetDir);
    const resolved = path.resolve(root, 'market-memory.json');
    if (!resolved.startsWith(root + path.sep)) {
      throw new Error('Market Memory path traversal rejected.');
    }
    this.filePath = resolved;
  }

  private loadFile(): StoredMemoryFile {
    const fromDb = this.floorSheetStore.repo.getMarketMemory<StoredMemoryFile>('default');
    if (fromDb && Array.isArray(fromDb.snapshots)) {
      return fromDb;
    }
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, updatedAt: new Date().toISOString(), snapshots: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as StoredMemoryFile;
      if (!parsed || !Array.isArray(parsed.snapshots)) {
        return { version: 1, updatedAt: new Date().toISOString(), snapshots: [] };
      }
      this.floorSheetStore.repo.saveMarketMemory(parsed, 'default');
      return parsed;
    } catch {
      return { version: 1, updatedAt: new Date().toISOString(), snapshots: [] };
    }
  }

  private saveFile(data: StoredMemoryFile): void {
    this.floorSheetStore.repo.saveMarketMemory(data, 'default');
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  /**
   * Records pattern feature snapshots across available archived trading dates (idempotent by date::symbol::archetype)
   * and evaluates realized 5D / 10D / 20D outcomes strictly after those trading dates occur in MarketStore.
   */
  public syncAndEvaluate(marketStore: MarketStore, targetDate?: string): MarketMemoryResponse {
    const file = this.loadFile();
    const byId = new Map(file.snapshots.map((s) => [s.id, s]));

    const fsDates = this.floorSheetStore.getAvailableDates();
    const upToDate =
      targetDate && fsDates.includes(targetDate)
        ? targetDate
        : fsDates[fsDates.length - 1] ?? null;

    // Record snapshots for latest dates that aren't archived into memory yet
    if (upToDate) {
      const evalDates = fsDates.filter((d) => d <= upToDate).slice(-20);
      for (const d of evalDates) {
        const alreadyDateCount = file.snapshots.filter((s) => s.date === d).length;
        if (alreadyDateCount > 0 && d !== upToDate) continue;

        const uni = buildPhase2StockUniverse({
          floorSheetStore: this.floorSheetStore,
          marketStore,
          date: d,
        });
        if (!uni) continue;

        for (const stock of uni.stocks) {
          if (stock.totalValue < uni.config.minTurnoverNpr) continue;
          const tags = classifyStockArchetypes(stock);
          for (const t of tags) {
            const id = `${d}::${stock.symbol}::${t.archetype}`;
            if (byId.has(id)) continue;
            const snap: StoredMemorySnapshot = {
              id,
              date: d,
              symbol: stock.symbol,
              archetype: t.archetype,
              isBearishWarning: t.isBearishWarning,
              score: t.score,
              nas: stock.sessionSummary.metrics.nas,
              drs: stock.sessionSummary.metrics.drs,
              bsi: stock.sessionSummary.metrics.bsi,
              entryClose: stock.ltp,
              fwd5dReturnPct: null,
              fwd10dReturnPct: null,
              fwd20dReturnPct: null,
              evaluatedOutcome: 'Pending Horizon',
              failureReason: null,
            };
            byId.set(id, snap);
            file.snapshots.push(snap);
          }
        }
      }
    }

    // Measure realized forward outcomes across MarketStore using shared history cache
    const allMarketDates = marketStore.getDates();
    const latestMarketDate = allMarketDates[allMarketDates.length - 1] ?? '';
    const histCache = new Map<string, ReturnType<MarketStore['getSymbolHistory']>>();

    for (const snap of file.snapshots) {
      if (!snap.entryClose || snap.entryClose <= 0) {
        const symRows = histCache.get(snap.symbol) ?? marketStore.getSymbolHistory(snap.symbol, latestMarketDate || snap.date);
        histCache.set(snap.symbol, symRows);
        const row = symRows.find((r) => r.date === snap.date);
        if (row && row.close > 0) snap.entryClose = row.close;
      }
      if (!snap.entryClose || snap.entryClose <= 0 || !latestMarketDate) continue;

      const f5 = measureForwardWindow({
        marketStore,
        symbol: snap.symbol,
        entryDate: snap.date,
        horizonDays: 5,
        maxObservableDate: latestMarketDate,
        allMarketDates,
        histCache,
      });
      const f10 = measureForwardWindow({
        marketStore,
        symbol: snap.symbol,
        entryDate: snap.date,
        horizonDays: 10,
        maxObservableDate: latestMarketDate,
        allMarketDates,
        histCache,
      });
      const f20 = measureForwardWindow({
        marketStore,
        symbol: snap.symbol,
        entryDate: snap.date,
        horizonDays: 20,
        maxObservableDate: latestMarketDate,
        allMarketDates,
        histCache,
      });

      if (f5) {
        snap.fwd5dReturnPct = f5.retPct;
        if (snap.isBearishWarning) {
          snap.evaluatedOutcome = f5.retPct <= -0.5 ? 'Hit' : 'Failed / False Positive';
          snap.failureReason =
            snap.evaluatedOutcome === 'Failed / False Positive'
              ? `Price rose ${f5.retPct >= 0 ? '+' : ''}${f5.retPct}% in 5 trading sessions despite Distribution Warning (${snap.score.toFixed(0)}/100).`
              : null;
        } else {
          snap.evaluatedOutcome = f5.retPct > 0.5 ? 'Hit' : 'Failed / False Positive';
          snap.failureReason =
            snap.evaluatedOutcome === 'Failed / False Positive'
              ? `5-session return settled at ${f5.retPct >= 0 ? '+' : ''}${f5.retPct}% (MAE ${f5.maePct}%) despite ${snap.archetype} score ${snap.score.toFixed(0)}/100.`
              : null;
        }
      }
      if (f10) snap.fwd10dReturnPct = f10.retPct;
      if (f20) snap.fwd20dReturnPct = f20.retPct;
    }

    file.updatedAt = new Date().toISOString();
    // Keep full permanent historical memory forever across all trading days
    file.snapshots.sort((a, b) => a.date.localeCompare(b.date));
    this.saveFile(file);

    return this.buildReport(file, upToDate);
  }

  public getReport(targetDate?: string): MarketMemoryResponse {
    const file = this.loadFile();
    const fsDates = this.floorSheetStore.getAvailableDates();
    const latestDate = targetDate ?? fsDates[fsDates.length - 1] ?? null;
    return this.buildReport(file, latestDate);
  }

  private buildReport(file: StoredMemoryFile, latestDate: string | null): MarketMemoryResponse {
    const archetypeRankings: MarketMemoryArchetypeStat[] = ARCHETYPE_LIST.map((arch) => {
      const all = file.snapshots
        .filter((s) => s.archetype === arch)
        .sort((a, b) => a.date.localeCompare(b.date));
      const evaluated = all.filter((s) => s.fwd5dReturnPct !== null);
      const hits = evaluated.filter((s) => s.evaluatedOutcome === 'Hit');
      const fps = evaluated.filter((s) => s.evaluatedOutcome === 'Failed / False Positive');

      const hitRate5dPct =
        evaluated.length > 0 ? round1((hits.length / evaluated.length) * 100) : null;
      const falsePositiveRatePct =
        evaluated.length > 0 ? round1((fps.length / evaluated.length) * 100) : null;
      const avg5dReturnPct =
        evaluated.length > 0
          ? round2(evaluated.reduce((s, x) => s + (x.fwd5dReturnPct ?? 0), 0) / evaluated.length)
          : null;
      const median5dReturnPct =
        evaluated.length > 0 ? median(evaluated.map((x) => x.fwd5dReturnPct ?? 0)) : null;

      let reliabilityTrend: MarketMemoryArchetypeStat['reliabilityTrend'] = 'Insufficient Data';
      if (evaluated.length >= 6) {
        const half = Math.floor(evaluated.length / 2);
        const olderHit =
          evaluated.slice(0, half).filter((x) => x.evaluatedOutcome === 'Hit').length /
          Math.max(1, half);
        const recentSlice = evaluated.slice(half);
        const recentHit =
          recentSlice.filter((x) => x.evaluatedOutcome === 'Hit').length /
          Math.max(1, recentSlice.length);
        if (recentHit - olderHit >= 0.1) reliabilityTrend = 'Improving';
        else if (olderHit - recentHit >= 0.1) reliabilityTrend = 'Weakening';
        else reliabilityTrend = 'Stable';
      }

      const recentStrongestMatches = [...all]
        .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score)
        .slice(0, 6)
        .map((m) => ({
          date: m.date,
          symbol: m.symbol,
          score: m.score,
          fwd5dReturnPct: m.fwd5dReturnPct,
          outcome: m.evaluatedOutcome,
        }));

      return {
        archetype: arch,
        totalObservations: all.length,
        evaluated5dCount: evaluated.length,
        hitRate5dPct,
        avg5dReturnPct,
        median5dReturnPct,
        falsePositiveRatePct,
        reliabilityTrend,
        recentStrongestMatches,
      };
    }).sort((a, b) => (b.hitRate5dPct ?? -1) - (a.hitRate5dPct ?? -1) || b.totalObservations - a.totalObservations);

    const archStatsMap = new Map(archetypeRankings.map((a) => [a.archetype, a]));

    const currentSnaps = latestDate
      ? file.snapshots
          .filter((s) => s.date === latestDate && !s.isBearishWarning)
          .sort((a, b) => b.score - a.score)
      : [];

    const strongestCurrentMatches = currentSnaps.slice(0, 12).map((s) => {
      const stat = archStatsMap.get(s.archetype);
      return {
        symbol: s.symbol,
        archetype: s.archetype,
        date: s.date,
        score: s.score,
        historicalHitRatePct: stat?.hitRate5dPct ?? null,
        historicalMedian5dPct: stat?.median5dReturnPct ?? null,
        historicalSamples: stat?.evaluated5dCount ?? 0,
        note:
          stat && stat.evaluated5dCount >= 3
            ? `Historical ${s.archetype} hit rate: ${stat.hitRate5dPct?.toFixed(1)}% across ${stat.evaluated5dCount} evaluated setups (trend: ${stat.reliabilityTrend}).`
            : `Recorded in Market Memory; 5D hit-rate reliability will calibrate automatically once ${Math.max(0, 3 - (stat?.evaluated5dCount ?? 0))} more setups reach T+5.`,
      };
    });

    const failedAndFalsePositives = file.snapshots
      .filter((s) => s.evaluatedOutcome === 'Failed / False Positive' && s.fwd5dReturnPct !== null)
      .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score)
      .slice(0, 15)
      .map((s) => ({
        date: s.date,
        symbol: s.symbol,
        archetype: s.archetype,
        score: s.score,
        fwd5dReturnPct: s.fwd5dReturnPct!,
        reason: s.failureReason || 'Forward return failed to confirm signal archetype.',
      }));

    const uniqueDates = new Set(file.snapshots.map((s) => s.date));

    return {
      updatedAt: file.updatedAt,
      tradingDatesRecorded: uniqueDates.size,
      totalFeatureSnapshots: file.snapshots.length,
      archetypeRankings,
      strongestCurrentMatches,
      failedAndFalsePositives,
      disclaimer:
        'Market Memory tracks observable historical signal realizations and explicitly surfaces false positives. Past archetype hit rates do not guarantee future performance.',
    };
  }
}
