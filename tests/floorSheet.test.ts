import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildBrokerProfileResponse,
  buildFloorSheetDashboard,
  buildStockFloorSheetDetail,
  classifyBrokerActivity,
  computeBrokersForSession,
  getFloorSheetMetricFormulas,
} from '../server/floorSheet/floorSheetAnalytics.ts';
import { buildEarlyAccumulationRadar } from '../server/floorSheet/earlyAccumulationRadar.ts';
import { runCausalFloorSheetBacktest } from '../server/floorSheet/floorSheetBacktest.ts';
import {
  parseMeroLaganiFloorSheetHtml,
  parseShareSansarFloorSheetHtml,
} from '../server/floorSheet/floorSheetScraper.ts';
import {
  FloorSheetStore,
  normalizeAndValidateFloorSheetRows,
  normalizeBrokerId,
  normalizeFloorSheetSymbol,
  parseFloorSheetUploadPayload,
} from '../server/floorSheet/floorSheetStore.ts';
import { syncFloorSheetArchiveFirst } from '../server/floorSheet/floorSheetSyncService.ts';
import { buildTradingIntelligence } from '../server/floorSheet/tradingIntelligence.ts';
import { collectDataFiles } from '../server/githubSync.ts';
import { MarketStore } from '../server/marketStore.ts';
import { DEFAULT_BROKER_CLASSIFICATION_CONFIG } from '../src/types/floorSheet.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-floorsheet-test-'));
}

function makePriceRow(
  date: string,
  symbol: string,
  close: number,
  prevClose: number,
  volume = 60_000
): PriceRow {
  return {
    date,
    symbol,
    name: `${symbol} Limited`,
    conf: 1,
    open: prevClose,
    high: Math.max(close, prevClose) * 1.015,
    low: Math.min(close, prevClose) * 0.99,
    close,
    ltp: close,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: Math.round(((close + prevClose) / 2) * 100) / 100,
    volume,
    prev_close: prevClose,
    turnover: volume * close,
    trans: 300,
    diff: close - prevClose,
    price_range: Math.abs(close - prevClose) * 1.2,
    diff_pct: prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0,
    range_pct: 2,
    vwap_pct: 0.4,
    d120: close * 0.96,
    d180: close * 0.94,
    w52_high: close * 1.15,
    w52_low: close * 0.78,
  };
}

test('normalizeBrokerId, normalizeFloorSheetSymbol & validation deduplicate and compute amounts', () => {
  assert.equal(normalizeBrokerId(' 0058 '), '58');
  assert.equal(normalizeBrokerId('Broker-44'), '44');
  assert.equal(normalizeFloorSheetSymbol(' nabil '), 'NABIL');

  const session = normalizeAndValidateFloorSheetRows(
    [
      {
        contractId: '202612030001',
        symbol: 'nabil',
        buyerBrokerId: '0058',
        sellerBrokerId: '44',
        quantity: '1,000',
        rate: '520',
        // amount intentionally omitted to verify derivation qty * rate
      },
      {
        // duplicate contract ID
        contractId: '202612030001',
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '44',
        quantity: 1000,
        rate: 520,
        amount: 520000,
      },
      {
        // invalid row (zero qty)
        contractId: '202612030002',
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '44',
        quantity: 0,
        rate: 520,
      },
    ],
    { tradingDate: '2026-12-03', source: 'Manual Import', sourceUrl: null }
  );

  assert.equal(session.contracts.length, 1);
  assert.equal(session.contracts[0].amount, 520_000);
  assert.equal(session.contracts[0].buyerBrokerId, '58');
  assert.equal(session.validation.duplicateContractCount, 1);
  assert.equal(session.validation.rejectedRowCount, 1);
  assert.equal(session.validation.status, 'Complete');
});

test('parseFloorSheetUploadPayload parses CSV and JSON and FloorSheetStore guards path traversal', () => {
  const csv = [
    'Contract No,Symbol,Buyer,Seller,Quantity,Rate,Amount',
    '1001,NLIC,58,34,2500,800,2000000',
    '1002,NLIC,58,19,1500,805,1207500',
  ].join('\n');

  const csvSession = parseFloorSheetUploadPayload(csv, '2026-12-03');
  assert.equal(csvSession.contracts.length, 2);
  assert.equal(csvSession.validation.totalTurnover, 3_207_500);

  const jsonSession = parseFloorSheetUploadPayload(
    JSON.stringify({
      tradingDate: '2026-12-02',
      contracts: [
        {
          contractId: '991',
          symbol: 'EBL',
          buyerBrokerId: '45',
          sellerBrokerId: '17',
          quantity: 4000,
          rate: 610,
        },
      ],
    }),
    '2026-12-03'
  );
  assert.equal(jsonSession.validation.tradingDate, '2026-12-02');
  assert.equal(jsonSession.contracts[0].amount, 2_440_000);

  const dir = makeTempDir();
  const fsStore = new FloorSheetStore(dir);
  assert.equal(fsStore.loadSession('../../etc/passwd'), null);
  assert.throws(() =>
    fsStore.saveSession({
      ...csvSession,
      validation: { ...csvSession.validation, tradingDate: '../../etc/passwd' },
    })
  );

  const first = fsStore.saveSession(csvSession, { skipIfCompleteWithSameOrMore: true });
  assert.equal(first.saved, true);
  assert.equal(first.skippedDuplicate, false);

  const dup = fsStore.saveSession(csvSession, { skipIfCompleteWithSameOrMore: true });
  assert.equal(dup.saved, false);
  assert.equal(dup.skippedDuplicate, true);
});

test('parseShareSansarFloorSheetHtml extracts contracts from HTML table', () => {
  const html = `
    <html>
      <body>
        <h5>As of : 2026-12-03</h5>
        <table class="table">
          <thead><tr><th>S.N</th><th>Contract No</th><th>Symbol</th><th>Buyer</th><th>Seller</th><th>Quantity</th><th>Rate</th><th>Amount</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>20261203011</td><td>SNLI</td><td>58</td><td>33</td><td>1200</td><td>450</td><td>540,000</td></tr>
            <tr><td>2</td><td>20261203012</td><td>SNLI</td><td>58</td><td>14</td><td>800</td><td>452</td><td>361,600</td></tr>
          </tbody>
        </table>
      </body>
    </html>
  `;
  const parsed = parseShareSansarFloorSheetHtml(html);
  assert.equal(parsed.tradingDate, '2026-12-03');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].symbol, 'SNLI');
  assert.equal(parsed.rows[0].buyerBrokerId, '58');
});

test('parseMeroLaganiFloorSheetHtml extracts As-of date, total pages, and broker contracts', () => {
  const html = `
    <html>
      <body>
        <span>As of 2026/12/04 03:00:00</span>
        <span id="ctl00_ContentPlaceHolder1_PagerControl1_litRecords">Showing 1 - 500 of 39930 records. [Total pages: 80]</span>
        <table class="table table-bordered">
          <thead><tr><th>#</th><th>Transact. No.</th><th>Symbol</th><th>Buyer</th><th>Seller</th><th>Quantity</th><th>Rate</th><th>Amount</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>2026120405010824</td><td>BEDC</td><td>48</td><td>34</td><td>10</td><td>301.50</td><td>3,015.00</td></tr>
            <tr><td>2</td><td>2026120405010871</td><td>BGWT</td><td>74</td><td>64</td><td>10</td><td>520.00</td><td>5,200.00</td></tr>
          </tbody>
        </table>
      </body>
    </html>
  `;
  const parsed = parseMeroLaganiFloorSheetHtml(html);
  assert.equal(parsed.tradingDate, '2026-12-04');
  assert.equal(parsed.totalPages, 80);
  assert.equal(parsed.totalRecords, 39930);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].contractId, '2026120405010824');
  assert.equal(parsed.rows[0].buyerBrokerId, '48');
  assert.equal(parsed.rows[0].sellerBrokerId, '34');
});

test('Broker classification respects configurable thresholds and never classifies on transaction count alone', () => {
  // High txCount (250) but low netValue & small turnover -> MUST remain Neutral / Hold
  const lowTurnoverBroker = classifyBrokerActivity({
    netValue: 100_000,
    netAccumulationRatio: 0.9,
    totalTurnover: 150_000, // below minTotalTurnoverForClassification 250_000
    txCount: 250,
    config: DEFAULT_BROKER_CLASSIFICATION_CONFIG,
  });
  assert.equal(lowTurnoverBroker.classification, 'Neutral / Hold');

  const strongAccum = classifyBrokerActivity({
    netValue: 8_000_000,
    netAccumulationRatio: 0.42,
    totalTurnover: 19_000_000,
    txCount: 15,
    config: DEFAULT_BROKER_CLASSIFICATION_CONFIG,
  });
  assert.equal(strongAccum.classification, 'Strong Accumulation');

  // Override threshold higher -> shifts down to Moderate Accumulation
  const customOverride = classifyBrokerActivity({
    netValue: 8_000_000,
    netAccumulationRatio: 0.42,
    totalTurnover: 19_000_000,
    txCount: 15,
    config: { ...DEFAULT_BROKER_CLASSIFICATION_CONFIG, minNetValueStrongAccum: 15_000_000 },
  });
  assert.equal(customOverride.classification, 'Moderate Accumulation');

  // Zero-sell broker yields buySellRatio === null (not Infinity)
  const sess = normalizeAndValidateFloorSheetRows(
    [
      {
        contractId: '1',
        symbol: 'HRL',
        buyerBrokerId: '58',
        sellerBrokerId: '44',
        quantity: 20_000,
        rate: 500,
        amount: 10_000_000,
      },
    ],
    { tradingDate: '2026-12-03', source: 'Manual Import', sourceUrl: null }
  );
  const brokers = computeBrokersForSession(sess, null, DEFAULT_BROKER_CLASSIFICATION_CONFIG);
  const b58 = brokers.find((b) => b.brokerId === '58');
  assert.ok(b58);
  assert.equal(b58.buySellRatio, null);
  assert.equal(b58.classification, 'Strong Accumulation');
});

test('Concentration math, 10 documented metrics, Early Radar & strictly causal backtest', () => {
  const dir = makeTempDir();
  const marketStore = new MarketStore(dir);
  const floorSheetStore = new FloorSheetStore(dir);

  // Build 25 prior EOD sessions + 6 forward sessions so RSI/SMA20 & T+5 backtest both run cleanly
  const dates: string[] = [];
  for (let i = 1; i <= 30; i++) {
    const day = String(i).padStart(2, '0');
    dates.push(`2026-11-${day}`);
  }
  const baseDates = dates.slice(0, 24);
  const fsEntryDate = dates[23]; // 2026-11-24
  const fsEntryDate2 = dates[24]; // 2026-11-25

  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    const baseNabil = 500 + i * 2;
    const baseShpc = 400 - i * 1.5;
    marketStore.saveDayRows(d, [
      makePriceRow(d, 'NABIL', baseNabil, baseNabil - 2, 100_000),
      makePriceRow(d, 'SHPC', baseShpc, baseShpc + 1.5, 90_000),
    ]);
  }

  // Create concentrated buyer accumulation on NABIL (#58 buying from 8 dispersed sellers)
  // and concentrated distribution on SHPC (#34 selling to 8 dispersed buyers)
  const makeAccumSession = (d: string, nabilPrice: number, shpcPrice: number) => {
    const rows = [];
    for (let k = 1; k <= 8; k++) {
      rows.push({
        contractId: `${d}-N-${k}`,
        symbol: 'NABIL',
        buyerBrokerId: k <= 2 ? '58' : '49',
        sellerBrokerId: String(10 + k),
        quantity: 2000,
        rate: nabilPrice,
        amount: 2000 * nabilPrice,
      });
      rows.push({
        contractId: `${d}-S-${k}`,
        symbol: 'SHPC',
        buyerBrokerId: String(20 + k),
        sellerBrokerId: k <= 2 ? '34' : '19',
        quantity: 1800,
        rate: shpcPrice,
        amount: 1800 * shpcPrice,
      });
    }
    return normalizeAndValidateFloorSheetRows(rows, {
      tradingDate: d,
      source: 'Manual Import',
      sourceUrl: null,
    });
  };

  assert.equal(baseDates.length, 24);
  floorSheetStore.saveSession(makeAccumSession(fsEntryDate, 546, 365.5));
  floorSheetStore.saveSession(makeAccumSession(fsEntryDate2, 548, 364));

  const dash = buildFloorSheetDashboard({ floorSheetStore, marketStore, date: fsEntryDate2 });
  assert.equal(dash.tradingDate, fsEntryDate2);
  const formulaCodes = new Set(getFloorSheetMetricFormulas().map((f) => f.code));
  for (const reqCode of ['BNF', 'NAS', 'BSI', 'BCI', 'SMAP', 'APS', 'VWBF', 'UAS', 'DRS', 'PVBC']) {
    assert.ok(formulaCodes.has(reqCode), `Missing formula doc for ${reqCode}`);
  }

  const nabilDetail = buildStockFloorSheetDetail({
    floorSheetStore,
    marketStore,
    symbol: 'NABIL',
    date: fsEntryDate2,
  });
  assert.ok(nabilDetail);
  assert.equal(nabilDetail.stock.concentration.top5BuyerPct, 100);
  assert.ok(nabilDetail.stock.concentration.buyerHHI > 5000);
  assert.ok(nabilDetail.stock.metrics.nas >= 70);
  assert.ok(nabilDetail.stock.metrics.bsi > 40);
  assert.ok(nabilDetail.stock.metrics.aps !== null);

  // Trading intelligence: must explicitly separate EOD-Derived vs Live Intraday
  const intel = buildTradingIntelligence({ floorSheetStore, marketStore, date: fsEntryDate2 });
  assert.equal(intel.dataBasis, 'EOD-Derived');
  const nabilSig = intel.signals.find((s) => s.symbol === 'NABIL');
  assert.ok(nabilSig);
  assert.equal(nabilSig.supportingMetrics.vwapBasis, 'EOD Typical/Reported');
  assert.ok(nabilSig.invalidationConditions.length > 0);

  // Early Accumulation Radar: detects Early Accumulation Alert & includes probabilistic notice
  const radar = buildEarlyAccumulationRadar({ floorSheetStore, marketStore, date: fsEntryDate2 });
  assert.ok(radar.alerts.some((a) => a.symbol === 'NABIL' && a.patternType === 'Early Accumulation Alert'));
  assert.ok(radar.alerts[0].probabilisticNotice.toLowerCase().includes('probabilistic'));

  // Strict Causal Backtest: altering future price after fsEntryDate must NOT change signal at fsEntryDate
  const intelBefore = buildTradingIntelligence({ floorSheetStore, marketStore, date: fsEntryDate });
  const btBefore = runCausalFloorSheetBacktest({ floorSheetStore, marketStore, horizonDays: 5 });
  assert.equal(btBefore.strictlyCausal, true);
  assert.ok(btBefore.totalSignalsEvaluated >= 1);

  // Mutate future bar (dates[28] = 2026-11-29) dramatically upward/downward
  marketStore.saveDayRows(dates[28], [
    makePriceRow(dates[28], 'NABIL', 900, 548, 150_000),
    makePriceRow(dates[28], 'SHPC', 180, 364, 150_000),
  ]);
  const intelAfter = buildTradingIntelligence({ floorSheetStore, marketStore, date: fsEntryDate });
  assert.deepEqual(intelAfter.signals, intelBefore.signals);
});

test('MarketStore permanently archives compressed today-price JSON snapshots and guards unsafe dates', () => {
  const dir = makeTempDir();
  const marketStore = new MarketStore(dir);
  const dateStr = '2026-12-01';
  const rows = [makePriceRow(dateStr, 'NABIL', 525, 515, 120_000)];

  assert.equal(marketStore.hasTodayPriceArchive(dateStr), false);
  const savedPath = marketStore.saveTodayPriceArchive(dateStr, rows, {
    source: 'nepse_official',
    marketStatus: 'CLOSE',
    totalMarketCapNpr: 4_120_000_000_000,
  });

  assert.ok(savedPath.endsWith(path.join('today-price', `${dateStr}.json.gz`)));
  assert.ok(fs.existsSync(savedPath));
  assert.equal(marketStore.hasTodayPriceArchive(dateStr), true);

  const reloaded = new MarketStore(dir);
  const loaded = reloaded.loadTodayPriceArchive(dateStr);
  assert.ok(loaded);
  assert.equal(loaded.businessDate, dateStr);
  assert.equal(loaded.rowCount, 1);
  assert.equal(loaded.rows[0].symbol, 'NABIL');
  assert.equal(loaded.rows[0].close, 525);

  assert.equal(reloaded.hasTodayPriceArchive('../../etc/passwd'), false);
  assert.equal(reloaded.loadTodayPriceArchive('../../etc/passwd'), null);
  assert.throws(() => reloaded.saveTodayPriceArchive('../../etc/passwd', rows));
});

test('All historical days are stored permanently forever (20+ sessions) and served strictly from local archives without pruning or 5/15-day caps', () => {
  const dir = makeTempDir();
  const marketStore = new MarketStore(dir);
  const floorSheetStore = new FloorSheetStore(dir);

  const sessionDates: string[] = [];
  for (let day = 12; day <= 30; day++) {
    sessionDates.push(`2026-11-${String(day).padStart(2, '0')}`);
  }
  sessionDates.push('2026-12-01');

  for (let i = 0; i < sessionDates.length; i++) {
    const d = sessionDates[i];
    const price = 500 + i * 5;
    marketStore.saveDayRows(d, [makePriceRow(d, 'NABIL', price, price - 3, 90_000)]);
    const sess = normalizeAndValidateFloorSheetRows(
      [
        {
          contractId: `${d}-001`,
          symbol: 'NABIL',
          buyerBrokerId: '58',
          sellerBrokerId: '44',
          quantity: 1500 + i * 100,
          rate: price,
        },
        {
          contractId: `${d}-002`,
          symbol: 'NABIL',
          buyerBrokerId: '45',
          sellerBrokerId: '34',
          quantity: 700,
          rate: price,
        },
      ],
      { tradingDate: d, source: 'NEPSE Official', sourceUrl: null }
    );
    // First save uncompressed on day 0, then verify gzip resave cleans stale .json sibling
    if (i === 0) {
      floorSheetStore.saveSession(sess, { gzipArchive: false });
      assert.ok(fs.existsSync(path.join(floorSheetStore.floorSheetDir, `${d}.json`)));
    }
    floorSheetStore.saveSession(sess, { gzipArchive: true });
    assert.equal(fs.existsSync(path.join(floorSheetStore.floorSheetDir, `${d}.json`)), false);
    assert.ok(fs.existsSync(path.join(floorSheetStore.floorSheetDir, `${d}.json.gz`)));
  }

  // Fresh store instances confirm persistence on disk across restarts for EVERY archived day
  const freshMarket = new MarketStore(dir);
  const freshFs = new FloorSheetStore(dir);

  assert.equal(freshMarket.getDates().length, 20);
  assert.equal(freshMarket.getSymbolHistory('NABIL').length, 20);
  assert.equal(freshFs.getAvailableDates().length, 20);

  // Querying historical 19-days-ago session & latest session reads strictly from local archive
  const stockDetailFirstDay = buildStockFloorSheetDetail({
    floorSheetStore: freshFs,
    marketStore: freshMarket,
    symbol: 'NABIL',
    date: '2026-11-12',
  });
  assert.ok(stockDetailFirstDay);
  assert.equal(stockDetailFirstDay.tradingDate, '2026-11-12');
  assert.equal(stockDetailFirstDay.historicalTrends.length, 1);

  const stockDetailLatest = buildStockFloorSheetDetail({
    floorSheetStore: freshFs,
    marketStore: freshMarket,
    symbol: 'NABIL',
    date: '2026-12-01',
  });
  assert.ok(stockDetailLatest);
  assert.equal(stockDetailLatest.historicalTrends.length, 20);
  assert.equal(stockDetailLatest.historicalTrends[0].date, '2026-11-12');
  assert.equal(stockDetailLatest.historicalTrends[19].date, '2026-12-01');

  const brokerProfile = buildBrokerProfileResponse({
    floorSheetStore: freshFs,
    marketStore: freshMarket,
    brokerId: '58',
    date: '2026-12-01',
  });
  assert.ok(brokerProfile);
  assert.equal(brokerProfile.history.length, 20);
  assert.equal(brokerProfile.history[0].date, '2026-11-12');
  assert.equal(brokerProfile.history[19].date, '2026-12-01');
});

test('syncFloorSheetArchiveFirst serves complete local archives with zero network calls and persists new fetches as .json.gz', async () => {
  const dir = makeTempDir();
  const marketStore = new MarketStore(dir);
  const floorSheetStore = new FloorSheetStore(dir);
  const targetDate = '2026-12-02';

  let fetchCalls = 0;
  let pullEodCalls = 0;
  let memorySyncCalls = 0;
  let alertsEvalCalls = 0;

  const mockSession = normalizeAndValidateFloorSheetRows(
    [
      {
        contractId: `${targetDate}-101`,
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '44',
        quantity: 2000,
        rate: 530,
      },
    ],
    { tradingDate: targetDate, source: 'NEPSE Official', sourceUrl: 'https://nepalstock.com.np' }
  );

  // 1st sync: missing locally -> fetches once and archives permanently as .json.gz + triggers Phase 2
  const firstRes = await syncFloorSheetArchiveFirst({
    floorSheetStore,
    marketStore,
    businessDate: targetDate,
    gzipArchive: true,
    floorSheetScraper: {
      fetchFloorSheetWithFallback: async () => {
        fetchCalls++;
        return {
          status: 'ok' as const,
          session: mockSession,
          rawRecords: mockSession.contracts,
          marketStatus: 'CLOSE',
          attempts: 1,
        };
      },
    },
    pullEodFn: async () => {
      pullEodCalls++;
      marketStore.saveDayRows(targetDate, [makePriceRow(targetDate, 'NABIL', 530, 520, 80_000)]);
      return {
        status: 'success',
        tradingDate: targetDate,
        rowsSaved: 1,
        message: 'Saved EOD',
      };
    },
    marketMemoryEngine: {
      syncAndEvaluate: (() => {
        memorySyncCalls++;
        return null;
      }) as unknown as NonNullable<Parameters<typeof syncFloorSheetArchiveFirst>[0]['marketMemoryEngine']>['syncAndEvaluate'],
    },
    phase2AlertsEngine: {
      evaluateAndStoreAlerts: () => {
        alertsEvalCalls++;
        return {
          tradingDate: targetDate,
          newlyAddedCount: 0,
          alertsForDate: [],
          history: [],
        };
      },
    },
  });

  assert.equal(firstRes.synced, true);
  assert.equal(firstRes.fromArchive, false);
  assert.equal(fetchCalls, 1);
  assert.equal(pullEodCalls, 1);
  assert.equal(memorySyncCalls, 1);
  assert.equal(alertsEvalCalls, 1);
  assert.ok(fs.existsSync(path.join(floorSheetStore.floorSheetDir, `${targetDate}.json.gz`)));

  // 2nd sync (!force): complete session & EOD exist locally -> zero external calls
  const secondRes = await syncFloorSheetArchiveFirst({
    floorSheetStore,
    marketStore,
    businessDate: targetDate,
    force: false,
    floorSheetScraper: {
      fetchFloorSheetWithFallback: async () => {
        fetchCalls++;
        throw new Error('Should not hit external scraper when archive is complete');
      },
    },
    pullEodFn: async () => {
      pullEodCalls++;
      throw new Error('Should not re-pull EOD when CSV already exists');
    },
  });

  assert.equal(secondRes.synced, true);
  assert.equal(secondRes.fromArchive, true);
  assert.equal(secondRes.skippedDuplicate, true);
  assert.equal(fetchCalls, 1);
  assert.equal(pullEodCalls, 1);

  // 3rd sync (force: true): forces fresh fetch when explicitly requested
  const thirdRes = await syncFloorSheetArchiveFirst({
    floorSheetStore,
    marketStore,
    businessDate: targetDate,
    force: true,
    floorSheetScraper: {
      fetchFloorSheetWithFallback: async () => {
        fetchCalls++;
        return {
          status: 'ok' as const,
          session: mockSession,
          rawRecords: mockSession.contracts,
          marketStatus: 'CLOSE',
          attempts: 1,
        };
      },
    },
    pullEodFn: async () => {
      pullEodCalls++;
      return {
        status: 'success',
        tradingDate: targetDate,
        rowsSaved: 1,
        message: 'Forced EOD refresh',
      };
    },
  });

  assert.equal(thirdRes.synced, true);
  assert.equal(thirdRes.fromArchive, false);
  assert.equal(fetchCalls, 2);
  assert.equal(pullEodCalls, 2);
});

test('collectDataFiles gathers data/, today-price/, and extra sibling regulatory-archive/ while excluding .tmp and floorsheet/raw', () => {
  const rootDir = makeTempDir();
  const dataDir = path.join(rootDir, 'data');
  const regDir = path.join(rootDir, 'regulatory-archive');

  fs.mkdirSync(path.join(dataDir, 'today-price'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'floorsheet', 'raw'), { recursive: true });
  fs.mkdirSync(path.join(regDir, 'notices'), { recursive: true });

  fs.writeFileSync(path.join(dataDir, '2026-12-03.csv'), 'symbol,close\nNABIL,520\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'today-price', '2026-12-03.json.gz'), 'gz-bytes', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'floorsheet', '2026-12-03.json.gz'), 'fs-gz', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'floorsheet', 'raw', '2026-12-03.raw.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'temp.tmp'), 'ignore-me', 'utf8');
  fs.writeFileSync(path.join(regDir, 'notices', 'sebon-001.json'), '{"id":"001"}', 'utf8');

  const collected = collectDataFiles(dataDir, 'data', [
    { dir: regDir, prefix: 'regulatory-archive' },
  ]);
  const repoPaths = collected.map((f) => f.repoPath);

  assert.ok(repoPaths.includes('data/2026-12-03.csv'));
  assert.ok(repoPaths.includes('data/today-price/2026-12-03.json.gz'));
  assert.ok(repoPaths.includes('data/floorsheet/2026-12-03.json.gz'));
  assert.ok(repoPaths.includes('regulatory-archive/notices/sebon-001.json'));
  assert.equal(repoPaths.some((p) => p.includes('floorsheet/raw')), false);
  assert.equal(repoPaths.some((p) => p.endsWith('.tmp')), false);
});

test('normalizeBrokerId rejects placeholder tokens and saveSession refuses broken/missing broker IDs', () => {
  assert.equal(normalizeBrokerId('null'), '');
  assert.equal(normalizeBrokerId('N/A'), '');
  assert.equal(normalizeBrokerId('NONE'), '');
  assert.equal(normalizeBrokerId('0'), '');
  assert.equal(normalizeBrokerId('Broker-ABC'), '');
  assert.equal(normalizeBrokerId('0058'), '58');

  const dataDir = makeTempDir();
  const store = new FloorSheetStore(dataDir);

  assert.throws(
    () =>
      store.saveSession({
        version: 1,
        validation: {
          tradingDate: '2026-12-07',
          collectedAt: '2026-12-07T15:10:00.000Z',
          source: 'NEPSE Official',
          sourceUrl: null,
          rawRowCount: 1,
          validRowCount: 1,
          duplicateContractCount: 0,
          rejectedRowCount: 0,
          missingFieldsCount: 0,
          missingFieldsNotes: [],
          status: 'Complete',
          totalVolume: 100,
          totalTurnover: 50000,
          totalTransactions: 1,
          uniqueSymbols: 1,
          uniqueBuyBrokers: 1,
          uniqueSellBrokers: 1,
        },
        contracts: [
          {
            contractId: '2026120701',
            symbol: 'NABIL',
            buyerBrokerId: 'NULL',
            sellerBrokerId: '34',
            quantity: 100,
            rate: 500,
            amount: 50000,
            tradingDate: '2026-12-07',
            tradedAt: null,
          },
        ],
      }),
    /missing a valid buyer\/seller broker ID/i
  );
});

test('syncFloorSheetArchiveFirst refuses pre-close OPEN or Partial sessions without saving broken files', async () => {
  const dataDir = makeTempDir();
  const floorSheetStore = new FloorSheetStore(dataDir);
  const marketStore = new MarketStore(dataDir);

  const partialSession = normalizeAndValidateFloorSheetRows(
    [
      {
        contractId: '20261207001',
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '34',
        quantity: 200,
        rate: 500,
        amount: 100000,
        tradingDate: '2026-12-07',
      },
    ],
    {
      tradingDate: '2026-12-07',
      source: 'NEPSE Official',
      sourceUrl: null,
    }
  );

  const openRes = await syncFloorSheetArchiveFirst({
    floorSheetStore,
    marketStore,
    force: true,
    floorSheetScraper: {
      fetchFloorSheetWithFallback: async () => ({
        status: 'ok',
        session: partialSession,
        rawRecords: [],
        marketStatus: 'OPEN',
        attempts: 1,
      }),
    },
  });

  assert.equal(openRes.synced, false);
  assert.match(openRes.reason ?? '', /after market close/i);
  assert.equal(floorSheetStore.hasDate('2026-12-07'), false);

  partialSession.validation.status = 'Partial';
  const partialRes = await syncFloorSheetArchiveFirst({
    floorSheetStore,
    marketStore,
    businessDate: '2026-12-07',
    force: true,
    floorSheetScraper: {
      fetchFloorSheetWithFallback: async () => ({
        status: 'ok',
        session: partialSession,
        rawRecords: [],
        marketStatus: 'CLOSE',
        attempts: 1,
      }),
    },
  });

  assert.equal(partialRes.synced, false);
  assert.match(partialRes.reason ?? '', /incomplete or broken/i);
  assert.equal(floorSheetStore.hasDate('2026-12-07'), false);
});

test('buildFloorSheetDashboard aggregates N-day historical sessions and computes matching stats cleanly', () => {
  const dataDir = makeTempDir();
  const floorSheetStore = new FloorSheetStore(dataDir);
  const marketStore = new MarketStore(dataDir);

  marketStore.saveDayRows('2026-12-02', [
    makePriceRow('2026-12-02', 'NABIL', 520, 510, 10_000),
    makePriceRow('2026-12-02', 'NRIC', 900, 910, 8_000),
  ]);
  marketStore.saveDayRows('2026-12-03', [
    makePriceRow('2026-12-03', 'NABIL', 530, 520, 12_000),
    makePriceRow('2026-12-03', 'NRIC', 890, 900, 9_000),
  ]);

  const d1 = normalizeAndValidateFloorSheetRows(
    [
      // NABIL: #58 buys 2,000,000 from #34
      {
        contractId: '1001',
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '34',
        quantity: 4000,
        rate: 500,
        amount: 2_000_000,
        tradingDate: '2026-12-02',
      },
      // NRIC: self-matching contract by #44 -> #44 for 1,000,000
      {
        contractId: '1002',
        symbol: 'NRIC',
        buyerBrokerId: '44',
        sellerBrokerId: '44',
        quantity: 1000,
        rate: 1000,
        amount: 1_000_000,
        tradingDate: '2026-12-02',
      },
    ],
    { tradingDate: '2026-12-02', source: 'NEPSE Official', sourceUrl: null }
  );

  const d2 = normalizeAndValidateFloorSheetRows(
    [
      // Same contractId '1001' on day 2 must NOT collide with day 1 across N-day window!
      {
        contractId: '1001',
        symbol: 'NABIL',
        buyerBrokerId: '58',
        sellerBrokerId: '34',
        quantity: 6000,
        rate: 500,
        amount: 3_000_000,
        tradingDate: '2026-12-03',
      },
      // NRIC: another self-match by #44 -> #44 for 1,500,000
      {
        contractId: '2002',
        symbol: 'NRIC',
        buyerBrokerId: '44',
        sellerBrokerId: '44',
        quantity: 1500,
        rate: 1000,
        amount: 1_500_000,
        tradingDate: '2026-12-03',
      },
    ],
    { tradingDate: '2026-12-03', source: 'NEPSE Official', sourceUrl: null }
  );

  floorSheetStore.saveSession(d1, { gzipArchive: true });
  floorSheetStore.saveSession(d2, { gzipArchive: true });

  const twoDayDash = buildFloorSheetDashboard({
    floorSheetStore,
    marketStore,
    date: '2026-12-03',
    days: 2,
  });

  assert.equal(twoDayDash.historicalWindow?.enabled, true);
  assert.equal(twoDayDash.historicalWindow?.actualDays, 2);
  assert.equal(twoDayDash.historicalWindow?.startDate, '2026-12-02');
  assert.equal(twoDayDash.historicalWindow?.endDate, '2026-12-03');
  assert.equal(twoDayDash.marketSummary.totalTransactions, 4);
  assert.equal(twoDayDash.marketSummary.totalTurnover, 7_500_000);
  assert.equal(twoDayDash.historicalWindow?.totalMatchingTransactions, 2);
  assert.equal(twoDayDash.historicalWindow?.totalMatchingValue, 2_500_000);

  const nabil = twoDayDash.allStocks.find((s) => s.symbol === 'NABIL');
  const nric = twoDayDash.allStocks.find((s) => s.symbol === 'NRIC');
  assert.ok(nabil);
  assert.ok(nric);
  assert.equal(nabil.totalValue, 5_000_000);
  assert.equal(nabil.matchingStats?.sessionsActive, 2);
  assert.equal(nabil.matchingStats?.selfMatchValue, 0);

  assert.equal(nric.totalValue, 2_500_000);
  assert.equal(nric.matchingStats?.selfMatchTxCount, 2);
  assert.equal(nric.matchingStats?.selfMatchValue, 2_500_000);
  assert.equal(nric.matchingStats?.selfMatchPct, 100);
  assert.equal(nric.matchingStats?.topMatchingBrokers[0]?.brokerId, '44');

  assert.ok(twoDayDash.topBrokersMatching && twoDayDash.topBrokersMatching.length >= 1);
  assert.equal(twoDayDash.topBrokersMatching[0].brokerId, '44');
  assert.equal(twoDayDash.topBrokersMatching[0].matchingStats?.selfMatchValue, 2_500_000);

  // Requesting more days than archived clamps cleanly to available sessions
  const clampedDash = buildFloorSheetDashboard({
    floorSheetStore,
    marketStore,
    date: '2026-12-03',
    days: 10,
  });
  assert.equal(clampedDash.historicalWindow?.requestedDays, 10);
  assert.equal(clampedDash.historicalWindow?.actualDays, 2);
});


