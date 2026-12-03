import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  FloorSheetStore,
  saveDistilledMarketCapSnapshot,
  saveTodayPriceArchive,
} from '../server/floorsheet/floorsheetStore.ts';
import {
  classifyBroker,
  computeBrokerSummaries,
  computeHhiFromShares,
  computeSingleStockFloorsheet,
  computeTopKSharePct,
} from '../server/floorsheet/metricsEngine.ts';
import {
  normalizeBrokerId,
  validateAndNormalizeFloorsheet,
} from '../server/floorsheet/nepseClient.ts';
import {
  computeEarlyAccumulationRadar,
  computeFloorSheetTradingSignals,
  runFloorSheetBacktest,
} from '../server/floorsheet/radarAndSignals.ts';
import { MarketStore } from '../server/marketStore.ts';
import type { FloorSheetContract } from '../src/types/floorsheet.ts';
import type { PriceRow } from '../src/types/market.ts';

function makePriceRow(overrides: Partial<PriceRow> & { date: string; symbol: string }): PriceRow {
  const close = overrides.close ?? 500;
  const prevClose = overrides.prev_close ?? close;
  return {
    date: overrides.date,
    symbol: overrides.symbol,
    name: overrides.name ?? `${overrides.symbol} Ltd`,
    conf: null,
    open: overrides.open ?? close,
    high: overrides.high ?? close * 1.01,
    low: overrides.low ?? close * 0.99,
    close,
    ltp: close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: overrides.vwap ?? close,
    volume: overrides.volume ?? 25_000,
    prev_close: prevClose,
    turnover: overrides.turnover ?? close * (overrides.volume ?? 25_000),
    trans: overrides.trans ?? 200,
    diff: overrides.diff ?? Math.round((close - prevClose) * 100) / 100,
    price_range: 10,
    diff_pct: overrides.diff_pct ?? Math.round(((close - prevClose) / prevClose) * 10000) / 100,
    range_pct: 2,
    vwap_pct: 0,
    d120: overrides.d120 ?? close * 0.94,
    d180: overrides.d180 ?? close * 0.92,
    w52_high: close * 1.15,
    w52_low: close * 0.8,
    market_cap: overrides.market_cap ?? null,
  };
}

test('normalizeBrokerId & validateAndNormalizeFloorsheet deduplicate and reject malformed rows', () => {
  assert.equal(normalizeBrokerId('053'), '53');
  assert.equal(normalizeBrokerId(42), '42');
  assert.equal(normalizeBrokerId(''), 'UNKNOWN');
  assert.equal(normalizeBrokerId(null), 'UNKNOWN');

  const res = validateAndNormalizeFloorsheet(
    [
      {
        contractId: '1001',
        stockSymbol: ' nabil ',
        buyerMemberId: '058',
        sellerMemberId: '22',
        contractQuantity: 1000,
        contractRate: 550,
        contractAmount: 550000,
        businessDate: '2026-12-02',
      },
      // Duplicate contractId
      {
        contractId: '1001',
        stockSymbol: 'NABIL',
        buyerMemberId: '58',
        sellerMemberId: '22',
        contractQuantity: 1000,
        contractRate: 550,
        contractAmount: 550000,
        businessDate: '2026-12-02',
      },
      // Missing quantity -> must be rejected, NEVER coerced silently to 0
      {
        contractId: '1002',
        stockSymbol: 'NABIL',
        buyerMemberId: '58',
        sellerMemberId: '22',
        contractRate: 550,
        businessDate: '2026-12-02',
      },
    ],
    '2026-12-02'
  );

  assert.equal(res.contracts.length, 1);
  assert.equal(res.duplicateCount, 1);
  assert.equal(res.rejectedMalformedRows, 1);
  assert.equal(res.contracts[0].symbol, 'NABIL');
  assert.equal(res.contracts[0].buyerBrokerId, '58');
  assert.equal(res.computedTotalQty, 1000);
  assert.equal(res.computedTotalAmount, 550000);
});

test('classifyBroker uses multi-factor capital flow & ratio and never transaction count alone', () => {
  // Balanced flow with huge turnover still classifies as Neutral / Hold
  const balanced = classifyBroker({
    buyValue: 20_000_000,
    sellValue: 19_500_000,
    netValue: 500_000,
    totalTurnover: 39_500_000,
    buySellRatio: 1.03,
    netAccumulationPct: 1.27,
    securitiesTraded: 25,
  });
  assert.equal(balanced.classification, 'Neutral / Hold');

  const strongBuy = classifyBroker({
    buyValue: 15_000_000,
    sellValue: 4_000_000,
    netValue: 11_000_000,
    totalTurnover: 19_000_000,
    buySellRatio: 3.75,
    netAccumulationPct: 57.89,
    securitiesTraded: 5,
  });
  assert.equal(strongBuy.classification, 'Strong Accumulation');

  const strongSell = classifyBroker({
    buyValue: 2_000_000,
    sellValue: 12_000_000,
    netValue: -10_000_000,
    totalTurnover: 14_000_000,
    buySellRatio: 0.17,
    netAccumulationPct: -71.4,
    securitiesTraded: 4,
  });
  assert.equal(strongSell.classification, 'Strong Distribution');
});

test('concentration HHI, Top-K shares, and 10 normalized metrics behave accurately', () => {
  assert.equal(computeHhiFromShares([100], 100), 10_000);
  assert.equal(computeHhiFromShares([25, 25, 25, 25], 100), 2_500);
  assert.equal(computeTopKSharePct([40, 30, 20, 10], 100, 3), 90);

  // Concentrated buying (Broker 58 & 45 absorbing blocks) vs genuinely diffuse selling across 10 small sellers
  const contracts: FloorSheetContract[] = [
    { contractId: '1', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '1', sellerBrokerName: 'B1', quantity: 2000, rate: 400, amount: 800_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '2', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '2', sellerBrokerName: 'B2', quantity: 2000, rate: 400, amount: 800_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '3', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '3', sellerBrokerName: 'B3', quantity: 2000, rate: 400, amount: 800_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '4', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '4', sellerBrokerName: 'B4', quantity: 2000, rate: 400, amount: 800_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '5', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '5', sellerBrokerName: 'B5', quantity: 2000, rate: 400, amount: 800_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '6', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '45', buyerBrokerName: 'Imperial', sellerBrokerId: '6', sellerBrokerName: 'B6', quantity: 1500, rate: 400, amount: 600_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '7', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '45', buyerBrokerName: 'Imperial', sellerBrokerId: '7', sellerBrokerName: 'B7', quantity: 1000, rate: 400, amount: 400_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '8', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '34', buyerBrokerName: 'Vision', sellerBrokerId: '8', sellerBrokerName: 'B8', quantity: 1000, rate: 400, amount: 400_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '9', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '19', buyerBrokerName: 'B19', sellerBrokerId: '9', sellerBrokerName: 'B9', quantity: 500, rate: 400, amount: 200_000, businessDate: '2026-12-02', tradeTime: null },
    { contractId: '10', symbol: 'TEST', securityName: 'Test Hydro', buyerBrokerId: '22', buyerBrokerName: 'B22', sellerBrokerId: '10', sellerBrokerName: 'B10', quantity: 500, rate: 400, amount: 200_000, businessDate: '2026-12-02', tradeTime: null },
  ];

  const { summary } = computeSingleStockFloorsheet({
    date: '2026-12-02',
    symbol: 'TEST',
    contracts,
    priceRow: makePriceRow({ date: '2026-12-02', symbol: 'TEST', close: 404, prev_close: 400, diff: 4, diff_pct: 1.0, vwap: 400 }),
    avgTurnover20d: 2_000_000,
    avgVolume20d: 5_000,
    priorSessionMetrics: [{ date: '2026-12-01', bnf: 45, nas: 78 }],
  });

  assert.equal(summary.activeBuyingBrokers, 5);
  assert.equal(summary.activeSellingBrokers, 10);
  assert.ok(summary.concentration.buyerHHI > summary.concentration.sellerHHI);
  assert.ok(summary.metrics.bnf > 40, `Expected positive BNF, got ${summary.metrics.bnf}`);
  assert.ok(summary.metrics.nas > 65, `Expected high NAS, got ${summary.metrics.nas}`);
  assert.ok(summary.metrics.bsi > 0, `Expected positive BSI, got ${summary.metrics.bsi}`);
  assert.ok(summary.metrics.aps !== null && summary.metrics.aps > 70);
  assert.ok(summary.metrics.drs < 40, `Expected low DRS, got ${summary.metrics.drs}`);
  assert.ok(summary.metrics.pvbc >= 60, `Expected confirmed PVBC, got ${summary.metrics.pvbc}`);

  const brokers = computeBrokerSummaries(contracts);
  const b58 = brokers.find((b) => b.brokerId === '58');
  assert.ok(b58 && b58.netValue === 4_000_000);
});

test('FloorSheetStore persists gzipped days idempotently and zero-lookahead backtest is strictly causal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-fs-test-'));
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorStore = new FloorSheetStore(tmpDir);

    // Seed 30 synthetic trading days with realistic swings (so RSI stays in constructive 52-66 range)
    const dates: string[] = [];
    let prevPrice = 500;
    for (let i = 1; i <= 30; i++) {
      const dayStr = `2026-10-${String(i).padStart(2, '0')}`;
      dates.push(dayStr);
      const step = i % 3 === 0 ? -3.5 : 3;
      const price = Math.round((prevPrice + step) * 100) / 100;
      marketStore.saveDayRows(dayStr, [
        makePriceRow({
          date: dayStr,
          symbol: 'ALPHA',
          open: prevPrice,
          close: price,
          prev_close: prevPrice,
          high: Math.max(prevPrice, price) + 3,
          low: Math.min(prevPrice, price) - 3,
          volume: i >= 20 ? 60_000 : 25_000,
          vwap: price - 1.5,
        }),
      ]);
      prevPrice = price;
    }

    const sigDate = dates[19]; // 2026-10-20
    const fsContracts: FloorSheetContract[] = [
      { contractId: 'c1', symbol: 'ALPHA', securityName: 'Alpha Bank', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '10', sellerBrokerName: 'B10', quantity: 5000, rate: 540, amount: 2_700_000, businessDate: sigDate, tradeTime: null },
      { contractId: 'c2', symbol: 'ALPHA', securityName: 'Alpha Bank', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '11', sellerBrokerName: 'B11', quantity: 5000, rate: 540, amount: 2_700_000, businessDate: sigDate, tradeTime: null },
      { contractId: 'c3', symbol: 'ALPHA', securityName: 'Alpha Bank', buyerBrokerId: '58', buyerBrokerName: 'Naasa', sellerBrokerId: '12', sellerBrokerName: 'B12', quantity: 5000, rate: 540, amount: 2_700_000, businessDate: sigDate, tradeTime: null },
      { contractId: 'c4', symbol: 'ALPHA', securityName: 'Alpha Bank', buyerBrokerId: '45', buyerBrokerName: 'Imperial', sellerBrokerId: '13', sellerBrokerName: 'B13', quantity: 5000, rate: 540, amount: 2_700_000, businessDate: sigDate, tradeTime: null },
      { contractId: 'c5', symbol: 'ALPHA', securityName: 'Alpha Bank', buyerBrokerId: '45', buyerBrokerName: 'Imperial', sellerBrokerId: '14', sellerBrokerName: 'B14', quantity: 5000, rate: 540, amount: 2_700_000, businessDate: sigDate, tradeTime: null },
    ];

    floorStore.saveDay(
      sigDate,
      fsContracts,
      {
        businessDate: sigDate,
        collectedAt: '2026-10-20T15:30:00Z',
        source: 'nepse_official',
        sourceUrl: 'https://nepalstock.com.np/floor-sheet',
        marketStatusAtFetch: 'CLOSE',
        expectedContracts: 3,
        fetchedContracts: 3,
        uniqueContracts: 3,
        duplicateContractsRemoved: 0,
        rejectedMalformedRows: 0,
        completenessRatio: 1,
        isComplete: true,
        reportedTotalQty: 25000,
        reportedTotalAmount: 13_500_000,
        computedTotalQty: 25000,
        computedTotalAmount: 13_500_000,
        attempts: 1,
        warnings: [],
      },
      'replace_if_complete'
    );

    const loaded = floorStore.loadDay(sigDate);
    assert.ok(loaded && loaded.contracts.length === 5);

    const single = computeSingleStockFloorsheet({
      date: sigDate,
      symbol: 'ALPHA',
      contracts: loaded.contracts,
      priceRow: marketStore.getDayPrices(sigDate, false)[0],
      avgTurnover20d: 8_000_000,
      avgVolume20d: 25_000,
    });

    const radar = computeEarlyAccumulationRadar({
      date: sigDate,
      stocks: [single.summary],
      marketStore,
      floorStore,
    });
    assert.ok(radar.some((r) => r.symbol === 'ALPHA'));

    const sigBeforeMutation = computeFloorSheetTradingSignals({
      date: sigDate,
      stocks: [single.summary],
      marketStore,
      marketStatusAtFetch: 'CLOSE',
      asOfTimestamp: '2026-10-20T15:30:00Z',
    });
    assert.equal(sigBeforeMutation.dataMode, 'EOD_DERIVED');
    const alphaSigBefore = sigBeforeMutation.recommendations[0];

    // Mutate future day (2026-10-25) drastically to prove zero look-ahead bias on 2026-10-20 signals
    marketStore.saveDayRows(dates[24], [
      makePriceRow({ date: dates[24], symbol: 'ALPHA', open: 200, close: 150, prev_close: 540, volume: 100 }),
    ]);

    const sigAfterMutation = computeFloorSheetTradingSignals({
      date: sigDate,
      stocks: [single.summary],
      marketStore,
      marketStatusAtFetch: 'CLOSE',
      asOfTimestamp: '2026-10-20T15:30:00Z',
    });
    assert.deepEqual(sigAfterMutation.recommendations[0], alphaSigBefore);

    const bt = runFloorSheetBacktest({ marketStore, floorStore, holdingDays: 5 });
    assert.ok(bt.totalSignals >= 1);
    assert.ok(bt.floorsheetDatesTested >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MarketStore persists market_cap in CSV, derives implied-shares continuity for ShareSansar fallback, and archives snapshots', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-mcap-test-'));
  try {
    const marketStore = new MarketStore(tmpDir);

    // Day 1 has official NEPSE market_cap (Large-cap Rs 15,000 Cr & Micro-cap Rs 120 Cr)
    const nabilOfficialCap = 150_000_000_000; // Rs 15,000 Cr at Rs 500 -> 300M implied shares
    const microOfficialCap = 1_200_000_000; // Rs 120 Cr at Rs 300 -> 4M implied shares
    marketStore.saveDayRows('2026-12-01', [
      makePriceRow({ date: '2026-12-01', symbol: 'NABIL', close: 500, turnover: 50_000_000, market_cap: nabilOfficialCap }),
      makePriceRow({ date: '2026-12-01', symbol: 'MICRO', close: 300, turnover: 12_000_000, market_cap: microOfficialCap }),
    ]);

    // Reload from disk to verify CSV round-trip of market_cap column
    const reloaded = new MarketStore(tmpDir);
    const reloadedRows = reloaded.getDayPrices('2026-12-01', false);
    assert.equal(reloadedRows.find((r) => r.symbol === 'NABIL')?.market_cap, nabilOfficialCap);
    assert.equal(reloadedRows.find((r) => r.symbol === 'MICRO')?.market_cap, microOfficialCap);

    // Day 2 simulates ShareSansar fallback (market_cap omitted / null), close changes +10%
    reloaded.saveDayRows('2026-12-02', [
      makePriceRow({ date: '2026-12-02', symbol: 'NABIL', close: 550, prev_close: 500, diff: 50, diff_pct: 10, turnover: 165_000_000, market_cap: null }),
      makePriceRow({ date: '2026-12-02', symbol: 'MICRO', close: 270, prev_close: 300, diff: -30, diff_pct: -10, turnover: 15_000_000, market_cap: null }),
    ]);

    const hints = reloaded.getMarketCapHints();
    assert.ok(Math.abs((hints.get('NABIL')?.impliedShares ?? 0) - 300_000_000) < 1);

    const lookupDay2 = reloaded.getMarketCapLookup('2026-12-02');
    const nabilDay2 = lookupDay2.get('NABIL');
    const microDay2 = lookupDay2.get('MICRO');
    assert.ok(nabilDay2 && nabilDay2.source === 'derived_shares');
    assert.equal(nabilDay2.marketCapNpr, 165_000_000_000); // 300M * 550 = Rs 16,500 Cr
    assert.equal(nabilDay2.tier, 'Large');
    assert.ok(microDay2 && microDay2.tier === 'Micro');
    assert.equal(microDay2.marketCapNpr, 1_080_000_000); // 4M * 270 = Rs 108 Cr

    // Verify today-price .json.gz archive + market-cap-latest.json snapshot
    const rowsDay1 = reloaded.getDayPrices('2026-12-01', false);
    const gzPath = saveTodayPriceArchive(tmpDir, {
      businessDate: '2026-12-01',
      fetchedAt: '2026-12-01T15:30:00Z',
      source: 'nepse_official',
      sourceUrl: 'https://nepalstock.com.np/today-price',
      marketStatus: 'CLOSE',
      totalMarketCapNpr: nabilOfficialCap + microOfficialCap,
      rowCount: rowsDay1.length,
      rows: rowsDay1,
    });
    assert.ok(fs.existsSync(gzPath));
    const unzipped = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf-8')) as {
      totalMarketCapNpr: number;
      rowCount: number;
    };
    assert.equal(unzipped.rowCount, 2);
    assert.equal(unzipped.totalMarketCapNpr, nabilOfficialCap + microOfficialCap);

    const snapPath = saveDistilledMarketCapSnapshot(tmpDir, {
      date: '2026-12-01',
      collectedAt: '2026-12-01T15:30:00Z',
      source: 'nepse_official',
      sourceUrl: 'https://nepalstock.com.np/today-price',
      rows: rowsDay1,
    });
    assert.ok(fs.existsSync(snapPath));
    const snapJson = JSON.parse(fs.readFileSync(snapPath, 'utf-8')) as {
      totalMarketCapCr: number;
      rows: Array<{ symbol: string; marketCapTier: string }>;
    };
    assert.equal(snapJson.rows[0].symbol, 'NABIL');
    assert.equal(snapJson.rows[0].marketCapTier, 'Large');
    assert.ok(snapJson.totalMarketCapCr > 15_000);

    // Verify floor sheet and trading signal marketCap enrichment & Micro-cap risk annotation
    const microContracts: FloorSheetContract[] = [
      { contractId: 'm1', symbol: 'MICRO', securityName: 'Micro Finance', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '1', sellerBrokerName: 'B1', quantity: 22_000, rate: 270, amount: 5_940_000, businessDate: '2026-12-02', tradeTime: null },
      { contractId: 'm2', symbol: 'MICRO', securityName: 'Micro Finance', buyerBrokerId: '58', buyerBrokerName: 'B58', sellerBrokerId: '2', sellerBrokerName: 'B2', quantity: 20_000, rate: 270, amount: 5_400_000, businessDate: '2026-12-02', tradeTime: null },
      { contractId: 'm3', symbol: 'MICRO', securityName: 'Micro Finance', buyerBrokerId: '45', buyerBrokerName: 'B45', sellerBrokerId: '3', sellerBrokerName: 'B3', quantity: 13_000, rate: 270, amount: 3_510_000, businessDate: '2026-12-02', tradeTime: null },
    ];
    const computedMicro = computeSingleStockFloorsheet({
      date: '2026-12-02',
      symbol: 'MICRO',
      contracts: microContracts,
      priceRow: reloaded.getDayPrices('2026-12-02', false).find((r) => r.symbol === 'MICRO'),
      marketCapInfo: microDay2,
    });
    assert.equal(computedMicro.summary.marketCapTier, 'Micro');
    assert.ok((computedMicro.summary.turnoverPctOfMcap ?? 0) > 1);
    assert.ok((computedMicro.summary.netAccumPctOfMcap ?? 0) > 0);

    const sigRes = computeFloorSheetTradingSignals({
      date: '2026-12-02',
      stocks: [computedMicro.summary],
      marketStore: reloaded,
      marketStatusAtFetch: 'CLOSE',
      asOfTimestamp: '2026-12-02T15:30:00Z',
    });
    const rec = sigRes.recommendations[0];
    assert.equal(rec.marketCapTier, 'Micro');
    assert.ok(rec.reasonsAgainstTrade.some((r) => r.includes('Micro-cap')));
    assert.ok(rec.supportingMetrics.some((m) => m.includes('Turnover/MCap')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
