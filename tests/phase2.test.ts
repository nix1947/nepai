import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FloorSheetStore } from '../server/floorsheet/floorsheetStore.ts';
import {
  buildMarketWideIntelligence,
  computeAdvancedRecommendations,
  computePatternDna,
  MarketMemoryStore,
  Phase2AlertStore,
} from '../server/floorsheet/patternMemoryEngine.ts';
import {
  buildBrokerRotationAnalysis,
  buildPhase2RadarResponse,
  buildPhase2StockUniverse,
  clearPhase2SessionCache,
  PHASE2_METRIC_FORMULAS,
} from '../server/floorsheet/phase2Engine.ts';
import { MarketStore } from '../server/marketStore.ts';
import type { FloorSheetCollectionMetadata, FloorSheetContract } from '../src/types/floorsheet.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeMeta(date: string, contracts: FloorSheetContract[], status = 'CLOSE'): FloorSheetCollectionMetadata {
  return {
    businessDate: date,
    collectedAt: `${date}T15:30:00Z`,
    source: 'nepse_official',
    sourceUrl: 'https://nepalstock.com.np/floor-sheet',
    marketStatusAtFetch: status,
    expectedContracts: contracts.length,
    fetchedContracts: contracts.length,
    uniqueContracts: contracts.length,
    duplicateContractsRemoved: 0,
    rejectedMalformedRows: 0,
    completenessRatio: 1,
    isComplete: true,
    reportedTotalQty: contracts.reduce((s, c) => s + c.quantity, 0),
    reportedTotalAmount: contracts.reduce((s, c) => s + c.amount, 0),
    computedTotalQty: contracts.reduce((s, c) => s + c.quantity, 0),
    computedTotalAmount: contracts.reduce((s, c) => s + c.amount, 0),
    attempts: 1,
    warnings: [],
  };
}

function makePriceRow(opts: {
  date: string;
  symbol: string;
  close: number;
  prevClose?: number;
  turnover?: number;
}): PriceRow {
  const prev = opts.prevClose ?? opts.close;
  const diff = Math.round((opts.close - prev) * 100) / 100;
  const diffPct = prev > 0 ? Math.round((diff / prev) * 10000) / 100 : 0;
  return {
    date: opts.date,
    symbol: opts.symbol,
    name: `${opts.symbol} Ltd`,
    conf: null,
    open: opts.close * 0.995,
    high: opts.close * 1.015,
    low: opts.close * 0.985,
    close: opts.close,
    ltp: opts.close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: opts.close * 0.996,
    volume: 50_000,
    prev_close: prev,
    turnover: opts.turnover ?? 25_000_000,
    trans: 250,
    diff,
    price_range: opts.close * 0.03,
    diff_pct: diffPct,
    range_pct: 3,
    vwap_pct: 0.4,
    d120: opts.close * 0.92,
    d180: opts.close * 0.9,
    w52_high: opts.close * 1.15,
    w52_low: opts.close * 0.8,
    market_cap: 15_000_000_000,
  };
}

test('Phase 2 handles trading-session streaks across calendar holidays, all 12 normalized metrics [0..100], broker rotation flips, and dump detection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-phase2-m1-'));
  try {
    clearPhase2SessionCache();
    const marketStore = new MarketStore(tmpDir);
    const floorStore = new FloorSheetStore(tmpDir);

    // Non-contiguous calendar dates simulating Fri/Sat/holiday gaps -> must count as 4 CONSECUTIVE trading sessions!
    const tradingDays = ['2026-11-24', '2026-11-26', '2026-11-29', '2026-12-01'];

    tradingDays.forEach((d, idx) => {
      // NABIL: steady sideways price (500 -> 502 -> 503 -> 504) with persistent accumulation by Brokers #58 & #45
      // DUMPX: rising price (300 -> 306 -> 312 -> 318) while prior buyer #34 flips to heavy seller on Day 4
      marketStore.saveDayRows(d, [
        makePriceRow({
          date: d,
          symbol: 'NABIL',
          close: 500 + idx * 1.2,
          prevClose: 500 + Math.max(0, idx - 1) * 1.2,
          turnover: 30_000_000,
        }),
        makePriceRow({
          date: d,
          symbol: 'DUMPX',
          close: 300 + idx * 6,
          prevClose: 300 + Math.max(0, idx - 1) * 6,
          turnover: 25_000_000,
        }),
      ]);

      const contracts: FloorSheetContract[] = [
        // NABIL concentrated buying from #58 and #45 against 4 dispersed sellers
        { contractId: `${d}-n1`, symbol: 'NABIL', securityName: 'Nabil Bank', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '1', sellerBrokerName: 'B1', quantity: 20_000, rate: 500, amount: 10_000_000, businessDate: d, tradeTime: null },
        { contractId: `${d}-n2`, symbol: 'NABIL', securityName: 'Nabil Bank', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '2', sellerBrokerName: 'B2', quantity: 15_000, rate: 500, amount: 7_500_000, businessDate: d, tradeTime: null },
        { contractId: `${d}-n3`, symbol: 'NABIL', securityName: 'Nabil Bank', buyerBrokerId: '45', buyerBrokerName: 'B45', sellerBrokerId: '3', sellerBrokerName: 'B3', quantity: 15_000, rate: 500, amount: 7_500_000, businessDate: d, tradeTime: null },
        { contractId: `${d}-n4`, symbol: 'NABIL', securityName: 'Nabil Bank', buyerBrokerId: '45', buyerBrokerName: 'B45', sellerBrokerId: '4', sellerBrokerName: 'B4', quantity: 10_000, rate: 500, amount: 5_000_000, businessDate: d, tradeTime: null },
      ];

      if (idx < 3) {
        // Days 1-3: #34 accumulates DUMPX mildly
        contracts.push(
          { contractId: `${d}-d1`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '34', buyerBrokerName: 'B34', sellerBrokerId: '11', sellerBrokerName: 'B11', quantity: 12_000, rate: 305, amount: 3_660_000, businessDate: d, tradeTime: null },
          { contractId: `${d}-d2`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '12', buyerBrokerName: 'B12', sellerBrokerId: '13', sellerBrokerName: 'B13', quantity: 10_000, rate: 305, amount: 3_050_000, businessDate: d, tradeTime: null }
        );
      } else {
        // Day 4: #34 dumps heavily into dispersed buyers while price rises
        contracts.push(
          { contractId: `${d}-d1`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '21', buyerBrokerName: 'B21', sellerBrokerId: '34', sellerBrokerName: 'B34', quantity: 15_000, rate: 318, amount: 4_770_000, businessDate: d, tradeTime: null },
          { contractId: `${d}-d2`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '22', buyerBrokerName: 'B22', sellerBrokerId: '34', sellerBrokerName: 'B34', quantity: 15_000, rate: 318, amount: 4_770_000, businessDate: d, tradeTime: null },
          { contractId: `${d}-d3`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '23', buyerBrokerName: 'B23', sellerBrokerId: '34', sellerBrokerName: 'B34', quantity: 15_000, rate: 318, amount: 4_770_000, businessDate: d, tradeTime: null },
          { contractId: `${d}-d4`, symbol: 'DUMPX', securityName: 'Dump Corp', buyerBrokerId: '24', buyerBrokerName: 'B24', sellerBrokerId: '11', sellerBrokerName: 'B11', quantity: 8_000, rate: 318, amount: 2_544_000, businessDate: d, tradeTime: null }
        );
      }

      floorStore.saveDay(d, contracts, makeMeta(d, contracts), 'replace_if_complete');
    });

    const universe = buildPhase2StockUniverse({
      date: '2026-12-01',
      marketStore,
      floorStore,
      equityOnly: false,
    });
    assert.ok(universe);
    const nabil = universe.allStocks.find((s) => s.symbol === 'NABIL');
    const dumpx = universe.allStocks.find((s) => s.symbol === 'DUMPX');
    assert.ok(nabil && dumpx);

    // Verify calendar holiday gap did NOT break consecutive trading-session count!
    assert.equal(nabil.consecutiveAccumSessions, 4);
    assert.equal(nabil.accumDespiteSideways, true);
    assert.equal(nabil.windows[5]?.sessionsAvailable, 4);
    assert.equal(nabil.windows[5]?.repeatBuyBrokersCount, 2); // #58 and #45
    assert.ok(nabil.phase2Metrics.cai >= 70);
    assert.ok(nabil.phase2Metrics.oqs >= 65);

    // Verify all 12 normalized metrics stay strictly in [0, 100] and match formula doc count
    assert.equal(PHASE2_METRIC_FORMULAS.length, 12);
    for (const val of Object.values(nabil.phase2Metrics)) {
      assert.ok(val >= 0 && val <= 100, `Metric out of [0..100]: ${val}`);
    }

    // Verify DUMPX detected flipped buyer #34 -> seller + rising price divergence
    assert.ok(dumpx.dumpAlert !== null);
    assert.ok(dumpx.dumpAlert.flippedBuyerToSellerBrokers.includes('34'));
    assert.ok(dumpx.phase2Metrics.dps >= 55);

    // Verify Broker Rotation detected #34 transition (buyer_to_seller) & #58 repeat buying consistency
    const broRot = buildBrokerRotationAnalysis({ date: '2026-12-01', floorStore });
    assert.ok(broRot);
    const fp58 = broRot.fingerprints.find((b) => b.brokerId === '58');
    assert.ok(fp58 && fp58.participationConsistencyPct === 100 && fp58.repeatBuyingSessions === 4);
    assert.ok(broRot.transitions.some((t) => t.brokerId === '34' && t.transitionType === 'buyer_to_seller'));
  } finally {
    clearPhase2SessionCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pattern DNA enforces strict zero-lookahead, computes MFE/MAE/OOS split, Alert Store deduplicates, and Market Memory resolves & tracks failures', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-phase2-m2-'));
  try {
    clearPhase2SessionCache();
    const marketStore = new MarketStore(tmpDir);
    const floorStore = new FloorSheetStore(tmpDir);

    // Build 18 chronological sessions where NABIL & ALPHA exhibit price/flow patterns
    const dates = Array.from({ length: 18 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    dates.forEach((d, idx) => {
      const priceNabil = 500 + idx * 3;
      const priceFail = idx < 10 ? 400 + idx * 2 : 420 - (idx - 9) * 7; // Fails after session 10
      marketStore.saveDayRows(d, [
        makePriceRow({ date: d, symbol: 'NABIL', close: priceNabil, prevClose: priceNabil - 2, turnover: 35_000_000 }),
        makePriceRow({ date: d, symbol: 'FAILX', close: priceFail, prevClose: priceFail + (idx >= 10 ? 7 : -2), turnover: 20_000_000 }),
      ]);
    });

    // Save floor sheet on day 10 and day 17
    for (const fsDate of [dates[9], dates[16]]) {
      const contracts: FloorSheetContract[] = [
        { contractId: `${fsDate}-a`, symbol: 'NABIL', securityName: 'Nabil', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '1', sellerBrokerName: 'B1', quantity: 25_000, rate: 540, amount: 13_500_000, businessDate: fsDate, tradeTime: null },
        { contractId: `${fsDate}-b`, symbol: 'NABIL', securityName: 'Nabil', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '2', sellerBrokerName: 'B2', quantity: 20_000, rate: 540, amount: 10_800_000, businessDate: fsDate, tradeTime: null },
        { contractId: `${fsDate}-c`, symbol: 'FAILX', securityName: 'Failx', buyerBrokerId: '45', buyerBrokerName: 'B45', sellerBrokerId: '3', sellerBrokerName: 'B3', quantity: 15_000, rate: 418, amount: 6_270_000, businessDate: fsDate, tradeTime: null },
        { contractId: `${fsDate}-d`, symbol: 'FAILX', securityName: 'Failx', buyerBrokerId: '45', buyerBrokerName: 'B45', sellerBrokerId: '4', sellerBrokerName: 'B4', quantity: 15_000, rate: 418, amount: 6_270_000, businessDate: fsDate, tradeTime: null },
      ];
      floorStore.saveDay(fsDate, contracts, makeMeta(fsDate, contracts, 'CLOSE'), 'replace_if_complete');
    }

    // 1. Verify Pattern DNA zero look-ahead: evaluating asOfDate = dates[11] must be identical even if dates[12..17] are mutated
    const dnaBefore = computePatternDna({
      symbol: 'NABIL',
      asOfDate: dates[11],
      marketStore,
      floorStore,
    });
    assert.ok(dnaBefore);
    assert.equal(dnaBefore.horizons.length, 5); // [1, 3, 5, 10, 20]

    // Mutate future date dates[17] dramatically
    marketStore.saveDayRows(dates[17], [
      makePriceRow({ date: dates[17], symbol: 'NABIL', close: 10, prevClose: 540, turnover: 35_000_000 }),
      makePriceRow({ date: dates[17], symbol: 'FAILX', close: 10, prevClose: 360, turnover: 20_000_000 }),
    ]);
    const dnaAfterFutureMutation = computePatternDna({
      symbol: 'NABIL',
      asOfDate: dates[11],
      marketStore,
      floorStore,
    });
    assert.deepEqual(dnaAfterFutureMutation?.horizons, dnaBefore.horizons);

    // 2. Verify Recommendations (3 targets + EOD provenance) and Market-Wide intelligence
    const recs = computeAdvancedRecommendations({
      date: dates[16],
      marketStore,
      floorStore,
      equityOnly: false,
    });
    assert.ok(recs && recs.recommendations.length >= 2);
    assert.equal(recs.dataMode, 'EOD_DERIVED');
    assert.ok(recs.recommendations[0].target3 > recs.recommendations[0].target2);

    const mw = buildMarketWideIntelligence({
      date: dates[16],
      marketStore,
      floorStore,
      equityOnly: false,
    });
    assert.ok(mw && mw.sectorFlows.length >= 1);

    // 3. Verify Radar & Alert Store deduplication
    const radar = buildPhase2RadarResponse({ date: dates[16], marketStore, floorStore, equityOnly: false });
    assert.ok(radar && radar.formulas.length === 12);

    const alertStore = new Phase2AlertStore(tmpDir);
    const run1 = alertStore.evaluateAndPersist({ date: dates[16], marketStore, floorStore, equityOnly: false });
    const run2 = alertStore.evaluateAndPersist({ date: dates[16], marketStore, floorStore, equityOnly: false });
    assert.ok(run1 && run2);
    assert.equal(run1.history.length, run2.history.length); // Strictly idempotent, no duplicates

    // Test rule threshold edit
    alertStore.updateRules([{ ruleId: 'three_session_accum', minThreshold: 2 }]);
    assert.equal(alertStore.getRules().find((r) => r.ruleId === 'three_session_accum')?.minThreshold, 2);

    // 4. Verify Market Memory records FAILX on day 10 and resolves its 5D drop on day 17 as a false positive!
    const memStore = new MarketMemoryStore(tmpDir);
    const mem = memStore.syncDaily({ date: dates[16], marketStore, floorStore, equityOnly: false });
    assert.ok(mem && mem.totalStoredObservations > 0);
    assert.ok(mem.resolvedObservationsCount > 0);
    assert.ok(mem.failedSignalsReport.some((f) => f.symbol === 'FAILX'));
  } finally {
    clearPhase2SessionCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
