import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildFloorSheetDashboard,
  buildStockFloorSheetDetail,
  classifyBrokerActivity,
  computeBrokersForSession,
  getFloorSheetMetricFormulas,
} from '../server/floorSheet/floorSheetAnalytics.ts';
import { buildEarlyAccumulationRadar } from '../server/floorSheet/earlyAccumulationRadar.ts';
import { runCausalFloorSheetBacktest } from '../server/floorSheet/floorSheetBacktest.ts';
import { parseShareSansarFloorSheetHtml } from '../server/floorSheet/floorSheetScraper.ts';
import {
  FloorSheetStore,
  normalizeAndValidateFloorSheetRows,
  normalizeBrokerId,
  normalizeFloorSheetSymbol,
  parseFloorSheetUploadPayload,
} from '../server/floorSheet/floorSheetStore.ts';
import { buildTradingIntelligence } from '../server/floorSheet/tradingIntelligence.ts';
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
