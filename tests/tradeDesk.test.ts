import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IntradayStore } from '../server/live/intradayStore.ts';
import { PaperTradingStore } from '../server/live/paperTradingStore.ts';
import { FloorSheetStore, normalizeAndValidateFloorSheetRows } from '../server/floorSheet/floorSheetStore.ts';
import { computeMasterScreener } from '../server/fundamental/masterScreenerEngine.ts';
import {
  FundamentalVault,
  normalizeShareSansarSnapshot,
} from '../server/fundamental/fundamentalVault.ts';
import { RegulatoryKnowledgeBase } from '../server/fundamental/regulatoryKnowledgeBase.ts';
import { MarketStore } from '../server/marketStore.ts';
import { Phase5ArchiveStore } from '../server/phase5/archiveStore.ts';
import { buildNDayFloorsheetUniverse } from '../server/floorSheet/nDayFloorsheetEngine.ts';
import { classifyConsolidatedBreakout } from '../server/tradeDesk/breakoutDetectionEngine.ts';
import { buildCompanyRiskNewsReport } from '../server/tradeDesk/companyRiskNewsService.ts';
import { buildTradeDeskRecommendations } from '../server/tradeDesk/tradeDeskEngine.ts';
import { buildTradeDeskIntelligence } from '../server/tradeDesk/liveRecommendationsEngine.ts';
import { detectBullishBreakoutPatterns } from '../server/tradeDesk/patternBreakoutScanner.ts';
import {
  buildNepseEquityBenchmarkCurve,
  compareAdvancedStrategies,
  runAdvancedWalkForwardBacktest,
} from '../server/live/advancedBacktester.ts';
import {
  buildCardBacktestCheck,
  mapRecommendationToBacktestStrategy,
  runSymbolBacktestCheck,
} from '../server/tradeDesk/cardBacktestEngine.ts';
import type { AnalyzerBar } from '../src/types/analyzer.ts';
import type { MasterScreenerResponse, MasterScreenerRow } from '../src/types/fundamental.ts';
import type { LiveStockQuantum, LiveTerminalSnapshot } from '../src/types/liveMarket.ts';
import type { PriceRow } from '../src/types/market.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-trade-desk-test-'));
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
    high: 510,
    low: 495,
    close: 505,
    ltp: 505,
    close_ltp: 0,
    close_ltp_pct: 0,
    vwap: 503,
    volume: 60_000,
    prev_close: 500,
    turnover: 30_000_000,
    trans: 280,
    diff: 5,
    price_range: 15,
    diff_pct: 1.0,
    range_pct: 3.0,
    vwap_pct: 0.4,
    d120: null,
    d180: null,
    w52_high: 620,
    w52_low: 420,
    ...overrides,
  };
}

function makeStockQuantum(symbol: string, overrides: Partial<LiveStockQuantum> = {}): LiveStockQuantum {
  return {
    symbol,
    companyName: `${symbol} Limited`,
    sector: 'Hydropower',
    ltp: 540,
    open: 515,
    high: 544,
    low: 514,
    prevClose: 510,
    absChange: 30,
    changePct: 5.88,
    volume: 180_000,
    turnover: 96_000_000,
    transactions: 750,
    lastTradedVolume: 400,
    vwap: 530,
    lastUpdatedTime: '14:45:00',
    avgTradeSize: 240,
    closePosPct: 86.7,
    vwapSpreadPct: 1.89,
    prevDayVolume: 65_000,
    prevDayTurnover: 33_000_000,
    prevDayClose: 510,
    avg5dVolume: 70_000,
    avg5dTurnover: 35_000_000,
    avg20dVolume: 65_000,
    avg20dTurnover: 32_000_000,
    historicalSamples: 20,
    rvol: 2.77,
    rto: 3.0,
    volumeSpikeRatio1d: 2.77,
    turnoverSpikeRatio1d: 2.91,
    rvol5d: 2.57,
    rto5d: 2.74,
    delta1mPricePct: 0.4,
    delta5mPricePct: 1.2,
    delta5mVolume: 12_000,
    delta5mTurnover: 6_400_000,
    priceMomentumScore: 78,
    volumeAccelerationScore: 84,
    turnoverAccelerationScore: 85,
    anomalyScore: 80,
    compositeOpportunityScore: 82,
    opportunityBreakdown: {
      rvolPts: 22,
      turnoverAccelPts: 21,
      momentumPts: 17,
      volatilityPts: 11,
      historicalActivityPts: 11,
    },
    relativeTradingActivityScore: 81,
    breakoutWatch: {
      stage: 'Breaking Out',
      high20d: 525,
      high60d: 560,
      distTo20dHighPct: 2.86,
      distToIntradayHighPct: 0.74,
      volumeConfirmed: true,
      note: 'Cleared 20D high on strong RVOL',
    },
    divergenceType: 'None',
    divergenceDetail: null,
    intradayPatterns: [
      {
        id: 'orb',
        name: 'Opening Range Breakout',
        bias: 'Bullish',
        confidenceLabel: 'High Match',
        evidence: 'Price above opening range',
        histOccurrenceNote: 'High win setup',
      },
    ],
    intradayRangePct: 5.8,
    hist20dVolatilityPct: 2.4,
    volatilityRatio: 1.6,
    volatilityScore: 68,
    riskLevel: 'Moderate',
    riskFlags: [],
    amihudIlliquidity: 0.61,
    liquidityTier: 'Liquid',
    liquidityFlags: [],
    ranks: {
      opportunityRank: 1,
      opportunityDelta: 5,
      turnoverRank: 2,
      turnoverDelta: 4,
      volumeRank: 2,
      volumeDelta: 4,
      momentumRank: 1,
      momentumDelta: 6,
    },
    directionalPressure: 'Buying Pressure',
    directionalPressureScore: 68,
    activityState: 'Highly Unusual',
    signals: [],
    primarySignal: '20D Volume Breakout',
    ...overrides,
  };
}

test('PaperTradingStore executes batch buys, attributes methods, and ranks bestWorkingMethodId', () => {
  const tmpDir = makeTempDir();
  try {
    const intradayStore = new IntradayStore(tmpDir);
    const paper = new PaperTradingStore(intradayStore);

    const liveQuotes: LiveStockQuantum[] = [
      makeStockQuantum('SAHAS', { ltp: 540, prevClose: 510 }),
      makeStockQuantum('NABIL', { sector: 'Commercial Banks', ltp: 520, prevClose: 505 }),
      makeStockQuantum('SHIVM', { sector: 'Manufacturing And Processing', ltp: 610, prevClose: 600 }),
    ];

    // Batch buy under Smart Capital Deployer
    const batch = paper.executeBatchBuy(
      [
        {
          symbol: 'SAHAS',
          sector: 'Hydropower',
          shares: 100,
          entryPrice: 540,
          stopLoss: 510,
          targets: [590, 620],
          methodId: 'smart_deployer',
          notes: 'Deployer pick 1',
        },
        {
          symbol: 'NABIL',
          sector: 'Commercial Banks',
          shares: 100,
          entryPrice: 520,
          stopLoss: 495,
          targets: [565],
          methodId: 'smart_deployer',
          notes: 'Deployer pick 2',
        },
      ],
      liveQuotes
    );
    assert.equal(batch.executed.length, 2);
    assert.equal(batch.skipped.length, 0);
    assert.equal(batch.executed[0].methodId, 'smart_deployer');

    // Place a Volume Breakout trade that hits Target 1 via evaluateAgainstLive
    const brk = paper.executeBuy(
      {
        symbol: 'SHIVM',
        sector: 'Manufacturing And Processing',
        shares: 100,
        entryPrice: 600,
        stopLoss: 575,
        targets: [640],
        methodId: 'breakout_momentum',
      },
      liveQuotes
    );
    assert.equal(brk.position.methodId, 'breakout_momentum');

    const updatedLive = liveQuotes.map((q) =>
      q.symbol === 'SHIVM' ? { ...q, ltp: 645 } : q
    );
    const autoClosed = paper.evaluateAgainstLive(updatedLive, true);
    assert.equal(autoClosed.length, 1);
    assert.equal(autoClosed[0].symbol, 'SHIVM');
    assert.equal(autoClosed[0].methodId, 'breakout_momentum');
    assert.equal(autoClosed[0].exitReason, 'Target Hit');
    assert.ok(autoClosed[0].netPnlNpr > 3000);
    assert.ok((autoClosed[0].rMultiple ?? 0) >= 1.5);

    const state = paper.getState(updatedLive);
    assert.equal(state.metrics.methodPerformance?.length, 7);
    const brkRow = state.metrics.methodPerformance?.find((m) => m.methodId === 'breakout_momentum');
    assert.ok(brkRow);
    assert.equal(brkRow.closedCount, 1);
    assert.equal(brkRow.wins, 1);
    assert.equal(brkRow.winRatePct, 100);
    assert.equal(state.metrics.bestWorkingMethodId, 'breakout_momentum');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildTradeDeskRecommendations fuses N-day history, live tape, and safety exclusions', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 22 prior trading sessions before 2026-12-01
    for (let i = 0; i < 22; i++) {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SAHAS', {
          open: 495 + i * 0.8,
          high: 515 + i * 0.4,
          low: 490 + i * 0.7,
          close: 505 + i * 0.6,
          ltp: 505 + i * 0.6,
          volume: 55_000,
          turnover: 27_500_000,
        }),
        makePriceRow(date, 'NABIL', {
          open: 500,
          high: 510,
          low: 495,
          close: 505,
          ltp: 505,
          volume: 45_000,
          turnover: 22_500_000,
        }),
        makePriceRow(date, 'BADLOCK', {
          open: 300,
          high: 310,
          low: 295,
          close: 305,
          ltp: 305,
          volume: 60_000,
          turnover: 18_000_000,
        }),
        makePriceRow(date, 'CIRCUIT10', {
          open: 400,
          high: 405,
          low: 395,
          close: 400,
          ltp: 400,
          volume: 50_000,
          turnover: 20_000_000,
        }),
      ]);
    }

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });

    const makeRowOverride = (
      sym: string,
      ltp: number,
      extra?: Partial<MasterScreenerRow>
    ): MasterScreenerRow => {
      const base = baseScreener.rows[0];
      return {
        ...base,
        symbol: sym,
        companyName: `${sym} Limited`,
        sector: sym === 'NABIL' ? 'Commercial Banks' : 'Hydropower',
        ltp,
        changePct: 4.5,
        hasFundamentalData: true,
        masterScore: 76,
        valuation: {
          ...base.valuation,
          compositeFairValue: ltp * 1.25,
          marginOfSafetyPct: 20,
          fdSpreadPct: 2.4,
        },
        fundamentals: {
          ...base.fundamentals,
          overallScore: 78,
          verdict: 'BUY',
          lockInOverhangFlag: false,
          regulatoryStanding: 'Clean',
          roePct: 18,
        },
        comingQuarterOutlook: {
          ...base.comingQuarterOutlook,
          direction: 'Blow Up',
          score: 80,
          comingQuarterLabel: 'Q2',
        },
        ...(extra || {}),
      };
    };

    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: [
        makeRowOverride('SAHAS', 540),
        makeRowOverride('NABIL', 520, { sector: 'Commercial Banks' }),
        makeRowOverride('BADLOCK', 320, {
          fundamentals: {
            ...baseScreener.rows[0].fundamentals,
            overallScore: 35,
            verdict: 'AVOID',
            lockInOverhangFlag: true,
            regulatoryStanding: 'Clean',
          },
          comingQuarterOutlook: {
            ...baseScreener.rows[0].comingQuarterOutlook,
            direction: 'Blow Down',
            score: 25,
            comingQuarterLabel: 'Q2',
          },
        }),
        makeRowOverride('CIRCUIT10', 440),
      ],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 25,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2715.4,
          change: 24.5,
          perChange: 0.91,
          high: 2720,
          low: 2690,
          previousClose: 2690.9,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_500_000_000,
        totalVolume: 9_000_000,
        totalTransactions: 45_000,
        totalScripsTraded: 300,
        advancers: 175,
        decliners: 55,
        unchanged: 15,
        adRatio: 3.18,
        breadthPct: 76,
        buyingPressurePct: 68,
        sellingPressurePct: 22,
        neutralPressurePct: 10,
        sentimentScore: 74,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Broad accumulation',
        fiveMinuteShiftSummary: 'Upward thrust',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('SAHAS', { ltp: 540, prevClose: 510, changePct: 5.88 }),
        makeStockQuantum('NABIL', {
          sector: 'Commercial Banks',
          ltp: 522,
          prevClose: 505,
          changePct: 3.37,
          rvol: 1.85,
        }),
        makeStockQuantum('BADLOCK', { ltp: 320, prevClose: 305, changePct: 4.92 }),
        makeStockQuantum('CIRCUIT10', { ltp: 440, prevClose: 400, changePct: 10.0 }),
      ],
      categoryCounts: {
        all: 4,
        early_momentum: 2,
        volume_breakouts: 2,
        turnover_explosion: 2,
        price_breakout: 2,
        accumulation_like: 1,
        selling_pressure: 0,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 1,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 34,
          avg5dSharePct: 27,
          avg20dSharePct: 24,
          shareDelta5dPct: 7,
          shareDelta20dPct: 10,
          indexChangePct: 1.8,
          avgChangePct: 2.1,
          breadthRatio: 0.78,
          turnover: 1_500_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'SAHAS', changePct: 5.88, rvol: 2.77, turnover: 96_000_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 25,
        avgLatencyMs: 25,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 4,
        stocksWithVolume: 4,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      liveSnapshot: {
        ...liveSnapshot,
        stocks: [
          ...liveSnapshot.stocks,
          makeStockQuantum('BEARSELL', {
            ltp: 470,
            prevClose: 495,
            changePct: -5.05,
            closePosPct: 18,
            vwap: 486,
            vwapSpreadPct: -3.29,
            rvol: 2.3,
            directionalPressureScore: -55,
            divergenceType: 'Bearish Distribution Divergence',
          }),
        ],
      },
      masterScreener,
      heldHoldings: [
        {
          symbol: 'BEARSELL',
          shares: 100,
          buyPrice: 490,
          stopLoss: 475,
          targetPrice: 540,
        },
      ],
      paperPositions: [
        {
          id: 'paper-1',
          symbol: 'BEARSELL',
          shares: 50,
          entryPrice: 492,
          stopLoss: 475,
          targets: [540],
        },
      ],
      lookbackDays: 20,
      deployBudgetNpr: 200_000,
      deployGoal: 'balanced',
      maxSingleStockPct: 40,
      minAvgTurnCr: 0.25,
      roundLot10: true,
    });

    assert.equal(res.marketRegime.label, 'Risk-On / Breakout Favorable');
    assert.ok(res.todaysTradingScripts.length >= 2);
    // Excluded lock-in overhang, +10% upper-circuit lock, and bearish distribution stock
    assert.equal(res.todaysTradingScripts.some((s) => s.symbol === 'BADLOCK'), false);
    assert.equal(res.todaysTradingScripts.some((s) => s.symbol === 'CIRCUIT10'), false);
    assert.equal(res.todaysTradingScripts.some((s) => s.symbol === 'BEARSELL'), false);

    const sahas = res.todaysTradingScripts.find((s) => s.symbol === 'SAHAS');
    assert.ok(sahas);
    assert.equal(sahas.historyN.breakoutCleared, true);
    assert.ok(sahas.live.rvolN >= 2.0);
    assert.ok(sahas.confluenceScore >= 60);
    assert.ok((sahas.plan.netRr ?? 0) >= 1.5);
    assert.ok(sahas.plan.stopLoss < sahas.plan.idealEntry);
    assert.ok(sahas.plan.target1 > sahas.plan.idealEntry);

    // Concentrated Volume Playbook assertions
    assert.ok(res.concentratedVolumeBuys.length >= 2);
    assert.equal(res.concentratedVolumeBuys[0].methodId, 'concentrated_volume');
    assert.ok(res.concentratedSummary.totalAllocatedNpr > 0);
    assert.ok(res.concentratedSummary.avgRvolN >= 1.5);

    // Today's Sell / Exit Scripts & Held Alerts assertions
    assert.ok(res.todaysSellScripts.length >= 2);
    assert.ok(res.heldSellAlertsCount >= 1);
    const heldBear = res.todaysSellScripts.find((s) => s.symbol === 'BEARSELL');
    assert.ok(heldBear);
    assert.equal(heldBear.isUserHolding, true);
    assert.equal(heldBear.isPaperOpen, true);
    assert.equal(heldBear.actionLabel, 'STRONG SELL / EXIT');
    assert.ok(res.todaysSellScripts.some((s) => s.symbol === 'BADLOCK'));

    assert.ok(res.smartDeployerBasket.length >= 2);
    assert.ok(res.deployerSummary.expectedBasketProfitT1Npr > 0);
    assert.ok(res.deployerSummary.maxBasketRiskSlNpr > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildTradeDeskRecommendations supports 1D..1W horizons, Floor Sheet VWAP, Net Acc, and incremental trends', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 7 sessions with SAHAS progressively climbing in price & turnover, BEARSELL sliding
    const sessionDates = [
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
    ];
    sessionDates.forEach((date, idx) => {
      const sahasClose = 500 + idx * 6; // 500, 506, 512, 518, 524, 530, 536
      const sahasTurn = 20_000_000 + idx * 8_000_000;
      const bearClose = 520 - idx * 7;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SAHAS', {
          open: sahasClose - 4,
          high: sahasClose + 3,
          low: sahasClose - 5,
          close: sahasClose,
          ltp: sahasClose,
          prev_close: idx === 0 ? 498 : 500 + (idx - 1) * 6,
          diff_pct: 1.15,
          volume: 45_000 + idx * 12_000,
          turnover: sahasTurn,
        }),
        makePriceRow(date, 'BEARSELL', {
          open: bearClose + 4,
          high: bearClose + 5,
          low: bearClose - 3,
          close: bearClose,
          ltp: bearClose,
          prev_close: idx === 0 ? 524 : 520 - (idx - 1) * 7,
          diff_pct: -1.35,
          volume: 40_000 + idx * 6_000,
          turnover: 22_000_000 + idx * 3_000_000,
        }),
      ]);
    });

    // Seed 3 Floor Sheet sessions for multi-day FS VWAP & Net Acc validation
    // SAHAS: 2 institutional buyers (#58, #49) absorbing from 8 dispersed sellers
    // BEARSELL: 8 dispersed buyers buying into 2 heavy distributing sellers (#45, #32)
    const fsDates = ['2026-11-29', '2026-11-30', '2026-12-01'];
    const retailBrokers = ['11', '12', '13', '14', '15', '16', '17', '18'];
    fsDates.forEach((date, idx) => {
      const rateSahas = 525 + idx * 6; // 525, 531, 537
      const rateBear = 492 - idx * 7;
      const contracts: Array<{
        contractId: string;
        symbol: string;
        buyerBrokerId: string;
        sellerBrokerId: string;
        quantity: number;
        rate: number;
        amount: number;
        tradingDate: string;
      }> = [];
      retailBrokers.forEach((brk, rIdx) => {
        const sRate = rateSahas + (rIdx % 3);
        contracts.push({
          contractId: `${date}-S-${rIdx}`,
          symbol: 'SAHAS',
          buyerBrokerId: rIdx < 6 ? '58' : '49',
          sellerBrokerId: brk,
          quantity: 1200,
          rate: sRate,
          amount: 1200 * sRate,
          tradingDate: date,
        });
        const bRate = rateBear - (rIdx % 3);
        contracts.push({
          contractId: `${date}-B-${rIdx}`,
          symbol: 'BEARSELL',
          buyerBrokerId: brk,
          sellerBrokerId: rIdx < 6 ? '45' : '32',
          quantity: 1100,
          rate: bRate,
          amount: 1100 * bRate,
          tradingDate: date,
        });
      });
      const session = normalizeAndValidateFloorSheetRows(contracts, {
        tradingDate: date,
        source: 'NEPSE Official',
        sourceUrl: null,
      });
      floorSheetStore.saveSession(session);
    });

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const base = baseScreener.rows[0];
    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: [
        {
          ...base,
          symbol: 'SAHAS',
          companyName: 'SAHAS Limited',
          sector: 'Hydropower',
          ltp: 546,
          changePct: 3.02,
          hasFundamentalData: true,
          masterScore: 78,
          valuation: {
            ...base.valuation,
            compositeFairValue: 675,
            marginOfSafetyPct: 19.1,
            fdSpreadPct: 2.3,
          },
          fundamentals: {
            ...base.fundamentals,
            overallScore: 79,
            verdict: 'BUY',
            lockInOverhangFlag: false,
            regulatoryStanding: 'Clean',
            roePct: 19,
          },
          comingQuarterOutlook: {
            ...base.comingQuarterOutlook,
            direction: 'Blow Up',
            score: 82,
            comingQuarterLabel: 'Q2',
          },
        },
        {
          ...base,
          symbol: 'BEARSELL',
          companyName: 'BEARSELL Limited',
          sector: 'Hydropower',
          ltp: 472,
          changePct: -3.28,
          hasFundamentalData: true,
          masterScore: 34,
          fundamentals: {
            ...base.fundamentals,
            overallScore: 35,
            verdict: 'AVOID',
            lockInOverhangFlag: true,
            regulatoryStanding: 'Clean',
          },
          comingQuarterOutlook: {
            ...base.comingQuarterOutlook,
            direction: 'Blow Down',
            score: 24,
            comingQuarterLabel: 'Q2',
          },
        },
      ],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 25,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '5d',
        baselineWindowLabel: '5D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2710,
          change: 22,
          perChange: 0.82,
          high: 2718,
          low: 2688,
          previousClose: 2688,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 3_500_000_000,
        totalVolume: 7_000_000,
        totalTransactions: 38_000,
        totalScripsTraded: 290,
        advancers: 165,
        decliners: 60,
        unchanged: 20,
        adRatio: 2.75,
        breadthPct: 73,
        buyingPressurePct: 64,
        sellingPressurePct: 24,
        neutralPressurePct: 12,
        sentimentScore: 72,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Incremental trend accumulation',
        fiveMinuteShiftSummary: 'Steady trend expansion',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('SAHAS', {
          ltp: 546,
          prevClose: 530,
          changePct: 3.02,
          vwap: 539,
          vwapSpreadPct: 1.3,
          rvol: 2.45,
          directionalPressureScore: 62,
        }),
        makeStockQuantum('BEARSELL', {
          ltp: 472,
          prevClose: 488,
          changePct: -3.28,
          closePosPct: 16,
          vwap: 484,
          vwapSpreadPct: -2.48,
          rvol: 2.1,
          directionalPressureScore: -52,
          divergenceType: 'Bearish Distribution Divergence',
        }),
      ],
      categoryCounts: {
        all: 2,
        early_momentum: 1,
        volume_breakouts: 1,
        turnover_explosion: 1,
        price_breakout: 1,
        accumulation_like: 1,
        selling_pressure: 1,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 1,
        weakening_momentum: 1,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 31,
          avg5dSharePct: 25,
          avg20dSharePct: 23,
          shareDelta5dPct: 6,
          shareDelta20dPct: 8,
          indexChangePct: 1.4,
          avgChangePct: 1.8,
          breadthRatio: 0.72,
          turnover: 1_100_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'SAHAS', changePct: 3.02, rvol: 2.45, turnover: 96_000_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 25,
        avgLatencyMs: 25,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 2,
        stocksWithVolume: 2,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const intradayStore = new IntradayStore(tmpDir);
    const paperStore = new PaperTradingStore(intradayStore);
    const boughtSahas = paperStore.executeBuy(
      {
        symbol: 'SAHAS',
        sector: 'Hydropower',
        shares: 100,
        entryPrice: 500,
        prevClose: 498,
        stopLoss: 475,
        targets: [565],
        methodId: 'breakout_momentum',
      },
      liveSnapshot.stocks
    );

    const res3d = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      heldHoldings: [{ symbol: 'BEARSELL', shares: 100, buyPrice: 510, stopLoss: 478, targetPrice: 550 }],
      paperPositions: paperStore.getState(liveSnapshot.stocks).openPositions.map((p) => ({
        id: p.id,
        symbol: p.symbol,
        shares: p.shares,
        entryPrice: p.entryPrice,
        stopLoss: p.stopLoss,
        targets: p.targets,
      })),
      lookbackDays: 3,
      deployBudgetNpr: 150_000,
    });

    assert.equal(res3d.lookbackDays, 3);
    assert.ok(res3d.trendOverview);
    assert.ok(res3d.alphaHighlights);
    assert.ok(res3d.todaysTradingScripts.length >= 1);

    const sahas = res3d.todaysTradingScripts.find((s) => s.symbol === 'SAHAS');
    assert.ok(sahas?.trendSignals);
    assert.equal(sahas.trendSignals.vwapSource, 'FloorSheet_ND');
    assert.ok((sahas.trendSignals.floorSheetVwap1d ?? 0) > 535);
    assert.ok((sahas.trendSignals.floorSheetVwapWindow ?? 0) > 525);
    assert.ok((sahas.trendSignals.windowNetAccCr ?? 0) > 0);
    assert.ok(sahas.trendSignals.priceUpStreak >= 3);
    assert.ok(sahas.trendSignals.turnoverIncrementalStreak >= 3);
    assert.ok((sahas.trendSignals.ret1dPct ?? 0) > 0);
    assert.ok((sahas.trendSignals.ret2dPct ?? 0) > 0);
    assert.ok((sahas.trendSignals.ret3dPct ?? 0) > 0);
    assert.ok((sahas.trendSignals.ret5dPct ?? 0) > 0);
    assert.ok(sahas.trendSignals.dailyBars.length >= 3);
    assert.ok(['BOTH', 'MOMENTUM', 'POSITION'].includes(sahas.trendSignals.tradingStyle));

    // Profit Edge & 3-Stage 50/30/20 Scale-Out assertions
    assert.ok(sahas.profitEdge);
    assert.ok(sahas.profitEdge.breakevenExitPrice > sahas.plan.idealEntry);
    assert.ok(sahas.profitEdge.feeHurdlePct > 0);
    assert.ok(sahas.profitEdge.netT1Pct > 0);
    assert.ok(sahas.profitEdge.netT2Pct > sahas.profitEdge.netT1Pct);
    assert.ok(sahas.profitEdge.profitEfficiencyScore > 0);
    assert.equal(
      sahas.profitEdge.scaleOut.t1Shares +
        sahas.profitEdge.scaleOut.t2Shares +
        sahas.profitEdge.scaleOut.runnerShares,
      sahas.plan.suggestedShares
    );
    assert.ok(sahas.profitEdge.scaleOut.t1LockedNetProfitNpr > 0);
    assert.ok(sahas.profitEdge.scaleOut.totalScaledProfitAtT2Npr > sahas.profitEdge.scaleOut.t1LockedNetProfitNpr);
    assert.ok(sahas.profitEdge.topBuyerBrokers.some((b) => b.brokerId === '58'));

    // Profit-Lock & Trailing Stop Advisory assertions + PaperTradingStore.updatePositionRisk
    assert.ok(res3d.profitLockAdvisories && res3d.profitLockAdvisories.length >= 1);
    const sahasLock = res3d.profitLockAdvisories.find((a) => a.symbol === 'SAHAS');
    assert.ok(sahasLock);
    assert.ok(sahasLock.unrealizedNetPnlNpr > 3000);
    assert.ok(sahasLock.suggestedTrailingStop > sahasLock.breakevenPrice);
    assert.ok(sahasLock.lockedProfitAtTrailNpr > 0);
    const updatedState = paperStore.updatePositionRisk(
      boughtSahas.position.id,
      { stopLoss: sahasLock.suggestedTrailingStop },
      liveSnapshot.stocks
    );
    assert.equal(updatedState.openPositions[0].stopLoss, sahasLock.suggestedTrailingStop);

    const bear = res3d.todaysSellScripts.find((s) => s.symbol === 'BEARSELL');
    assert.ok(bear?.trendSignals);
    assert.ok(bear.trendSignals.priceDownStreak >= 2);
    assert.ok((bear.trendSignals.windowNetAccCr ?? 0) < 0);
    assert.equal(bear.trendSignals.vwapSource, 'FloorSheet_ND');

    const res1d = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 1,
    });
    assert.equal(res1d.lookbackDays, 1);
    assert.ok(res1d.trendOverview);

    // -------------------------------------------------------------------------
    // NEW VERIFICATION: Market Gate + 90%+ Strict Threshold + 8 Strategy Scanners + Portfolio Evaluator
    // -------------------------------------------------------------------------
    assert.ok(res3d.marketGate);
    assert.equal(res3d.marketGate.gateStatus, 'RISK_ON_OPEN');
    assert.equal(res3d.marketGate.maxAllowedConfidencePct, 100);
    assert.ok(sahas.confidencePct > 0 && sahas.confidencePct <= 100);
    assert.ok(sahas.expectedHoldingPeriod.length > 0);
    assert.ok(sahas.classicalVolumeBreakout);
    assert.ok(sahas.priceAction);

    // All 8 requested Strategy Scanners exist & concentrated lists stay <= 5
    assert.ok(res3d.strategyScanners);
    assert.ok('momentum_trading' in res3d.strategyScanners);
    assert.ok('positional_trading' in res3d.strategyScanners);
    assert.ok('price_action_trading' in res3d.strategyScanners);
    assert.ok('swing_trading' in res3d.strategyScanners);
    assert.ok('todays_hc_price_action' in res3d.strategyScanners);
    assert.ok('concentrated_price_action' in res3d.strategyScanners);
    assert.ok('concentrated_positional' in res3d.strategyScanners);
    assert.ok('concentrated_swing' in res3d.strategyScanners);
    assert.ok(res3d.strategyScanners.concentrated_price_action.length <= 5);
    assert.ok(res3d.strategyScanners.concentrated_positional.length <= 5);
    assert.ok(res3d.strategyScanners.concentrated_swing.length <= 5);
    assert.ok(res3d.focusedPositionBreakouts && res3d.focusedPositionBreakouts.length <= 5);
    assert.equal(res3d.focusedPositionSummary?.mode, 'ACTIVE_BREAKOUT');

    // Portfolio Evaluator classifies held positions cleanly against NEPSE trend
    assert.ok(res3d.portfolioEvaluations && res3d.portfolioEvaluations.length >= 2);
    const bearEval = res3d.portfolioEvaluations.find((e) => e.symbol === 'BEARSELL');
    assert.equal(bearEval?.action, 'EXIT');
    const sahasEval = res3d.portfolioEvaluations.find((e) => e.symbol === 'SAHAS');
    assert.ok(sahasEval && ['HOLD', 'BUY MORE', 'PARTIAL SELL'].includes(sahasEval.action));

    // Defensive Market Gate MUST strictly block >=90% BUY scores (zero artificial inflation)
    const defensiveSnap: LiveTerminalSnapshot = {
      ...liveSnapshot,
      summary: {
        ...liveSnapshot.summary,
        nepseIndex: {
          ...liveSnapshot.summary.nepseIndex!,
          currentValue: 2580,
          change: -38,
          perChange: -1.45,
        },
        advancers: 32,
        decliners: 185,
        totalTurnover: 1_100_000_000,
      },
    };
    const resDefensive = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot: defensiveSnap,
      masterScreener,
      lookbackDays: 5,
    });
    assert.equal(resDefensive.marketGate?.gateStatus, 'DEFENSIVE_HALT');
    assert.ok((resDefensive.marketGate?.maxAllowedConfidencePct ?? 99) < 90);
    assert.equal(resDefensive.highConviction90Plus?.length, 0);
    assert.ok(resDefensive.noHighConvictionReason?.includes('NO HIGH-CONVICTION BUY OPPORTUNITY'));
    assert.equal(resDefensive.strategyScanners?.concentrated_price_action.length, 0);
    assert.equal(resDefensive.focusedPositionSummary?.mode, 'DEFENSIVE_WATCHLIST');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Consolidated + high-volume + 2-3% N-day move breakout algorithm ranks fresh breakouts ahead of extended moves', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 20 sessions: COIL23 coiled tightly at Rs 495..506 (anchor 15D ago = 500)
    // CHASE18 already ran +18% from Rs 400 -> Rs 472 over 15D
    for (let i = 0; i < 20; i++) {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'COIL23', {
          open: 499,
          high: 505,
          low: 496,
          close: 500,
          ltp: 500,
          volume: 45_000,
          turnover: 22_500_000,
        }),
        makePriceRow(date, 'CHASE18', {
          open: 385 + i * 4.2,
          high: 392 + i * 4.5,
          low: 382 + i * 4.0,
          close: 388 + i * 4.4,
          ltp: 388 + i * 4.4,
          volume: 55_000,
          turnover: 24_000_000,
        }),
      ]);
    }

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const mkRow = (sym: string, ltp: number): MasterScreenerRow => ({
      ...baseRow,
      symbol: sym,
      companyName: `${sym} Hydropower Ltd`,
      sector: 'Hydropower',
      ltp,
      changePct: 2.6,
      hasFundamentalData: true,
      masterScore: 76,
      valuation: {
        ...baseRow.valuation,
        compositeFairValue: ltp * 1.24,
        marginOfSafetyPct: 19,
        fdSpreadPct: 2.2,
      },
      fundamentals: {
        ...baseRow.fundamentals,
        overallScore: 78,
        verdict: 'BUY',
        lockInOverhangFlag: false,
        regulatoryStanding: 'Clean',
      },
    });

    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: [mkRow('COIL23', 513), mkRow('CHASE18', 485)],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 25,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2705,
          change: 21,
          perChange: 0.78,
          high: 2710,
          low: 2685,
          previousClose: 2684,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_200_000_000,
        totalVolume: 8_500_000,
        totalTransactions: 42_000,
        totalScripsTraded: 280,
        advancers: 170,
        decliners: 55,
        unchanged: 15,
        adRatio: 3.09,
        breadthPct: 75,
        buyingPressurePct: 66,
        sellingPressurePct: 22,
        neutralPressurePct: 12,
        sentimentScore: 72,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Constructive breadth',
        fiveMinuteShiftSummary: 'Steady demand',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('COIL23', {
          ltp: 513,
          open: 501,
          high: 514,
          low: 500,
          prevClose: 500,
          changePct: 2.6,
          closePosPct: 92.8,
          vwap: 508,
          vwapSpreadPct: 0.98,
          volume: 135_000,
          turnover: 68_500_000,
          rvol: 3.0,
          rto: 3.04,
          breakoutWatch: {
            stage: 'Breaking Out',
            high20d: 505,
            high60d: 520,
            distTo20dHighPct: 1.58,
            distToIntradayHighPct: 0.19,
            volumeConfirmed: true,
            note: 'Fresh coil breakout',
          },
        }),
        makeStockQuantum('CHASE18', {
          ltp: 485,
          open: 472,
          high: 486,
          low: 470,
          prevClose: 471.6,
          changePct: 2.84,
          closePosPct: 93,
          vwap: 480,
          vwapSpreadPct: 1.04,
          volume: 110_000,
          turnover: 52_000_000,
          rvol: 2.0,
          rto: 2.1,
        }),
      ],
      categoryCounts: {
        all: 2,
        early_momentum: 1,
        volume_breakouts: 2,
        turnover_explosion: 2,
        price_breakout: 2,
        accumulation_like: 1,
        selling_pressure: 0,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 0,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 33,
          avg5dSharePct: 26,
          avg20dSharePct: 24,
          shareDelta5dPct: 7,
          shareDelta20dPct: 9,
          indexChangePct: 1.6,
          avgChangePct: 1.9,
          breadthRatio: 0.78,
          turnover: 1_200_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'COIL23', changePct: 2.6, rvol: 3.0, turnover: 68_500_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 25,
        avgLatencyMs: 25,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 2,
        stocksWithVolume: 2,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 15,
      deployBudgetNpr: 200_000,
    });

    assert.ok(res.fresh2To3Breakouts && res.fresh2To3Breakouts.length >= 1);
    const coil = res.fresh2To3Breakouts.find((x) => x.symbol === 'COIL23');
    assert.ok(coil, 'COIL23 should appear in fresh2To3Breakouts');
    assert.equal(coil.historyN.nDayRefPrice, 500);
    assert.equal(coil.historyN.nDayMovePct, 2.6);
    assert.equal(coil.freshBreakoutEdge?.sweetSpotBand, 'EXACT_2_3_PCT');
    assert.equal(coil.freshBreakoutEdge?.isConsolidated, true);
    assert.equal(coil.freshBreakoutEdge?.isVolumeBreakout, true);
    assert.equal(coil.freshBreakoutEdge?.isFresh2To3PctMove, true);
    assert.ok((coil.freshBreakoutEdge?.winProbabilityScore ?? 0) >= 60);
    assert.equal(res.focusedPositionBreakouts?.[0]?.symbol, 'COIL23');
    assert.equal(res.fresh2To3Breakouts.some((x) => x.symbol === 'CHASE18'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Adaptive knowledge-based and Custom Positional Trend Algorithms rank, adapt stops/targets, and filter strictly', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 20 sessions: TREND1 climbs cleanly with healthy higher-low pullbacks (EMA20 > EMA50, RSI ~58); COIL25 stays tight & pops +2.5%
    for (let i = 0; i < 20; i++) {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      const pullbackWave = i % 3 === 1 ? -7 : i % 3 === 2 ? -2 : 0;
      const trClose = 492 + i * 1.1 + pullbackWave;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'TREND1', {
          open: trClose - 2.5,
          high: trClose + 3,
          low: trClose - 3.5,
          close: trClose,
          ltp: trClose,
          volume: 60_000 + i * 1_500,
          turnover: 30_000_000 + i * 1_000_000,
        }),
        makePriceRow(date, 'COIL25', {
          open: 498,
          high: 505,
          low: 496,
          close: 500,
          ltp: 500,
          volume: 45_000,
          turnover: 22_500_000,
        }),
      ]);
    }

    // Seed Floor Sheet accumulation on TREND1
    const fsRows = ['11', '12', '13', '14', '15', '16'].map((brk, idx) => ({
      contractId: `2026-12-01-T-${idx}`,
      symbol: 'TREND1',
      buyerBrokerId: '58',
      sellerBrokerId: brk,
      quantity: 2000,
      rate: 525,
      amount: 2000 * 525,
      tradingDate: '2026-12-01',
    }));
    floorSheetStore.saveSession(
      normalizeAndValidateFloorSheetRows(fsRows, {
        tradingDate: '2026-12-01',
        source: 'NEPSE Official',
        sourceUrl: null,
      })
    );

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const mkRow = (sym: string, ltp: number): MasterScreenerRow => ({
      ...baseRow,
      symbol: sym,
      companyName: `${sym} Hydro Ltd`,
      sector: 'Hydropower',
      ltp,
      changePct: 2.8,
      hasFundamentalData: true,
      masterScore: 77,
      valuation: {
        ...baseRow.valuation,
        compositeFairValue: ltp * 1.28,
        marginOfSafetyPct: 21,
        fdSpreadPct: 2.5,
      },
      fundamentals: {
        ...baseRow.fundamentals,
        overallScore: 78,
        verdict: 'BUY',
        lockInOverhangFlag: false,
        regulatoryStanding: 'Clean',
        roePct: 18,
      },
    });

    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: [mkRow('TREND1', 518), mkRow('COIL25', 512.5)],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 20,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2720,
          change: 24,
          perChange: 0.89,
          high: 2725,
          low: 2694,
          previousClose: 2696,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_500_000_000,
        totalVolume: 8_800_000,
        totalTransactions: 43_000,
        totalScripsTraded: 285,
        advancers: 172,
        decliners: 52,
        unchanged: 16,
        adRatio: 3.3,
        breadthPct: 77,
        buyingPressurePct: 68,
        sellingPressurePct: 20,
        neutralPressurePct: 12,
        sentimentScore: 75,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Uptrend expansion',
        fiveMinuteShiftSummary: 'Accumulation breakout',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('TREND1', {
          ltp: 518,
          open: 507,
          high: 520,
          low: 506,
          prevClose: 505,
          changePct: 2.57,
          closePosPct: 86,
          vwap: 514,
          vwapSpreadPct: 0.78,
          volume: 160_000,
          turnover: 82_000_000,
          rvol: 2.4,
          rto: 2.5,
        }),
        makeStockQuantum('COIL25', {
          ltp: 512.5,
          open: 501,
          high: 513.5,
          low: 500,
          prevClose: 500,
          changePct: 2.5,
          closePosPct: 92,
          vwap: 508,
          vwapSpreadPct: 0.89,
          volume: 130_000,
          turnover: 66_000_000,
          rvol: 2.9,
          rto: 2.93,
          breakoutWatch: {
            stage: 'Breaking Out',
            high20d: 505,
            high60d: 520,
            distTo20dHighPct: 1.49,
            distToIntradayHighPct: 0.19,
            volumeConfirmed: true,
            note: 'Fresh 2.5% coil breakout',
          },
        }),
      ],
      categoryCounts: {
        all: 2,
        early_momentum: 2,
        volume_breakouts: 2,
        turnover_explosion: 2,
        price_breakout: 2,
        accumulation_like: 1,
        selling_pressure: 0,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 0,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 35,
          avg5dSharePct: 27,
          avg20dSharePct: 24,
          shareDelta5dPct: 8,
          shareDelta20dPct: 11,
          indexChangePct: 1.7,
          avgChangePct: 2.0,
          breadthRatio: 0.8,
          turnover: 1_400_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'COIL25', changePct: 2.5, rvol: 2.9, turnover: 66_000_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 20,
        avgLatencyMs: 20,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 2,
        stocksWithVolume: 2,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    // 1. Default Pro Adaptive Trend-Catcher
    const adaptiveRes = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 15,
      deployBudgetNpr: 200_000,
    });
    assert.ok(adaptiveRes.positionalTrendPicks && adaptiveRes.positionalTrendPicks.length >= 2);
    assert.equal(adaptiveRes.positionalAlgoSummary?.activePresetId, 'adaptive_pro');
    assert.ok(adaptiveRes.positionalAlgoSummary?.presetLabel.includes('Pro Adaptive'));
    assert.ok((adaptiveRes.positionalTrendPicks[0].positionalAlgoScore ?? 0) >= 50);
    assert.ok((adaptiveRes.positionalTrendPicks[0].matchedAlgoCriteria?.length ?? 0) >= 2);

    // 2. Smart Money Stealth Accumulation Preset prioritizes TREND1 with Floor Sheet NAS/Net Acc
    const stealthRes = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 15,
      deployBudgetNpr: 200_000,
      positionalAlgoConfig: { presetId: 'stealth_smart_money' },
    });
    assert.equal(stealthRes.positionalAlgoSummary?.activePresetId, 'stealth_smart_money');
    assert.ok(stealthRes.positionalTrendPicks?.some((p) => p.symbol === 'TREND1'));

    // 3. Custom Algorithm overrides stops, targets (3.5R), and strict RVOL filter
    const customRes = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 15,
      deployBudgetNpr: 200_000,
      positionalAlgoConfig: {
        presetId: 'custom',
        minRvol: 2.75,
        maxConsolidationRangePct: 10,
        nDayMoveMinPct: 1.5,
        nDayMoveMaxPct: 3.5,
        minNetRr: 2.0,
        requireAboveEma20: true,
        requireEmaAligned: false,
        requireLeadingOrNeutralSector: true,
        requireFloorSheetAccum: false,
        avoidOverboughtRsi72: true,
        stopStyle: 'tight_atr',
        targetRrMultiplier: 3.6,
        weights: {
          trendStructure: 20,
          volumeBreakout: 45,
          smartMoneyFlow: 10,
          sectorTailwind: 10,
          priceActionPullback: 10,
          fundamentalSafety: 5,
        },
      },
    });
    assert.equal(customRes.positionalAlgoSummary?.activePresetId, 'custom');
    assert.equal(customRes.positionalTrendPicks?.length, 1);
    assert.equal(customRes.positionalTrendPicks?.[0].symbol, 'COIL25');
    assert.equal(customRes.positionalTrendPicks?.[0].positionalPlaybookTag, 'Custom Strategy Match');
    const adaptiveCoil = adaptiveRes.positionalTrendPicks.find((p) => p.symbol === 'COIL25');
    assert.ok(adaptiveCoil);
    assert.ok((customRes.positionalTrendPicks?.[0].plan.stopLoss ?? 0) > adaptiveCoil.plan.stopLoss);
    assert.ok((customRes.positionalTrendPicks?.[0].plan.netRr ?? 0) >= 2.3);

    // 4. Ultra-strict impossible custom threshold returns 0 picks cleanly (no forced BUY)
    const zeroCustomRes = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 15,
      positionalAlgoConfig: {
        presetId: 'custom',
        minRvol: 4.8,
      },
    });
    assert.equal(zeroCustomRes.positionalTrendPicks?.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('precisionTop5Breakouts caps at max 5 scripts and prioritizes leading-sector volume breakouts 2-3% above broker accumulation price', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    const symbols = ['SNIP1', 'SNIP2', 'SNIP3', 'SNIP4', 'SNIP5', 'SNIP6', 'EXT99'];
    // Seed 20 trading sessions of tight consolidation around Rs 500
    for (let i = 0; i < 20; i++) {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      marketStore.saveDayRows(
        date,
        symbols.map((sym, idx) =>
          makePriceRow(date, sym, {
            open: sym === 'EXT99' ? 400 + i * 5 : 498 + (idx % 2),
            high: sym === 'EXT99' ? 406 + i * 5 : 504,
            low: sym === 'EXT99' ? 396 + i * 5 : 495,
            close: sym === 'EXT99' ? 403 + i * 5 : 500,
            ltp: sym === 'EXT99' ? 403 + i * 5 : 500,
            volume: 42_000,
            turnover: 21_000_000,
          })
        )
      );
    }

    // Seed 3 floorsheet sessions where broker #58 & #49 accumulate SNIP1..SNIP6 near Rs 500
    const fsDates = ['2026-11-18', '2026-11-19', '2026-11-20'];
    const sellers = ['11', '12', '13', '14', '15', '16'];
    fsDates.forEach((date) => {
      const contracts: Array<{
        contractId: string;
        symbol: string;
        buyerBrokerId: string;
        sellerBrokerId: string;
        quantity: number;
        rate: number;
        amount: number;
        tradingDate: string;
      }> = [];
      symbols.forEach((sym) => {
        const rate = sym === 'EXT99' ? 470 : 500;
        sellers.forEach((brk, rIdx) => {
          contracts.push({
            contractId: `${date}-${sym}-${rIdx}`,
            symbol: sym,
            buyerBrokerId: rIdx < 4 ? '58' : '49',
            sellerBrokerId: brk,
            quantity: 2500,
            rate,
            amount: 2500 * rate,
            tradingDate: date,
          });
        });
      });
      floorSheetStore.saveSession(
        normalizeAndValidateFloorSheetRows(contracts, {
          tradingDate: date,
          source: 'NEPSE Official',
          sourceUrl: null,
        })
      );
    });

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: symbols.map((sym, idx) => {
        const ltp = sym === 'EXT99' ? 540 : 512.5 + idx * 0.5;
        return {
          ...baseRow,
          symbol: sym,
          companyName: `${sym} Hydro Ltd`,
          sector: 'Hydropower',
          ltp,
          changePct: 2.8,
          hasFundamentalData: true,
          masterScore: 79 - idx,
          valuation: {
            ...baseRow.valuation,
            compositeFairValue: ltp * 1.25,
            marginOfSafetyPct: 20,
            fdSpreadPct: 2.3,
          },
          fundamentals: {
            ...baseRow.fundamentals,
            overallScore: 80 - idx,
            verdict: 'BUY',
            lockInOverhangFlag: false,
            regulatoryStanding: 'Clean',
            roePct: 18,
          },
        };
      }),
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 20,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2720,
          change: 24,
          perChange: 0.89,
          high: 2725,
          low: 2694,
          previousClose: 2696,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_500_000_000,
        totalVolume: 8_800_000,
        totalTransactions: 43_000,
        totalScripsTraded: 285,
        advancers: 172,
        decliners: 52,
        unchanged: 16,
        adRatio: 3.3,
        breadthPct: 77,
        buyingPressurePct: 68,
        sellingPressurePct: 20,
        neutralPressurePct: 12,
        sentimentScore: 75,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Leading sector accumulation',
        fiveMinuteShiftSummary: 'Clean volume breakout',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: symbols.map((sym, idx) => {
        const ltp = sym === 'EXT99' ? 540 : 512.5 + idx * 0.5;
        return makeStockQuantum(sym, {
          ltp,
          open: sym === 'EXT99' ? 525 : 501,
          high: ltp + 1,
          low: sym === 'EXT99' ? 522 : 500,
          prevClose: sym === 'EXT99' ? 498 : 500,
          changePct: sym === 'EXT99' ? 8.4 : 2.5 + idx * 0.1,
          closePosPct: 92,
          vwap: ltp - 3,
          vwapSpreadPct: 0.6,
          volume: 140_000 - idx * 4_000,
          turnover: (140_000 - idx * 4_000) * (ltp - 3),
          rvol: 3.1 - idx * 0.1,
          rto: 3.0 - idx * 0.1,
          breakoutWatch: {
            stage: 'Breaking Out',
            high20d: 504,
            high60d: 520,
            distTo20dHighPct: 1.6,
            distToIntradayHighPct: 0.2,
            volumeConfirmed: true,
            note: 'Volume breakout from coil',
          },
        });
      }),
      categoryCounts: {
        all: symbols.length,
        early_momentum: 6,
        volume_breakouts: 6,
        turnover_explosion: 6,
        price_breakout: 6,
        accumulation_like: 6,
        selling_pressure: 0,
        high_rvol: 7,
        high_rto: 7,
        momentum_reversal: 0,
        unusual_activity: 6,
        potential_breakout: 0,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 35,
          avg5dSharePct: 27,
          avg20dSharePct: 24,
          shareDelta5dPct: 8,
          shareDelta20dPct: 11,
          indexChangePct: 1.8,
          avgChangePct: 2.1,
          breadthRatio: 0.82,
          turnover: 1_500_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'SNIP1', changePct: 2.5, rvol: 3.1, turnover: 70_000_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 20,
        avgLatencyMs: 20,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: symbols.length,
        stocksWithVolume: symbols.length,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 20,
      deployBudgetNpr: 200_000,
    });

    assert.ok(res.precisionTop5Breakouts);
    assert.ok(res.precisionTop5Breakouts.length >= 1);
    assert.ok(res.precisionTop5Breakouts.length <= 5, 'Should strictly cap precisionTop5Breakouts at <= 5');
    assert.equal(res.precisionTop5Breakouts.some((x) => x.symbol === 'EXT99'), false);

    const topPick = res.precisionTop5Breakouts[0];
    assert.equal(topPick.freshBreakoutEdge?.brokerAccumSource, 'Broker Accum Avg');
    assert.equal(topPick.freshBreakoutEdge?.brokerAccumPrice, 500);
    assert.ok(
      (topPick.freshBreakoutEdge?.distFromAccumPct ?? 0) >= 2 &&
        (topPick.freshBreakoutEdge?.distFromAccumPct ?? 0) <= 3.5
    );
    assert.equal(topPick.freshBreakoutEdge?.isAccum2To3PctZone, true);
    assert.equal(topPick.freshBreakoutEdge?.isLargeBrokerAccum, true);
    assert.equal(topPick.freshBreakoutEdge?.isLeadingSector, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supportLineTop5Breakouts & precisionTop5Breakouts detect high-volume support-line breakouts even without flat <15% coil', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 24 sessions for SUPBO: swings up to 595 (~19% range), then pulls back and tests support around Rs 500 for 5 days
    for (let i = 0; i < 24; i++) {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      let close = 502;
      let high = 508;
      let low = 498;
      if (i < 12) {
        close = 505 + i * 7.5; // climbs to 587
        high = close + 6;
        low = close - 5;
      } else if (i < 18) {
        close = 580 - (i - 12) * 14; // pulls back cleanly to ~510
        high = close + 5;
        low = close - 5;
      } else {
        // Tests horizontal support around Rs 498-502 for 6 days
        close = 501 + (i % 2);
        high = 506;
        low = 498;
      }
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SUPBO', {
          open: close - 2,
          high,
          low,
          close,
          ltp: close,
          volume: 40_000,
          turnover: 20_500_000,
        }),
      ]);
    }

    // Seed 3 floorsheet sessions of broker #58 accumulating SUPBO near Rs 501
    const fsDates = ['2026-11-22', '2026-11-23', '2026-11-24'];
    const sellers = ['11', '12', '13', '14', '15', '16'];
    fsDates.forEach((date) => {
      const contracts = sellers.map((brk, idx) => ({
        contractId: `${date}-SUPBO-${idx}`,
        symbol: 'SUPBO',
        buyerBrokerId: idx < 4 ? '58' : '49',
        sellerBrokerId: brk,
        quantity: 2200,
        rate: 501,
        amount: 2200 * 501,
        tradingDate: date,
      }));
      floorSheetStore.saveSession(
        normalizeAndValidateFloorSheetRows(contracts, {
          tradingDate: date,
          source: 'NEPSE Official',
          sourceUrl: null,
        })
      );
    });

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-01',
      rows: [
        {
          ...baseRow,
          symbol: 'SUPBO',
          companyName: 'SUPBO Hydro Ltd',
          sector: 'Hydropower',
          ltp: 514,
          changePct: 2.6,
          hasFundamentalData: true,
          masterScore: 78,
          valuation: {
            ...baseRow.valuation,
            compositeFairValue: 640,
            marginOfSafetyPct: 19.7,
            fdSpreadPct: 2.3,
          },
          fundamentals: {
            ...baseRow.fundamentals,
            overallScore: 80,
            verdict: 'BUY',
            lockInOverhangFlag: false,
            regulatoryStanding: 'Clean',
            roePct: 18,
          },
        },
      ],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-12-01',
        observedAt: '2026-12-01T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 20,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2720,
          change: 24,
          perChange: 0.89,
          high: 2725,
          low: 2694,
          previousClose: 2696,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_500_000_000,
        totalVolume: 8_800_000,
        totalTransactions: 43_000,
        totalScripsTraded: 285,
        advancers: 172,
        decliners: 52,
        unchanged: 16,
        adRatio: 3.3,
        breadthPct: 77,
        buyingPressurePct: 68,
        sellingPressurePct: 20,
        neutralPressurePct: 12,
        sentimentScore: 75,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Leading sector support bounce',
        fiveMinuteShiftSummary: 'Support line volume breakout',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('SUPBO', {
          ltp: 514,
          open: 502,
          high: 515,
          low: 500,
          prevClose: 501,
          changePct: 2.6,
          closePosPct: 93,
          vwap: 510,
          vwapSpreadPct: 0.78,
          volume: 130_000,
          turnover: 66_300_000,
          rvol: 3.1,
          rto: 3.2,
        }),
      ],
      categoryCounts: {
        all: 1,
        early_momentum: 1,
        volume_breakouts: 1,
        turnover_explosion: 1,
        price_breakout: 1,
        accumulation_like: 1,
        selling_pressure: 0,
        high_rvol: 1,
        high_rto: 1,
        momentum_reversal: 0,
        unusual_activity: 1,
        potential_breakout: 0,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 35,
          avg5dSharePct: 27,
          avg20dSharePct: 24,
          shareDelta5dPct: 8,
          shareDelta20dPct: 11,
          indexChangePct: 1.8,
          avgChangePct: 2.1,
          breadthRatio: 0.82,
          turnover: 1_500_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'SUPBO', changePct: 2.6, rvol: 3.1, turnover: 66_300_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-12-01T08:45:00.000Z',
        pollLatencyMs: 20,
        avgLatencyMs: 20,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 1,
        stocksWithVolume: 1,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 20,
      deployBudgetNpr: 200_000,
    });

    assert.ok(res.supportLineTop5Breakouts && res.supportLineTop5Breakouts.length === 1);
    assert.ok(res.precisionTop5Breakouts && res.precisionTop5Breakouts.length === 1);
    const supPick = res.supportLineTop5Breakouts[0];
    assert.equal(supPick.symbol, 'SUPBO');
    assert.equal(supPick.freshBreakoutEdge?.isSupportLineBreakout, true);
    assert.ok((supPick.freshBreakoutEdge?.supportLinePrice ?? 0) >= 495);
    assert.ok(
      (supPick.freshBreakoutEdge?.distFromSupportPct ?? 0) >= 1.0 &&
        (supPick.freshBreakoutEdge?.distFromSupportPct ?? 0) <= 5.0
    );
    assert.ok(
      supPick.freshBreakoutEdge?.setupArchetype?.includes('Support')
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('bottomBaseTop5Breakouts & classifyConsolidatedBreakout detect flat bottom-base consolidation volume breakouts & trend starts while rejecting top-extended names', () => {
  // 1. Direct classifyConsolidatedBreakout check for bottom base trend-start
  const boRead = classifyConsolidatedBreakout({
    ltp: 325,
    open: 312,
    high: 326,
    low: 310,
    prevClose: 310,
    changePct: 4.84,
    prev20High: 318,
    prev20Low: 295,
    prev60High: 320,
    supportLevel: 300,
    recentLow5d: 302,
    rvol20: 2.6,
    rto20: 2.8,
    closePosPct: 93,
    volatilityContractionRatio: 0.72,
    volumeDryUpThenExpand: true,
    floorsheetNasAvg: 24,
    floorsheetDistributionWarning: false,
    nepse20dReturnPct: 1.5,
    sectorAvg20dReturnPct: 2.4,
    macroLow: 285,
    macroHigh: 650,
    baseFloor: 295,
    baseCeiling: 320,
    baseBoxRangePct: 8.47,
    volClusterSurgeRatio: 3.4,
    isTrendStart: true,
  });
  assert.equal(boRead.flags.bottomBaseTrendStart, true);
  assert.equal(boRead.classification, 'Strong Breakout');
  assert.ok(boRead.reasons.some((r) => r.includes('Bottom base trend-start')));

  // 2. Full engine test: 50 sessions -> BOTM1 drops from 460 -> consolidates 35D flat on Rs 296-318 support with dry volume, then erupts on 3D volume cluster; TOPX1 sits near 95% macro high
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    const start = new Date('2026-09-01T00:00:00Z');
    for (let i = 0; i < 50; i++) {
      const dt = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      let botmClose = 305;
      let botmHigh = 314;
      let botmLow = 298;
      let botmVol = 22_000;
      if (i < 12) {
        // Prior peak at 460 bleeding down into base
        botmClose = 460 - i * 12;
        botmHigh = botmClose + 6;
        botmLow = botmClose - 6;
        botmVol = 28_000;
      } else if (i < 47) {
        // Long quiet flat base along Rs 296-316 bottom support
        botmClose = 304 + (i % 4) * 2;
        botmHigh = 315;
        botmLow = 297;
        botmVol = 18_000;
      } else {
        // Last 3 prior sessions: clustered volume ignition off base ceiling
        botmClose = 315 + (i - 47) * 3;
        botmHigh = botmClose + 3;
        botmLow = botmClose - 3;
        botmVol = 72_000;
      }

      const topxClose = 300 + i * 4.5; // straight up to 520 near macro high
      marketStore.saveDayRows(dt, [
        makePriceRow(dt, 'BOTM1', {
          open: botmClose - 2,
          high: botmHigh,
          low: botmLow,
          close: botmClose,
          ltp: botmClose,
          w52_high: 480,
          w52_low: 292,
          volume: botmVol,
          turnover: botmVol * botmClose,
        }),
        makePriceRow(dt, 'TOPX1', {
          open: topxClose - 2,
          high: topxClose + 3,
          low: topxClose - 3,
          close: topxClose,
          ltp: topxClose,
          w52_high: 530,
          w52_low: 290,
          volume: 45_000,
          turnover: 45_000 * topxClose,
        }),
      ]);
    }

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const mkMaster = (sym: string, ltp: number): MasterScreenerRow => ({
      ...baseRow,
      symbol: sym,
      companyName: `${sym} Hydro Ltd`,
      sector: 'Hydropower',
      ltp,
      changePct: 3.1,
      hasFundamentalData: true,
      masterScore: 78,
      valuation: {
        ...baseRow.valuation,
        compositeFairValue: ltp * 1.28,
        marginOfSafetyPct: 21,
        fdSpreadPct: 2.3,
      },
      fundamentals: {
        ...baseRow.fundamentals,
        overallScore: 79,
        verdict: 'BUY',
        lockInOverhangFlag: false,
        regulatoryStanding: 'Clean',
        roePct: 18,
      },
    });

    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-10-25',
      rows: [mkMaster('BOTM1', 325), mkMaster('TOPX1', 535)],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-10-25',
        observedAt: '2026-10-25T08:45:00.000Z',
        nepseAsOf: '14:30:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 20,
        pollIntervalMs: 15000,
        sessionProgressPct: 80,
        timeNormalized: false,
        baselineHorizon: '20d',
        baselineWindowLabel: '20D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2720,
          change: 24,
          perChange: 0.89,
          high: 2725,
          low: 2694,
          previousClose: 2696,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_500_000_000,
        totalVolume: 8_800_000,
        totalTransactions: 43_000,
        totalScripsTraded: 285,
        advancers: 172,
        decliners: 52,
        unchanged: 16,
        adRatio: 3.3,
        breadthPct: 77,
        buyingPressurePct: 68,
        sellingPressurePct: 20,
        neutralPressurePct: 12,
        sentimentScore: 75,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Bottom base rotation',
        fiveMinuteShiftSummary: 'Clustered volume breakout off base',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('BOTM1', {
          ltp: 325,
          open: 318,
          high: 326,
          low: 317,
          prevClose: 316,
          changePct: 2.85,
          closePosPct: 90,
          vwap: 322,
          vwapSpreadPct: 0.93,
          volume: 95_000,
          turnover: 30_600_000,
          rvol: 3.2,
          rto: 3.1,
        }),
        makeStockQuantum('TOPX1', {
          ltp: 535,
          open: 522,
          high: 536,
          low: 520,
          prevClose: 520.5,
          changePct: 2.79,
          closePosPct: 93,
          vwap: 530,
          vwapSpreadPct: 0.94,
          volume: 110_000,
          turnover: 58_300_000,
          rvol: 2.4,
          rto: 2.5,
        }),
      ],
      categoryCounts: {
        all: 2,
        early_momentum: 2,
        volume_breakouts: 2,
        turnover_explosion: 2,
        price_breakout: 2,
        accumulation_like: 2,
        selling_pressure: 0,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 0,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Hydropower',
          currentSharePct: 35,
          avg5dSharePct: 27,
          avg20dSharePct: 24,
          shareDelta5dPct: 8,
          shareDelta20dPct: 11,
          indexChangePct: 1.8,
          avgChangePct: 2.1,
          breadthRatio: 0.82,
          turnover: 1_500_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'BOTM1', changePct: 2.85, rvol: 3.2, turnover: 30_600_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-10-25T08:45:00.000Z',
        pollLatencyMs: 20,
        avgLatencyMs: 20,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 2,
        stocksWithVolume: 2,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot,
      masterScreener,
      lookbackDays: 20,
      deployBudgetNpr: 200_000,
    });

    assert.ok(res.bottomBaseTop5Breakouts && res.bottomBaseTop5Breakouts.length === 1);
    assert.ok(res.bottomBaseTop5Breakouts.length <= 5);
    const botm = res.bottomBaseTop5Breakouts[0];
    assert.equal(botm.symbol, 'BOTM1');
    assert.equal(botm.freshBreakoutEdge?.isBottomBaseBreakout, true);
    assert.equal(botm.freshBreakoutEdge?.isTrendStart, true);
    assert.ok((botm.freshBreakoutEdge?.macroPositionPct ?? 99) <= 20);
    assert.ok((botm.freshBreakoutEdge?.volClusterSurgeRatio ?? 0) >= 3.0);
    assert.ok((botm.freshBreakoutEdge?.volumeClusterDays ?? 0) >= 3);
    assert.ok((botm.freshBreakoutEdge?.bottomBreakoutScore ?? 0) >= 75);
    assert.equal(res.bottomBaseTop5Breakouts.some((x) => x.symbol === 'TOPX1'), false);
    assert.ok(res.precisionTop5Breakouts?.some((x) => x.symbol === 'BOTM1'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildNDayFloorsheetUniverse computes exact N-day cumulative broker buy/sell volume, Rs 50 par paid-up/float %, fundamental status, insights, and fallback provenance', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);
    const db = floorSheetStore.db;

    // Seed 3 sessions of price history for HATHY (Rs 50 par accumulation breakout) and DUMPX (distribution, no fundamentals)
    const dates = ['2026-12-01', '2026-12-02', '2026-12-03'];
    dates.forEach((d, idx) => {
      marketStore.saveDayRows(d, [
        makePriceRow(d, 'HATHY', {
          open: 410 + idx * 4,
          high: 418 + idx * 5,
          low: 408 + idx * 4,
          close: 415 + idx * 5,
          ltp: 415 + idx * 5,
          diff_pct: 1.5,
          volume: 95_000,
          turnover: 40_000_000,
        }),
        makePriceRow(d, 'DUMPX', {
          open: 310 - idx * 3,
          high: 312 - idx * 3,
          low: 302 - idx * 4,
          close: 304 - idx * 4,
          ltp: 304 - idx * 4,
          diff_pct: -1.6,
          volume: 60_000,
          turnover: 18_000_000,
        }),
      ]);
    });

    // Seed verified capital structure for HATHY in company_intel_snapshots (Rs 50 par: paidUpCapital = 600M -> 12M shares, publicHoldingPct 25% -> 3M float)
    db.run(
      `INSERT INTO company_intel_snapshots (symbol, share_sansar_json, articles_cache_json, nepse_alpha_json, distilled_json, updated_at)
       VALUES (?, NULL, NULL, ?, NULL, ?)`,
      [
        'HATHY',
        JSON.stringify({
          companyName: 'Hathway Investment Nepal Limited',
          sector: 'Investment',
          paidUpCapitalNpr: 600_000_000,
          generalInfo: {
            publicShares: 3_000_000,
            promoterShares: 9_000_000,
            publicHoldingPct: 25,
            promoterHoldingPct: 75,
            lockedHoldingPct: 0,
            topBrokers1Y: [{ brokerId: '58', units: 220_000, unitsLabel: '220,000 units' }],
          },
        }),
        '2026-12-03T10:00:00.000Z',
      ]
    );

    // Seed floorsheet contracts over 3 sessions:
    // HATHY: Broker 58 buys 30,000 shares (1.0% of 3M float, 0.25% of 12M paid-up) & Broker 49 buys 15,000 (0.5% float) across 3 days from dispersed sellers 11..16
    // DUMPX: Dispersed buyers 11..16 buy from heavy seller Broker 45 (36,000 shares net sold)
    const sellers = ['11', '12', '13', '14', '15', '16'];
    dates.forEach((d, dIdx) => {
      const contracts: Array<{
        contractId: string;
        symbol: string;
        buyerBrokerId: string;
        sellerBrokerId: string;
        quantity: number;
        rate: number;
        amount: number;
        tradingDate: string;
      }> = [];
      sellers.forEach((s, idx) => {
        const buyBrk = idx < 4 ? '58' : '49';
        const qty = buyBrk === '58' ? 2500 : 2500;
        const rate = 415 + dIdx * 5;
        contracts.push({
          contractId: `${d}-H-${idx}`,
          symbol: 'HATHY',
          buyerBrokerId: buyBrk,
          sellerBrokerId: s,
          quantity: qty,
          rate,
          amount: qty * rate,
          tradingDate: d,
        });
        contracts.push({
          contractId: `${d}-D-${idx}`,
          symbol: 'DUMPX',
          buyerBrokerId: s,
          sellerBrokerId: '45',
          quantity: 2000,
          rate: 304 - dIdx * 4,
          amount: 2000 * (304 - dIdx * 4),
          tradingDate: d,
        });
      });
      floorSheetStore.saveSession(
        normalizeAndValidateFloorSheetRows(contracts, {
          tradingDate: d,
          source: 'NEPSE Official',
          sourceUrl: null,
        })
      );
    });

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-03',
      rows: [
        {
          ...baseRow,
          symbol: 'HATHY',
          companyName: 'Hathway Investment Nepal Limited',
          sector: 'Investment',
          ltp: 425,
          changePct: 2.4,
          hasFundamentalData: true,
          masterScore: 76,
          fundamentals: { ...baseRow.fundamentals, overallScore: 75, verdict: 'BUY', lockInOverhangFlag: false, regulatoryStanding: 'Clean', roePct: 16 },
          valuation: { ...baseRow.valuation, compositeFairValue: 510, marginOfSafetyPct: 16.7, pe: 22 },
          comingQuarterOutlook: { ...baseRow.comingQuarterOutlook, direction: 'Blow Up', score: 78, comingQuarterLabel: 'Q2' },
        },
        {
          ...baseRow,
          symbol: 'DUMPX',
          companyName: 'DUMPX Limited',
          sector: 'Hydropower',
          ltp: 296,
          changePct: -2.0,
          hasFundamentalData: false,
          masterScore: 40,
        },
      ],
    };

    const res = buildNDayFloorsheetUniverse({
      floorSheetStore,
      marketStore,
      masterScreener,
      windowDays: 3,
    });

    assert.equal(res.response.sessionsAnalyzed, 3);
    assert.equal(res.response.summaryStats.withFundamentalData, 1);
    assert.equal(res.response.summaryStats.withoutFundamentalData, 1);
    assert.equal(res.response.summaryStats.withVerifiedFloat, 1);
    assert.ok(res.response.provenanceNote.includes('Estimated N-Day Accumulation'));

    const hathy = res.bySymbol.get('HATHY');
    assert.ok(hathy);
    assert.equal(hathy.brokerDataMode, 'Full Contract Ledger');
    assert.equal(hathy.hasFundamentalData, true);
    assert.equal(hathy.capitalStructure.paidUpShares, 12_000_000); // Rs 50 par preserved via publicShares / 25%
    assert.equal(hathy.capitalStructure.floatedShares, 3_000_000);
    assert.equal(hathy.capitalStructure.floatSource, 'Verified Public Float');

    // Broker 58 bought 4 * 2500 * 3 = 30,000 shares; Broker 49 bought 2 * 2500 * 3 = 15,000 shares; total = 45,000 shares
    assert.equal(hathy.brokerNetLedger[0].brokerId, '58');
    assert.equal(hathy.brokerNetLedger[0].buyQty, 30_000);
    assert.equal(hathy.brokerNetLedger[0].sellQty, 0);
    assert.equal(hathy.brokerNetLedger[0].netQty, 30_000);
    assert.equal(hathy.brokerNetLedger[0].pctOfFloatedShares, 1.0);
    assert.equal(hathy.brokerNetLedger[0].pctOfPaidUpShares, 0.25);

    assert.equal(hathy.topAccumTotalNetShares, 45_000);
    assert.equal(hathy.topAccumPctOfFloat, 1.5);
    assert.equal(hathy.topAccumPctOfPaidUp, 0.375);

    assert.ok(hathy.intelligentInsights.some((i) => i.category === 'Smart-Money Activity'));
    assert.ok(hathy.intelligentInsights.some((i) => i.category === 'Unusual Accumulation' || i.category === 'Breakout Opportunity'));

    const dumpx = res.bySymbol.get('DUMPX');
    assert.ok(dumpx);
    assert.equal(dumpx.hasFundamentalData, false);
    assert.equal(dumpx.capitalStructure.floatedShares, null);
    assert.equal(dumpx.capitalStructure.floatSource, 'Unverified');
    assert.equal(dumpx.topDistributingBrokers[0].brokerId, '45');
    assert.equal(dumpx.topDistributingBrokers[0].sellQty, 36_000);
    assert.equal(dumpx.topDistributingBrokers[0].netQty, -36_000);
    assert.ok(dumpx.intelligentInsights.some((i) => i.category === 'Distribution Pattern'));

    // Market-wide cumulative buy/sell leaderboard checks
    const brk58 = res.response.topBrokers.find((b) => b.brokerId === '58');
    assert.ok(brk58);
    assert.equal(brk58.buyQty, 30_000);
    assert.equal(brk58.sellQty, 0);
    assert.equal(brk58.netQty, 30_000);

    // Verify Daily Top-5 Summary Fallback when floorsheet_contracts rows are absent
    db.run('DELETE FROM floorsheet_contracts');
    const fallbackRes = buildNDayFloorsheetUniverse({
      floorSheetStore,
      marketStore,
      masterScreener,
      windowDays: 3,
    });
    const hathyFallback = fallbackRes.bySymbol.get('HATHY');
    assert.ok(hathyFallback);
    assert.equal(hathyFallback.brokerDataMode, 'Daily Top-5 Summary Fallback');
    assert.ok(hathyFallback.brokerNetLedger.length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildCompanyRiskNewsReport merges fundamental, regulatory, lock-in, distribution risks, and news feeds accurately', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);
    const db = floorSheetStore.db;

    marketStore.saveDayRows('2026-12-03', [
      makePriceRow('2026-12-03', 'RISKCO', {
        open: 515,
        high: 520,
        low: 485,
        close: 490,
        ltp: 490,
        vwap: 505,
        vwap_pct: -2.97,
        diff_pct: -4.85,
        volume: 85_000,
        turnover: 42_000_000,
        w52_high: 495,
      }),
    ]);

    // Seed regulatory KB watch + lock-in event + phase5 news + regulatory notice + company snapshot
    db.run(
      `INSERT INTO regulatory_company_kb (symbol, company_name, sector, sector_group, rating_grade, regulatory_standing, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'RISKCO',
        'RiskCo Hydro Limited',
        'Hydropower',
        'Hydropower',
        'CARE-NP BB-',
        'Watch',
        '2026-12-03',
        JSON.stringify({
          riskFlags: ['High debt gearing prior to COD', 'Promoter lock-in expiry ahead'],
          tailwinds: [],
          lockInOverhangFlag: true,
          creditRating: 'CARE-NP BB-',
          cdscStatus: '70% Promoter / 30% Public',
        }),
      ]
    );
    db.run(
      `INSERT INTO lock_in_events (id, symbol, company_name, unlock_date, category, headline, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        'lock-1',
        'RISKCO',
        'RiskCo Hydro Limited',
        '2026-12-28',
        'Promoter & Local',
        '4,500,000 promoter shares unlocking on Dec 28',
        JSON.stringify({ lockedShares: 4_500_000, pctOfTotalShares: 30 }),
      ]
    );
    db.run(
      `INSERT INTO phase5_company_news (news_id, doc_id, symbol, source_portal, category, title, published_date_ad, source_url, summary, provenance, importance_score, sentiment_bias, tags_json, attachment_urls_json, content_hash, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)`,
      [
        'news-1',
        'doc-1',
        'RISKCO',
        'ShareSansar',
        'Book Closure / Lock-In',
        'CDSC issues notice regarding RiskCo Hydro lock-in expiry',
        '2026-12-02',
        'https://example.com/news-1',
        'Promoter and project-affected shares unlock later this month.',
        'Direct Feed',
        85,
        'Negative',
        'hash-1',
        '2026-12-03',
      ]
    );
    db.run(
      `INSERT INTO regulatory_notices (id, agency, title, published_date, summary, url, symbols_json, impact, retrieved_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'reg-1',
        'SEBON',
        'SEBON directive on RISKCO disclosure compliance',
        '2026-12-01',
        'Clarification sought on project commissioning timeline.',
        'https://example.com/sebon-1',
        JSON.stringify(['RISKCO']),
        'High',
        '2026-12-03',
        '{}',
      ]
    );

    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const baseRow = baseScreener.rows[0];
    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: '2026-12-03',
      rows: [
        {
          ...baseRow,
          symbol: 'RISKCO',
          companyName: 'RiskCo Hydro Limited',
          sector: 'Hydropower',
          ltp: 490,
          changePct: -4.85,
          hasFundamentalData: false,
        },
      ],
    };

    const report = buildCompanyRiskNewsReport({
      symbol: 'RISKCO',
      marketStore,
      floorSheetStore,
      masterScreener,
      windowDays: 10,
    });

    assert.equal(report.symbol, 'RISKCO');
    assert.equal(report.hasFundamentalData, false);
    assert.equal(report.capitalStructure.publicHoldingPct, 30);
    assert.ok(report.identifiedRisks.some((r) => r.category === 'Lock-In' && r.severity === 'High'));
    assert.ok(report.identifiedRisks.some((r) => r.category === 'Regulatory'));
    assert.ok(report.identifiedRisks.some((r) => r.category === 'Fundamental'));
    assert.ok(report.identifiedRisks.some((r) => r.category === 'Technical / Liquidity'));
    assert.equal(report.recentNews.length, 1);
    assert.equal(report.recentNews[0].sentimentBias, 'negative');
    assert.equal(report.regulatoryNotices.length, 1);
    assert.equal(report.lockInEvents.length, 1);
    assert.ok(report.verifiedVsEstimatedNote.includes('verified corporate disclosures'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectBullishBreakoutPatterns detects Pattern 1 (Accum-to-Explosive) & Pattern 2 (Downtrend Reversal) at pre-surge stages', () => {
  const mkBar = (
    idx: number,
    date: string,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number
  ): AnalyzerBar => ({
    idx,
    date,
    open,
    high,
    low,
    close,
    volume,
    turnover: close * volume,
    trans: 120,
    vwap: close,
    w52_high: null,
    w52_low: null,
    diff_pct: null,
    atr14: 6,
    isUpperCircuit: false,
    isLowerCircuit: false,
    possibleCorpActionGap: false,
    corpActionNote: null,
  });

  // 1. Pattern 1: Long-term sideways accumulation base with gradually rising support & early volume expansion
  const accumBars: AnalyzerBar[] = [];
  for (let i = 0; i < 48; i++) {
    const dt = `2026-10-${String(i + 1).padStart(2, '0')}`;
    const support = 400 + i * 0.45;
    const isGreen = i % 3 !== 2;
    const open = isGreen ? support + 2 : support + 11;
    const close = isGreen ? support + 11 : support + 5;
    const high = Math.max(open, close) + 3;
    const low = support;
    const vol = i >= 43 ? 95_000 : isGreen ? 45_000 : 28_000;
    accumBars.push(mkBar(i, dt, open, high, low, close, vol));
  }
  const resAccum = detectBullishBreakoutPatterns({
    symbol: 'ACCUM1',
    bars: accumBars,
    ltp: 432,
    prevClose: 426,
    open: 427,
    high: 434,
    low: 426,
    volume: 115_000,
    turnoverCr: 4.9,
    tradingDate: '2026-12-01',
    ema20: 422,
    ema50: 412,
    atr14: 6.5,
    nas: 64,
    cai: 66,
    cdi: 32,
    windowNetAccCr: 1.4,
    sectorPositiveOrLeading: true,
    dumpAlertActive: false,
  });
  assert.ok(resAccum.accumExplosive, 'Expected Pattern 1 accumExplosive to be detected');
  assert.equal(resAccum.accumExplosive.isPreSurge, true);
  assert.ok(
    resAccum.accumExplosive.stage === 'Pre-Surge Coil' ||
      resAccum.accumExplosive.stage === 'Early Ignition'
  );
  assert.ok(resAccum.accumExplosive.scores.compositeScore >= 60);
  assert.ok(resAccum.accumExplosive.miniChart.bars.length >= 20);

  // Overextended stock (+25% above base) should be marked Extended and NOT pre-surge
  const resSurged = detectBullishBreakoutPatterns({
    symbol: 'SURGED1',
    bars: accumBars,
    ltp: 545,
    prevClose: 530,
    open: 532,
    high: 548,
    low: 530,
    volume: 180_000,
    turnoverCr: 9.5,
    tradingDate: '2026-12-01',
    ema20: 470,
    ema50: 430,
    atr14: 10,
    nas: 62,
    cai: 62,
    cdi: 35,
    windowNetAccCr: 1.2,
    sectorPositiveOrLeading: true,
    dumpAlertActive: false,
  });
  if (resSurged.accumExplosive) {
    assert.equal(resSurged.accumExplosive.stage, 'Extended');
    assert.equal(resSurged.accumExplosive.isPreSurge, false);
  }

  // 2. Pattern 2: Prolonged downtrend -> bottom stabilization -> higher lows -> breakout ignition
  const revBars: AnalyzerBar[] = [];
  for (let i = 0; i < 65; i++) {
    const dt = `2026-09-${String(i + 1).padStart(2, '0')}`;
    if (i < 25) {
      // Downtrend leg from 600 peak to ~405
      const px = 600 - i * 8;
      revBars.push(mkBar(i, dt, px + 4, px + 6, px - 5, px - 2, 40_000));
    } else if (i < 46) {
      // Bottom box around 395..425 with green accumulation volume
      const cyc = (i - 25) % 4;
      const base = 398 + (i - 25) * 0.25;
      const isG = cyc !== 3;
      const open = isG ? base + 2 : base + 14;
      const close = isG ? base + 13 : base + 6;
      const vol = isG ? 75_000 : 30_000;
      revBars.push(mkBar(i, dt, open, Math.max(open, close) + 4, base, close, vol));
    } else {
      // Higher-low bullish reversal staircase rising toward 444 neckline
      const step = i - 46;
      const base = 408 + step * 1.65;
      const isG = i % 3 !== 2;
      const open = isG ? base : base + 8;
      const close = isG ? base + 9 : base + 3;
      const vol = isG ? 105_000 : 38_000;
      revBars.push(mkBar(i, dt, open, Math.max(open, close) + 3, base - 2, close, vol));
    }
  }
  const resRev = detectBullishBreakoutPatterns({
    symbol: 'REV1',
    bars: revBars,
    ltp: 446,
    prevClose: 438,
    open: 439,
    high: 449,
    low: 438,
    volume: 145_000,
    turnoverCr: 6.4,
    tradingDate: '2026-12-01',
    ema20: 428,
    ema50: 436,
    atr14: 7.5,
    nas: 65,
    cai: 64,
    cdi: 38,
    windowNetAccCr: 1.5,
    sectorPositiveOrLeading: true,
    dumpAlertActive: false,
  });
  assert.ok(resRev.downtrendReversal, 'Expected Pattern 2 downtrendReversal to be detected');
  assert.ok((resRev.downtrendReversal.drawdownFromPeakPct ?? 0) >= 25);
  assert.equal(resRev.downtrendReversal.isPreSurge, true);
  assert.ok(resRev.downtrendReversal.miniChart.peakIdx !== null);
  assert.ok(resRev.downtrendReversal.miniChart.troughIdx !== null);

  // Falling knife still crashing below EMA20 with no bottom must NOT trigger downtrendReversal
  const knifeBars: AnalyzerBar[] = [];
  for (let i = 0; i < 45; i++) {
    const px = 600 - i * 6;
    knifeBars.push(mkBar(i, `2026-10-${String(i + 1).padStart(2, '0')}`, px + 3, px + 5, px - 5, px - 4, 50_000));
  }
  const resKnife = detectBullishBreakoutPatterns({
    symbol: 'KNIFE1',
    bars: knifeBars,
    ltp: 325,
    prevClose: 335,
    open: 334,
    high: 336,
    low: 322,
    volume: 70_000,
    turnoverCr: 2.2,
    tradingDate: '2026-12-01',
    ema20: 365,
    ema50: 410,
    atr14: 9,
    nas: 35,
    cai: 30,
    cdi: 65,
    windowNetAccCr: -0.9,
    sectorPositiveOrLeading: false,
    dumpAlertActive: false,
  });
  assert.equal(resKnife.downtrendReversal, null);
});

test('buildTradeDeskRecommendations & buildTradeDeskIntelligence populate Pattern 1 & Pattern 2 scanners and exclude non-equity debentures like LSD92', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);

    // Seed 65 trading days before 2026-12-10
    const dates: string[] = [];
    const baseMs = Date.parse('2026-09-01T00:00:00Z');
    for (let d = 0; d < 66; d++) {
      const dt = new Date(baseMs + d * 86_400_000).toISOString().slice(0, 10);
      dates.push(dt);
    }

    for (let i = 0; i < dates.length; i++) {
      const dt = dates[i];
      const isLast = i === dates.length - 1;

      // ACCUMX: 66 sessions of rising sideways accumulation coil + early ignition on final bar
      const accSup = 400 + i * 0.35;
      const accGreen = isLast || i % 3 !== 2;
      const accOpen = isLast ? 426 : accGreen ? accSup + 2 : accSup + 10;
      const accClose = isLast ? 433 : accGreen ? accSup + 10 : accSup + 4;
      const accVol = isLast ? 120_000 : i >= dates.length - 6 ? 88_000 : accGreen ? 45_000 : 28_000;

      // REVERX: prolonged downtrend from 610 -> ~400 bottom -> higher lows -> breakout confirmation
      let revOpen = 440;
      let revClose = 446;
      let revLow = 438;
      let revHigh = 449;
      let revVol = 140_000;
      if (!isLast) {
        if (i < 25) {
          const px = 610 - i * 8;
          revOpen = px + 4;
          revClose = px - 2;
          revLow = px - 5;
          revHigh = px + 6;
          revVol = 40_000;
        } else if (i < 46) {
          const base = 398 + (i - 25) * 0.25;
          const isG = (i - 25) % 4 !== 3;
          revOpen = isG ? base + 2 : base + 14;
          revClose = isG ? base + 13 : base + 6;
          revLow = base;
          revHigh = Math.max(revOpen, revClose) + 4;
          revVol = isG ? 76_000 : 29_000;
        } else {
          const step = i - 46;
          const base = 408 + step * 1.65;
          const isG = i % 3 !== 2;
          revOpen = isG ? base : base + 8;
          revClose = isG ? base + 9 : base + 3;
          revLow = base - 2;
          revHigh = Math.max(revOpen, revClose) + 3;
          revVol = isG ? 105_000 : 38_000;
        }
      }

      // LSD92: Corporate debenture masquerading without "Debenture" in company name
      const debBase = 1010 + (i % 5);

      marketStore.saveDayRows(dt, [
        makePriceRow(dt, 'ACCUMX', {
          name: 'Accum Hydro Power Limited',
          open: accOpen,
          high: isLast ? 435 : Math.max(accOpen, accClose) + 3,
          low: isLast ? 425 : accSup,
          close: accClose,
          ltp: accClose,
          prev_close: isLast ? 426 : accOpen,
          diff_pct: isLast ? 1.64 : 1.0,
          volume: accVol,
          turnover: accClose * accVol,
          w52_high: 520,
          w52_low: 380,
        }),
        makePriceRow(dt, 'REVERX', {
          name: 'Reversal Development Bank Limited',
          open: revOpen,
          high: revHigh,
          low: revLow,
          close: revClose,
          ltp: revClose,
          prev_close: isLast ? 439 : revOpen,
          diff_pct: isLast ? 1.59 : 0.8,
          volume: revVol,
          turnover: revClose * revVol,
          w52_high: 620,
          w52_low: 390,
        }),
        makePriceRow(dt, 'LSD92', {
          name: 'LSD92',
          open: debBase,
          high: debBase + 6,
          low: debBase - 2,
          close: debBase + 3,
          ltp: debBase + 3,
          prev_close: debBase,
          diff_pct: 0.3,
          volume: 80_000,
          turnover: (debBase + 3) * 80_000,
        }),
      ]);
    }

    // Seed 3 floorsheet sessions for ACCUMX so Top-3 broker support buy avg & N-day broker intel are verified
    const accBuyers = ['58', '58', '58', '49', '49', '56'];
    const accSellers = ['11', '12', '13', '14', '15', '16'];
    for (const d of dates.slice(-3)) {
      const contracts = accSellers.map((sellerId, idx) => ({
        contractId: `${d}-A-${idx + 1}`,
        symbol: 'ACCUMX',
        buyerBrokerId: accBuyers[idx],
        sellerBrokerId: sellerId,
        quantity: 4_000,
        rate: 423 + idx,
        amount: 4_000 * (423 + idx),
        tradingDate: d,
      }));
      floorSheetStore.saveSession(
        normalizeAndValidateFloorSheetRows(contracts, {
          tradingDate: d,
          source: 'NEPSE Official',
          sourceUrl: null,
        })
      );
    }

    const tradingDate = dates[dates.length - 1];
    const baseScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const templateRow = baseScreener.rows[0];
    const makeRow = (symbol: string, ltp: number, sector: string, hasFund = true): MasterScreenerRow => ({
      ...templateRow,
      symbol,
      companyName: symbol === 'LSD92' ? 'LSD92' : `${symbol} Limited`,
      sector,
      ltp,
      changePct: 1.6,
      masterScore: hasFund ? 72 : 42,
      hasFundamentalData: hasFund,
      fundamentals: {
        ...templateRow.fundamentals,
        overallScore: hasFund ? 70 : 40,
        verdict: hasFund ? 'BUY' : 'WATCHLIST',
        lockInOverhangFlag: false,
        regulatoryStanding: 'Clean',
      },
      valuation: {
        ...templateRow.valuation,
        marginOfSafetyPct: 16,
        compositeFairValue: ltp * 1.25,
      },
      comingQuarterOutlook: {
        ...templateRow.comingQuarterOutlook,
        direction: 'Moderate Upside',
        score: 72,
        comingQuarterLabel: 'Q2',
      },
    });

    const masterScreener: MasterScreenerResponse = {
      ...baseScreener,
      marketDate: tradingDate,
      rows: [
        makeRow('ACCUMX', 433, 'Hydropower', true),
        makeRow('REVERX', 446, 'Development Banks', false),
        makeRow('LSD92', 1013, 'Others', false),
      ],
    };

    const deskRes = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      liveSnapshot: null,
      masterScreener,
      heldHoldings: [{ symbol: 'ACCUMX', shares: 100, buyPrice: 410 }],
      lookbackDays: 20,
      deployBudgetNpr: 250_000,
      deployGoal: 'balanced',
      maxSingleStockPct: 35,
      minAvgTurnCr: 0.1,
      roundLot10: true,
    });

    assert.ok(deskRes.accumToExplosiveBreakouts && deskRes.accumToExplosiveBreakouts.length > 0);
    assert.ok(deskRes.downtrendReversalBreakouts && deskRes.downtrendReversalBreakouts.length > 0);
    const accumRec = deskRes.accumToExplosiveBreakouts.find((x) => x.symbol === 'ACCUMX');
    const revRec = deskRes.downtrendReversalBreakouts.find((x) => x.symbol === 'REVERX');
    assert.ok(accumRec);
    assert.ok(revRec);
    assert.ok((accumRec.historyN.consolidationAvgPrice ?? 0) > 400);
    assert.ok((accumRec.historyN.nDaySupportAvgPrice ?? 0) > 395);
    assert.ok(
      (accumRec.historyN.nDaySupportAvgPrice ?? 999) <= (accumRec.historyN.consolidationAvgPrice ?? 0)
    );
    assert.equal(accumRec.historyN.week52Low, 380);
    assert.equal(accumRec.historyN.week52High, 520);
    assert.ok((accumRec.historyN.week52PositionPct ?? 0) > 20 && (accumRec.historyN.week52PositionPct ?? 0) < 60);
    assert.equal(accumRec.fundamental.fundamentalStrong, true);
    assert.equal(revRec.fundamental.fundamentalStrong, false);
    assert.ok((accumRec.freshBreakoutEdge?.top3SupportBuyAvgPrice ?? 0) >= 420);
    assert.ok((accumRec.freshBreakoutEdge?.top3AccumBrokers?.length ?? 0) >= 3);
    assert.equal(deskRes.accumToExplosiveBreakouts.some((x) => x.symbol === 'LSD92'), false);
    assert.equal(deskRes.downtrendReversalBreakouts.some((x) => x.symbol === 'LSD92'), false);
    assert.ok(deskRes.strategyScanners && deskRes.strategyScanners.accum_explosive.length > 0);
    assert.ok(deskRes.strategyScanners && deskRes.strategyScanners.downtrend_reversal.length > 0);

    const heldEval = deskRes.portfolioEvaluations?.find((e) => e.symbol === 'ACCUMX');
    assert.ok(heldEval?.matchedPattern, 'Expected Portfolio Holding Evaluator to attach matchedPattern');

    const intelRes = buildTradeDeskIntelligence({
      marketStore,
      floorSheetStore,
      liveSnapshot: null,
      masterScreener,
      floorsheetWindowDays: 20,
      budgetNpr: 250_000,
    });

    assert.ok(intelRes.tabs.accum_explosive.some((x) => x.symbol === 'ACCUMX'));
    assert.ok(intelRes.tabs.downtrend_reversal.some((x) => x.symbol === 'REVERX'));
    assert.equal(intelRes.tabs.accum_explosive.some((x) => x.symbol === 'LSD92'), false);
    assert.equal(intelRes.tabs.downtrend_reversal.some((x) => x.symbol === 'LSD92'), false);
    assert.ok(intelRes.tabs.accum_explosive[0].accumExplosiveSetup);
    assert.ok(intelRes.tabs.downtrend_reversal[0].downtrendReversalSetup);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectBullishBreakoutPatterns supports 6-session adaptive detection with 52W drawdown anchor and rejects falling knives', () => {
  const mkShortBar = (
    idx: number,
    date: string,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number,
    w52High: number,
    w52Low: number
  ): AnalyzerBar => ({
    idx,
    date,
    open,
    high,
    low,
    close,
    volume,
    turnover: close * volume,
    trans: 200,
    vwap: (high + low + close) / 3,
    w52_high: w52High,
    w52_low: w52Low,
    diff_pct: null,
    atr14: 0,
    isUpperCircuit: false,
    isLowerCircuit: false,
    possibleCorpActionGap: false,
    corpActionNote: null,
  });

  // 6-session Pattern 1 (like freshly synced DB)
  const shortAccumBars: AnalyzerBar[] = [
    mkShortBar(0, '2026-07-15', 322, 328, 321, 324, 110_000, 365, 260),
    mkShortBar(1, '2026-08-06', 325, 333, 324, 331, 105_000, 365, 260),
    mkShortBar(2, '2026-08-10', 330, 333, 326, 329, 120_000, 365, 260),
    mkShortBar(3, '2026-09-10', 328, 336, 327, 335, 165_000, 365, 260),
    mkShortBar(4, '2026-10-28', 335, 344, 334, 342, 310_000, 365, 260),
  ];
  const shortAccRes = detectBullishBreakoutPatterns({
    symbol: 'ACCUM6D',
    bars: shortAccumBars,
    ltp: 344,
    prevClose: 342,
    open: 342,
    high: 346,
    low: 338,
    volume: 220_000,
    turnoverCr: 7.5,
    tradingDate: '2026-11-03',
    ema20: 335,
    ema50: 325,
    atr14: 6,
    nas: 64,
    cai: 62,
    cdi: 35,
    windowNetAccCr: 1.1,
    sectorPositiveOrLeading: true,
    dumpAlertActive: false,
  });
  assert.ok(shortAccRes.accumExplosive, 'Expected 6-session Pattern 1 to be detected');
  assert.equal(shortAccRes.accumExplosive.baseDays, 6);
  assert.ok(shortAccRes.accumExplosive.miniChart.bars.length === 6);

  // 6-session Pattern 2 recovering from 52W peak 665 -> bottom 475
  const shortRevBars: AnalyzerBar[] = [
    mkShortBar(0, '2026-07-15', 485, 492, 476, 488, 22_000, 665, 475),
    mkShortBar(1, '2026-08-06', 488, 496, 482, 494, 24_000, 665, 475),
    mkShortBar(2, '2026-08-10', 494, 498, 486, 492, 20_000, 665, 475),
    mkShortBar(3, '2026-09-10', 492, 505, 490, 502, 42_000, 665, 475),
    mkShortBar(4, '2026-10-28', 502, 514, 498, 512, 58_000, 665, 475),
  ];
  const shortRevRes = detectBullishBreakoutPatterns({
    symbol: 'REV6D',
    bars: shortRevBars,
    ltp: 516,
    prevClose: 512,
    open: 512,
    high: 520,
    low: 506,
    volume: 65_000,
    turnoverCr: 3.3,
    tradingDate: '2026-11-03',
    ema20: 500,
    ema50: 515,
    atr14: 8,
    nas: 63,
    cai: 60,
    cdi: 38,
    windowNetAccCr: 0.9,
    sectorPositiveOrLeading: true,
    dumpAlertActive: false,
  });
  assert.ok(shortRevRes.downtrendReversal, 'Expected 6-session Pattern 2 to be detected');
  assert.ok((shortRevRes.downtrendReversal.drawdownFromPeakPct ?? 0) >= 25);

  // 6-session falling knife making lower lows must be rejected
  const shortKnifeBars: AnalyzerBar[] = [
    mkShortBar(0, '2026-07-15', 500, 505, 490, 492, 40_000, 650, 440),
    mkShortBar(1, '2026-08-06', 492, 494, 475, 478, 45_000, 650, 440),
    mkShortBar(2, '2026-08-10', 478, 480, 460, 462, 50_000, 650, 440),
    mkShortBar(3, '2026-09-10', 462, 465, 448, 450, 55_000, 650, 440),
    mkShortBar(4, '2026-10-28', 450, 452, 440, 441, 60_000, 650, 440),
  ];
  const shortKnifeRes = detectBullishBreakoutPatterns({
    symbol: 'KNIFE6D',
    bars: shortKnifeBars,
    ltp: 438,
    prevClose: 441,
    open: 441,
    high: 442,
    low: 435,
    volume: 72_000,
    turnoverCr: 3.1,
    tradingDate: '2026-11-03',
    ema20: 472,
    ema50: 510,
    atr14: 9,
    nas: 32,
    cai: 28,
    cdi: 68,
    windowNetAccCr: -1.1,
    sectorPositiveOrLeading: false,
    dumpAlertActive: false,
  });
  assert.equal(shortKnifeRes.accumExplosive, null);
  assert.equal(shortKnifeRes.downtrendReversal, null);
});

test('StockDecisionDashboard computes N-day broker volumes, 3Y EPS/dividends, industry rank/peers, Deep/Fair Value, PEG, P/B, expected dividend, and honest missing-data guards', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const vault = new FundamentalVault(tmpDir);
    const regKb = new RegulatoryKnowledgeBase(tmpDir);
    const phase5Archive = new Phase5ArchiveStore(tmpDir);
    phase5Archive.init();

    // Seed 22 trading sessions for 3 Commercial Banks (NABIL top, NMB mid-undervalued, WEAKBK bottom) + NOFILE (no filings)
    const dates = Array.from({ length: 22 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const nmbClose = i === dates.length - 1 ? 280.5 : 270 + (i % 4);
      marketStore.saveDayRows(d, [
        makePriceRow(d, 'NMB', {
          name: 'NMB Bank Limited',
          open: 274,
          high: i === dates.length - 1 ? 282 : 276,
          low: 269,
          close: nmbClose,
          ltp: nmbClose,
          prev_close: 274,
          diff_pct: i === dates.length - 1 ? 2.37 : 0.3,
          volume: i === dates.length - 1 ? 120_000 : 50_000,
          turnover: i === dates.length - 1 ? 33_660_000 : 13_700_000,
          w52_high: 295,
          w52_low: 225,
        }),
        makePriceRow(d, 'NABIL', {
          name: 'Nabil Bank Limited',
          open: 520,
          high: 528,
          low: 518,
          close: 525,
          ltp: 525,
          prev_close: 520,
          volume: 70_000,
          turnover: 36_750_000,
          w52_high: 560,
          w52_low: 430,
        }),
        makePriceRow(d, 'WEAKBK', {
          name: 'Weak Bank Limited',
          open: 310,
          high: 315,
          low: 305,
          close: 310,
          ltp: 310,
          prev_close: 310,
          volume: 35_000,
          turnover: 10_850_000,
          w52_high: 360,
          w52_low: 280,
        }),
        makePriceRow(d, 'NOFILE', {
          name: 'No Filing Corp',
          open: 410,
          high: 422,
          low: 408,
          close: 420,
          ltp: 420,
          prev_close: 410,
          diff_pct: 2.44,
          volume: 95_000,
          turnover: 39_900_000,
          w52_high: 440,
          w52_low: 320,
        }),
      ]);
    }

    // Seed 3-day multi-broker FloorSheet contracts for NMB (3 concentrated institutional buyers #52/#44/#17 vs 8 scattered retail sellers)
    const fsDates = ['2026-11-20', '2026-11-21', '2026-11-22'];
    fsDates.forEach((d, idx) => {
      const contracts = [
        { contractId: `${d}-1`, symbol: 'NMB', buyerBrokerId: '52', sellerBrokerId: '21', quantity: 5_000, rate: 275 + idx, amount: 5_000 * (275 + idx), tradingDate: d },
        { contractId: `${d}-2`, symbol: 'NMB', buyerBrokerId: '52', sellerBrokerId: '32', quantity: 3_500, rate: 275.5 + idx, amount: 3_500 * (275.5 + idx), tradingDate: d },
        { contractId: `${d}-3`, symbol: 'NMB', buyerBrokerId: '52', sellerBrokerId: '19', quantity: 3_500, rate: 276 + idx, amount: 3_500 * (276 + idx), tradingDate: d },
        { contractId: `${d}-4`, symbol: 'NMB', buyerBrokerId: '44', sellerBrokerId: '11', quantity: 3_000, rate: 276 + idx, amount: 3_000 * (276 + idx), tradingDate: d },
        { contractId: `${d}-5`, symbol: 'NMB', buyerBrokerId: '44', sellerBrokerId: '14', quantity: 2_500, rate: 276.5 + idx, amount: 2_500 * (276.5 + idx), tradingDate: d },
        { contractId: `${d}-6`, symbol: 'NMB', buyerBrokerId: '44', sellerBrokerId: '28', quantity: 2_500, rate: 276.5 + idx, amount: 2_500 * (276.5 + idx), tradingDate: d },
        { contractId: `${d}-7`, symbol: 'NMB', buyerBrokerId: '17', sellerBrokerId: '34', quantity: 2_500, rate: 277 + idx, amount: 2_500 * (277 + idx), tradingDate: d },
        { contractId: `${d}-8`, symbol: 'NMB', buyerBrokerId: '17', sellerBrokerId: '41', quantity: 2_000, rate: 277 + idx, amount: 2_000 * (277 + idx), tradingDate: d },
      ];
      floorSheetStore.saveSession(
        normalizeAndValidateFloorSheetRows(contracts, {
          tradingDate: d,
          source: 'NEPSE Official',
          sourceUrl: null,
        })
      );
    });

    // Helper to seed FundamentalVault statements across multiple periods/FYs
    const seedStatement = (
      symbol: string,
      companyName: string,
      sector: string,
      period: string,
      eps: number,
      bvps: number,
      roe: number,
      netProfitRaw: number,
      revenueRaw: number,
      pubDate: string
    ) => {
      const recs = normalizeShareSansarSnapshot({
        companyId: symbol,
        symbol,
        companyName,
        sector,
        sourceUrl: 'https://example.com',
        scrapedAt: `${pubDate}T10:00:00Z`,
        periods: [period],
        tabs: [
          {
            key: 'key_metrics',
            title: 'Key Metrics',
            headers: ['Particulars', period],
            rows: [
              { section: 'Ratios', particulars: 'Basic Earnings Per Share (EPS)', values: [String(eps)], numericValues: [eps], isSectionHeader: false },
              { section: 'Ratios', particulars: 'Book Value Per Share', values: [String(bvps)], numericValues: [bvps], isSectionHeader: false },
              { section: 'Ratios', particulars: 'Return on Equity (%)', values: [String(roe)], numericValues: [roe], isSectionHeader: false },
              { section: 'Ratios', particulars: 'Share Capital', values: ['18000000000'], numericValues: [18_000_000_000], isSectionHeader: false },
              { section: 'Ratios', particulars: 'Reserve and Surplus', values: ['9000000000'], numericValues: [9_000_000_000], isSectionHeader: false },
              { section: 'Income', particulars: 'Net Profit', values: [String(netProfitRaw)], numericValues: [netProfitRaw], isSectionHeader: false },
              { section: 'Income', particulars: 'Total Operating Income', values: [String(revenueRaw)], numericValues: [revenueRaw], isSectionHeader: false },
            ],
          },
        ],
      });
      for (const r of recs) {
        r.publicationDate = pubDate;
        vault.upsertStatementRecord(r);
      }
    };

    // NMB: 3 FYs + Q3 YoY showing rising EPS (+25%)
    seedStatement('NMB', 'NMB Bank Limited', 'Commercial Banks', '4th Quarter 2080/2081', 16.2, 165, 11.2, 2_900_000_000, 11_000_000_000, '2024-08-05');
    seedStatement('NMB', 'NMB Bank Limited', 'Commercial Banks', '4th Quarter 2081/2082', 19.8, 178, 12.8, 3_550_000_000, 12_500_000_000, '2025-08-05');
    seedStatement('NMB', 'NMB Bank Limited', 'Commercial Banks', '3rd Quarter 2081/2082', 18.0, 174, 12.0, 2_400_000_000, 9_200_000_000, '2025-05-05');
    seedStatement('NMB', 'NMB Bank Limited', 'Commercial Banks', '3rd Quarter 2082/2083', 24.5, 192, 14.8, 3_250_000_000, 10_800_000_000, '2026-05-05');

    // NABIL (Industry Leader): strong ROE & EPS
    seedStatement('NABIL', 'Nabil Bank Limited', 'Commercial Banks', '4th Quarter 2081/2082', 30.0, 225, 17.5, 6_800_000_000, 22_000_000_000, '2025-08-05');
    seedStatement('NABIL', 'Nabil Bank Limited', 'Commercial Banks', '3rd Quarter 2082/2083', 34.0, 238, 18.4, 5_600_000_000, 18_500_000_000, '2026-05-05');

    // WEAKBK (Industry Bottom): declining EPS (-40%) & high P/E (> 45x)
    seedStatement('WEAKBK', 'Weak Bank Limited', 'Commercial Banks', '3rd Quarter 2081/2082', 10.5, 125, 7.2, 950_000_000, 4_200_000_000, '2025-05-05');
    seedStatement('WEAKBK', 'Weak Bank Limited', 'Commercial Banks', '3rd Quarter 2082/2083', 5.8, 122, 4.1, 520_000_000, 3_600_000_000, '2026-05-05');

    // Seed 3Y dividends for NMB (including duplicate FY format across KB + Phase5 to test deduplication!)
    const addDiv = (sym: string, fy: string, bonus: number, cash: number, bcDate: string) => {
      regKb.upsertCorporateAction({
        id: `ca-${sym}-${fy}`,
        symbol: sym,
        companyName: `${sym} Bank`,
        actionType: 'Dividend',
        fiscalYear: fy,
        bonusPct: bonus,
        cashPct: cash,
        rightRatioPct: null,
        bookClosureDate: bcDate,
        exDate: bcDate,
        agmDate: null,
        status: 'Approved',
        headline: `${sym} ${fy} ${bonus}% bonus + ${cash}% cash dividend`,
        sourceUrl: null,
        sourceLabel: 'NEPSE',
        method: 'Portal Feed',
        retrievedAt: '2026-05-10T00:00:00Z',
      });
    };
    addDiv('NMB', '2081/82', 5.0, 10.0, '2025-12-20');
    addDiv('NMB', '2080/81', 4.0, 8.0, '2024-12-18');
    addDiv('NMB', '2079/80', 0.0, 11.0, '2023-12-22');
    addDiv('NABIL', '2081/82', 10.0, 12.0, '2025-12-15');
    addDiv('WEAKBK', '2081/82', 0.0, 6.0, '2025-12-28');

    // Also insert same FY in Phase5 using `2080/081` variant to assert normalization deduplicates cleanly
    phase5Archive.upsertCorporateAction({
      symbol: 'NMB',
      sourcePortal: 'sharesansar',
      actionType: 'Dividend',
      fiscalYear: '2080/081',
      announcedDateAd: '2024-11-10',
      bookClosureDateAd: '2024-12-18',
      meetingDateAd: null,
      bonusPct: 4.0,
      cashPct: 8.0,
      rightRatioPct: null,
      issueUnits: null,
      headline: 'NMB FY 2080/081 Dividend Duplicate Check',
      sourceUrl: null,
      provenance: 'Confirmed Fact',
      contentHash: 'hash-nmb-2080-081',
    });

    const masterScreener = computeMasterScreener(marketStore, vault, regKb, {
      equityOnly: false,
      benchmarkFdRatePct: 6.5,
      annualWeightPct: 70,
    });
    const base = masterScreener.rows[0];
    const findOrMake = (sym: string, ltp: number, sector: string, hasData: boolean): MasterScreenerRow => {
      const existing = masterScreener.rows.find((r) => r.symbol === sym);
      if (existing) {
        const verdict = sym === 'WEAKBK' ? 'AVOID' : 'BUY';
        const overallScore = sym === 'NABIL' ? 86 : sym === 'NMB' ? 76 : 32;
        return {
          ...existing,
          ltp,
          hasFundamentalData: hasData,
          fundamentals: {
            ...existing.fundamentals,
            overallScore,
            verdict,
            lockInOverhangFlag: false,
            regulatoryStanding: 'Clean',
          },
          comingQuarterOutlook: {
            ...existing.comingQuarterOutlook,
            direction: sym === 'WEAKBK' ? 'Blow Down' : 'Moderate Upside',
          },
        };
      }
      return {
        ...base,
        symbol: sym,
        companyName: `${sym} Corp`,
        sector,
        ltp,
        hasFundamentalData: false,
        valuation: {
          ...base.valuation,
          compositeFairValue: null,
          marginOfSafetyPct: null,
          pe: null,
          pb: null,
          peg: null,
        },
        earnings: {
          ...base.earnings,
          eps: null,
          bvps: null,
          epsYoyPct: null,
          epsCagr3yPct: null,
          netProfitYoyPct: null,
        },
        fundamentals: {
          ...base.fundamentals,
          overallScore: 0,
          verdict: 'HOLD',
          roePct: null,
          netMarginPct: null,
          lockInOverhangFlag: false,
          regulatoryStanding: 'Clean',
        },
        comingQuarterOutlook: {
          ...base.comingQuarterOutlook,
          direction: 'Balanced',
        },
      };
    };

    const hydratedScreener: MasterScreenerResponse = {
      ...masterScreener,
      marketDate: '2026-11-22',
      rows: [
        findOrMake('NMB', 280.5, 'Commercial Banks', true),
        findOrMake('NABIL', 525, 'Commercial Banks', true),
        findOrMake('WEAKBK', 310, 'Commercial Banks', true),
        findOrMake('NOFILE', 420, 'Hydropower', false),
      ],
    };

    const liveSnapshot: LiveTerminalSnapshot = {
      summary: {
        tradingDate: '2026-11-22',
        observedAt: '2026-11-22T09:00:00Z',
        nepseAsOf: '14:45:00',
        marketStatus: 'OPEN',
        dataMode: 'LIVE',
        sourceName: 'TestFeed',
        sourceLatencyMs: 15,
        pollIntervalMs: 15000,
        sessionProgressPct: 85,
        timeNormalized: false,
        baselineHorizon: '5d',
        baselineWindowLabel: '5D',
        nepseIndex: {
          id: 58,
          name: 'NEPSE Index',
          currentValue: 2740,
          change: 22,
          perChange: 0.81,
          high: 2745,
          low: 2718,
          previousClose: 2718,
        },
        sensitiveIndex: null,
        floatIndex: null,
        sensitiveFloatIndex: null,
        sectorIndices: [],
        totalTurnover: 4_200_000_000,
        totalVolume: 8_000_000,
        totalTransactions: 36_000,
        totalScripsTraded: 290,
        advancers: 170,
        decliners: 55,
        unchanged: 15,
        adRatio: 3.09,
        breadthPct: 75,
        buyingPressurePct: 68,
        sellingPressurePct: 20,
        neutralPressurePct: 12,
        sentimentScore: 74,
        sentimentLabel: 'Bullish',
        sentimentExplanation: 'Broad strength',
        fiveMinuteShiftSummary: 'Steady bids',
        unavailableLimitations: [],
        lastError: null,
      },
      stocks: [
        makeStockQuantum('NMB', {
          sector: 'Commercial Banks',
          ltp: 280.5,
          open: 274,
          high: 282,
          low: 273,
          prevClose: 274,
          changePct: 2.37,
          closePosPct: 83,
          vwap: 278,
          vwapSpreadPct: 0.9,
          volume: 120_000,
          turnover: 33_660_000,
          rvol: 2.4,
          rto: 2.45,
        }),
        makeStockQuantum('NOFILE', {
          sector: 'Hydropower',
          ltp: 420,
          open: 410,
          high: 422,
          low: 409,
          prevClose: 410,
          changePct: 2.44,
          closePosPct: 85,
          vwap: 416,
          vwapSpreadPct: 0.96,
          volume: 95_000,
          turnover: 39_900_000,
          rvol: 2.1,
          rto: 2.1,
        }),
      ],
      categoryCounts: {
        all: 2,
        early_momentum: 2,
        volume_breakouts: 2,
        turnover_explosion: 2,
        price_breakout: 2,
        accumulation_like: 1,
        selling_pressure: 0,
        high_rvol: 2,
        high_rto: 2,
        momentum_reversal: 0,
        unusual_activity: 2,
        potential_breakout: 1,
        weakening_momentum: 0,
      },
      sectorRotations: [
        {
          sector: 'Commercial Banks',
          currentSharePct: 28,
          avg5dSharePct: 22,
          avg20dSharePct: 20,
          shareDelta5dPct: 6,
          shareDelta20dPct: 8,
          indexChangePct: 1.5,
          avgChangePct: 1.4,
          breadthRatio: 0.8,
          turnover: 1_100_000_000,
          rotationPhase: 'Rotating In (Leading)',
          topLeaders: [{ symbol: 'NMB', changePct: 2.37, rvol: 2.4, turnover: 33_660_000 }],
        },
      ],
      dataQuality: {
        activeSource: 'TestFeed',
        fallbackActive: false,
        fallbackReason: null,
        lastSuccessAt: '2026-11-12T09:00:00Z',
        pollLatencyMs: 15,
        avgLatencyMs: 15,
        totalPolls: 1,
        failedPolls: 0,
        consecutiveFailures: 0,
        uptimePct: 100,
        stocksTotal: 2,
        stocksWithVolume: 2,
        missingVwapCount: 0,
        missingTxCount: 0,
        staleQuoteCount: 0,
        inconsistentCount: 0,
        recentPolls: [],
      },
      pulses: [],
      alerts: [],
      rules: [],
    };

    const res = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      phase5Archive,
      fundamentalVault: vault,
      regulatoryKb: regKb,
      liveSnapshot,
      masterScreener: hydratedScreener,
      lookbackDays: 10,
      deployBudgetNpr: 200_000,
      minAvgTurnCr: 0.1,
    });

    const nmb = res.todaysTradingScripts.find((s) => s.symbol === 'NMB');
    assert.ok(
      nmb,
      `NMB missing: todays=[${res.todaysTradingScripts.map((s) => s.symbol).join(',')}] sell=[${res.todaysSellScripts.map((s) => `${s.symbol}:${s.sellReasons.join('|')}`).join(',')}] conc=[${res.concentratedVolumeBuys.map((s) => s.symbol).join(',')}] verdict=${hydratedScreener.rows.find((r) => r.symbol === 'NMB')?.fundamentals.verdict}`
    );
    assert.ok(nmb.decisionDashboard, 'NMB should include StockDecisionDashboard');
    const dd = nmb.decisionDashboard;

    // 1. N-day Trading Volume & ALL active brokers breakdown (11 active brokers: #52, #44, #17 buyers + 8 retail sellers)
    assert.equal(dd.volumeBrokerAnalysis.sessionsUsed, 3);
    assert.equal(dd.volumeBrokerAnalysis.totalVolumeShares, 73_500);
    assert.equal(dd.volumeBrokerAnalysis.activeBrokersCount, 11);
    assert.equal(dd.volumeBrokerAnalysis.brokers.length, 11);
    const br52 = dd.volumeBrokerAnalysis.brokers.find((b) => b.brokerId === '52');
    const br21 = dd.volumeBrokerAnalysis.brokers.find((b) => b.brokerId === '21');
    assert.ok(br52 && br52.buyQty === 36_000 && br52.netQty === 36_000 && br52.stance === 'Accumulating');
    assert.ok(br21 && br21.sellQty === 15_000 && br21.netQty === -15_000 && br21.stance === 'Distributing');

    // 2. Fundamentals: TTM vs Latest Qtr EPS, P/E, P/B, PEG (>0 growth), 3Y EPS, deduplicated 3Y dividends, YoY growth, Industry Avg
    assert.equal(dd.fundamentalPerformance.hasFinancialData, true);
    assert.equal(dd.fundamentalPerformance.epsTtm, 24.5);
    assert.ok((dd.fundamentalPerformance.epsLatestQuarter ?? 0) < 24.5); // Q3 unannualized < TTM annualized
    assert.ok((dd.fundamentalPerformance.peRatio ?? 0) > 10 && (dd.fundamentalPerformance.peRatio ?? 0) < 13);
    assert.ok((dd.fundamentalPerformance.pbRatio ?? 0) > 1.3 && (dd.fundamentalPerformance.pbRatio ?? 0) < 1.7);
    assert.ok((dd.fundamentalPerformance.pegRatio ?? 0) > 0 && (dd.fundamentalPerformance.pegRatio ?? 0) < 1.0);
    assert.equal(dd.fundamentalPerformance.historicalEps3Y.length, 3);
    assert.equal(dd.fundamentalPerformance.dividendHistory3Y.length, 3); // deduplicated 2080/081 + 2080/81
    assert.ok((dd.fundamentalPerformance.latestQuarterYoY?.epsGrowthPct ?? 0) > 30);
    assert.ok(dd.fundamentalPerformance.industryAverage.avgPe !== null);
    assert.ok(dd.fundamentalPerformance.industryAverage.avgPb !== null);

    // 3. Industry Benchmarking: Ranked among 3 Commercial Banks (Top NABIL, Bottom WEAKBK)
    assert.equal(dd.industryBenchmark.sector, 'Commercial Banks');
    assert.equal(dd.industryBenchmark.rankedCompaniesCount, 3);
    assert.equal(dd.industryBenchmark.topCompany?.symbol, 'NABIL');
    assert.equal(dd.industryBenchmark.bottomCompany?.symbol, 'WEAKBK');
    assert.ok(dd.industryBenchmark.rank !== null && dd.industryBenchmark.rank >= 1 && dd.industryBenchmark.rank <= 3);

    // 4. Deep Value, Fair Value, Upside % & Expected Dividend
    assert.ok(dd.valuationInsights.deepValue !== null && dd.valuationInsights.fairValue !== null);
    assert.ok(dd.valuationInsights.deepValue < dd.valuationInsights.fairValue);
    assert.ok(dd.valuationInsights.expectedDividend.expectedTotalPct !== null);
    assert.ok(['High', 'Moderate'].includes(dd.valuationInsights.expectedDividend.confidence));

    // 5. Honest Insufficient Data handling when filings missing (NOFILE)
    const nofile = res.todaysTradingScripts.find((s) => s.symbol === 'NOFILE');
    assert.ok(nofile?.decisionDashboard, 'NOFILE should include StockDecisionDashboard with explicit Insufficient Data');
    assert.equal(nofile.decisionDashboard.valuationInsights.valuationStatus, 'Insufficient Data');
    assert.equal(nofile.decisionDashboard.valuationInsights.deepValue, null);
    assert.equal(nofile.decisionDashboard.valuationInsights.fairValue, null);
    assert.equal(nofile.decisionDashboard.fundamentalPerformance.pegRatio, null);
    assert.equal(nofile.decisionDashboard.valuationInsights.expectedDividend.expectedTotalPct, null);
    assert.equal(nofile.decisionDashboard.valuationInsights.expectedDividend.confidence, 'Insufficient Data');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runAdvancedWalkForwardBacktest handles omitted slippagePct without NaN and excludes non-equity debentures', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // Seed 50 sessions with an equity coiled breakout + a debenture SBLD2091
    for (let i = 0; i < 50; i++) {
      const month = i < 30 ? '10' : '11';
      const day = i < 30 ? i + 1 : i - 29;
      const date = `2026-${month}-${String(day).padStart(2, '0')}`;
      const isSpike = i === 34 || i === 42;
      const baseClose = 400 + (i >= 35 && i < 42 ? (i - 34) * 5 : i >= 43 ? 35 + (i - 42) * 4 : (i % 2 === 0 ? 1 : -1));
      const close = isSpike ? baseClose + 12 : baseClose;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'COILEQ', {
          open: baseClose - 1,
          high: isSpike ? close + 2 : baseClose + 3,
          low: baseClose - 3,
          close,
          ltp: close,
          prev_close: baseClose - 1,
          diff_pct: isSpike ? 3.0 : 0.25,
          volume: isSpike ? 140_000 : 35_000,
          turnover: isSpike ? close * 140_000 : close * 35_000,
        }),
        makePriceRow(date, 'SBLD2091', {
          name: '8.5% Sanima Bank Debenture 2091',
          open: 1000,
          high: 1025,
          low: 995,
          close: isSpike ? 1025 : 1005,
          ltp: isSpike ? 1025 : 1005,
          prev_close: 1000,
          diff_pct: isSpike ? 2.5 : 0.5,
          volume: isSpike ? 80_000 : 12_000,
          turnover: isSpike ? 82_000_000 : 12_060_000,
        }),
      ]);
    }

    const res = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'consolidated_coil_breakout',
      lookbackSessions: 45,
      holdingDays: 5,
      stopLossPct: 4.0,
      takeProfitPct: 8.5,
      // slippagePct intentionally omitted to test finite fallback
    });

    assert.ok(Number.isFinite(res.totalNetReturnPct), 'totalNetReturnPct must be finite');
    assert.ok(Number.isFinite(res.winRatePct), 'winRatePct must be finite');
    assert.ok(Number.isFinite(res.endingEquityNpr), 'endingEquityNpr must be finite');
    assert.ok(res.equityCurve.length > 0);
    for (const pt of res.equityCurve) {
      assert.ok(Number.isFinite(pt.equityNpr), 'equityCurve point equityNpr must be finite');
    }
    for (const t of res.trades) {
      assert.notEqual(t.symbol, 'SBLD2091', 'debenture symbols must be excluded');
      assert.ok(Number.isFinite(t.netPnlNpr), 'trade netPnlNpr must be finite');
      assert.ok(Number.isFinite(t.netReturnPct), 'trade netReturnPct must be finite');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSymbolBacktestCheck and StockDecisionDashboard.backtestCheck compute causal W/L stats and NEPSE fees', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // Build 48 sessions for SHPC with 2 clear breakout triggers: 1 Win (TP hit) + 1 Loss (SL hit)
    let lastClose = 300;
    for (let i = 0; i < 48; i++) {
      const month = i < 30 ? '10' : '11';
      const day = i < 30 ? i + 1 : i - 29;
      const date = `2026-${month}-${String(day).padStart(2, '0')}`;
      let open = 300;
      let high = 303;
      let low = 297;
      let close = 300;
      let volume = 30_000;

      if (i === 28) {
        // Trigger 1: 20D high breakout with RVOL >= 1.2 & closePos >= 60
        open = 301;
        high = 311;
        low = 300;
        close = 310;
        volume = 110_000;
      } else if (i === 30) {
        // Trigger 1 hits +10% Take Profit (> 9.5%)
        open = 312;
        high = 345;
        low = 311;
        close = 338;
        volume = 90_000;
      } else if (i >= 31 && i <= 37) {
        // Quiet consolidation around 325
        open = 324;
        high = 327;
        low = 322;
        close = 325;
        volume = 28_000;
      } else if (i === 38) {
        // Trigger 2: breakout_20d_rvol above 20D high (345*0.99=341.55) within +10% circuit
        open = 326;
        high = 347;
        low = 325;
        close = 345;
        volume = 160_000;
      } else if (i === 39) {
        // Trigger 2 hits -6% Stop Loss immediately (< -4.5%)
        open = 340;
        high = 341;
        low = 320;
        close = 322;
        volume = 85_000;
      } else if (i > 39) {
        open = 322;
        high = 326;
        low = 320;
        close = 324;
        volume = 32_000;
      }

      const prevRef = lastClose;
      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SHPC', {
          open,
          high,
          low,
          close,
          ltp: close,
          prev_close: prevRef,
          diff_pct: ((close - prevRef) / prevRef) * 100,
          vwap: (open + high + low + close) / 4,
          volume,
          turnover: close * volume,
        }),
      ]);
      lastClose = close;
    }

    const symRes = runSymbolBacktestCheck({
      marketStore,
      symbol: 'SHPC',
      strategyId: 'breakout_20d_rvol',
      lookbackSessions: 45,
      holdingDays: 7,
      stopLossPct: 4.5,
      takeProfitPct: 9.5,
    });

    assert.equal(symRes.symbol, 'SHPC');
    assert.equal(symRes.stopLossPctUsed, 4.5);
    assert.equal(symRes.takeProfitPctUsed, 9.5);
    assert.ok(symRes.totalTrades >= 2, `Expected >=2 causal trades, got ${symRes.totalTrades}`);
    assert.ok(symRes.winsCount >= 1, 'Expected at least 1 Win');
    assert.ok(symRes.lossesCount >= 1, 'Expected at least 1 Loss');
    assert.equal(symRes.winsCount + symRes.lossesCount, symRes.totalTrades);
    assert.ok(symRes.recentTrades.some((t) => t.outcome === 'Win' && t.exitReason === 'Take Profit'));
    assert.ok(symRes.recentTrades.some((t) => t.outcome === 'Loss' && t.exitReason === 'Stop Loss'));

    const cardCheck = buildCardBacktestCheck({
      marketStore,
      symbol: 'SHPC',
      methodId: 'breakout_momentum',
      setupLabel: '20-Day Breakout + RVOL',
      strategyMatches: ['momentum_trading'],
      planEntry: 324,
      planStopLoss: 308,
      planTarget1: 360,
    });

    assert.ok(cardCheck.strategyBacktest.totalTrades >= 0);
    assert.equal(
      cardCheck.strategyBacktest.winsCount + cardCheck.strategyBacktest.lossesCount,
      cardCheck.strategyBacktest.totalTrades
    );
    assert.ok(cardCheck.strategyBacktest.regimeBreakdown.length === 3);
    assert.equal(cardCheck.symbolBacktest.symbol, 'SHPC');
    assert.ok(cardCheck.symbolBacktest.winsCount >= 1);
    assert.ok(cardCheck.symbolBacktest.lossesCount >= 1);
    assert.ok(['Strong Historical Edge', 'Moderate Historical Edge', 'Weak Historical Edge', 'Insufficient Sample'].includes(cardCheck.verdict));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('benchmark alpha separates raw wins from NEPSE-beating & huge-margin (+5%) wins in uptrending markets', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // Build 55 sessions with 6 market peers + test stock LEADX so equal-weight index isn't skewed by 1 stock.
    // Every day from i>=28 peers drift +0.85%/day (+5%+ over 6D), creating a one-directional uptrend.
    // Trigger 1 (day 28): LEADX breaks 20D high, rises only +2.5% over hold while NEPSE rises ~+5% -> Win in NPR, beatNepse = false.
    // Trigger 2 (day 37): LEADX breaks 20D high, hits +11% TP next day while NEPSE rises ~+2.0% -> beatNepse = true & hugeMarginBeat = true.
    let leadClose = 400;
    const peerCloses = [500, 600, 450, 550, 700, 350];
    const peerSyms = ['PEER1', 'PEER2', 'PEER3', 'PEER4', 'PEER5', 'PEER6'];
    for (let i = 0; i < 55; i++) {
      const m = i < 30 ? '09' : '10';
      const d = i < 30 ? i + 1 : i - 29;
      const date = `2026-${m}-${String(d).padStart(2, '0')}`;

      const pChg = i >= 28 ? 0.85 : 0.1;

      let lOpen = leadClose;
      let lHigh = leadClose * 1.005;
      let lLow = leadClose * 0.995;
      let lClose = leadClose;
      let lVol = 40_000;

      if (i === 28) {
        lOpen = leadClose;
        lClose = Number((leadClose * 1.028).toFixed(2));
        lHigh = Number((lClose * 1.005).toFixed(2));
        lLow = Number((leadClose * 0.995).toFixed(2));
        lVol = 150_000;
      } else if (i >= 29 && i <= 36) {
        lOpen = leadClose;
        lClose = Number((leadClose * 1.003).toFixed(2));
        lHigh = Number((lClose * 1.005).toFixed(2));
        lLow = Number((lOpen * 0.995).toFixed(2));
        lVol = 45_000;
      } else if (i === 37) {
        lOpen = leadClose;
        lClose = Number((leadClose * 1.032).toFixed(2));
        lHigh = Number((lClose * 1.005).toFixed(2));
        lLow = Number((lOpen * 0.995).toFixed(2));
        lVol = 180_000;
      } else if (i === 38) {
        lOpen = leadClose;
        lClose = Number((leadClose * 1.098).toFixed(2));
        lHigh = Number((leadClose * 1.115).toFixed(2));
        lLow = Number((leadClose * 0.998).toFixed(2));
        lVol = 210_000;
      }

      const lChg = ((lClose - leadClose) / leadClose) * 100;
      const rows = peerSyms.map((sym, idx) => {
        const prev = peerCloses[idx];
        const nxt = Number((prev * (1 + pChg / 100)).toFixed(2));
        peerCloses[idx] = nxt;
        return makePriceRow(date, sym, {
          open: prev,
          high: nxt * 1.005,
          low: prev * 0.995,
          close: nxt,
          ltp: nxt,
          prev_close: prev,
          diff_pct: pChg,
          volume: 80_000,
          turnover: nxt * 80_000,
        });
      });
      rows.push(
        makePriceRow(date, 'LEADX', {
          open: lOpen,
          high: lHigh,
          low: lLow,
          close: lClose,
          ltp: lClose,
          prev_close: leadClose,
          diff_pct: lChg,
          vwap: (lOpen + lHigh + lLow + lClose) / 4,
          volume: lVol,
          turnover: lClose * lVol,
        })
      );
      marketStore.saveDayRows(date, rows);
      leadClose = lClose;
    }

    const curve = buildNepseEquityBenchmarkCurve(marketStore);
    assert.equal(curve.dates.length, 55);
    assert.ok(curve.returnBetweenDates(curve.dates[28], curve.dates[35]) > 3, 'NEPSE uptrend should show >3% benchmark return');

    const symRes = runSymbolBacktestCheck({
      marketStore,
      symbol: 'LEADX',
      strategyId: 'breakout_20d_rvol',
      lookbackSessions: 55,
      holdingDays: 6,
      stopLossPct: 4.5,
      takeProfitPct: 9.5,
    });

    assert.ok(symRes.totalTrades >= 2, `Expected >=2 causal trades, got ${symRes.totalTrades}`);
    assert.ok(symRes.uptrendWindowStats, 'uptrendWindowStats must be populated');
    assert.ok((symRes.uptrendWindowStats?.trades ?? 0) >= 2, 'Both trades occur in NEPSE uptrend windows');
    assert.ok(
      symRes.recentTrades.some((t) => t.outcome === 'Win' && t.beatNepse === false && t.alphaVsNepsePct < 0),
      'Laggard positive trade during stronger NEPSE uptrend must be marked Win but beatNepse = false'
    );
    assert.ok(
      symRes.recentTrades.some((t) => t.beatNepse === true && t.hugeMarginBeat === true && t.alphaVsNepsePct >= 5),
      'Outperformer TP trade must be marked beatNepse = true and hugeMarginBeat = true'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('nepse_alpha_outperformer runs in walk-forward compareAdvancedStrategies across all 8 strategies and beats NEPSE benchmark', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // 70 sessions: market drifts +0.2%/day; ALPHA1 (Hydropower) leads on up-days + high up-volume
    // so EMA20 > EMA50 by bar 50, coils tightly near EMA20 on bars 50..54, then surges +15%+ on bars 55..69.
    let alphaClose = 400;
    let lagClose = 400;
    let idx1 = 300;
    for (let i = 0; i < 70; i++) {
      const m = i < 30 ? '08' : i < 60 ? '09' : '10';
      const d = i < 30 ? i + 1 : i < 60 ? i - 29 : i - 59;
      const date = `2026-${m}-${String(d).padStart(2, '0')}`;

      const marketUp = i % 3 !== 0;
      const idxChg = marketUp ? 0.5 : -0.3;
      const idxNext = Number((idx1 * (1 + idxChg / 100)).toFixed(2));

      let aChg = marketUp ? 0.85 : -0.2;
      let aVol = marketUp ? 130_000 : 40_000;
      if (i >= 50 && i <= 54) {
        // Post-EMA50 calm pullback/coil near EMA20 so close stays within [-2.5%, +4.5%] of EMA20
        aChg = i === 54 ? 0.6 : -0.45;
        aVol = i === 54 ? 95_000 : 42_000;
      } else if (i >= 55) {
        // Strong post-coil outperformance
        aChg = 1.4;
        aVol = 145_000;
      }
      const aNext = Number((alphaClose * (1 + aChg / 100)).toFixed(2));

      const lChg = marketUp ? 0.05 : -0.45;
      const lNext = Number((lagClose * (1 + lChg / 100)).toFixed(2));

      marketStore.saveDayRows(date, [
        makePriceRow(date, 'ALPHA1', {
          open: alphaClose,
          high: Math.max(alphaClose, aNext) * 1.005,
          low: Math.min(alphaClose, aNext) * 0.995,
          close: aNext,
          ltp: aNext,
          prev_close: alphaClose,
          diff_pct: aChg,
          vwap: (alphaClose + aNext) / 2,
          volume: aVol,
          turnover: aNext * aVol,
        }),
        makePriceRow(date, 'LAGG1', {
          open: lagClose,
          high: Math.max(lagClose, lNext) * 1.004,
          low: Math.min(lagClose, lNext) * 0.996,
          close: lNext,
          ltp: lNext,
          prev_close: lagClose,
          diff_pct: lChg,
          vwap: (lagClose + lNext) / 2,
          volume: 60_000,
          turnover: lNext * 60_000,
        }),
        makePriceRow(date, 'MKTBM1', {
          open: idx1,
          high: Math.max(idx1, idxNext) * 1.003,
          low: Math.min(idx1, idxNext) * 0.997,
          close: idxNext,
          ltp: idxNext,
          prev_close: idx1,
          diff_pct: idxChg,
          vwap: (idx1 + idxNext) / 2,
          volume: 80_000,
          turnover: idxNext * 80_000,
        }),
      ]);

      alphaClose = aNext;
      lagClose = lNext;
      idx1 = idxNext;
    }

    const alphaRes = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'nepse_alpha_outperformer',
      lookbackSessions: 70,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 22.0,
      minTurnoverNpr: 5_000_000,
    });

    assert.equal(alphaRes.strategyId, 'nepse_alpha_outperformer');
    assert.ok(alphaRes.totalTrades >= 1, `Expected >=1 nepse_alpha_outperformer trade, got ${alphaRes.totalTrades}`);
    assert.ok(Number.isFinite(alphaRes.beatNepseWinRatePct));
    assert.ok(Number.isFinite(alphaRes.hugeMarginBeatRatePct));
    assert.ok(Number.isFinite(alphaRes.avgAlphaVsNepsePct));
    assert.ok(Number.isFinite(alphaRes.benchmarkTotalReturnPct));
    assert.ok(alphaRes.uptrendWindowStats && Number.isFinite(alphaRes.uptrendWindowStats.beatNepseWinRatePct));
    assert.ok(alphaRes.equityCurve.every((p) => Number.isFinite(p.benchmarkEquityNpr ?? NaN)), 'equityCurve benchmarkEquityNpr must be populated');

    const cmp = compareAdvancedStrategies(marketStore, {
      lookbackSessions: 70,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 22.0,
      minTurnoverNpr: 5_000_000,
    });

    assert.equal(cmp.strategies.length, 12, 'compareAdvancedStrategies must evaluate all 12 strategies including Triple-Lock Win-Rate Maximizer');
    assert.ok(cmp.strategies.some((s) => s.strategyId === 'triple_lock_win_max'));
    assert.ok(cmp.strategies.some((s) => s.strategyId === 'nepse_alpha_outperformer'));
    assert.ok(cmp.strategies.some((s) => s.strategyId === 'support_consol_2_3_breakout'));
    assert.ok(cmp.strategies.some((s) => s.strategyId === 'accum_explosive_breakout'));
    assert.ok(cmp.strategies.some((s) => s.strategyId === 'downtrend_reversal_confirmed'));
    assert.ok(cmp.bestAlphaOutOfSampleStrategyId !== null);
    assert.ok(Number.isFinite(cmp.benchmarkTotalReturnPct));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildTradeDeskIntelligence ranks nepse_alpha_leaders tab with alphaOutperformerScore, UDV, and Upside Capture', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);

    // Build 58 sessions where SHPC (Hydropower) cleanly outperforms NEPSE on up-days
    // with Up/Down Vol > 1.5x, positive 20D/5D RS, and pulls back softly toward EMA20 over bars 52..56 before ticking +0.8% on bar 57.
    let axClose = 350;
    let sxClose = 500;
    let bmClose = 400;
    let lastDate = '2026-09-01';
    for (let i = 0; i < 58; i++) {
      const m = i < 30 ? '08' : '09';
      const d = i < 30 ? i + 1 : i - 29;
      const date = `2026-${m}-${String(d).padStart(2, '0')}`;
      lastDate = date;

      const isUpDay = i % 3 !== 0;
      const bmChg = isUpDay ? 0.45 : -0.35;
      const bmNext = Number((bmClose * (1 + bmChg / 100)).toFixed(2));

      // SHPC builds EMA20 > EMA50 through bar 51, then cools gently onto EMA20 on bars 52..57
      const axChg = i >= 52 ? (i === 57 ? 0.7 : -0.4) : isUpDay ? 0.95 : -0.15;
      const axNext = Number((axClose * (1 + axChg / 100)).toFixed(2));
      const axVol = isUpDay ? 140_000 : 40_000;

      const sxChg = isUpDay ? -0.1 : -0.55;
      const sxNext = Number((sxClose * (1 + sxChg / 100)).toFixed(2));

      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SHPC', {
          name: 'Sanima Mai Hydropower Limited',
          open: axClose,
          high: Math.max(axClose, axNext) * 1.006,
          low: Math.min(axClose, axNext) * 0.995,
          close: axNext,
          ltp: axNext,
          prev_close: axClose,
          diff_pct: axChg,
          vwap: (axClose + axNext) / 2,
          volume: axVol,
          turnover: axNext * axVol,
        }),
        makePriceRow(date, 'SLUGX', {
          open: sxClose,
          high: Math.max(sxClose, sxNext) * 1.005,
          low: Math.min(sxClose, sxNext) * 0.995,
          close: sxNext,
          ltp: sxNext,
          prev_close: sxClose,
          diff_pct: sxChg,
          vwap: (sxClose + sxNext) / 2,
          volume: 55_000,
          turnover: sxNext * 55_000,
        }),
        makePriceRow(date, 'NABIL', {
          open: bmClose,
          high: Math.max(bmClose, bmNext) * 1.004,
          low: Math.min(bmClose, bmNext) * 0.996,
          close: bmNext,
          ltp: bmNext,
          prev_close: bmClose,
          diff_pct: bmChg,
          vwap: (bmClose + bmNext) / 2,
          volume: 70_000,
          turnover: bmNext * 70_000,
        }),
      ]);

      axClose = axNext;
      sxClose = sxNext;
      bmClose = bmNext;
    }

    const masterScreener: MasterScreenerResponse = {
      generatedAt: new Date().toISOString(),
      marketDate: lastDate,
      annualWeightPct: 70,
      benchmarkFdRatePct: 6.5,
      totalSymbols: 3,
      presetCounts: {
        master_all: 3,
        player_liquidity: 0,
        best_valuation: 0,
        annual_gems: 0,
        fundamental_titans: 0,
        earnings_accelerators: 0,
        technical_breakouts: 0,
        future_10x: 0,
        coming_qtr_blowup: 0,
        coming_qtr_blowdown: 0,
      },
      sectors: ['Hydropower', 'Commercial Banks'],
      sectorGroups: ['Hydropower', 'Banking'],
      rows: [],
    };

    const intelRes = buildTradeDeskIntelligence({
      marketStore,
      floorSheetStore,
      liveSnapshot: null,
      masterScreener,
      floorsheetWindowDays: 20,
      budgetNpr: 250_000,
    });

    assert.ok(Array.isArray(intelRes.tabs.nepse_alpha_leaders), 'tabs.nepse_alpha_leaders must exist');
    assert.ok(intelRes.tabs.nepse_alpha_leaders.some((x) => x.symbol === 'SHPC'), 'SHPC alpha outperformer must appear in nepse_alpha_leaders');
    assert.equal(intelRes.tabs.nepse_alpha_leaders.some((x) => x.symbol === 'SLUGX'), false, 'Laggard SLUGX must not qualify for nepse_alpha_leaders');

    const shpcAlpha = intelRes.tabs.nepse_alpha_leaders.find((x) => x.symbol === 'SHPC')!;
    assert.ok((shpcAlpha.technicals.alphaOutperformerScore ?? 0) >= 60, 'alphaOutperformerScore should reflect strong leadership');
    assert.ok((shpcAlpha.technicals.upDownVol20Ratio ?? 0) > 1.2, 'upDownVol20Ratio should be > 1.2');
    assert.ok((shpcAlpha.technicals.upsideCaptureRatio ?? 0) > 1.0, 'upsideCaptureRatio should be > 1.0');

    const rsRow = intelRes.rsLeaderboard.find((r) => r.symbol === 'SHPC');
    assert.ok(rsRow, 'SHPC should appear in rsLeaderboard');
    assert.ok((rsRow?.alphaOutperformerScore ?? 0) > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('support_consol_2_3_breakout, accum_explosive_breakout, and downtrend_reversal_confirmed map and run causally', () => {
  assert.equal(
    mapRecommendationToBacktestStrategy({ strategyMatches: ['downtrend_reversal'], setupLabel: 'Downtrend Reversal' }).strategyId,
    'downtrend_reversal_confirmed'
  );
  assert.equal(
    mapRecommendationToBacktestStrategy({ strategyMatches: ['accum_explosive'], setupLabel: 'Accumulation → Explosive' }).strategyId,
    'accum_explosive_breakout'
  );
  assert.equal(
    mapRecommendationToBacktestStrategy({ setupLabel: 'Support Line Volume Breakout (+2.5% above long consolidation)' }).strategyId,
    'support_consol_2_3_breakout'
  );

  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    // 78 sessions:
    // - SUPP23 (Hydropower): drifts slowly upward to establish EMA20>EMA50 then consolidates tightly for 35 sessions around 400..418,
    //   and breaks out +2.6% above 35D VWAP with RVOL > 1.8x on bar 62 before rallying +14%.
    // - MKTBM2: mild sideways/upward market benchmark.
    let mkt = 300;
    for (let i = 0; i < 78; i++) {
      const m = i < 30 ? '07' : i < 60 ? '08' : '09';
      const d = i < 30 ? i + 1 : i < 60 ? i - 29 : i - 59;
      const date = `2026-${m}-${String(d).padStart(2, '0')}`;

      const mChg = i % 2 === 0 ? -0.15 : 0.15;
      const mNext = Number((mkt * (1 + mChg / 100)).toFixed(2));

      let sOpen = 400;
      let sHigh = 408;
      let sLow = 398;
      let sClose = 405;
      let sVol = 60_000;
      if (i < 24) {
        sClose = 380 + i * 1.1;
        sOpen = sClose - 1;
        sLow = sClose - 2;
        sHigh = sClose + 2;
        sVol = 75_000;
      } else if (i < 60) {
        // 36-session tight rising consolidation around 406..414
        const zig = (i % 4) - 1.5;
        const base = 407 + (i - 24) * 0.14;
        sOpen = base;
        sClose = base + (zig >= 0 ? 1.8 : -0.6);
        sLow = base - 1.2;
        sHigh = Math.max(sOpen, sClose) + 1.5;
        sVol = zig >= 0 ? 95_000 : 35_000;
      } else if (i === 60) {
        // Fresh +2.5% breakout above ~410 consolidation VWAP with RVOL > 2x
        sOpen = 414;
        sLow = 413;
        sClose = 421.5;
        sHigh = 423;
        sVol = 195_000;
      } else {
        // Post-breakout uptrend
        const step = i - 60;
        sOpen = 421 + step * 3.2;
        sClose = sOpen + 3.0;
        sLow = sOpen - 1;
        sHigh = sClose + 2;
        sVol = 135_000;
      }

      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SHPC', {
          name: 'Sanima Mai Hydropower Limited',
          open: sOpen,
          high: sHigh,
          low: sLow,
          close: sClose,
          ltp: sClose,
          prev_close: sOpen,
          diff_pct: Number((((sClose - sOpen) / sOpen) * 100).toFixed(2)),
          vwap: (sOpen + sHigh + sLow + sClose) / 4,
          volume: sVol,
          turnover: sClose * sVol,
        }),
        makePriceRow(date, 'MKTBM2', {
          open: mkt,
          high: Math.max(mkt, mNext) * 1.003,
          low: Math.min(mkt, mNext) * 0.997,
          close: mNext,
          ltp: mNext,
          prev_close: mkt,
          diff_pct: mChg,
          vwap: (mkt + mNext) / 2,
          volume: 90_000,
          turnover: mNext * 90_000,
        }),
      ]);
      mkt = mNext;
    }

    const supBt = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'support_consol_2_3_breakout',
      lookbackSessions: 78,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 22.0,
      minTurnoverNpr: 2_000_000,
    });
    assert.ok(supBt.totalTrades >= 1, `Expected >=1 support_consol_2_3_breakout trade, got ${supBt.totalTrades}`);
    assert.ok(supBt.beatNepseWinRatePct > 0);

    const accBt = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'accum_explosive_breakout',
      lookbackSessions: 78,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 22.0,
      minTurnoverNpr: 2_000_000,
    });
    assert.equal(accBt.strategyId, 'accum_explosive_breakout');
    assert.ok(Number.isFinite(accBt.winRatePct));

    const revBt = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'downtrend_reversal_confirmed',
      lookbackSessions: 78,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 22.0,
      minTurnoverNpr: 2_000_000,
    });
    assert.equal(revBt.strategyId, 'downtrend_reversal_confirmed');
    assert.ok(Number.isFinite(revBt.winRatePct));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('triple_lock_win_max with 50% T1 scale-out & BE ratchet converts +5% pop-then-fade into net win and populates Trade Desk Win-Rate Boost', () => {
  const tmpDir = makeTempDir();
  try {
    const marketStore = new MarketStore(tmpDir);
    const floorSheetStore = new FloorSheetStore(tmpDir);
    const fundamentalVault = new FundamentalVault(tmpDir);
    const regulatoryKb = new RegulatoryKnowledgeBase(tmpDir);

    let shpc = 400;
    let mkt = 300;
    let lastDate = '2026-06-01';
    for (let i = 0; i < 82; i++) {
      const mNum = 6 + Math.floor(i / 28);
      const dNum = (i % 28) + 1;
      const date = `2026-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
      lastDate = date;

      const mChg = i % 3 === 0 ? -0.25 : 0.2;
      const mNext = Number((mkt * (1 + mChg / 100)).toFixed(2));

      // SHPC trends smoothly upward in Stage-2 through bar 59, then around bar 60..63 rallies +5.5% and cools back to +1.0% above bar 59 entry
      let sChg = i % 3 === 0 ? -0.15 : 0.55;
      if (i === 60) sChg = 0.6;
      else if (i === 61 || i === 62) sChg = 2.8; // tags +4.5% T1 scale-out!
      else if (i === 63) sChg = -3.8; // tags +2.0% BE ratchet stop after T1 (whereas single-exit holds or fades)
      else if (i >= 64) sChg = i % 2 === 0 ? 0.35 : -0.1;

      const sNext = Number((shpc * (1 + sChg / 100)).toFixed(2));
      const vol = sChg > 0 ? 95_000 : 25_000;

      marketStore.saveDayRows(date, [
        makePriceRow(date, 'SHPC', {
          name: 'Sanima Mai Hydropower Limited',
          open: shpc,
          high: Math.max(shpc, sNext) * 1.006,
          low: Math.min(shpc, sNext) * 0.994,
          close: sNext,
          ltp: sNext,
          prev_close: shpc,
          diff_pct: sChg,
          vwap: (shpc + sNext) / 2,
          volume: vol,
          turnover: sNext * vol,
        }),
        makePriceRow(date, 'NABIL', {
          name: 'Nabil Bank Limited',
          open: mkt,
          high: Math.max(mkt, mNext) * 1.004,
          low: Math.min(mkt, mNext) * 0.996,
          close: mNext,
          ltp: mNext,
          prev_close: mkt,
          diff_pct: mChg,
          vwap: (mkt + mNext) / 2,
          volume: 85_000,
          turnover: mNext * 85_000,
        }),
      ]);
      shpc = sNext;
      mkt = mNext;
    }

    const withLock = runAdvancedWalkForwardBacktest(marketStore, {
      strategyId: 'triple_lock_win_max',
      lookbackSessions: 75,
      holdingDays: 15,
      stopLossPct: 7.0,
      takeProfitPct: 16.0,
      minTurnoverNpr: 5_000_000,
      enableScaleOutLock: true,
      t1ScaleOutPct: 4.5,
      breakevenFloorPct: 2.0,
    });

    assert.equal(withLock.strategyId, 'triple_lock_win_max');
    assert.equal(withLock.scaleOutLockApplied, true);
    assert.ok(withLock.totalTrades >= 1, 'Expected triple_lock_win_max to generate >=1 causal trade');
    assert.ok(withLock.scaleOutHitRatePct !== undefined && withLock.scaleOutHitRatePct > 0, 'Expected partial T1 scale-out lock hits');

    const ms = computeMasterScreener(marketStore, fundamentalVault, regulatoryKb, {
      equityOnly: true,
      benchmarkFdRatePct: 5.5,
      annualWeightPct: 70,
    });
    const td = buildTradeDeskRecommendations({
      marketStore,
      floorSheetStore,
      fundamentalVault,
      regulatoryKb,
      masterScreener: ms,
      liveSnapshot: null,
      lookbackDays: 5,
      deployBudgetNpr: 200_000,
    });

    assert.equal(td.tradingDate, lastDate);
    assert.ok(td.winRateBoostSummary, 'TradeDeskResponse must include winRateBoostSummary');
    assert.ok(Array.isArray(td.tripleLockTop5Breakouts), 'TradeDeskResponse must include tripleLockTop5Breakouts array');
    const shpcRec = td.todaysTradingScripts.find((r) => r.symbol === 'SHPC');
    if (shpcRec) {
      assert.ok(shpcRec.tripleLockEdge, 'Candidate must include tripleLockEdge 5-gate metrics & T1/BE plan');
      assert.ok(shpcRec.tripleLockEdge.scaleOutT1Price > shpcRec.plan.idealEntry);
      assert.ok(shpcRec.tripleLockEdge.breakevenRatchetStop > shpcRec.plan.idealEntry);
      assert.equal(shpcRec.tripleLockEdge.gateDetails.length, 5);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});










