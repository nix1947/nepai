import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IntradayStore } from '../server/live/intradayStore.ts';
import { PaperTradingStore } from '../server/live/paperTradingStore.ts';
import { FloorSheetStore, normalizeAndValidateFloorSheetRows } from '../server/floorSheet/floorSheetStore.ts';
import { computeMasterScreener } from '../server/fundamental/masterScreenerEngine.ts';
import { FundamentalVault } from '../server/fundamental/fundamentalVault.ts';
import { RegulatoryKnowledgeBase } from '../server/fundamental/regulatoryKnowledgeBase.ts';
import { MarketStore } from '../server/marketStore.ts';
import { classifyConsolidatedBreakout } from '../server/tradeDesk/breakoutDetectionEngine.ts';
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





