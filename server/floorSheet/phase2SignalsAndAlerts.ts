import fs from 'fs';
import path from 'path';
import type { TradingDataBasis } from '../../src/types/floorSheet.ts';
import type {
  Phase2AlertEvent,
  Phase2AlertType,
  Phase2DetectionConfig,
  Phase2Recommendation,
  Phase2SignalCategory,
  Phase2StockAnalysisRow,
} from '../../src/types/phase2.ts';
import type { LiveMarketEngine } from '../live/liveMarketEngine.ts';
import type { MarketStore } from '../marketStore.ts';
import type { FloorSheetStore } from './floorSheetStore.ts';
import {
  buildPhase2StockUniverse,
  sanitizePhase2Config,
} from './phase2ConfigAndMetrics.ts';

function clip(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface Phase2RecommendationsResponse {
  generatedAt: string;
  tradingDate: string | null;
  sessionsAnalyzed: number;
  intradayActive: boolean;
  intradayAvailabilityNote: string | null;
  categoryCounts: Record<Phase2SignalCategory, number>;
  recommendations: Phase2Recommendation[];
}

function buildContradictoryAndRiskNotes(
  row: Phase2StockAnalysisRow,
  isBearish: boolean
): {
  concentrationRisk: string;
  contradictions: string[];
  invalidations: string[];
} {
  const c = row.sessionSummary.concentration;
  const concRisk =
    c.buyerHHI >= 2200 || c.sellerHHI >= 2200
      ? `High concentration risk (${c.concentrationFlag}: Top5 Buy ${c.top5BuyerPct.toFixed(1)}% / Sell ${c.top5SellerPct.toFixed(1)}%, HHI ${Math.max(c.buyerHHI, c.sellerHHI)}).`
      : row.absorption.manipulationOrIlliquidityRisk
        ? 'Illiquidity or self-cross caution flagged on latest session floor sheet.'
        : `Moderate/balanced concentration (Top5 Buy ${c.top5BuyerPct.toFixed(1)}%, Sell ${c.top5SellerPct.toFixed(1)}%).`;

  const contradictions: string[] = [];
  if (!isBearish) {
    if (c.top5SellerPct >= 58) {
      contradictions.push(`Elevated Top-5 Seller concentration (${c.top5SellerPct.toFixed(1)}%) indicates residual overhead supply.`);
    }
    if (row.metrics12.distDivergence >= 50) {
      contradictions.push(`Distribution Divergence at ${row.metrics12.distDivergence.toFixed(0)}/100 warns of profit-booking near highs.`);
    }
    if (row.totalValue < 1_000_000) {
      contradictions.push(`Modest turnover (Rs ${(row.totalValue / 1e5).toFixed(2)}L) reduces institutional execution depth.`);
    }
    if ((row.changePct ?? 0) < -1.5) {
      contradictions.push(`Latest daily price change (${row.changePct?.toFixed(2)}%) lags floor-sheet accumulation score.`);
    }
  } else {
    if (row.metrics12.supplyAbsorptionIndex >= 58) {
      contradictions.push(`Supply Absorption at ${row.metrics12.supplyAbsorptionIndex.toFixed(0)}/100 shows buyers attempting to absorb supply.`);
    }
    if (row.sessionSummary.metrics.bsi > 0) {
      contradictions.push(`Latest single-day BSI remained slightly positive (+${row.sessionSummary.metrics.bsi.toFixed(1)}).`);
    }
  }

  const invalidations: string[] = [];
  if (!isBearish) {
    if (row.supportLevel) {
      invalidations.push(`EOD close decisively below support Rs ${row.supportLevel.toFixed(1)}.`);
    }
    invalidations.push('Top-5 net flow flipping negative with DRS >= 65 across consecutive sessions.');
    invalidations.push('Buyer participation narrowing alongside high-volume distribution candle.');
  } else {
    if (row.resistanceLevel) {
      invalidations.push(`High-volume close reclaiming resistance Rs ${row.resistanceLevel.toFixed(1)} with NAS >= 65.`);
    }
    invalidations.push('Sudden Seller -> Buyer broker rotation reversing multi-session net outflow.');
  }

  return { concentrationRisk: concRisk, contradictions, invalidations };
}

export function buildPhase2Recommendations(params: {
  floorSheetStore: FloorSheetStore;
  marketStore: MarketStore;
  liveEngine?: LiveMarketEngine | null;
  date?: string;
  category?: Phase2SignalCategory;
  configOverrides?: Partial<Phase2DetectionConfig>;
}): Phase2RecommendationsResponse {
  const emptyCounts: Record<Phase2SignalCategory, number> = {
    Intraday: 0,
    'Early Accumulation': 0,
    'Confirmed Breakout': 0,
    Swing: 0,
    Positional: 0,
    'Distribution / Exit Warning': 0,
  };

  const universe = buildPhase2StockUniverse({
    floorSheetStore: params.floorSheetStore,
    marketStore: params.marketStore,
    date: params.date,
    configOverrides: params.configOverrides,
  });

  if (!universe) {
    return {
      generatedAt: new Date().toISOString(),
      tradingDate: null,
      sessionsAnalyzed: 0,
      intradayActive: false,
      intradayAvailabilityNote:
        'No floor sheet snapshots archived yet. Sync or import NEPSE floor sheet data first.',
      categoryCounts: emptyCounts,
      recommendations: [],
    };
  }

  const liveSnap = params.liveEngine?.getCachedSnapshot() ?? null;
  const intradayActive = Boolean(
    liveSnap &&
      liveSnap.summary.dataMode === 'LIVE' &&
      liveSnap.summary.tradingDate === universe.tradingDate
  );
  const liveQuoteMap = new Map(
    intradayActive && liveSnap
      ? liveSnap.stocks.map((q) => [q.symbol.toUpperCase(), q])
      : []
  );

  const recMarketWindow = params.marketStore.repo.getRecentWindowPrices(
    universe.tradingDate,
    25,
    false
  );
  const nowIso = new Date().toISOString();
  const recommendations: Phase2Recommendation[] = [];

  for (const row of universe.stocks) {
    if (!row.ltp || row.ltp <= 0 || row.totalValue < universe.config.minTurnoverNpr) {
      continue;
    }

    const hist = (recMarketWindow.bySymbol.get(row.symbol) ?? []).slice(-22);
    const eodLast = hist[hist.length - 1] ?? null;
    const avgRangePct =
      hist.length >= 3
        ? hist
            .slice(-14)
            .reduce((s, r) => s + (r.close > 0 ? ((r.high - r.low) / r.close) * 100 : 2.2), 0) /
          Math.min(14, hist.length)
        : 2.8;
    const volUnitPct = clip(avgRangePct, 1.5, 6.5);
    const ltp = row.ltp;

    const makeTargets = (
      entryMid: number,
      stopLoss: number,
      bearish: boolean,
      scaleMult = 1
    ) => {
      if (bearish) {
        const risk = Math.max(entryMid * 0.02, stopLoss - entryMid);
        const t1 = round2(entryMid - risk * 1.15 * scaleMult);
        const t2 = round2(entryMid - risk * 2.1 * scaleMult);
        const t3 = round2(entryMid - risk * 3.2 * scaleMult);
        return {
          target1: Math.max(10, t1),
          target2: Math.max(10, t2),
          target3: Math.max(10, t3),
          rr: round2((entryMid - t2) / Math.max(0.01, stopLoss - entryMid)),
        };
      }
      const risk = Math.max(entryMid * 0.02, entryMid - stopLoss);
      const t1 = round2(entryMid + risk * 1.35 * scaleMult);
      const t2 = round2(entryMid + risk * 2.35 * scaleMult);
      const t3 = round2(entryMid + risk * 3.5 * scaleMult);
      return {
        target1: t1,
        target2: t2,
        target3: t3,
        rr: round2((t2 - entryMid) / Math.max(0.01, entryMid - stopLoss)),
      };
    };

    const eodFreshness = `EOD Floor Sheet ${universe.tradingDate}${eodLast ? ' + Official EOD OHLCV' : ''}`;
    const m = row.metrics12;
    const baseDataBasis: TradingDataBasis = 'EOD-Derived';

    // 1. Live Intraday category ONLY when genuine LIVE snapshot matches tradingDate
    const liveQ = liveQuoteMap.get(row.symbol);
    if (intradayActive && liveQ && liveSnap) {
      const liveLtp = liveQ.ltp || ltp;
      if (m.continuousAccumIndex >= 58 && liveQ.rvol >= 1.2 && liveQ.changePct >= -0.5) {
        const stopLoss = round2(liveLtp * (1 - Math.max(0.02, (volUnitPct * 0.9) / 100)));
        const tg = makeTargets(liveLtp, stopLoss, false, 0.85);
        const meta = buildContradictoryAndRiskNotes(row, false);
        recommendations.push({
          id: `${universe.tradingDate}:${row.symbol}:Intraday`,
          symbol: row.symbol,
          companyName: row.companyName,
          sector: row.sector,
          category: 'Intraday',
          signal: liveQ.compositeOpportunityScore >= 68 ? 'BUY' : 'WATCH',
          signalTimestamp: nowIso,
          dataFreshness: `Live Poll ${liveSnap.summary.observedAt} + FS ${universe.tradingDate}`,
          dataBasis: 'Live Intraday + EOD Floor Sheet',
          ltp: liveLtp,
          changePct: liveQ.changePct,
          entryZone: { low: round2(liveLtp * 0.992), high: round2(liveLtp * 1.006) },
          stopLoss,
          target1: tg.target1,
          target2: tg.target2,
          target3: tg.target3,
          riskRewardRatio: tg.rr,
          confidenceCalibration: round1(clip(0.55 * m.opportunityQualityScore + 0.45 * liveQ.compositeOpportunityScore - meta.contradictions.length * 6, 20, 92)),
          brokerFlowEvidence: [
            `CAI ${m.continuousAccumIndex.toFixed(0)}/100 · BSI ${row.sessionSummary.metrics.bsi.toFixed(1)} · Net Top-5 Rs ${(row.sessionSummary.netTop5FlowValue / 1e5).toFixed(1)}L`,
          ],
          priceVolumeEvidence: [
            `Live RVOL ${liveQ.rvol.toFixed(2)}x · Intraday ${liveQ.changePct >= 0 ? '+' : ''}${liveQ.changePct.toFixed(2)}% · VWAP spread ${liveQ.vwapSpreadPct?.toFixed(1) ?? '—'}%`,
          ],
          concentrationRisk: meta.concentrationRisk,
          contradictoryEvidence: meta.contradictions,
          invalidationConditions: meta.invalidations,
        });
      }
    }

    // 2. Early Accumulation
    if (
      (row.earlyBreakoutStage === 'Early Accumulation' ||
        (m.supplyAbsorptionIndex >= 62 && !row.absorption.manipulationOrIlliquidityRisk)) &&
      !row.dumpAlert.active
    ) {
      const entryLow = round2(row.supportLevel ? Math.max(ltp * 0.96, row.supportLevel * 1.005) : ltp * 0.975);
      const entryHigh = round2(ltp * 1.01);
      const entryMid = (entryLow + entryHigh) / 2;
      const stopLoss = round2(row.supportLevel ? Math.min(entryLow * 0.965, row.supportLevel * 0.975) : entryLow * 0.955);
      const tg = makeTargets(entryMid, stopLoss, false, 1.0);
      const meta = buildContradictoryAndRiskNotes(row, false);
      const contradictions = row.earlyEntryRiskNote
        ? [row.earlyEntryRiskNote, ...meta.contradictions]
        : meta.contradictions;

      recommendations.push({
        id: `${universe.tradingDate}:${row.symbol}:EarlyAccum`,
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        category: 'Early Accumulation',
        signal: m.opportunityQualityScore >= 64 && row.absorption.genuineAbsorption ? 'BUY' : 'WATCH',
        signalTimestamp: nowIso,
        dataFreshness: eodFreshness,
        dataBasis: baseDataBasis,
        ltp,
        changePct: row.changePct,
        entryZone: { low: entryLow, high: entryHigh },
        stopLoss,
        target1: tg.target1,
        target2: tg.target2,
        target3: tg.target3,
        riskRewardRatio: tg.rr,
        confidenceCalibration: round1(clip(0.45 * m.continuousAccumIndex + 0.35 * m.supplyAbsorptionIndex + 0.2 * m.accumDivergence - contradictions.length * 5, 25, 88)),
        brokerFlowEvidence: [
          `CAI ${m.continuousAccumIndex.toFixed(0)}/100 · Supply Absorption ${m.supplyAbsorptionIndex.toFixed(0)}/100 · Accum Divergence ${m.accumDivergence.toFixed(0)}/100`,
          `5-Session Cum Net Top-5 Flow Rs ${(row.windows[5].cumNetTop5Flow / 1e5).toFixed(2)}L across ${row.windows[5].repeatedBrokerCount} repeated buyers`,
        ],
        priceVolumeEvidence: [
          `Consolidating ${row.distToResistancePct !== null ? `${row.distToResistancePct.toFixed(1)}% below resistance` : 'inside multi-day range'} with 5S price return ${row.windows[5].priceReturnPct ?? 0}%`,
        ],
        concentrationRisk: meta.concentrationRisk,
        contradictoryEvidence: contradictions,
        invalidationConditions: meta.invalidations,
      });
    }

    // 3. Confirmed Breakout
    if (
      row.earlyBreakoutStage === 'Breakout Ready' ||
      row.earlyBreakoutStage === 'Confirmed Accumulation'
    ) {
      const entryLow = round2(ltp * 0.985);
      const entryHigh = round2(ltp * 1.015);
      const entryMid = (entryLow + entryHigh) / 2;
      const stopLoss = round2(
        row.supportLevel ? Math.max(ltp * 0.92, row.supportLevel * 0.98) : ltp * (1 - volUnitPct * 0.015)
      );
      const tg = makeTargets(entryMid, stopLoss, false, 1.15);
      const meta = buildContradictoryAndRiskNotes(row, false);
      recommendations.push({
        id: `${universe.tradingDate}:${row.symbol}:Breakout`,
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        category: 'Confirmed Breakout',
        signal: m.breakoutReadinessScore >= 68 && row.sessionSummary.metrics.pvbc >= 58 ? 'BUY' : 'WATCH',
        signalTimestamp: nowIso,
        dataFreshness: eodFreshness,
        dataBasis: baseDataBasis,
        ltp,
        changePct: row.changePct,
        entryZone: { low: entryLow, high: entryHigh },
        stopLoss,
        target1: tg.target1,
        target2: tg.target2,
        target3: tg.target3,
        riskRewardRatio: tg.rr,
        confidenceCalibration: round1(clip(0.5 * m.breakoutReadinessScore + 0.3 * m.continuousAccumIndex + 0.2 * row.sessionSummary.metrics.pvbc - meta.contradictions.length * 5, 25, 92)),
        brokerFlowEvidence: [
          `Breakout Readiness ${m.breakoutReadinessScore.toFixed(0)}/100 · PVBC ${row.sessionSummary.metrics.pvbc.toFixed(0)}/100 · AACC ${m.accumAcceleration >= 0 ? '+' : ''}${m.accumAcceleration.toFixed(0)}`,
          `Accum Streak: ${row.accumStreakSessions} session(s) · Broker Consistency ${m.brokerConsistencyScore.toFixed(0)}/100`,
        ],
        priceVolumeEvidence: [
          row.resistanceLevel
            ? `LTP Rs ${ltp.toFixed(1)} vs 20D resistance Rs ${row.resistanceLevel.toFixed(1)} (${row.distToResistancePct !== null ? `${row.distToResistancePct.toFixed(1)}% gap` : '—'})`
            : `Latest session turnover Rs ${(row.totalValue / 1e5).toFixed(1)}L`,
        ],
        concentrationRisk: meta.concentrationRisk,
        contradictoryEvidence: row.earlyEntryRiskNote ? [row.earlyEntryRiskNote, ...meta.contradictions] : meta.contradictions,
        invalidationConditions: meta.invalidations,
      });
    }

    // 4. Swing (5D-15D Horizon)
    if (m.opportunityQualityScore >= 58 && !row.dumpAlert.active && m.continuousAccumIndex >= 54) {
      const entryLow = round2(ltp * 0.98);
      const entryHigh = round2(ltp * 1.012);
      const stopLoss = round2(ltp * (1 - (volUnitPct * 1.6) / 100));
      const tg = makeTargets((entryLow + entryHigh) / 2, stopLoss, false, 1.2);
      const meta = buildContradictoryAndRiskNotes(row, false);
      recommendations.push({
        id: `${universe.tradingDate}:${row.symbol}:Swing`,
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        category: 'Swing',
        signal: m.opportunityQualityScore >= 66 ? 'BUY' : 'HOLD',
        signalTimestamp: nowIso,
        dataFreshness: eodFreshness,
        dataBasis: baseDataBasis,
        ltp,
        changePct: row.changePct,
        entryZone: { low: entryLow, high: entryHigh },
        stopLoss,
        target1: tg.target1,
        target2: tg.target2,
        target3: tg.target3,
        riskRewardRatio: tg.rr,
        confidenceCalibration: round1(clip(m.opportunityQualityScore - meta.contradictions.length * 4, 25, 90)),
        brokerFlowEvidence: [
          `Opportunity Quality ${m.opportunityQualityScore.toFixed(0)}/100 · Broker Consistency ${m.brokerConsistencyScore.toFixed(0)}/100`,
          `Broker Rotation ${m.brokerRotationIndex.toFixed(0)}/100 · Seller Exhaustion ${m.sellerExhaustionIndex.toFixed(0)}/100`,
        ],
        priceVolumeEvidence: [
          `5-Session flow Rs ${(row.windows[5].cumNetTop5Flow / 1e5).toFixed(1)}L · 10-Session avg NAS ${row.windows[10].avgNas.toFixed(1)}`,
        ],
        concentrationRisk: meta.concentrationRisk,
        contradictoryEvidence: meta.contradictions,
        invalidationConditions: meta.invalidations,
      });
    }

    // 5. Positional (10D-20D Horizon)
    if (
      (m.brokerConsistencyScore >= 60 || row.windows[15].avgNas >= 56) &&
      m.continuousDistIndex < 52
    ) {
      const entryLow = round2(ltp * 0.965);
      const entryHigh = round2(ltp * 1.015);
      const stopLoss = round2(
        row.supportLevel ? Math.min(ltp * 0.93, row.supportLevel * 0.97) : ltp * 0.91
      );
      const tg = makeTargets((entryLow + entryHigh) / 2, stopLoss, false, 1.45);
      const meta = buildContradictoryAndRiskNotes(row, false);
      recommendations.push({
        id: `${universe.tradingDate}:${row.symbol}:Positional`,
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        category: 'Positional',
        signal: row.windows[10].avgNas >= 58 && m.brokerConsistencyScore >= 62 ? 'BUY' : 'HOLD',
        signalTimestamp: nowIso,
        dataFreshness: eodFreshness,
        dataBasis: baseDataBasis,
        ltp,
        changePct: row.changePct,
        entryZone: { low: entryLow, high: entryHigh },
        stopLoss,
        target1: tg.target1,
        target2: tg.target2,
        target3: tg.target3,
        riskRewardRatio: tg.rr,
        confidenceCalibration: round1(clip(0.55 * m.brokerConsistencyScore + 0.45 * row.windows[15].avgNas - meta.contradictions.length * 4, 25, 89)),
        brokerFlowEvidence: [
          `15-Session avg NAS ${row.windows[15].avgNas.toFixed(1)} · Repeated top buyers: ${row.windows[15].repeatedBrokerCount}`,
        ],
        priceVolumeEvidence: [
          `10-Session cumulative top-5 flow Rs ${(row.windows[10].cumNetTop5Flow / 1e5).toFixed(1)}L`,
        ],
        concentrationRisk: meta.concentrationRisk,
        contradictoryEvidence: meta.contradictions,
        invalidationConditions: meta.invalidations,
      });
    }

    // 6. Distribution / Exit Warning
    if (row.dumpAlert.active || m.dumpProbabilityScore >= 62 || m.continuousDistIndex >= 62) {
      const entryLow = round2(ltp * 0.99);
      const entryHigh = round2(ltp * 1.015);
      const stopLoss = round2(row.resistanceLevel ? Math.max(ltp * 1.03, row.resistanceLevel * 1.015) : ltp * 1.045);
      const tg = makeTargets((entryLow + entryHigh) / 2, stopLoss, true, 1.0);
      const meta = buildContradictoryAndRiskNotes(row, true);
      recommendations.push({
        id: `${universe.tradingDate}:${row.symbol}:Distribution`,
        symbol: row.symbol,
        companyName: row.companyName,
        sector: row.sector,
        category: 'Distribution / Exit Warning',
        signal: row.dumpAlert.severity === 'Critical' || m.dumpProbabilityScore >= 70 ? 'SELL' : 'WATCH',
        signalTimestamp: nowIso,
        dataFreshness: eodFreshness,
        dataBasis: baseDataBasis,
        ltp,
        changePct: row.changePct,
        entryZone: { low: entryLow, high: entryHigh },
        stopLoss,
        target1: tg.target1,
        target2: tg.target2,
        target3: tg.target3,
        riskRewardRatio: tg.rr,
        confidenceCalibration: round1(clip(m.dumpProbabilityScore - meta.contradictions.length * 5, 30, 93)),
        brokerFlowEvidence: [
          `CDI ${m.continuousDistIndex.toFixed(0)}/100 · Dump Prob ${m.dumpProbabilityScore.toFixed(0)}/100 · Dist Divergence ${m.distDivergence.toFixed(0)}/100`,
          ...row.dumpAlert.evidence.slice(0, 2),
        ],
        priceVolumeEvidence: [
          `Dist Streak: ${row.distStreakSessions} session(s) · 5S Cum Top-5 Flow Rs ${(row.windows[5].cumNetTop5Flow / 1e5).toFixed(1)}L`,
        ],
        concentrationRisk: meta.concentrationRisk,
        contradictoryEvidence: meta.contradictions,
        invalidationConditions: meta.invalidations,
      });
    }
  }

  for (const r of recommendations) {
    emptyCounts[r.category]++;
  }

  const filtered = params.category
    ? recommendations.filter((r) => r.category === params.category)
    : recommendations;

  filtered.sort((a, b) => b.confidenceCalibration - a.confidenceCalibration);

  return {
    generatedAt: nowIso,
    tradingDate: universe.tradingDate,
    sessionsAnalyzed: universe.sessionsAnalyzed,
    intradayActive,
    intradayAvailabilityNote: intradayActive
      ? null
      : `Intraday signals require an active live market poll on ${universe.tradingDate}; showing EOD-Derived Multi-Session recommendations cleanly without fabricating intraday prices.`,
    categoryCounts: emptyCounts,
    recommendations: filtered.slice(0, 120),
  };
}

// ================================================================ Module 11: 11-Type Configurable Alerts Engine

interface StoredAlertsFile {
  version: 1;
  updatedAt: string;
  alerts: Phase2AlertEvent[];
}

export class Phase2AlertsEngine {
  private readonly floorSheetStore: FloorSheetStore;
  private readonly filePath: string;

  constructor(floorSheetStore: FloorSheetStore) {
    this.floorSheetStore = floorSheetStore;
    const root = path.resolve(floorSheetStore.floorSheetDir);
    const resolved = path.resolve(root, 'phase2-alerts.json');
    if (!resolved.startsWith(root + path.sep)) {
      throw new Error('Phase 2 alerts path traversal rejected.');
    }
    this.filePath = resolved;
  }

  private bootstrapLegacyIfEmpty(): void {
    const existing = this.floorSheetStore.repo.getAlerts<Phase2AlertEvent>('phase2', 1);
    if (existing.length > 0 || !fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as StoredAlertsFile;
      if (parsed && Array.isArray(parsed.alerts) && parsed.alerts.length > 0) {
        this.floorSheetStore.repo.replaceAlerts('phase2', parsed.alerts);
      }
    } catch {
      // ignore invalid legacy alerts file
    }
  }

  private saveFileBackup(alerts: Phase2AlertEvent[]): void {
    const data: StoredAlertsFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      alerts,
    };
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  public getAlertHistory(limit = 200): Phase2AlertEvent[] {
    this.bootstrapLegacyIfEmpty();
    return this.floorSheetStore.repo.getAlerts<Phase2AlertEvent>('phase2', limit);
  }

  public evaluateAndStoreAlerts(params: {
    marketStore: MarketStore;
    date?: string;
    configOverrides?: Partial<Phase2DetectionConfig>;
  }): {
    tradingDate: string | null;
    newlyAddedCount: number;
    alertsForDate: Phase2AlertEvent[];
    history: Phase2AlertEvent[];
  } {
    this.bootstrapLegacyIfEmpty();
    const universe = buildPhase2StockUniverse({
      floorSheetStore: this.floorSheetStore,
      marketStore: params.marketStore,
      date: params.date,
      configOverrides: params.configOverrides,
    });
    if (!universe) {
      return {
        tradingDate: null,
        newlyAddedCount: 0,
        alertsForDate: [],
        history: this.getAlertHistory(),
      };
    }

    const cfg = sanitizePhase2Config(params.configOverrides);
    const existingAll = this.floorSheetStore.repo.getAlerts<Phase2AlertEvent>('phase2', 500);
    const existingKeys = new Set(existingAll.map((a) => a.dedupKey));
    const alertsForDate: Phase2AlertEvent[] = [];
    const newAlerts: Phase2AlertEvent[] = [];
    let newlyAddedCount = 0;

    const alertMarketWindow = params.marketStore.repo.getRecentWindowPrices(
      universe.tradingDate,
      5,
      false
    );

    const pushAlert = (
      row: Phase2StockAnalysisRow,
      alertType: Phase2AlertType,
      label: string,
      severity: Phase2AlertEvent['severity'],
      message: string,
      evidence: string[]
    ) => {
      const dedupKey = `${universe.tradingDate}::${row.symbol}::${alertType}`;
      const ev: Phase2AlertEvent = {
        id: dedupKey,
        dedupKey,
        tradingDate: universe.tradingDate,
        createdAt: new Date().toISOString(),
        symbol: row.symbol,
        companyName: row.companyName,
        alertType,
        label,
        severity,
        message,
        evidence,
      };
      alertsForDate.push(ev);
      if (!existingKeys.has(dedupKey)) {
        existingKeys.add(dedupKey);
        newAlerts.push(ev);
        newlyAddedCount++;
      }
    };

    for (const row of universe.stocks) {
      const m = row.metrics12;
      const c = row.sessionSummary.concentration;
      const hist = (alertMarketWindow.bySymbol.get(row.symbol) ?? []).slice(-3);
      const lastEod = hist[hist.length - 1] ?? null;
      const closePos =
        lastEod && lastEod.high > lastEod.low
          ? ((lastEod.close - lastEod.low) / (lastEod.high - lastEod.low)) * 100
          : 50;

      if (row.totalValue < cfg.minTurnoverNpr) continue;

      // 1. 3+ consecutive accumulation sessions
      if (row.accumStreakSessions >= cfg.alertMinConsecAccum) {
        pushAlert(
          row,
          '3_CONSEC_ACCUM',
          `${row.accumStreakSessions} Consecutive Accumulation Sessions`,
          row.accumStreakSessions >= 5 ? 'Critical' : 'High',
          `${row.symbol} logged ${row.accumStreakSessions} straight accumulation sessions (CAI ${m.continuousAccumIndex.toFixed(0)}/100).`,
          [`5S Cum Top-5 Flow Rs ${(row.windows[5].cumNetTop5Flow / 1e5).toFixed(1)}L`, `Repeated buyers: ${row.windows[5].repeatedBrokerCount}`]
        );
      }

      // 2. 5+ consecutive distribution sessions
      if (row.distStreakSessions >= cfg.alertMinConsecDist) {
        pushAlert(
          row,
          '5_CONSEC_DIST',
          `${row.distStreakSessions} Consecutive Distribution Sessions`,
          'Critical',
          `${row.symbol} triggered ${row.distStreakSessions} straight distribution sessions (CDI ${m.continuousDistIndex.toFixed(0)}/100).`,
          [`5S Avg DRS ${row.windows[5].avgDrs.toFixed(1)}`, `Dump Prob ${m.dumpProbabilityScore.toFixed(0)}/100`]
        );
      }

      // 3. Sudden broker rotation
      if (m.brokerRotationIndex >= cfg.alertMinBrokerRotationIndex) {
        pushAlert(
          row,
          'SUDDEN_BROKER_ROTATION',
          'Sudden Broker Rotation',
          m.brokerRotationIndex >= 78 ? 'High' : 'Moderate',
          `${row.symbol} broker rotation index reached ${m.brokerRotationIndex.toFixed(0)}/100 (${row.sessionSummary.metrics.bsi >= 0 ? 'net buyer shift' : 'net seller shift'}).`,
          [`BSI ${row.sessionSummary.metrics.bsi.toFixed(1)}`, `AACC ${m.accumAcceleration >= 0 ? '+' : ''}${m.accumAcceleration.toFixed(0)}`]
        );
      }

      // 4. Unusual buying concentration
      if (c.top5BuyerPct >= cfg.unusualBuyConcPct) {
        pushAlert(
          row,
          'UNUSUAL_BUY_CONC',
          'Unusual Buying Concentration',
          c.top5BuyerPct >= 80 ? 'High' : 'Moderate',
          `${row.symbol} Top-5 Buyer concentration spiked to ${c.top5BuyerPct.toFixed(1)}% (HHI ${c.buyerHHI}).`,
          [`Top buyer #${row.sessionSummary.topBuyBrokers[0]?.brokerId ?? '—'}`, `Turnover Rs ${(row.totalValue / 1e5).toFixed(1)}L`]
        );
      }

      // 5. Sudden selling concentration
      if (c.top5SellerPct >= cfg.unusualSellConcPct) {
        pushAlert(
          row,
          'SUDDEN_SELL_CONC',
          'Sudden Selling Concentration',
          c.top5SellerPct >= 80 ? 'Critical' : 'High',
          `${row.symbol} Top-5 Seller concentration surged to ${c.top5SellerPct.toFixed(1)}% (HHI ${c.sellerHHI}).`,
          [`Top seller #${row.sessionSummary.topSellBrokers[0]?.brokerId ?? '—'}`, `DRS ${row.sessionSummary.metrics.drs.toFixed(0)}`]
        );
      }

      // 6. Early breakout readiness
      if (
        row.earlyBreakoutStage === 'Breakout Ready' ||
        m.breakoutReadinessScore >= cfg.alertMinBreakoutReadiness
      ) {
        pushAlert(
          row,
          'EARLY_BREAKOUT_READY',
          'Early Breakout Readiness',
          'High',
          `${row.symbol} achieved Breakout Readiness ${m.breakoutReadinessScore.toFixed(0)}/100 (${row.earlyBreakoutStage}).`,
          [
            row.resistanceLevel
              ? `Resistance Rs ${row.resistanceLevel.toFixed(1)} (${row.distToResistancePct?.toFixed(1) ?? '—'}% away)`
              : 'Tightening range',
            `CAI ${m.continuousAccumIndex.toFixed(0)}/100`,
          ]
        );
      }

      // 7. Supply absorption
      if (row.absorption.genuineAbsorption && m.supplyAbsorptionIndex >= cfg.alertMinAbsorptionIndex) {
        pushAlert(
          row,
          'SUPPLY_ABSORPTION',
          'Genuine Supply Absorption',
          'High',
          `${row.symbol} absorbed heavy supply (SAI ${m.supplyAbsorptionIndex.toFixed(0)}/100, resilience ${row.absorption.priceResilience.toFixed(0)}/100).`,
          row.absorption.notes
        );
      }

      // 8. Seller exhaustion
      if (m.sellerExhaustionIndex >= cfg.alertMinExhaustionIndex) {
        pushAlert(
          row,
          'SELLER_EXHAUSTION',
          'Seller Exhaustion Signal',
          'Moderate',
          `${row.symbol} shows Seller Exhaustion ${m.sellerExhaustionIndex.toFixed(0)}/100 with declining sell-side participation.`,
          [`Sell participation delta: ${row.windows[5].sellerParticipationDelta ?? 0}`, `Price resilience ${row.absorption.priceResilience.toFixed(0)}/100`]
        );
      }

      // 9. Price vs broker flow divergence
      if (m.accumDivergence >= 64 || m.distDivergence >= 64) {
        const isBull = m.accumDivergence >= m.distDivergence;
        pushAlert(
          row,
          'PRICE_BROKER_DIVERGENCE',
          isBull ? 'Stealth Accumulation Divergence' : 'Rising Price Distribution Divergence',
          'High',
          isBull
            ? `${row.symbol} Accumulation Divergence ${m.accumDivergence.toFixed(0)}/100: top brokers buying while price stays sideways.`
            : `${row.symbol} Distribution Divergence ${m.distDivergence.toFixed(0)}/100: top brokers distributing into price strength.`,
          [`5S Price Return ${row.windows[5].priceReturnPct ?? 0}%`, `5S Avg NAS ${row.windows[5].avgNas.toFixed(1)} / DRS ${row.windows[5].avgDrs.toFixed(1)}`]
        );
      }

      // 10. Failed breakout
      if (
        row.resistanceLevel &&
        lastEod &&
        lastEod.high >= row.resistanceLevel * 0.995 &&
        lastEod.close < row.resistanceLevel * 0.995 &&
        closePos <= 35 &&
        row.sessionSummary.metrics.drs >= 58
      ) {
        pushAlert(
          row,
          'FAILED_BREAKOUT',
          'Failed Breakout / Upper Rejection',
          'High',
          `${row.symbol} probed resistance Rs ${row.resistanceLevel.toFixed(1)} (high Rs ${lastEod.high.toFixed(1)}) but closed weak at Rs ${lastEod.close.toFixed(1)} under DRS ${row.sessionSummary.metrics.drs.toFixed(0)}.`,
          [`Close position ${closePos.toFixed(0)}% of day range`, `Top5 Seller ${c.top5SellerPct.toFixed(1)}%`]
        );
      }

      // 11. Distribution after prolonged accumulation
      if (
        row.windows[10].avgNas >= 56 &&
        row.sessionSummary.metrics.drs >= 62 &&
        row.sessionSummary.metrics.bsi <= -10 &&
        m.accumAcceleration <= -12
      ) {
        pushAlert(
          row,
          'DIST_AFTER_ACCUM',
          'Distribution After Prolonged Accumulation',
          'Critical',
          `${row.symbol} reversed from prior 10-session accumulation (avg NAS ${row.windows[10].avgNas.toFixed(1)}) into acute distribution (DRS ${row.sessionSummary.metrics.drs.toFixed(0)}, AACC ${m.accumAcceleration.toFixed(0)}).`,
          [`BSI ${row.sessionSummary.metrics.bsi.toFixed(1)}`, `10S Avg NAS ${row.windows[10].avgNas.toFixed(1)}`]
        );
      }
    }

    if (newlyAddedCount > 0) {
      this.floorSheetStore.repo.upsertAlerts('phase2', newAlerts);
      this.saveFileBackup(this.floorSheetStore.repo.getAlerts<Phase2AlertEvent>('phase2', 500));
    }

    const sevRank = (s: Phase2AlertEvent['severity']) =>
      s === 'Critical' ? 0 : s === 'High' ? 1 : 2;
    alertsForDate.sort((a, b) => sevRank(a.severity) - sevRank(b.severity));

    return {
      tradingDate: universe.tradingDate,
      newlyAddedCount,
      alertsForDate,
      history: this.getAlertHistory(),
    };
  }
}
