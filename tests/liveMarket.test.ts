import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LiveAlertEngine } from '../server/live/alertEngine.ts';
import { IntradayStore } from '../server/live/intradayStore.ts';
import { LiveMarketEngine } from '../server/live/liveMarketEngine.ts';
import {
  decodeNepseSalterToken,
  evaluateMerolaganiLiveHtml,
  evaluateShareSansarLiveHtml,
  type RawLiveMarketFetchResult,
} from '../server/live/nepseLiveClient.ts';
import {
  computeSessionProgress,
  evaluateQuantumStocks,
} from '../server/live/quantumAnalytics.ts';
import { MarketStore } from '../server/marketStore.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-quantum-test-'));
}

function makePriceRow(
  date: string,
  symbol: string,
  overrides: Partial<PriceRow> = {}
): PriceRow {
  return {
    date,
    symbol,
    name: `${symbol} Limited`,
    conf: 1,
    open: 500,
    high: 515,
    low: 495,
    close: 510,
    ltp: 510,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: 506,
    volume: 100_000,
    prev_close: 500,
    turnover: 50_600_000,
    trans: 420,
    diff: 10,
    price_range: 20,
    diff_pct: 2.0,
    range_pct: 4.04,
    vwap_pct: 0.79,
    d120: null,
    d180: null,
    w52_high: 620,
    w52_low: 410,
    ...overrides,
  };
}

test('decodeNepseSalterToken strips the 5 salted indices using NEPSE WASM offsets', () => {
  // Insert dummy salt chars at positions 2, 5, 8, 11, 14
  const raw = 'abXcdYefZghWjkQmnop';
  const token = decodeNepseSalterToken(raw, [1, 2, 3, 4, 5], {
    cdx: () => 2,
    rdx: () => 5,
    bdx: () => 8,
    ndx: () => 11,
    mdx: () => 14,
  });
  assert.equal(token, 'abcdefghjkmnop');
});

test('evaluateShareSansarLiveHtml and evaluateMerolaganiLiveHtml parse live market tables', () => {
  const shareSansarHtml = `
    <html><body>
      <span>Market Open</span>
      <div class="mu-list-item">
        <h4>Commercial Bank</h4>
        <span class="mu-value">1,450.25</span>
        <span class="mu-percent">1.85%</span>
      </div>
      <table>
        <thead><tr>
          <th>Symbol</th><th>LTP</th><th>Point Change</th><th>% Change</th>
          <th>Open</th><th>High</th><th>Low</th><th>Volume</th><th>Prev. Close</th>
        </tr></thead>
        <tbody>
          <tr>
            <td><a title="Nabil Bank Limited">NABIL</a></td>
            <td>520.00</td><td>12.00</td><td>2.36</td>
            <td>509.00</td><td>524.00</td><td>508.00</td><td>85,400</td><td>508.00</td>
          </tr>
        </tbody>
      </table>
    </body></html>`;
  const ss = evaluateShareSansarLiveHtml(shareSansarHtml);
  assert.equal(ss.marketOpen, true);
  assert.equal(ss.subIndices.length, 1);
  assert.equal(ss.subIndices[0].name, 'Commercial Bank');
  assert.equal(ss.stocks.length, 1);
  assert.equal(ss.stocks[0].symbol, 'NABIL');
  assert.equal(ss.stocks[0].volume, 85400);

  const merolaganiHtml = `
    <html><body>
      <div>As of 2026/12/01 13:15:00</div>
      <table>
        <thead><tr>
          <th>Symbol</th><th>LTP</th><th>% Change</th><th>High</th><th>Low</th><th>Open</th><th>Qty</th><th>PClose</th>
        </tr></thead>
        <tbody>
          <tr>
            <td><a title="Everest Bank Limited">EBL</a></td>
            <td>610.00</td><td>1.67</td><td>614.00</td><td>601.00</td><td>602.00</td><td>41,200</td><td>600.00</td>
          </tr>
        </tbody>
      </table>
    </body></html>`;
  const ml = evaluateMerolaganiLiveHtml(merolaganiHtml);
  assert.equal(ml.asOfText, '2026-12-01 13:15:00');
  assert.equal(ml.stocks.length, 1);
  assert.equal(ml.stocks[0].symbol, 'EBL');
  assert.equal(ml.stocks[0].ltp, 610);
});

test('IntradayStore enforces path confinement and computes pulse/stock intraday deltas', () => {
  const tmpDir = makeTempDir();
  try {
    const store = new IntradayStore(tmpDir);
    assert.throws(() => store.safeResolve('../outside.json'), /Unsafe intraday store path/);
    assert.throws(() => store.safeResolve('../../etc/passwd'), /Unsafe intraday store path/);

    store.appendTick({
      timestamp: '2026-12-01T06:00:00.000Z',
      tradingDate: '2026-12-01',
      nepseIndex: 2680.5,
      totalTurnover: 1_200_000_000,
      totalVolume: 2_500_000,
      totalTransactions: 18_000,
      advancers: 120,
      decliners: 95,
      unchanged: 15,
      stocks: {
        NABIL: { ltp: 505, high: 507, low: 500, volume: 30_000, turnover: 15_100_000, trans: 110, changePct: 1.0 },
      },
    });
    store.appendTick({
      timestamp: '2026-12-01T06:05:00.000Z',
      tradingDate: '2026-12-01',
      nepseIndex: 2691.2,
      totalTurnover: 1_650_000_000,
      totalVolume: 3_400_000,
      totalTransactions: 23_500,
      advancers: 145,
      decliners: 75,
      unchanged: 10,
      stocks: {
        NABIL: { ltp: 515, high: 516, low: 500, volume: 65_000, turnover: 33_000_000, trans: 245, changePct: 3.0 },
      },
    });

    const ticks = store.loadSessionTicks('2026-12-01');
    assert.equal(ticks.length, 2);
    const pulses = store.buildPulsesFromTicks(ticks);
    assert.equal(pulses[1].turnoverDelta, 450_000_000);
    assert.equal(pulses[1].topContributorSymbol, 'NABIL');

    const series = store.getStockIntradaySeries('NABIL', '2026-12-01');
    assert.equal(series.length, 2);
    assert.equal(series[1].volumeDelta, 35_000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('evaluateQuantumStocks normalizes mid-session RVOL/RTO and detects opportunity categories', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const intradayStore = new IntradayStore(tmpDir);

    // Seed 5 historical EOD sessions prior to 2026-12-01 with 100k volume & 5 Cr turnover
    const histDates = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30'];
    for (const d of histDates) {
      marketStore.saveDayRows(d, [
        makePriceRow(d, 'SAHAS', { volume: 100_000, turnover: 50_000_000, close: 500, prev_close: 500 }),
        makePriceRow(d, 'NABIL', { volume: 80_000, turnover: 40_000_000, close: 500, prev_close: 500 }),
      ]);
    }

    // 13:00 NPT = 120 mins after 11:00 open -> 50% of 240-min NEPSE session
    const progress = computeSessionProgress('OPEN', '2026-12-01T13:00:00', '2026-12-01', intradayStore);
    assert.equal(progress.timeNormalized, true);
    assert.ok(Math.abs(progress.ratio - 0.5) < 0.02);

    const raw: RawLiveMarketFetchResult = {
      tradingDate: '2026-12-01',
      observedAt: '2026-12-01T07:15:00.000Z',
      nepseAsOf: '2026-12-01T13:00:00',
      marketStatus: 'OPEN',
      dataMode: 'LIVE',
      sourceName: 'NEPSE Official Live Market',
      latencyMs: 120,
      nepseIndex: { id: 58, name: 'NEPSE Index', currentValue: 2705.4, change: 25.1, perChange: 0.94, high: 2710, low: 2680, previousClose: 2680.3 },
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [{ id: 1, name: 'HydroPower', currentValue: 3100, change: 45, perChange: 1.47, high: null, low: null, previousClose: null }],
      sectorSummary: [],
      marketSummary: { totalTurnover: 140_000_000, totalVolume: 220_000, totalTransactions: 900, totalScripsTraded: 2 },
      stocks: [
        {
          symbol: 'SAHAS',
          companyName: 'Sahas Urja Limited',
          sector: 'Hydropower',
          ltp: 525,
          open: 502,
          high: 526,
          low: 501,
          prevClose: 500,
          absChange: 25,
          changePct: 5.0,
          volume: 150_000, // 1.5x full-day, 3.0x time-normalized mid-session!
          turnover: 78_000_000,
          transactions: 540,
          lastTradedVolume: 400,
          vwap: 518,
          lastUpdatedTime: '2026-12-01 13:00:00',
        },
        {
          symbol: 'NABIL',
          companyName: 'Nabil Bank Limited',
          sector: 'Commercial Banks',
          ltp: 492,
          open: 502,
          high: 503,
          low: 490,
          prevClose: 500,
          absChange: -8,
          changePct: -1.6,
          volume: 95_000,
          turnover: 47_000_000,
          transactions: 360,
          lastTradedVolume: 200,
          vwap: 496,
          lastUpdatedTime: '2026-12-01 13:00:00',
        },
      ],
      limitations: [],
    };

    const firstDetectedMap = new Map<string, string>();
    const evaluated = evaluateQuantumStocks({
      raw,
      store: marketStore,
      intradayStore,
      baselineHorizon: '5d',
      deltaRef: { firstDetectedMap },
      pollIntervalMs: 1500,
    });

    const sahas = evaluated.stocks.find((s) => s.symbol === 'SAHAS');
    assert.ok(sahas);
    // 150,000 / (100,000 * 0.5) = 3.00x (strictly time-normalized!)
    assert.ok(sahas.rvol >= 2.95 && sahas.rvol <= 3.05, `Expected ~3.0x RVOL, got ${sahas.rvol}`);
    assert.equal(sahas.directionalPressure, 'Buying Pressure');
    assert.ok(sahas.signals.some((sig) => sig.category === 'volume_breakouts'));
    assert.ok(sahas.signals.some((sig) => sig.category === 'high_rvol'));
    assert.ok(sahas.signals.every((sig) => Boolean(sig.firstDetectedAt)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LiveAlertEngine triggers custom threshold rules and suppresses duplicate alerts within cooldown', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const intradayStore = new IntradayStore(tmpDir);
    marketStore.saveDayRows('2026-11-30', [
      makePriceRow('2026-11-30', 'SAHAS', { volume: 100_000, turnover: 50_000_000, close: 500 }),
    ]);

    const raw: RawLiveMarketFetchResult = {
      tradingDate: '2026-12-01',
      observedAt: new Date().toISOString(),
      nepseAsOf: '2026-12-01T15:00:00',
      marketStatus: 'CLOSE',
      dataMode: 'MARKET_CLOSED',
      sourceName: 'Test Feed',
      latencyMs: 50,
      nepseIndex: null,
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [],
      sectorSummary: [],
      marketSummary: { totalTurnover: 200_000_000, totalVolume: 400_000, totalTransactions: 1200, totalScripsTraded: 1 },
      stocks: [
        {
          symbol: 'SAHAS',
          companyName: 'Sahas Urja Limited',
          sector: 'Hydropower',
          ltp: 540,
          open: 505,
          high: 542,
          low: 504,
          prevClose: 500,
          absChange: 40,
          changePct: 8.0,
          volume: 350_000,
          turnover: 185_000_000,
          transactions: 1200,
          lastTradedVolume: 300,
          vwap: 528,
          lastUpdatedTime: '2026-12-01 15:00:00',
        },
      ],
      limitations: [],
    };

    const evaluated = evaluateQuantumStocks({
      raw,
      store: marketStore,
      intradayStore,
      baselineHorizon: '1d',
      pollIntervalMs: 1500,
    });

    const alertEngine = new LiveAlertEngine(intradayStore);
    alertEngine.addRule({
      symbol: 'SAHAS',
      metric: 'ltp_above',
      threshold: 530,
      severity: 'Critical',
      cooldownMinutes: 30,
    });

    const firstPass = alertEngine.evaluate(evaluated.summary, evaluated.stocks);
    assert.ok(firstPass.some((e) => e.symbol === 'SAHAS' && e.category === 'Custom Rule'));

    const secondPass = alertEngine.evaluate(evaluated.summary, evaluated.stocks);
    assert.equal(secondPass.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

import { RankAndQualityTracker } from '../server/live/rankAndQualityTracker.ts';

test('LiveMarketEngine bootstraps from MarketStore and computes stock deep dive baselines cleanly', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    marketStore.saveDayRows('2026-11-29', [makePriceRow('2026-11-29', 'ADBL', { volume: 60_000, close: 310 })]);
    marketStore.saveDayRows('2026-11-30', [makePriceRow('2026-11-30', 'ADBL', { volume: 120_000, close: 322, prev_close: 310, diff: 12, diff_pct: 3.87 })]);

    const engine = new LiveMarketEngine(marketStore);
    try {
      const snap = engine.getCachedSnapshot();
      assert.ok(snap);
      assert.equal(snap.stocks.length, 1);

      const deepDive = engine.getStockDeepDive('ADBL');
      assert.equal(deepDive.symbol, 'ADBL');
      assert.equal(deepDive.dailyBars.length, 2);
      assert.equal(deepDive.historicalComparison.prevDay.date, '2026-11-29');
      assert.equal(deepDive.historicalComparison.prevDay.volume, 60_000);

      const compare = engine.getCompareSeries(['ADBL', 'NABIL', 'NICA', 'SCB', 'NTC', 'EXTRA']);
      assert.equal(compare.symbols.length, 5);
      assert.equal(compare.series[0].daily20.length, 2);
    } finally {
      engine.stop();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('evaluateQuantumStocks computes 5-factor Opportunity Score, Breakouts, Divergences, Patterns, Liquidity, and Sector Rotations', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const intradayStore = new IntradayStore(tmpDir);

    const histDates = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30'];
    for (let i = 0; i < histDates.length; i++) {
      const d = histDates[i];
      marketStore.saveDayRows(d, [
        makePriceRow(d, 'SAHAS', { high: 520, low: 495, close: 505 + i, volume: 90_000, turnover: 45_000_000 }),
        makePriceRow(d, 'NABIL', { high: 510, low: 495, close: 502, volume: 100_000, turnover: 50_000_000 }),
        makePriceRow(d, 'HRL', { high: 600, low: 590, close: 595, volume: 80_000, turnover: 48_000_000 }),
      ]);
    }

    const raw: RawLiveMarketFetchResult = {
      tradingDate: '2026-12-01',
      observedAt: '2026-12-01T09:15:00.000Z',
      nepseAsOf: '2026-12-01T15:00:00',
      marketStatus: 'CLOSE',
      dataMode: 'MARKET_CLOSED',
      sourceName: 'Test Feed',
      latencyMs: 80,
      nepseIndex: { id: 58, name: 'NEPSE Index', currentValue: 2720, change: 18, perChange: 0.67, high: 2725, low: 2695, previousClose: 2702 },
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [{ id: 1, name: 'HydroPower', currentValue: 3200, change: 65, perChange: 2.07, high: null, low: null, previousClose: null }],
      sectorSummary: [],
      marketSummary: { totalTurnover: 260_000_000, totalVolume: 480_000, totalTransactions: 1800, totalScripsTraded: 3 },
      stocks: [
        {
          symbol: 'SAHAS',
          companyName: 'Sahas Urja Limited',
          sector: 'Hydropower',
          ltp: 534,
          open: 510,
          high: 536,
          low: 509,
          prevClose: 509,
          absChange: 25,
          changePct: 4.91,
          volume: 240_000,
          turnover: 126_000_000,
          transactions: 920,
          lastTradedVolume: 450,
          vwap: 525,
          lastUpdatedTime: '2026-12-01 15:00:00',
        },
        {
          symbol: 'NABIL',
          companyName: 'Nabil Bank Limited',
          sector: 'Commercial Banks',
          ltp: 486,
          open: 505,
          high: 506,
          low: 484,
          prevClose: 502,
          absChange: -16,
          changePct: -3.19,
          volume: 210_000, // high RVOL with falling price -> Bearish Distribution Divergence
          turnover: 103_000_000,
          transactions: 710,
          lastTradedVolume: 200,
          vwap: 495,
          lastUpdatedTime: '2026-12-01 15:00:00',
        },
        {
          symbol: 'HRL',
          companyName: 'Himalayan Reinsurance',
          sector: 'Non Life Insurance',
          ltp: 615,
          open: 596,
          high: 616,
          low: 596,
          prevClose: 595,
          absChange: 20,
          changePct: 3.36,
          volume: 28_000, // weak RVOL with rising price -> Unconfirmed Low-Vol Rally
          turnover: 17_000_000,
          transactions: 140,
          lastTradedVolume: 50,
          vwap: 608,
          lastUpdatedTime: '2026-12-01 15:00:00',
        },
      ],
      limitations: [],
    };

    const evaluated = evaluateQuantumStocks({
      raw,
      store: marketStore,
      intradayStore,
      baselineHorizon: '5d',
      pollIntervalMs: 1500,
    });

    const sahas = evaluated.stocks.find((s) => s.symbol === 'SAHAS');
    const nabil = evaluated.stocks.find((s) => s.symbol === 'NABIL');
    const hrl = evaluated.stocks.find((s) => s.symbol === 'HRL');
    assert.ok(sahas && nabil && hrl);

    const bd = sahas.opportunityBreakdown;
    const sumBreakdown = bd.rvolPts + bd.turnoverAccelPts + bd.momentumPts + bd.volatilityPts + bd.historicalActivityPts;
    assert.ok(
      Math.abs(sumBreakdown - sahas.compositeOpportunityScore) <= 0.5,
      `Expected breakdown sum ${sumBreakdown} close to composite score ${sahas.compositeOpportunityScore}`
    );
    assert.equal(sahas.breakoutWatch.stage, 'Breaking Out');
    assert.equal(sahas.breakoutWatch.volumeConfirmed, true);
    assert.ok(sahas.intradayPatterns.length >= 1);
    assert.equal(sahas.liquidityTier, 'Institutional Deep');

    assert.equal(nabil.divergenceType, 'Bearish Distribution Divergence');
    assert.equal(hrl.divergenceType, 'Unconfirmed Low-Vol Rally');
    assert.ok(evaluated.sectorRotations.length >= 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RankAndQualityTracker tracks rank shifts, feed quality, signal accuracy, and Probabilistic Confluence alerts', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const intradayStore = new IntradayStore(tmpDir);
    const dates = [
      '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16',
      '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23',
      '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27',
    ];
    for (let i = 0; i < dates.length; i++) {
      marketStore.saveDayRows(dates[i], [
        makePriceRow(dates[i], 'SAHAS', {
          close: 500 + i * 6,
          prev_close: 500 + Math.max(0, i - 1) * 6,
          diff_pct: i === 10 ? 3.5 : 1.2,
          volume: i === 10 ? 240_000 : 100_000,
          turnover: i === 10 ? 120_000_000 : 50_000_000,
        }),
      ]);
    }

    intradayStore.appendTick({
      timestamp: '2026-12-01T06:00:00.000Z',
      tradingDate: '2026-12-01',
      nepseIndex: 2700,
      totalTurnover: 50_000_000,
      totalVolume: 100_000,
      totalTransactions: 400,
      advancers: 1,
      decliners: 0,
      unchanged: 0,
      stocks: {
        SAHAS: { ltp: 540, high: 542, low: 535, volume: 100_000, turnover: 54_000_000, trans: 400, changePct: 1.5 },
      },
    });
    intradayStore.appendTick({
      timestamp: '2026-12-01T06:10:00.000Z',
      tradingDate: '2026-12-01',
      nepseIndex: 2715,
      totalTurnover: 195_000_000,
      totalVolume: 360_000,
      totalTransactions: 1100,
      advancers: 1,
      decliners: 0,
      unchanged: 0,
      stocks: {
        SAHAS: { ltp: 562, high: 564, low: 535, volume: 360_000, turnover: 195_000_000, trans: 1100, changePct: 5.6 },
      },
    });

    const replay = intradayStore.getReplaySession('2026-12-01');
    assert.equal(replay.frames.length, 2);
    assert.ok(replay.firstSpikeOrigins.some((o) => o.symbol === 'SAHAS'));

    const raw: RawLiveMarketFetchResult = {
      tradingDate: '2026-12-01',
      observedAt: '2026-12-01T09:15:00.000Z',
      nepseAsOf: '2026-12-01T15:00:00',
      marketStatus: 'CLOSE',
      dataMode: 'MARKET_CLOSED',
      sourceName: 'Test Feed',
      latencyMs: 95,
      nepseIndex: null,
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [],
      sectorSummary: [],
      marketSummary: { totalTurnover: 195_000_000, totalVolume: 360_000, totalTransactions: 1100, totalScripsTraded: 1 },
      stocks: [
        {
          symbol: 'SAHAS',
          companyName: 'Sahas Urja Limited',
          sector: 'Hydropower',
          ltp: 562,
          open: 538,
          high: 564,
          low: 535,
          prevClose: 532,
          absChange: 30,
          changePct: 5.64,
          volume: 360_000,
          turnover: 195_000_000,
          transactions: 1100,
          lastTradedVolume: 500,
          vwap: 552,
          lastUpdatedTime: '2026-12-01 15:00:00',
        },
      ],
      limitations: [],
    };

    const evaluated = evaluateQuantumStocks({
      raw,
      store: marketStore,
      intradayStore,
      baselineHorizon: '5d',
      pollIntervalMs: 1500,
    });

    const tracker = new RankAndQualityTracker(intradayStore);
    tracker.recordPollResult({
      ok: true,
      sourceName: 'Test Feed',
      latencyMs: 95,
      stocksCount: 1,
      fallbackActive: false,
      fallbackReason: null,
      error: null,
      timestamp: raw.observedAt,
    });
    const quality = tracker.applyRanksAndCaptureQuality('2026-12-01', evaluated.stocks, {
      sourceName: 'Test Feed',
      sourceLatencyMs: 95,
      dataMode: 'MARKET_CLOSED',
      limitations: [],
      recordSignals: true,
    });

    assert.equal(quality.uptimePct, 100);
    assert.equal(evaluated.stocks[0].ranks.opportunityRank, 1);

    const accuracy = tracker.evaluateSignalAccuracy(marketStore, evaluated.stocks, 3);
    assert.ok(accuracy.totalSignalsEvaluated >= 1);
    assert.ok(accuracy.recentLiveLedger.length >= 1);

    const alertEngine = new LiveAlertEngine(intradayStore);
    const events = alertEngine.evaluate(evaluated.summary, evaluated.stocks);
    assert.ok(
      events.some(
        (e) =>
          e.category === 'Probabilistic Confluence' &&
          e.isProbabilistic === true &&
          (e.confluenceFactors?.length ?? 0) >= 3
      )
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

import {
  DEFAULT_RISK_CONFIG,
  computeAfterCostRr,
  computeIntelligentPositionSizing,
  computeNepseCircuitLimits,
  roundToNepseTick,
} from '../server/live/nepseCostModel.ts';
import { NepseLiveClient } from '../server/live/nepseLiveClient.ts';
import { PaperTradingStore } from '../server/live/paperTradingStore.ts';
import {
  compareAllHistoricalStrategies,
  runHistoricalStrategyBacktest,
} from '../server/live/strategyBacktester.ts';
import { TradeDecisionEngine } from '../server/live/tradeDecisionEngine.ts';

test('nepseCostModel enforces Rs 0.10 ticks, +-10% circuits, after-cost R:R, and exposure guardrails', () => {
  assert.equal(roundToNepseTick(512.34), 512.3);
  assert.equal(roundToNepseTick(512.36), 512.4);

  const circuits = computeNepseCircuitLimits(500);
  assert.equal(circuits.upperCircuit, 550);
  assert.equal(circuits.lowerCircuit, 450);

  const rr = computeAfterCostRr({
    entryPrice: 500,
    stopLoss: 480,
    targetPrice: 540,
    sampleCapitalNpr: 100_000,
    slippagePct: 0.15,
    cgtRatePct: 7.5,
  });
  assert.equal(rr.grossRr, 2.0);
  assert.ok(rr.netRr !== null && rr.netRr < rr.grossRr);
  assert.ok(rr.breakevenPrice > 500);

  const sizing = computeIntelligentPositionSizing({
    symbol: 'SAHAS',
    sector: 'Hydropower',
    entryPrice: 545, // near 550 upper circuit (99.1%)
    stopLoss: 515,
    targetPrice: 585,
    turnoverNpr: 800_000, // below minTurnoverNpr 1,500,000
    prevClose: 500,
    config: { ...DEFAULT_RISK_CONFIG, accountCapitalNpr: 500_000 },
    cashAvailableNpr: 500_000,
    currentTotalExposureNpr: 0,
    currentStockExposureNpr: 0,
    currentSectorExposureNpr: 0,
    dailyRealizedLossPct: 0,
  });

  assert.equal(sizing.allowed, true);
  assert.ok(sizing.recommendedShares >= 10);
  assert.ok(sizing.totalBuyCostNpr <= 100_000); // 20% single stock cap
  assert.ok(sizing.guardrailWarnings.some((w) => w.includes('upper circuit')));
  assert.ok(sizing.guardrailWarnings.some((w) => w.includes('Liquidity below floor')));

  const blockedDailyLoss = computeIntelligentPositionSizing({
    symbol: 'NABIL',
    sector: 'Commercial Banks',
    entryPrice: 500,
    stopLoss: 480,
    targetPrice: 540,
    turnoverNpr: 50_000_000,
    prevClose: 495,
    config: DEFAULT_RISK_CONFIG,
    cashAvailableNpr: 500_000,
    currentTotalExposureNpr: 0,
    currentStockExposureNpr: 0,
    currentSectorExposureNpr: 0,
    dailyRealizedLossPct: 3.5,
  });
  assert.equal(blockedDailyLoss.allowed, false);
  assert.ok(blockedDailyLoss.guardrailWarnings.some((w) => w.includes('Daily realized loss limit')));
});

test('TradeDecisionEngine classifies setups, enforces long-only Exit Warnings, and tracks ledger accuracy', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const intradayStore = new IntradayStore(tmpDir);

    const histDates = [
      '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16',
      '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23',
      '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30',
    ];
    for (let i = 0; i < histDates.length; i++) {
      const d = histDates[i];
      marketStore.saveDayRows(d, [
        makePriceRow(d, 'SAHAS', { high: 520, low: 495, close: 505 + i, volume: 90_000, turnover: 45_000_000 }),
        makePriceRow(d, 'NABIL', { high: 515, low: 498, close: 505, volume: 100_000, turnover: 50_000_000 }),
      ]);
    }

    const raw: RawLiveMarketFetchResult = {
      tradingDate: '2026-12-01',
      observedAt: '2026-12-01T07:15:00.000Z',
      nepseAsOf: '2026-12-01T13:00:00',
      marketStatus: 'OPEN',
      dataMode: 'LIVE',
      sourceName: 'Test Feed',
      latencyMs: 60,
      nepseIndex: { id: 58, name: 'NEPSE Index', currentValue: 2710, change: 10, perChange: 0.37, high: 2715, low: 2695, previousClose: 2700 },
      sensitiveIndex: null,
      floatIndex: null,
      sensitiveFloatIndex: null,
      subIndices: [],
      sectorSummary: [],
      marketSummary: { totalTurnover: 220_000_000, totalVolume: 450_000, totalTransactions: 1500, totalScripsTraded: 2 },
      stocks: [
        {
          symbol: 'SAHAS',
          companyName: 'Sahas Urja Limited',
          sector: 'Hydropower',
          ltp: 536,
          open: 519,
          high: 538,
          low: 518,
          prevClose: 519,
          absChange: 17,
          changePct: 3.28,
          volume: 180_000,
          turnover: 95_000_000,
          transactions: 820,
          lastTradedVolume: 300,
          vwap: 528,
          lastUpdatedTime: '2026-12-01 13:00:00',
        },
        {
          symbol: 'NABIL',
          companyName: 'Nabil Bank Limited',
          sector: 'Commercial Banks',
          ltp: 486,
          open: 508,
          high: 510,
          low: 485,
          prevClose: 505,
          absChange: -19,
          changePct: -3.76,
          volume: 210_000,
          turnover: 102_000_000,
          transactions: 700,
          lastTradedVolume: 200,
          vwap: 496,
          lastUpdatedTime: '2026-12-01 13:00:00',
        },
      ],
      limitations: [],
    };

    const evaluated = evaluateQuantumStocks({
      raw,
      store: marketStore,
      intradayStore,
      baselineHorizon: '5d',
      pollIntervalMs: 1500,
    });

    const decisionEngine = new TradeDecisionEngine(marketStore, intradayStore);
    const snapshot = {
      summary: evaluated.summary,
      sectorRotations: evaluated.sectorRotations,
      stocks: evaluated.stocks,
      categoryCounts: evaluated.categoryCounts,
      pulses: [],
      alerts: [],
      rules: [],
      dataQuality: {
        activeSource: 'Test Feed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: raw.observedAt,
        pollLatencyMs: 60,
        avgLatencyMs: 60,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: evaluated.stocks.length,
        stocksWithVolume: evaluated.stocks.length,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
    };

    const cards = decisionEngine.evaluateSetups(snapshot, DEFAULT_RISK_CONFIG, true);
    const sahasCard = cards.find((c) => c.symbol === 'SAHAS');
    const nabilCard = cards.find((c) => c.symbol === 'NABIL');

    assert.ok(sahasCard, 'Expected SAHAS setup card');
    assert.equal(sahasCard.direction, 'Long Setup');
    assert.ok(sahasCard.targets[0] > sahasCard.entryZone.ideal);
    assert.ok(sahasCard.stopLoss < sahasCard.entryZone.ideal);
    assert.ok(sahasCard.netAfterCostRr !== null && sahasCard.netAfterCostRr > 0);

    assert.ok(nabilCard, 'Expected NABIL exit warning card');
    assert.equal(nabilCard.direction, 'Exit / Take-Profit Warning');
    assert.ok(nabilCard.nepseConstraints.shortSellNote.includes('long-only'));

    // Simulate subsequent live move hitting Target 1 for SAHAS and confirm ledger updates
    const nextSnapshot = {
      ...snapshot,
      stocks: evaluated.stocks.map((st) =>
        st.symbol === 'SAHAS'
          ? { ...st, ltp: sahasCard.targets[0] + 2, high: sahasCard.targets[0] + 3 }
          : st
      ),
    };
    decisionEngine.evaluateSetups(nextSnapshot, DEFAULT_RISK_CONFIG, true);
    const accuracy = decisionEngine.getSetupAccuracySummary(nextSnapshot);
    assert.ok(accuracy.totalTracked >= 1);
    const sahasLedger = accuracy.recentEntries.find((e) => e.symbol === 'SAHAS');
    assert.ok(sahasLedger);
    assert.equal(sahasLedger.outcome, 'Target 1 Hit');
    assert.ok(sahasLedger.mfePct > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('strategyBacktester executes causal after-cost backtests and skips upper-circuit locks', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // Seed 45 trading days with breakout + pullback behavior and one upper-circuit day
    for (let i = 0; i < 45; i++) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      const month = i < 28 ? '10' : '11';
      const date = `2026-${month}-${day}`;
      const base = 500 + i * 1.8;
      const isSpike = i === 25 || i === 32;
      const isUpperCircuit = i === 36;
      const close = isUpperCircuit
        ? base * 1.1 // +10% upper circuit lock -> must be skipped
        : isSpike
          ? base + 22
          : base + 3;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SAHAS', {
          open: base,
          high: close + 2,
          low: base - 2,
          close,
          ltp: close,
          prev_close: base,
          diff_pct: isUpperCircuit ? 10 : isSpike ? 4.2 : 0.6,
          volume: isSpike || isUpperCircuit ? 280_000 : 80_000,
          turnover: isSpike || isUpperCircuit ? 145_000_000 : 40_000_000,
          vwap: (base + close) / 2,
        }),
      ]);
    }

    const res = runHistoricalStrategyBacktest(marketStore, {
      strategyId: 'orb_high_close',
      lookbackSessions: 30,
      holdingDays: 3,
      stopLossPct: 4,
      takeProfitPct: 8,
      minRvol: 1.3,
      minTurnoverNpr: 1_000_000,
      slippagePct: 0.15,
      cgtRatePct: 7.5,
      initialCapitalNpr: 500_000,
      maxPositions: 4,
    });

    assert.ok(res.sessionsEvaluated >= 10);
    assert.ok(res.totalTrades >= 1);
    assert.ok(res.totalFeesPaidNpr > 0);
    // Ensure the +10% upper-circuit bar (2026-11-09, i=36) was skipped
    assert.equal(
      res.trades.some((t) => t.entryDate === '2026-11-09'),
      false
    );

    const comparison = compareAllHistoricalStrategies(marketStore, {
      lookbackSessions: 30,
      initialCapitalNpr: 500_000,
    });
    assert.equal(comparison.strategies.length, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PaperTradingStore manages buy cost, circuit locks, MTM P&L, CGT on sell, and journal notes', () => {
  const tmpDir = makeTempDir();
  try {
    const intradayStore = new IntradayStore(tmpDir);
    const paper = new PaperTradingStore(intradayStore);

    assert.throws(
      () =>
        paper.executeBuy({
          symbol: 'SAHAS',
          shares: 50,
          entryPrice: 550,
          prevClose: 500, // +10% upper circuit lock
          stopLoss: 520,
        }),
      /upper circuit lock/
    );

    const bought = paper.executeBuy({
      symbol: 'SAHAS',
      sector: 'Hydropower',
      shares: 100,
      entryPrice: 500,
      prevClose: 490,
      stopLoss: 480,
      targets: [540, 560],
      setupType: 'Early Breakout',
      confirmationTier: 'Confirmed',
      notes: 'ORB breakout above Rs 500',
    });

    assert.equal(bought.state.openPositions.length, 1);
    assert.ok(bought.position.buyFeesNpr > 0);
    assert.ok(bought.state.cashBalanceNpr < 500_000 - 50_000);

    // Journal update
    const journaled = paper.updateJournal(bought.position.id, {
      notes: 'Holding above VWAP',
      tags: ['breakout', 'hydro'],
    });
    assert.equal(journaled.openPositions[0].notes, 'Holding above VWAP');

    // Close at profit (CGT + sell fees must be deducted)
    const closed = paper.closePosition(bought.position.id, {
      exitPrice: 540,
      exitReason: 'Target Hit',
      lessonNotes: 'Clean VWAP continuation',
    });

    assert.equal(closed.state.openPositions.length, 0);
    assert.equal(closed.state.closedTrades.length, 1);
    assert.ok(closed.closed.cgtNpr > 0);
    assert.ok(closed.closed.sellFeesNpr > 0);
    assert.ok(closed.closed.netPnlNpr > 0 && closed.closed.netPnlNpr < 4000);
    assert.equal(closed.state.metrics.winRatePct, 100);
    assert.equal(closed.state.metrics.totalClosedTrades, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NepseLiveClient.fetchOfficialMarketDepth returns honest unavailable state without fabricating depth', async () => {
  const client = new NepseLiveClient();
  const depth = await client.fetchOfficialMarketDepth('NABIL', null);
  assert.equal(depth.available, false);
  assert.equal(depth.bids.length, 0);
  assert.equal(depth.asks.length, 0);
  assert.equal(depth.pressureLabel, 'Unavailable');
  assert.ok(depth.reason && depth.reason.includes('securityId'));
});
