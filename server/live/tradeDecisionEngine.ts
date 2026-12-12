import fs from 'fs';
import type { AnalyzerBar } from '../../src/types/analyzer.ts';
import type {
  LiveStockQuantum,
  LiveTerminalSnapshot,
  LiveTradeSetupCard,
  RiskManagementConfig,
  SetupAccuracySummary,
  SetupConfirmationTier,
  SetupDirection,
  SetupLedgerEntry,
  SetupSignalType,
} from '../../src/types/liveMarket.ts';
import type { MarketStore } from '../marketStore.ts';
import type { PriceRow } from '../../src/types/market.ts';
import type { IntradayStore } from './intradayStore.ts';
import {
  computeAfterCostRr,
  computeNepseCircuitLimits,
  round2,
  roundToNepseTick,
} from './nepseCostModel.ts';
import { computeTechnicalIndicators } from './technicalIndicators.ts';

interface CachedSymbolTechnicals {
  date: string;
  rsi14: number | null;
  rsiRegime: string;
  macdHist: number | null;
  macdRegime: string;
  ema20: number | null;
  ema50: number | null;
  atr14: number | null;
  atrPct: number | null;
  high20d: number | null;
  low20d: number | null;
  nearestSupport: number | null;
  nearestResistance: number | null;
}

interface PersistedSetupRecord {
  id: string;
  detectedAt: string;
  tradingDate: string;
  symbol: string;
  signalType: SetupSignalType;
  direction: SetupDirection;
  confirmationTier: SetupConfirmationTier;
  confidenceScore: number;
  entryPrice: number;
  stopLoss: number;
  target1: number;
  mfePct: number;
  maePct: number;
  lastObservedPrice: number;
  outcome: SetupLedgerEntry['outcome'];
}

function calcAtr14(bars: AnalyzerBar[]): number | null {
  if (bars.length < 2) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const tail = trs.slice(-14);
  if (tail.length === 0) return null;
  return round2(tail.reduce((a, b) => a + b, 0) / tail.length);
}

export class TradeDecisionEngine {
  private readonly store: MarketStore;
  private readonly intradayStore: IntradayStore;
  private techCacheKey = '';
  private techCache = new Map<string, CachedSymbolTechnicals>();
  private setupLedger: PersistedSetupRecord[] = [];
  private ledgerDedupe = new Set<string>(); // `${tradingDate}:${symbol}:${signalType}`

  constructor(store: MarketStore, intradayStore: IntradayStore) {
    this.store = store;
    this.intradayStore = intradayStore;
    this.loadLedger();
  }

  private loadLedger(): void {
    try {
      const fromDb = this.intradayStore.repo.getIntradayKvState<PersistedSetupRecord[]>('setup_ledger');
      if (Array.isArray(fromDb)) {
        this.setupLedger = fromDb.slice(0, 400);
        for (const item of this.setupLedger) {
          this.ledgerDedupe.add(`${item.tradingDate}:${item.symbol}:${item.signalType}`);
        }
        return;
      }

      const fp = this.intradayStore.safeResolve('setup-ledger.json');
      if (!fs.existsSync(fp)) return;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Array.isArray(parsed)) {
        this.setupLedger = parsed.slice(0, 400);
        for (const item of this.setupLedger) {
          this.ledgerDedupe.add(`${item.tradingDate}:${item.symbol}:${item.signalType}`);
        }
        this.intradayStore.repo.setIntradayKvState('setup_ledger', this.setupLedger);
      }
    } catch {
      // ignore malformed setup ledger
    }
  }

  private saveLedger(): void {
    const trimmed = this.setupLedger.slice(0, 400);
    try {
      this.intradayStore.repo.setIntradayKvState('setup_ledger', trimmed);
    } catch {
      // ignore SQLite write issues
    }
    try {
      const fp = this.intradayStore.safeResolve('setup-ledger.json');
      fs.writeFileSync(fp, JSON.stringify(trimmed, null, 2), 'utf8');
    } catch {
      // ignore disk backup write issues
    }
  }

  private ensureTechnicalCache(tradingDate: string): void {
    const dates = this.store.getDates();
    const latestHist = dates[dates.length - 1] ?? 'none';
    const key = `${tradingDate}:${latestHist}:${dates.length}`;
    if (this.techCacheKey === key && this.techCache.size > 0) return;

    const priorDates = dates.filter((d) => d < tradingDate).slice(-70);
    const bySymbol = new Map<string, AnalyzerBar[]>();

    for (const d of priorDates) {
      for (const r of this.store.getDayPrices(d, false)) {
        if (r.close <= 0) continue;
        const arr = bySymbol.get(r.symbol) || [];
        const prevClose = r.prev_close > 0 ? r.prev_close : r.close;
        arr.push({
          idx: arr.length,
          date: r.date,
          open: r.open > 0 ? r.open : r.close,
          high: r.high > 0 ? r.high : r.close,
          low: r.low > 0 ? r.low : r.close,
          close: r.close,
          volume: r.volume,
          turnover: r.turnover,
          trans: r.trans ?? 0,
          vwap: r.vwap ?? null,
          w52_high: r.w52_high ?? null,
          w52_low: r.w52_low ?? null,
          diff_pct: r.diff_pct ?? null,
          atr14: 0,
          isUpperCircuit: prevClose > 0 ? r.close >= prevClose * 1.095 : false,
          isLowerCircuit: prevClose > 0 ? r.close <= prevClose * 0.905 : false,
          possibleCorpActionGap: false,
          corpActionNote: null,
        });
        bySymbol.set(r.symbol, arr);
      }
    }

    const nextCache = new Map<string, CachedSymbolTechnicals>();
    for (const [symbol, bars] of bySymbol.entries()) {
      if (bars.length < 5) continue;
      const bundle = computeTechnicalIndicators(bars);
      const atr14 = calcAtr14(bars);
      const lastClose = bars[bars.length - 1].close;
      const last20 = bars.slice(-20);
      const high20d = last20.length > 0 ? Math.max(...last20.map((b) => b.high)) : null;
      const low20d = last20.length > 0 ? Math.min(...last20.map((b) => b.low)) : null;

      const supportCandidates = [
        bundle.pivots?.s1 ?? null,
        bundle.pivots?.p ?? null,
        bundle.summary.latestEma20,
        low20d,
      ].filter((v): v is number => v !== null && v > 0 && v <= lastClose * 1.01);
      const resistanceCandidates = [
        bundle.pivots?.r1 ?? null,
        bundle.pivots?.r2 ?? null,
        high20d,
      ].filter((v): v is number => v !== null && v >= lastClose * 0.99);

      const nearestSupport =
        supportCandidates.length > 0
          ? roundToNepseTick(Math.max(...supportCandidates))
          : null;
      const nearestResistance =
        resistanceCandidates.length > 0
          ? roundToNepseTick(Math.min(...resistanceCandidates))
          : null;

      nextCache.set(symbol, {
        date: latestHist,
        rsi14: bundle.summary.latestRsi14,
        rsiRegime: bundle.summary.rsiRegime,
        macdHist: bundle.summary.latestMacdHist,
        macdRegime: bundle.summary.macdRegime,
        ema20: bundle.summary.latestEma20,
        ema50: bundle.summary.latestEma50,
        atr14,
        atrPct: atr14 !== null && lastClose > 0 ? round2((atr14 / lastClose) * 100) : null,
        high20d,
        low20d,
        nearestSupport,
        nearestResistance,
      });
    }

    this.techCache = nextCache;
    this.techCacheKey = key;
  }

  public evaluateSetups(
    snapshot: LiveTerminalSnapshot,
    riskConfig: RiskManagementConfig,
    recordLedger = true
  ): LiveTradeSetupCard[] {
    const { summary, stocks } = snapshot;
    this.ensureTechnicalCache(summary.tradingDate);
    const nepseChg = summary.nepseIndex?.perChange ?? 0;

    // Derive win-rate hint by setup type from historical ledger
    const accuracy = this.getSetupAccuracySummary(snapshot);
    const winHintByType = new Map<string, number>();
    for (const item of accuracy.bySignalType) {
      if (item.resolved >= 3) winHintByType.set(item.signalType, item.winRatePct);
    }

    const cards: LiveTradeSetupCard[] = [];

    for (const s of stocks) {
      if (s.ltp <= 0 || s.volume <= 0 || s.turnover < 400_000) continue;

      const tech = this.techCache.get(s.symbol);
      const { upperCircuit, lowerCircuit } = computeNepseCircuitLimits(
        s.prevClose > 0 ? s.prevClose : s.ltp
      );
      const distUpperPct =
        upperCircuit > 0 ? round2(((upperCircuit - s.ltp) / s.ltp) * 100) : 10;
      const distLowerPct =
        lowerCircuit > 0 ? round2(((s.ltp - lowerCircuit) / s.ltp) * 100) : 10;
      const nearCircuitLock = distUpperPct <= 1.2 || distLowerPct <= 1.2;

      const rsVsNepse = round2(s.changePct - nepseChg);
      const vwap = s.vwap && s.vwap > 0 ? s.vwap : null;
      const vwapSpread = s.vwapSpreadPct;
      const atr = tech?.atr14 && tech.atr14 > 0 ? tech.atr14 : round2(Math.max(s.ltp * 0.02, s.high - s.low));
      const rsi = tech?.rsi14 ?? null;
      const macdHist = tech?.macdHist ?? null;
      const macdBullish =
        tech?.macdRegime === 'Bullish Cross / Expanding' || tech?.macdRegime === 'Positive Momentum';
      const macdBearish =
        tech?.macdRegime === 'Bearish Cross / Weakening' || tech?.macdRegime === 'Negative Momentum';
      const aboveEma20 = tech?.ema20 ? s.ltp >= tech.ema20 : s.changePct > 0;
      const trendUp =
        tech?.ema20 && tech?.ema50 ? tech.ema20 >= tech.ema50 : aboveEma20;

      const orbPattern = s.intradayPatterns.find((p) => p.id === 'orb');
      const vwapReclaimPattern = s.intradayPatterns.find((p) => p.id === 'vwap_reclaim');
      const morningFadePattern = s.intradayPatterns.find((p) => p.id === 'morning_fade');

      // Pick the single strongest/most accurate setup archetype for this stock
      let signalType: SetupSignalType | null = null;
      let direction: SetupDirection = 'Long Setup';
      const reasons: string[] = [];

      // 1. Check Reversal / Exit Warning first for capital preservation (retail long-only protection)
      if (
        s.divergenceType === 'Bearish Distribution Divergence' ||
        Boolean(morningFadePattern) ||
        (s.high > s.prevClose * 1.02 && s.closePosPct <= 32 && s.rvol >= 1.35) ||
        (rsi !== null && rsi >= 75 && vwap !== null && s.ltp < vwap && s.rvol >= 1.3) ||
        (macdBearish && s.changePct <= -2.2 && s.rvol >= 1.5 && s.closePosPct <= 35)
      ) {
        signalType = 'Reversal / Exit Warning';
        direction = 'Exit / Take-Profit Warning';
        if (s.divergenceType === 'Bearish Distribution Divergence') {
          reasons.push(
            `High-volume distribution divergence (${s.rvol.toFixed(2)}x RVOL while falling ${s.changePct.toFixed(2)}%).`
          );
        }
        if (morningFadePattern) {
          reasons.push(morningFadePattern.evidence);
        }
        if (rsi !== null && rsi >= 75) {
          reasons.push(`Overbought RSI (${rsi.toFixed(1)}) stalling below intraday VWAP.`);
        }
        if (s.closePosPct <= 35) {
          reasons.push(
            `Weak intraday close position (${s.closePosPct.toFixed(0)}% of Rs ${s.low.toFixed(1)}–${s.high.toFixed(1)} range).`
          );
        }
      } else if (orbPattern && s.rvol >= 1.3 && s.changePct > 0.5) {
        // 2. Opening Range Breakout
        signalType = 'Opening Range Breakout';
        reasons.push(orbPattern.evidence);
        if (vwap !== null && s.ltp >= vwap) {
          reasons.push(`Holding above session VWAP (Rs ${vwap.toFixed(1)}, +${(vwapSpread ?? 0).toFixed(2)}%).`);
        }
        if (rsVsNepse > 0.5) {
          reasons.push(`Outperforming NEPSE index by +${rsVsNepse.toFixed(2)}%.`);
        }
      } else if (
        s.breakoutWatch.stage === 'Breaking Out' ||
        s.breakoutWatch.stage === 'Approaching High' ||
        s.breakoutWatch.stage === 'Coiling Near High'
      ) {
        // 3. Early Breakout Detection
        signalType = 'Early Breakout';
        reasons.push(s.breakoutWatch.note);
        if (s.rvol >= 1.3 || s.rto >= 1.3) {
          reasons.push(`Elevated participation: ${s.rvol.toFixed(2)}x RVOL and ${s.rto.toFixed(2)}x RTO.`);
        }
        if (macdBullish) {
          reasons.push(`Daily MACD ${tech?.macdRegime} supports breakout continuation.`);
        }
      } else if (
        (trendUp || (rsi !== null && rsi >= 44 && rsi <= 64)) &&
        ((vwapSpread !== null && vwapSpread >= -1.1 && vwapSpread <= 1.1) || Boolean(vwapReclaimPattern)) &&
        s.closePosPct >= 52 &&
        s.changePct >= -0.8 &&
        s.rvol >= 1.05
      ) {
        // 4. Pullback Opportunity
        signalType = 'Pullback Opportunity';
        if (vwapReclaimPattern) {
          reasons.push(vwapReclaimPattern.evidence);
        } else if (vwap !== null) {
          reasons.push(`Controlled pullback testing VWAP zone (Rs ${vwap.toFixed(1)}, spread ${(vwapSpread ?? 0).toFixed(2)}%).`);
        }
        if (tech?.ema20 && Math.abs(((s.ltp - tech.ema20) / tech.ema20) * 100) <= 3.0) {
          reasons.push(`Trading within dynamic EMA20 support zone (Rs ${tech.ema20.toFixed(1)}).`);
        }
        if (rsi !== null) {
          reasons.push(`Healthy RSI(14) at ${rsi.toFixed(1)} with room before overbought levels.`);
        }
      } else if (
        s.rvol >= 1.5 &&
        s.rto >= 1.5 &&
        s.changePct >= 1.5 &&
        s.closePosPct >= 62 &&
        (vwap === null || s.ltp >= vwap)
      ) {
        // 5. Momentum Continuation
        signalType = 'Momentum Continuation';
        reasons.push(
          `Strong price-volume thrust (+${s.changePct.toFixed(2)}%) on ${s.rvol.toFixed(2)}x RVOL and ${s.rto.toFixed(2)}x RTO.`
        );
        if (rsVsNepse >= 0.8) {
          reasons.push(`Relative strength leader (+${rsVsNepse.toFixed(2)}% vs NEPSE).`);
        }
        if ((s.delta5mPricePct ?? 0) > 0.25) {
          reasons.push(`Fresh 5-minute acceleration (+${(s.delta5mPricePct ?? 0).toFixed(2)}%).`);
        }
      } else if (
        s.divergenceType === 'Stealth Accumulation / Churn' ||
        s.divergenceType === 'Unconfirmed Low-Vol Rally'
      ) {
        // 6. Volume-Price Divergence
        signalType = 'Volume-Price Divergence';
        if (s.divergenceType === 'Unconfirmed Low-Vol Rally') {
          direction = 'Exit / Take-Profit Warning';
        }
        reasons.push(
          s.divergenceDetail ||
            `${s.divergenceType}: RVOL ${s.rvol.toFixed(2)}x vs price change ${s.changePct.toFixed(2)}%.`
        );
      }

      if (!signalType) continue;

      // Build confirmation checklist
      const hasMinLiq =
        s.turnover >= riskConfig.minTurnoverNpr && s.liquidityTier !== 'Thin / Impact Risk';
      const hasRvolConfirm = s.rvol >= 1.4 && s.rto >= 1.3;
      const hasVwapConfirm =
        direction === 'Long Setup'
          ? vwap !== null && s.ltp >= vwap * 0.998
          : vwap === null || s.ltp <= vwap * 1.002;
      const hasTechConfirm =
        direction === 'Long Setup'
          ? (rsi === null || (rsi >= 45 && rsi <= 73)) && !macdBearish
          : (rsi !== null && rsi >= 65) || macdBearish || s.closePosPct <= 40;
      const hasCircuitHeadroom =
        direction === 'Long Setup' ? distUpperPct >= 1.5 : distLowerPct >= 1.0;

      const checklist = [
        {
          label: 'Turnover & Liquidity',
          met: hasMinLiq,
          detail: hasMinLiq
            ? `Rs ${(s.turnover / 1e7).toFixed(2)} Cr (${s.liquidityTier})`
            : `Thin liquidity Rs ${(s.turnover / 1e5).toFixed(1)}L (${s.liquidityTier})`,
        },
        {
          label: 'Relative Volume / Turnover',
          met: hasRvolConfirm,
          detail: `${s.rvol.toFixed(2)}x RVOL · ${s.rto.toFixed(2)}x RTO`,
        },
        {
          label: direction === 'Long Setup' ? 'VWAP Hold / Reclaim' : 'Below VWAP / Weak Close',
          met: hasVwapConfirm,
          detail:
            vwap !== null
              ? `LTP Rs ${s.ltp.toFixed(1)} vs VWAP Rs ${vwap.toFixed(1)}`
              : 'VWAP unavailable on active feed',
        },
        {
          label: 'Momentum & Indicator Regime',
          met: hasTechConfirm,
          detail: `RSI ${rsi !== null ? rsi.toFixed(1) : 'N/A'} · MACD ${tech?.macdRegime ?? 'N/A'} · RS ${rsVsNepse >= 0 ? '+' : ''}${rsVsNepse.toFixed(1)}%`,
        },
        {
          label: 'NEPSE Circuit & Range Room',
          met: hasCircuitHeadroom,
          detail:
            direction === 'Long Setup'
              ? `${distUpperPct.toFixed(1)}% room to +10% circuit (Rs ${upperCircuit.toFixed(1)})`
              : `${distLowerPct.toFixed(1)}% above -10% lower circuit`,
        },
      ];

      const metCount = checklist.filter((c) => c.met).length;

      // Compute Entry Zone, Stop Loss, Invalidation, Targets (tick aligned)
      let entryMin = roundToNepseTick(s.ltp * 0.994);
      let entryMax = roundToNepseTick(s.ltp * 1.005);
      const entryIdeal = roundToNepseTick(
        vwap && direction === 'Long Setup' && s.ltp > vwap
          ? Math.max(s.ltp * 0.995, (s.ltp + vwap) / 2)
          : s.ltp
      );
      if (entryMin > entryMax) [entryMin, entryMax] = [entryMax, entryMin];

      let stopLoss = 0;
      let invalidationLevel = 0;
      let targets: number[] = [];

      if (direction === 'Long Setup') {
        const stopFromAtr = entryIdeal - atr * 1.15;
        const stopFromLow = s.low > 0 ? s.low - Math.max(0.5, atr * 0.25) : stopFromAtr;
        const stopFromVwap = vwap ? vwap - atr * 0.7 : stopFromAtr;
        const rawStop = Math.max(
          lowerCircuit,
          Math.min(entryIdeal * 0.975, Math.max(stopFromAtr, Math.min(stopFromLow, stopFromVwap)))
        );
        // Clamp risk between 2.2% and 6.5% so R:R remains structurally meaningful
        stopLoss = roundToNepseTick(
          Math.max(entryIdeal * 0.935, Math.min(entryIdeal * 0.978, rawStop))
        );
        invalidationLevel = roundToNepseTick(
          tech?.nearestSupport && tech.nearestSupport < stopLoss
            ? tech.nearestSupport
            : Math.max(lowerCircuit, stopLoss - Math.max(1, atr * 0.2))
        );

        const riskDist = Math.max(entryIdeal * 0.02, entryIdeal - stopLoss);
        const t1 = roundToNepseTick(entryIdeal + riskDist * 1.6);
        const t2 = roundToNepseTick(entryIdeal + riskDist * 2.5);
        const t3 = roundToNepseTick(entryIdeal + riskDist * 3.6);
        targets = [t1, t2, t3];
      } else {
        // Exit / Take-Profit Warning: invalidation is reclaiming high/resistance; downside support zones
        stopLoss = roundToNepseTick(Math.min(upperCircuit, Math.max(s.high, s.ltp * 1.02)));
        invalidationLevel = stopLoss;
        const t1 = roundToNepseTick(tech?.nearestSupport ?? s.ltp * 0.96);
        const t2 = roundToNepseTick(Math.max(lowerCircuit, s.ltp * 0.93));
        targets = [t1, t2];
      }

      const rrCalc =
        direction === 'Long Setup'
          ? computeAfterCostRr({
              entryPrice: entryIdeal,
              stopLoss,
              targetPrice: targets[0],
              sampleCapitalNpr: Math.min(200_000, riskConfig.accountCapitalNpr * 0.25),
              slippagePct: riskConfig.slippagePct,
              cgtRatePct: riskConfig.cgtRatePct,
            })
          : { grossRr: null, netRr: null, breakevenPrice: entryIdeal };

      // Confidence score breakdown (0..100)
      const volPts = Math.min(25, Math.round(((s.rvol + s.rto) / 2) * 8));
      const techPts = Math.min(
        25,
        (hasVwapConfirm ? 9 : 2) +
          (hasTechConfirm ? 10 : 3) +
          (rsVsNepse > 0.5 && direction === 'Long Setup' ? 6 : direction !== 'Long Setup' ? 6 : 2)
      );
      const structurePts = Math.min(
        25,
        (s.breakoutWatch.stage === 'Breaking Out' ? 16 : s.breakoutWatch.stage !== 'None' ? 11 : 7) +
          (s.intradayPatterns.length > 0 ? 9 : 4)
      );
      const execPts = Math.min(
        25,
        (hasMinLiq ? 13 : 4) +
          (hasCircuitHeadroom ? 7 : 1) +
          (rrCalc.netRr !== null && rrCalc.netRr >= riskConfig.minNetRr ? 5 : direction !== 'Long Setup' ? 5 : 1)
      );
      const confidenceScore = Math.max(10, Math.min(98, volPts + techPts + structurePts + execPts));

      // Strict Confirmation Tier classification
      let confirmationTier: SetupConfirmationTier = 'Speculative';
      if (
        metCount >= 4 &&
        hasMinLiq &&
        hasCircuitHeadroom &&
        confidenceScore >= 64 &&
        (direction !== 'Long Setup' || (rrCalc.netRr !== null && rrCalc.netRr >= 1.25))
      ) {
        confirmationTier = 'Confirmed';
      } else if (metCount >= 3 && s.turnover >= 1_000_000 && confidenceScore >= 46) {
        confirmationTier = 'Early Warning';
      }

      const riskFlags: string[] = [...s.riskFlags, ...s.liquidityFlags];
      if (nearCircuitLock) {
        riskFlags.push(
          `Near NEPSE ±10% daily circuit (${distUpperPct <= 1.2 ? 'upper lock' : 'lower lock'}).`
        );
      }
      if (direction === 'Long Setup' && rrCalc.netRr !== null && rrCalc.netRr < riskConfig.minNetRr) {
        riskFlags.push(
          `Net after-cost R:R to T1 is 1:${rrCalc.netRr.toFixed(2)} (below ${riskConfig.minNetRr.toFixed(2)} target).`
        );
      }
      if (direction === 'Long Setup' && targets[0] > upperCircuit && upperCircuit > 0) {
        riskFlags.push(
          `T1 (Rs ${targets[0].toFixed(1)}) sits above today's +10% circuit (Rs ${upperCircuit.toFixed(1)}) — multi-session target.`
        );
      }
      if (summary.dataMode !== 'LIVE') {
        riskFlags.push(`Session state is ${summary.dataMode} (not live matching hours).`);
      }

      cards.push({
        id: `${summary.tradingDate}-${s.symbol}-${signalType.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        symbol: s.symbol,
        securityId: s.securityId ?? null,
        companyName: s.companyName,
        sector: s.sector,
        signalType,
        direction,
        confirmationTier,
        detectedAt: s.signals[0]?.firstDetectedAt ?? summary.observedAt,
        ltp: s.ltp,
        changePct: s.changePct,
        turnover: s.turnover,
        rvol: s.rvol,
        rto: s.rto,
        confirmationConditions: checklist,
        entryZone: { min: entryMin, max: entryMax, ideal: entryIdeal },
        invalidationLevel,
        stopLoss,
        targets,
        grossRr: rrCalc.grossRr,
        netAfterCostRr: rrCalc.netRr,
        confidenceScore,
        scoreFactors: [
          { label: 'Volume & Turnover Pace', points: volPts, maxPoints: 25 },
          { label: 'VWAP, RSI, MACD & RS', points: techPts, maxPoints: 25 },
          { label: 'Price Structure & Pattern', points: structurePts, maxPoints: 25 },
          { label: 'NEPSE Liquidity & Net R:R', points: execPts, maxPoints: 25 },
        ],
        reasons: reasons.slice(0, 4),
        riskFlags: Array.from(new Set(riskFlags)).slice(0, 5),
        nepseConstraints: {
          upperCircuit,
          lowerCircuit,
          distToUpperCircuitPct: distUpperPct,
          distToLowerCircuitPct: distLowerPct,
          nearCircuitLock,
          tickSize: 0.1,
          liquidityTier: s.liquidityTier,
          amihudIlliquidity: s.amihudIlliquidity,
          tPlus2Note: 'NEPSE T+2 settlement: purchased shares cannot be sold short intraday before settlement.',
          shortSellNote:
            direction === 'Exit / Take-Profit Warning'
              ? 'NEPSE retail trading is long-only: treat as exit, trailing stop, or profit-protection alert.'
              : 'Long-only equity setup; align orders to Rs 0.10 ticks within ±10% daily limits.',
        },
        indicators: {
          vwap,
          vwapSpreadPct: vwapSpread,
          rsi14: rsi,
          rsiRegime: tech?.rsiRegime ?? 'Unavailable',
          macdHist,
          macdRegime: tech?.macdRegime ?? 'Unavailable',
          ema20: tech?.ema20 ?? null,
          ema50: tech?.ema50 ?? null,
          atr14: atr,
          atrPct: tech?.atrPct ?? round2((atr / s.ltp) * 100),
          rsVsNepsePct: rsVsNepse,
          nearestSupport: tech?.nearestSupport ?? null,
          nearestResistance: tech?.nearestResistance ?? null,
        },
        historicalWinRateHint: winHintByType.get(signalType) ?? null,
      });
    }

    const tierRank: Record<SetupConfirmationTier, number> = {
      Confirmed: 0,
      'Early Warning': 1,
      Speculative: 2,
    };
    cards.sort(
      (a, b) =>
        tierRank[a.confirmationTier] - tierRank[b.confirmationTier] ||
        (a.direction === 'Long Setup' ? 0 : 1) - (b.direction === 'Long Setup' ? 0 : 1) ||
        b.confidenceScore - a.confidenceScore ||
        b.turnover - a.turnover
    );

    if (recordLedger) {
      this.recordAndEvaluateLedger(summary.tradingDate, cards, stocks);
    }

    return cards.slice(0, 120);
  }

  private recordAndEvaluateLedger(
    tradingDate: string,
    cards: LiveTradeSetupCard[],
    stocks: LiveStockQuantum[]
  ): void {
    let changed = false;

    // 1. Append new high-signal Confirmed / Early Warning setups to ledger
    for (const card of cards) {
      if (card.confirmationTier === 'Speculative') continue;
      if (card.confidenceScore < 58) continue;
      const key = `${tradingDate}:${card.symbol}:${card.signalType}`;
      if (this.ledgerDedupe.has(key)) continue;
      this.ledgerDedupe.add(key);
      this.setupLedger.unshift({
        id: card.id,
        detectedAt: card.detectedAt,
        tradingDate,
        symbol: card.symbol,
        signalType: card.signalType,
        direction: card.direction,
        confirmationTier: card.confirmationTier,
        confidenceScore: card.confidenceScore,
        entryPrice: card.entryZone.ideal,
        stopLoss: card.stopLoss,
        target1: card.targets[0] ?? card.entryZone.ideal,
        mfePct: 0,
        maePct: 0,
        lastObservedPrice: card.ltp,
        outcome: 'Pending',
      });
      changed = true;
    }

    // 2. Continuously evaluate active/prior setup outcomes against current live LTP + subsequent MarketStore prices
    const liveMap = new Map(stocks.map((s) => [s.symbol, s]));
    const activeEntries = this.setupLedger.slice(0, 200);
    const priorSyms = Array.from(
      new Set(activeEntries.filter((e) => e.tradingDate < tradingDate).map((e) => e.symbol))
    );
    const batchHistMap =
      priorSyms.length > 0
        ? this.store.repo.getMultiSymbolHistory(priorSyms, undefined, 25)
        : new Map<string, PriceRow[]>();
    for (const entry of activeEntries) {
      const live = liveMap.get(entry.symbol);
      let evalHigh = live ? live.high : null;
      let evalLow = live ? live.low : null;
      let currentPrice = live ? live.ltp : null;

      if (entry.tradingDate < tradingDate) {
        const hist = batchHistMap.get(entry.symbol) || [];
        const subsequent = hist.filter((r) => r.date > entry.tradingDate);
        if (subsequent.length > 0) {
          evalHigh = Math.max(...subsequent.map((r) => r.high));
          evalLow = Math.min(...subsequent.map((r) => r.low));
          currentPrice = subsequent[subsequent.length - 1].close;
        }
      }

      if (currentPrice === null || currentPrice <= 0 || entry.entryPrice <= 0) continue;

      if (entry.direction === 'Long Setup') {
        const favorablePrice = Math.max(currentPrice, evalHigh ?? currentPrice);
        const adversePrice = Math.min(currentPrice, evalLow ?? currentPrice);
        const mfe = round2(((favorablePrice - entry.entryPrice) / entry.entryPrice) * 100);
        const mae = round2(((adversePrice - entry.entryPrice) / entry.entryPrice) * 100);
        if (mfe > entry.mfePct) {
          entry.mfePct = mfe;
          changed = true;
        }
        if (mae < entry.maePct) {
          entry.maePct = mae;
          changed = true;
        }
        if (entry.lastObservedPrice !== currentPrice) {
          entry.lastObservedPrice = currentPrice;
          changed = true;
        }

        if (entry.outcome !== 'Target 1 Hit' && entry.outcome !== 'Stop Hit') {
          if (favorablePrice >= entry.target1) {
            entry.outcome = 'Target 1 Hit';
            changed = true;
          } else if (adversePrice <= entry.stopLoss) {
            entry.outcome = 'Stop Hit';
            changed = true;
          } else {
            const ret = ((currentPrice - entry.entryPrice) / entry.entryPrice) * 100;
            if (ret >= 0.8) entry.outcome = 'Favorable Drift';
            else if (ret <= -0.8) entry.outcome = 'Adverse Drift';
          }
        }
      } else {
        // Exit Warning succeeds if price stays below or drops further from warning level
        const retDown = round2(((entry.entryPrice - currentPrice) / entry.entryPrice) * 100);
        if (retDown > entry.mfePct) {
          entry.mfePct = retDown;
          changed = true;
        }
        if (entry.lastObservedPrice !== currentPrice) {
          entry.lastObservedPrice = currentPrice;
          changed = true;
        }
        if (entry.outcome !== 'Target 1 Hit' && entry.outcome !== 'Stop Hit') {
          if (currentPrice <= entry.target1) {
            entry.outcome = 'Target 1 Hit';
            changed = true;
          } else if (currentPrice >= entry.stopLoss) {
            entry.outcome = 'Stop Hit';
            changed = true;
          } else if (retDown >= 0.8) {
            entry.outcome = 'Favorable Drift';
          } else if (retDown <= -0.8) {
            entry.outcome = 'Adverse Drift';
          }
        }
      }
    }

    if (changed) {
      if (this.setupLedger.length > 400) this.setupLedger.length = 400;
      this.saveLedger();
    }
  }

  public getSetupAccuracySummary(snapshot?: LiveTerminalSnapshot): SetupAccuracySummary {
    const liveMap = new Map((snapshot?.stocks ?? []).map((s) => [s.symbol, s]));
    const recentEntries: SetupLedgerEntry[] = this.setupLedger.slice(0, 60).map((e) => {
      const curPrice = liveMap.get(e.symbol)?.ltp ?? e.lastObservedPrice ?? null;
      const netRet =
        curPrice && e.entryPrice > 0
          ? e.direction === 'Long Setup'
            ? round2(((curPrice - e.entryPrice) / e.entryPrice) * 100 - 0.85) // approx round-trip cost drag
            : round2(((e.entryPrice - curPrice) / e.entryPrice) * 100)
          : null;
      return {
        id: e.id,
        detectedAt: e.detectedAt,
        tradingDate: e.tradingDate,
        symbol: e.symbol,
        signalType: e.signalType,
        direction: e.direction,
        confirmationTier: e.confirmationTier,
        confidenceScore: e.confidenceScore,
        entryPrice: e.entryPrice,
        stopLoss: e.stopLoss,
        target1: e.target1,
        currentPrice: curPrice,
        mfePct: e.mfePct,
        maePct: e.maePct,
        netReturnPct: netRet,
        outcome: e.outcome,
      };
    });

    const resolved = recentEntries.filter(
      (e) => e.outcome === 'Target 1 Hit' || e.outcome === 'Stop Hit' || e.outcome === 'Favorable Drift' || e.outcome === 'Adverse Drift'
    );
    const wins = resolved.filter(
      (e) => e.outcome === 'Target 1 Hit' || e.outcome === 'Favorable Drift'
    );

    const groupBy = (keyFn: (e: SetupLedgerEntry) => string) => {
      const m = new Map<
        string,
        { count: number; resolved: number; wins: number; retSum: number }
      >();
      for (const e of recentEntries) {
        const k = keyFn(e);
        const cur = m.get(k) || { count: 0, resolved: 0, wins: 0, retSum: 0 };
        cur.count += 1;
        if (e.outcome !== 'Pending') {
          cur.resolved += 1;
          if (e.outcome === 'Target 1 Hit' || e.outcome === 'Favorable Drift') cur.wins += 1;
          cur.retSum += e.netReturnPct ?? 0;
        }
        m.set(k, cur);
      }
      return Array.from(m.entries()).map(([key, v]) => ({
        key,
        count: v.count,
        resolved: v.resolved,
        winRatePct: v.resolved > 0 ? round2((v.wins / v.resolved) * 100) : 0,
        avgReturnPct: v.resolved > 0 ? round2(v.retSum / v.resolved) : 0,
      }));
    };

    return {
      totalTracked: this.setupLedger.length,
      resolvedCount: resolved.length,
      winRatePct: resolved.length > 0 ? round2((wins.length / resolved.length) * 100) : 0,
      avgNetReturnPct:
        resolved.length > 0
          ? round2(
              resolved.reduce((acc, e) => acc + (e.netReturnPct ?? 0), 0) / resolved.length
            )
          : 0,
      avgMfePct:
        recentEntries.length > 0
          ? round2(
              recentEntries.reduce((acc, e) => acc + e.mfePct, 0) / recentEntries.length
            )
          : 0,
      avgMaePct:
        recentEntries.length > 0
          ? round2(
              recentEntries.reduce((acc, e) => acc + e.maePct, 0) / recentEntries.length
            )
          : 0,
      bySignalType: groupBy((e) => e.signalType).map((x) => ({
        signalType: x.key,
        count: x.count,
        resolved: x.resolved,
        winRatePct: x.winRatePct,
        avgReturnPct: x.avgReturnPct,
      })),
      byTier: groupBy((e) => e.confirmationTier).map((x) => ({
        tier: x.key,
        count: x.count,
        resolved: x.resolved,
        winRatePct: x.winRatePct,
        avgReturnPct: x.avgReturnPct,
      })),
      recentEntries,
    };
  }
}
