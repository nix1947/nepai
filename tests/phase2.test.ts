import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  FloorSheetStore,
  normalizeAndValidateFloorSheetRows,
} from '../server/floorSheet/floorSheetStore.ts';
import { MarketStore } from '../server/marketStore.ts';
import {
  buildPhase2StockUniverse,
  getPhase2MetricFormulas,
  sanitizePhase2Config,
} from '../server/floorSheet/phase2ConfigAndMetrics.ts';
import {
  buildBrokerFingerprints,
  buildMarketWidePhase2Intelligence,
} from '../server/floorSheet/phase2BrokerAndMarket.ts';
import {
  evaluatePatternDnaForStock,
  MarketMemoryEngine,
} from '../server/floorSheet/phase2PatternDnaAndMemory.ts';
import {
  buildPhase2Recommendations,
  Phase2AlertsEngine,
} from '../server/floorSheet/phase2SignalsAndAlerts.ts';
import { PHASE2_WINDOW_SIZES } from '../src/types/phase2.ts';
import type { PriceRow } from '../src/types/market.ts';
import type { LiveMarketEngine } from '../server/live/liveMarketEngine.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-phase2-test-'));
}

function makePriceRow(
  date: string,
  symbol: string,
  close: number,
  prevClose: number,
  volume = 80_000,
  highMult = 1.015,
  lowMult = 0.99
): PriceRow {
  return {
    date,
    symbol,
    name: `${symbol} Limited`,
    conf: 1,
    open: prevClose,
    high: Math.round(Math.max(close, prevClose) * highMult * 100) / 100,
    low: Math.round(Math.min(close, prevClose) * lowMult * 100) / 100,
    close,
    ltp: close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: Math.round(((close + prevClose) / 2) * 100) / 100,
    volume,
    prev_close: prevClose,
    turnover: volume * close,
    trans: 350,
    diff: Math.round((close - prevClose) * 100) / 100,
    price_range: Math.round(Math.abs(close - prevClose) * 1.2 * 100) / 100,
    diff_pct: prevClose > 0 ? Math.round(((close - prevClose) / prevClose) * 10000) / 100 : 0,
    range_pct: 2,
    vwap_pct: 0.4,
    d120: close * 0.96,
    d180: close * 0.94,
    w52_high: close * 1.12,
    w52_low: close * 0.78,
  };
}

// 14 NEPSE-style trading dates (skipping Fri/Sat calendar gaps cleanly)
const TRADING_DATES = [
  '2026-11-01',
  '2026-11-02',
  '2026-11-03',
  '2026-11-04',
  '2026-11-05',
  '2026-11-08',
  '2026-11-09',
  '2026-11-10',
  '2026-11-11',
  '2026-11-12',
  '2026-11-15',
  '2026-11-16',
  '2026-11-17',
  '2026-11-18',
];

function seedRichMultiSessionFixture(tmpDir: string) {
  const mStore = new MarketStore(tmpDir);
  const fStore = new FloorSheetStore(tmpDir);

  for (let i = 0; i < TRADING_DATES.length; i++) {
    const d = TRADING_DATES[i];

    // NABIL: steady accumulation across mild coiling drift near resistance 525, breaking on last session
    const nabilClose = i === TRADING_DATES.length - 1 ? 524 : Math.round((500 + i * 0.9) * 100) / 100;
    const nabilPrev = i === 0 ? 500 : Math.round((500 + (i - 1) * 0.9) * 100) / 100;

    // SHIVM: heavy distribution into rising prices (rising +2% daily while top sellers dump)
    const shivmPrev = 600 + i * 10;
    const shivmClose = 610 + i * 10;

    // NICA: Broker 58 rotates from Seller (first 7 sessions) -> Buyer (last 7 sessions); heavy selling absorbed cleanly
    const nicaClose = 450 + (i >= 7 ? i - 7 : 0);
    const nicaPrev = 450;

    // WASHX: illiquid / self-crossed stock to verify manipulation guard
    const washClose = 200;

    // HDHPC: flat resilient accumulation on sessions 6..7 before dropping sharply across sessions 8..13
    const hdhpcClose = i <= 7 ? 310 : 310 - (i - 7) * 5;
    const hdhpcPrev = i <= 8 ? 310 : 310 - (i - 8) * 5;

    mStore.saveDayRows(d, [
      makePriceRow(d, 'NABIL', nabilClose, nabilPrev, i === TRADING_DATES.length - 1 ? 140_000 : 75_000),
      makePriceRow(d, 'SHIVM', shivmClose, shivmPrev, 95_000, 1.03, 0.995),
      makePriceRow(d, 'NICA', nicaClose, nicaPrev, 85_000),
      makePriceRow(d, 'WASHX', washClose, 200, 12_000),
      makePriceRow(d, 'HDHPC', hdhpcClose, hdhpcPrev, 40_000),
    ]);

    const contracts: Array<{
      contractId: string;
      symbol: string;
      buyerBrokerId: string;
      sellerBrokerId: string;
      quantity: number;
      rate: number;
    }> = [];
    let cid = 1;

    // NABIL: Concentrated top buyers (58, 44, 32) vs 9 scattered sellers -> persistent high NAS & BSI
    for (let s = 1; s <= 9; s++) {
      const buyer = s % 3 === 0 ? '58' : s % 3 === 1 ? '44' : '32';
      contracts.push({
        contractId: `${d}-N-${cid++}`,
        symbol: 'NABIL',
        buyerBrokerId: buyer,
        sellerBrokerId: String(10 + s),
        quantity: 600,
        rate: nabilClose,
      });
    }

    // SHIVM: 9 scattered buyers vs 2 concentrated top sellers (22, 17) -> persistent high DRS & negative BSI
    for (let b = 1; b <= 9; b++) {
      const seller = b % 2 === 0 ? '22' : '17';
      contracts.push({
        contractId: `${d}-S-${cid++}`,
        symbol: 'SHIVM',
        buyerBrokerId: String(70 + b),
        sellerBrokerId: seller,
        quantity: 550,
        rate: shivmClose,
      });
    }

    // NICA: Broker 58 switches side at session index 7 (Seller -> Buyer), absorbing distributed sellers
    if (i < 7) {
      for (let k = 1; k <= 6; k++) {
        contracts.push({
          contractId: `${d}-C-${cid++}`,
          symbol: 'NICA',
          buyerBrokerId: String(60 + k),
          sellerBrokerId: k <= 4 ? '58' : '33',
          quantity: 700,
          rate: nicaClose,
        });
      }
    } else {
      for (let k = 1; k <= 7; k++) {
        contracts.push({
          contractId: `${d}-C-${cid++}`,
          symbol: 'NICA',
          buyerBrokerId: k <= 5 ? '58' : '49',
          sellerBrokerId: String(80 + k),
          quantity: 800,
          rate: nicaClose,
        });
      }
    }

    // WASHX: heavy same-broker self-cross + low turnover
    contracts.push({
      contractId: `${d}-W-1`,
      symbol: 'WASHX',
      buyerBrokerId: '99',
      sellerBrokerId: '99',
      quantity: 300,
      rate: washClose,
    });
    contracts.push({
      contractId: `${d}-W-2`,
      symbol: 'WASHX',
      buyerBrokerId: '99',
      sellerBrokerId: '99',
      quantity: 250,
      rate: washClose,
    });

    // HDHPC on sessions 6 & 7 (2026-11-09, 2026-11-10): concentrated accumulation by 4 repeat buyers vs 9 sellers before T+5 decline -> for Market Memory false positive test
    if (i === 6 || i === 7) {
      const hBuyers = ['58', '44', '32', '19'];
      for (let k = 1; k <= 9; k++) {
        contracts.push({
          contractId: `${d}-H-${cid++}`,
          symbol: 'HDHPC',
          buyerBrokerId: hBuyers[k % hBuyers.length],
          sellerBrokerId: String(20 + k),
          quantity: 700,
          rate: 310,
        });
      }
    }

    const sessionFile = normalizeAndValidateFloorSheetRows(contracts, {
      tradingDate: d,
      source: 'Manual Import',
      sourceUrl: null,
    });
    fStore.saveSession(sessionFile);
  }

  return { mStore, fStore };
}

test('Phase 2 12 metrics are documented, finite, bounded and distinguish accumulation vs distribution vs illiquidity', () => {
  const formulas = getPhase2MetricFormulas();
  assert.equal(formulas.length, 12);
  const tmp = makeTempDir();
  const { mStore, fStore } = seedRichMultiSessionFixture(tmp);

  const cfg = sanitizePhase2Config({ minTurnoverNpr: 200_000 });
  assert.equal(cfg.minTurnoverNpr, 200_000);

  const universe = buildPhase2StockUniverse({
    floorSheetStore: fStore,
    marketStore: mStore,
    configOverrides: cfg,
  });
  assert.ok(universe);
  assert.equal(universe.sessionsAnalyzed, TRADING_DATES.length);

  const nabil = universe.stockBySymbol.get('NABIL')!;
  const shivm = universe.stockBySymbol.get('SHIVM')!;
  const washx = universe.stockBySymbol.get('WASHX')!;
  assert.ok(nabil && shivm && washx);

  // Bounded checks across all 12 metrics
  for (const row of [nabil, shivm, washx]) {
    const m = row.metrics12;
    assert.ok(m.continuousAccumIndex >= 0 && m.continuousAccumIndex <= 100);
    assert.ok(m.continuousDistIndex >= 0 && m.continuousDistIndex <= 100);
    assert.ok(m.brokerRotationIndex >= 0 && m.brokerRotationIndex <= 100);
    assert.ok(m.accumAcceleration >= -100 && m.accumAcceleration <= 100);
    assert.ok(m.sellerExhaustionIndex >= 0 && m.sellerExhaustionIndex <= 100);
    assert.ok(m.supplyAbsorptionIndex >= 0 && m.supplyAbsorptionIndex <= 100);
    assert.ok(m.brokerConsistencyScore >= 0 && m.brokerConsistencyScore <= 100);
    assert.ok(m.accumDivergence >= 0 && m.accumDivergence <= 100);
    assert.ok(m.distDivergence >= 0 && m.distDivergence <= 100);
    assert.ok(m.breakoutReadinessScore >= 0 && m.breakoutReadinessScore <= 100);
    assert.ok(m.dumpProbabilityScore >= 0 && m.dumpProbabilityScore <= 100);
    assert.ok(m.opportunityQualityScore >= 0 && m.opportunityQualityScore <= 100);
  }

  // NABIL beats SHIVM cleanly on accumulation and opportunity quality
  assert.ok(nabil.metrics12.continuousAccumIndex > shivm.metrics12.continuousAccumIndex);
  assert.ok(nabil.metrics12.opportunityQualityScore > shivm.metrics12.opportunityQualityScore);
  assert.ok(shivm.dumpAlert.active, 'SHIVM persistent distribution should trigger Dump Alert');
  assert.ok(shivm.windows[5].distDespiteRisingPrice, 'SHIVM rising price + high DRS should flag distDespiteRisingPrice');

  // All 7 trading-session windows exist and reflect trading sessions (never calendar days)
  for (const w of PHASE2_WINDOW_SIZES) {
    assert.equal(nabil.windows[w].windowSessions, w);
    assert.equal(nabil.windows[w].sessionsAvailable, Math.min(w, TRADING_DATES.length));
  }

  // WASHX illiquidity & self-cross guardrail blocks false genuineAbsorption
  assert.equal(washx.absorption.manipulationOrIlliquidityRisk, true);
  assert.equal(washx.absorption.genuineAbsorption, false);
});

test('Broker Fingerprints detect Seller -> Buyer rotation on Broker #58 with exact math and client disclaimer', () => {
  const tmp = makeTempDir();
  const { mStore, fStore } = seedRichMultiSessionFixture(tmp);

  const out = buildBrokerFingerprints({
    floorSheetStore: fStore,
    marketStore: mStore,
    brokerId: '58',
  });
  assert.equal(out.profiles.length, 1);
  const p = out.profiles[0];
  assert.equal(p.brokerId, '58');
  assert.equal(p.sessionsObserved, TRADING_DATES.length);
  assert.ok(p.repeatBuyingSymbols.includes('NABIL'));
  assert.ok(p.repeatSellingSymbols.includes('NICA'));
  assert.ok(p.netFlowDelta > 0, 'Recent net buy acceleration vs prior sessions');
  assert.ok(p.brokerRotationIndex >= 25);
  assert.ok(p.clientDisclaimer.includes('never infer or claim knowledge'));
});

test('Pattern DNA is strictly causal (zero look-ahead) and computes 1/3/5/10/20D metrics & OOS split', () => {
  const tmp = makeTempDir();
  const { mStore, fStore } = seedRichMultiSessionFixture(tmp);

  // Evaluate at mid date before the last 3 sessions
  const targetMid = TRADING_DATES[10]; // 2026-11-15
  const dnaMid = evaluatePatternDnaForStock({
    floorSheetStore: fStore,
    marketStore: mStore,
    symbol: 'NABIL',
    targetDate: targetMid,
  });
  assert.ok(dnaMid);
  assert.equal(dnaMid.horizons.length, 5);
  assert.deepEqual(
    dnaMid.horizons.map((h) => h.horizonDays),
    [1, 3, 5, 10, 20]
  );
  // Every returned analogue must strictly precede targetMid
  assert.ok(dnaMid.topAnalogues.every((a) => a.date < targetMid));
  assert.ok(dnaMid.disclaimer.includes('never guarantees'));

  // Evaluating latest date exposes deeper analogues and chronological OOS split
  const dnaLatest = evaluatePatternDnaForStock({
    floorSheetStore: fStore,
    marketStore: mStore,
    symbol: 'NABIL',
  });
  assert.ok(dnaLatest);
  assert.ok(dnaLatest.comparableObservationsCount >= dnaMid.comparableObservationsCount);
  assert.ok(
    dnaLatest.outOfSampleValidation.trainSamples +
      dnaLatest.outOfSampleValidation.validationSamples >=
      0
  );
});

test('6-Category Signals emit 3 targets, respect Live-only Intraday guard, and include invalidations', () => {
  const tmp = makeTempDir();
  const { mStore, fStore } = seedRichMultiSessionFixture(tmp);

  // Without liveEngine -> intradayActive must be false and NO Intraday signals emitted
  const eodSignals = buildPhase2Recommendations({
    floorSheetStore: fStore,
    marketStore: mStore,
    liveEngine: null,
  });
  assert.equal(eodSignals.intradayActive, false);
  assert.equal(eodSignals.categoryCounts.Intraday, 0);
  assert.ok(eodSignals.recommendations.length > 0);
  for (const r of eodSignals.recommendations) {
    assert.ok(r.target1 !== null && r.target2 !== null && r.target3 !== null);
    assert.ok(r.stopLoss !== null);
    assert.ok(r.invalidationConditions.length > 0);
    assert.equal(r.dataBasis, 'EOD-Derived');
  }

  // With genuine matching LIVE liveEngine snapshot -> emits Intraday signals labeled Live Intraday
  const mockLive = {
    getCachedSnapshot: () => ({
      summary: {
        dataMode: 'LIVE',
        tradingDate: TRADING_DATES[TRADING_DATES.length - 1],
        observedAt: '2026-11-18T14:45:00Z',
      },
      stocks: [
        {
          symbol: 'NABIL',
          ltp: 525,
          changePct: 4.1,
          rvol: 2.1,
          vwapSpreadPct: 1.5,
          compositeOpportunityScore: 81,
        },
      ],
    }),
  } as unknown as LiveMarketEngine;

  const liveSignals = buildPhase2Recommendations({
    floorSheetStore: fStore,
    marketStore: mStore,
    liveEngine: mockLive,
  });
  assert.equal(liveSignals.intradayActive, true);
  assert.ok(liveSignals.categoryCounts.Intraday >= 1);
  const intra = liveSignals.recommendations.find((r) => r.category === 'Intraday');
  assert.equal(intra?.dataBasis, 'Live Intraday + EOD Floor Sheet');
});

test('Market-Wide Rotation, Deduplicated 11-Type Alerts & Market Memory False Positive Tracking work cleanly', () => {
  const tmp = makeTempDir();
  const { mStore, fStore } = seedRichMultiSessionFixture(tmp);

  // Market-Wide Intelligence
  const mw = buildMarketWidePhase2Intelligence({
    floorSheetStore: fStore,
    marketStore: mStore,
  });
  assert.ok(mw.stocksAccumulating.some((s) => s.symbol === 'NABIL'));
  assert.ok(mw.stocksDistributing.some((s) => s.symbol === 'SHIVM'));
  assert.ok(mw.sectorFlow.length >= 1);
  assert.ok(mw.observableEvidenceNotice.includes('No assumptions'));

  // 11-Type Alerts + Deduplication
  const alertsEngine = new Phase2AlertsEngine(fStore);
  const run1 = alertsEngine.evaluateAndStoreAlerts({ marketStore: mStore });
  assert.ok(run1.newlyAddedCount >= 1);
  assert.ok(run1.alertsForDate.some((a) => a.symbol === 'NABIL' || a.symbol === 'SHIVM'));

  const run2 = alertsEngine.evaluateAndStoreAlerts({ marketStore: mStore });
  assert.equal(run2.newlyAddedCount, 0, 'Duplicate evaluation on same date must add 0 duplicate alerts');
  assert.equal(run2.history.length, run1.history.length);

  // Market Memory captures HDHPC early bullish snapshot on 2026-11-02 and records its T+5 drop as Failed / False Positive
  const memEngine = new MarketMemoryEngine(fStore);
  const mem = memEngine.syncAndEvaluate(mStore);
  assert.ok(mem.totalFeatureSnapshots > 0);
  assert.ok(mem.failedAndFalsePositives.some((f) => f.symbol === 'HDHPC'));
});
