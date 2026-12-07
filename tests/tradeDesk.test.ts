import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IntradayStore } from '../server/live/intradayStore.ts';
import { PaperTradingStore } from '../server/live/paperTradingStore.ts';
import { computeMasterScreener } from '../server/fundamental/masterScreenerEngine.ts';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { RegulatoryKnowledgeBase } from '../server/fundamental/regulatoryKnowledgeBase.ts';
import { MarketStore } from '../server/marketStore.ts';
import { buildTradeDeskRecommendations } from '../server/tradeDesk/tradeDeskEngine.ts';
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
    assert.equal(state.metrics.methodPerformance?.length, 6);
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
            overallScore: 75,
            verdict: 'WATCHLIST',
            lockInOverhangFlag: true,
            regulatoryStanding: 'Clean',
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
      liveSnapshot,
      masterScreener,
      lookbackDays: 20,
      deployBudgetNpr: 200_000,
      deployGoal: 'balanced',
      maxSingleStockPct: 40,
      minAvgTurnCr: 0.25,
      roundLot10: true,
    });

    assert.equal(res.marketRegime.label, 'Risk-On / Breakout Favorable');
    assert.ok(res.todaysTradingScripts.length >= 2);
    // Excluded lock-in overhang and +10% upper-circuit lock
    assert.equal(res.todaysTradingScripts.some((s) => s.symbol === 'BADLOCK'), false);
    assert.equal(res.todaysTradingScripts.some((s) => s.symbol === 'CIRCUIT10'), false);

    const sahas = res.todaysTradingScripts.find((s) => s.symbol === 'SAHAS');
    assert.ok(sahas);
    assert.equal(sahas.historyN.breakoutCleared, true);
    assert.ok(sahas.live.rvolN >= 2.0);
    assert.ok(sahas.confluenceScore >= 60);
    assert.ok((sahas.plan.netRr ?? 0) >= 1.5);
    assert.ok(sahas.plan.stopLoss < sahas.plan.idealEntry);
    assert.ok(sahas.plan.target1 > sahas.plan.idealEntry);

    assert.ok(res.smartDeployerBasket.length >= 2);
    assert.ok(res.deployerSummary.expectedBasketProfitT1Npr > 0);
    assert.ok(res.deployerSummary.maxBasketRiskSlNpr > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
