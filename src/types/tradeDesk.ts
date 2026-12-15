export type TradeDeskMethodId =
  | 'breakout_momentum'
  | 'concentrated_volume'
  | 'smart_deployer'
  | 'fundamental_breakout'
  | 'pullback_vwap'
  | 'qtr_blowup_live'
  | 'manual';

export const TRADE_DESK_METHOD_LABELS: Record<TradeDeskMethodId, string> = {
  breakout_momentum: 'Volume Breakout & Momentum',
  concentrated_volume: 'Concentrated Volume Accumulation',
  smart_deployer: 'Smart Capital Deployer',
  fundamental_breakout: 'Undervalued + Breakout Gem',
  pullback_vwap: 'Uptrend VWAP / EMA Pullback',
  qtr_blowup_live: 'Qtr Blow-Up + Live Flow',
  manual: 'Manual / Custom Plan',
};

export type StrategyScannerId =
  | 'accum_explosive'
  | 'downtrend_reversal'
  | 'momentum_trading'
  | 'positional_trading'
  | 'price_action_trading'
  | 'swing_trading'
  | 'todays_hc_price_action'
  | 'concentrated_price_action'
  | 'concentrated_positional'
  | 'concentrated_swing';

export const STRATEGY_SCANNER_META: Record<
  StrategyScannerId,
  { label: string; shortLabel: string; description: string; isConcentrated: boolean; defaultHoldPeriod: string }
> = {
  accum_explosive: {
    label: 'Accumulation → Explosive Breakout',
    shortLabel: 'Accum → Explosive',
    description: 'Long-term sideways accumulation boxes with gradually rising support, repeated bullish green candles, increasing buying pressure, and volume expansion catching pre-surge coils.',
    isConcentrated: false,
    defaultHoldPeriod: '3–10 Weeks',
  },
  downtrend_reversal: {
    label: 'Downtrend → Bullish Reversal',
    shortLabel: 'Downtrend Reversal',
    description: 'Prolonged downtrends forming a stable bottom, developing volume-supported green accumulation clusters, higher lows, and early neckline breakout curls.',
    isConcentrated: false,
    defaultHoldPeriod: '3–10 Weeks',
  },
  momentum_trading: {
    label: 'Momentum Trading',
    shortLabel: 'Momentum',
    description: 'High RVOL, VWAP thrust, accelerating daily turnover, and near/above N-day highs.',
    isConcentrated: false,
    defaultHoldPeriod: '2–7 Sessions',
  },
  positional_trading: {
    label: 'Positional Trading',
    shortLabel: 'Positional',
    description: 'EMA-aligned higher-low structure with multi-session Floor Sheet Net Accumulation and strong fundamentals.',
    isConcentrated: false,
    defaultHoldPeriod: '3–8 Weeks',
  },
  price_action_trading: {
    label: 'Price Action Trading',
    shortLabel: 'Price Action',
    description: 'Algorithmic CHoCH/BOS breaks, S/R flips, breakout-retests, DBR/RBR demand bounces, and bullish candlestick triggers.',
    isConcentrated: false,
    defaultHoldPeriod: '4–12 Sessions',
  },
  swing_trading: {
    label: 'Swing Trading',
    shortLabel: 'Swing',
    description: 'Pullbacks to EMA20/FS-VWAP or support demand zones with clean net Risk:Reward >= 2.0R.',
    isConcentrated: false,
    defaultHoldPeriod: '5–15 Sessions',
  },
  todays_hc_price_action: {
    label: "Today's High-Conviction Price Action",
    shortLabel: "Today's HC PA",
    description: 'Today’s highest-scoring live tape + algorithmic price action & classical volume breakout convergences.',
    isConcentrated: false,
    defaultHoldPeriod: '2–10 Sessions',
  },
  concentrated_price_action: {
    label: 'Concentrated Price Action Trading',
    shortLabel: 'Conc. PA (3–5)',
    description: 'Top 3–5 highest-conviction algorithmic price-action + support/retest setups sized with concentrated conviction.',
    isConcentrated: true,
    defaultHoldPeriod: '5–14 Sessions',
  },
  concentrated_positional: {
    label: 'Concentrated Positional Trading',
    shortLabel: 'Conc. Positional (3–5)',
    description: 'Top 3–5 multi-week positional leaders combining index alignment, accumulation, and fundamental margin of safety.',
    isConcentrated: true,
    defaultHoldPeriod: '3–8 Weeks',
  },
  concentrated_swing: {
    label: 'Concentrated Swing Trading',
    shortLabel: 'Conc. Swing (3–5)',
    description: 'Top 3–5 swing setups breaking support/consolidation bases or retesting fresh demand zones with R:R focus.',
    isConcentrated: true,
    defaultHoldPeriod: '5–15 Sessions',
  },
};

export type DeployGoalMode =
  | 'balanced'
  | 'breakout_momentum'
  | 'undervalued'
  | 'blowup_qtr'
  | 'fd_yield';

export type PositionalAlgoPresetId =
  | 'adaptive_pro'
  | 'consolidated_2_3'
  | 'stage2_momentum_trend'
  | 'stealth_smart_money'
  | 'vwap_ema_pullback'
  | 'custom';

export type PositionalStopStyle = 'support_swing' | 'tight_atr' | 'trailing_ema';

export type PositionalTrendPlaybookTag =
  | 'Stage-2 Trend Leader'
  | 'Tight 2–3% Breakout'
  | 'Smart-Money Stealth Coil'
  | 'Uptrend VWAP Pullback'
  | 'Catalyst Trend Alpha'
  | 'Custom Strategy Match';

export interface CustomPositionalAlgoConfig {
  presetId: PositionalAlgoPresetId;
  minRvol: number;
  maxConsolidationRangePct: number;
  nDayMoveMinPct: number;
  nDayMoveMaxPct: number;
  minNetRr: number;
  requireAboveEma20: boolean;
  requireEmaAligned: boolean;
  requireLeadingOrNeutralSector: boolean;
  requireFloorSheetAccum: boolean;
  avoidOverboughtRsi72: boolean;
  stopStyle: PositionalStopStyle;
  targetRrMultiplier: number;
  weights: {
    trendStructure: number;
    volumeBreakout: number;
    smartMoneyFlow: number;
    sectorTailwind: number;
    priceActionPullback: number;
    fundamentalSafety: number;
  };
}

export const DEFAULT_CUSTOM_POSITIONAL_ALGO: CustomPositionalAlgoConfig = {
  presetId: 'adaptive_pro',
  minRvol: 1.15,
  maxConsolidationRangePct: 16,
  nDayMoveMinPct: -1.0,
  nDayMoveMaxPct: 12.0,
  minNetRr: 1.7,
  requireAboveEma20: true,
  requireEmaAligned: false,
  requireLeadingOrNeutralSector: true,
  requireFloorSheetAccum: false,
  avoidOverboughtRsi72: true,
  stopStyle: 'support_swing',
  targetRrMultiplier: 2.85,
  weights: {
    trendStructure: 24,
    volumeBreakout: 22,
    smartMoneyFlow: 20,
    sectorTailwind: 14,
    priceActionPullback: 12,
    fundamentalSafety: 8,
  },
};

export interface MarketGateSummary {
  nepseIndexValue: number | null;
  nepseIndexChangePct: number | null;
  nepseIndexTrend: 'Bullish Expansion' | 'Uptrend / Constructive' | 'Sideways / Selective' | 'Bearish / Distribution';
  advancers: number;
  decliners: number;
  unchanged: number;
  breadthRatioPct: number;
  dailyMarketTurnoverCr: number;
  avg5dMarketTurnoverCr: number | null;
  avgNdMarketTurnoverCr: number | null;
  turnoverVs5dPct: number | null;
  turnoverVsNdPct: number | null;
  netFlowTiltPct: number | null;
  liquidityRegime: 'Expanding High Liquidity' | 'Healthy Balanced Liquidity' | 'Thin / Contracting Liquidity';
  leadingSectors: Array<{
    sector: string;
    avgChangePct: number;
    turnoverSharePct: number;
    rotationPhase: string;
  }>;
  laggingSectors: Array<{
    sector: string;
    avgChangePct: number;
    turnoverSharePct: number;
    rotationPhase: string;
  }>;
  gateStatus: 'RISK_ON_OPEN' | 'SELECTIVE_CAUTION' | 'DEFENSIVE_HALT';
  maxAllowedConfidencePct: number;
  gateSummary: string;
  gateReasons: string[];
}

export interface ClassicalVolumeBreakoutRead {
  triggered: boolean;
  patternKind:
    | 'Support Zone Breakout'
    | 'Accumulation Base Breakout'
    | 'Consolidation Coil Breakout'
    | 'None';
  supportOrBaseLevel: number | null;
  consolidationRangePct: number | null;
  breakoutAbovePct: number | null;
  rvolConfirmed: boolean;
  turnoverConfirmed: boolean;
  score: number; // 0..100
  summary: string;
}

export interface PriceActionSetupRead {
  structureTrend: 'Bullish' | 'Bearish' | 'Ranging';
  lastBreak: 'BOS' | 'CHoCH' | 'MSS' | null;
  lastBreakDirection: 'bullish' | 'bearish' | null;
  candlePattern: string | null;
  patternBias: 'bullish' | 'bearish' | 'neutral' | null;
  srZoneKind: 'Support' | 'Resistance' | 'Flip' | null;
  srLevel: number | null;
  srDistPct: number | null;
  demandZone: {
    low: number;
    high: number;
    freshness: 'Fresh' | 'Tested' | 'Mitigated';
    pattern: 'DBR' | 'RBR' | 'DBD' | 'RBD';
    distPct: number;
  } | null;
  supplyZone: {
    low: number;
    high: number;
    freshness: 'Fresh' | 'Tested' | 'Mitigated';
    pattern: 'DBR' | 'RBR' | 'DBD' | 'RBD';
    distPct: number;
  } | null;
  isBreakoutRetest: boolean;
  isDemandZoneBounce: boolean;
  isTrendReversal: boolean;
  vsaSignal: string | null;
  score: number; // 0..100
  summary: string;
}

export type PortfolioHoldingAction = 'HOLD' | 'BUY MORE' | 'PARTIAL SELL' | 'EXIT';

export type BullishPatternCategory = 'accum_explosive' | 'downtrend_reversal';

export type BullishPatternStage =
  | 'Pre-Surge Coil'
  | 'Early Ignition'
  | 'Breakout Confirmation'
  | 'Extended';

export interface BullishPatternScoreBreakdown {
  accumulationQuality: number; // 0..100
  volumeStrength: number; // 0..100
  priceStructure: number; // 0..100
  breakoutPotential: number; // 0..100
  riskRewardScore: number; // 0..100
  compositeScore: number; // 0..100
}

export interface BullishPatternMiniChartBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BullishPatternMiniChartData {
  bars: BullishPatternMiniChartBar[];
  supportStartPrice: number;
  supportEndPrice: number;
  confirmLevel: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  troughIdx: number | null;
  peakIdx: number | null;
}

export interface BullishPatternCandidateRead {
  category: BullishPatternCategory;
  patternTitle: string;
  stage: BullishPatternStage;
  isPreSurge: boolean;
  isTriggered: boolean;
  entryZoneLow: number;
  entryZoneHigh: number;
  idealEntry: number;
  breakoutConfirmLevel: number;
  distToConfirmPct: number;
  supportLevel: number;
  stopLoss: number;
  target1: number;
  target2: number;
  netRr: number;
  baseDays: number;
  baseRangePct: number;
  priorPeakPrice: number | null;
  troughLowPrice: number | null;
  drawdownFromPeakPct: number | null;
  reboundFromTroughPct: number | null;
  supportSlopePct: number;
  greenCandleRatioPct: number;
  upDownVolRatio: number;
  recentVolExpansionRatio: number;
  higherLowsCount: number;
  scores: BullishPatternScoreBreakdown;
  highlights: string[];
  miniChart: BullishPatternMiniChartData;
}

export interface BullishPatternScanSummary {
  primaryPattern: BullishPatternCategory | null;
  accumExplosive: BullishPatternCandidateRead | null;
  downtrendReversal: BullishPatternCandidateRead | null;
}

export interface PortfolioHoldingEvaluation {
  symbol: string;
  sourceType: 'holding' | 'paper';
  shares: number;
  entryPrice: number;
  ltp: number;
  netPnlPct: number;
  action: PortfolioHoldingAction;
  confidencePct: number;
  indexTrendAlignment: 'Aligned Bullish' | 'Neutral / Selective' | 'Counter-Trend Risk';
  sectorRotationNote: string;
  technicalVerdict: string;
  suggestedActionNote: string;
  suggestedStopLoss: number | null;
  suggestedTarget: number | null;
  matchedPattern?: BullishPatternCandidateRead | null;
  reasons: string[];
}

export interface TradeDeskPillarBreakdown {
  liveMomentumPts: number; // 0..25
  breakoutVolumePts: number; // 0..25
  technicalPts: number; // 0..25
  fundamentalPts: number; // 0..25
}

export type TradingStyleTag = 'POSITION' | 'MOMENTUM' | 'BOTH';

export interface TrendDailyBar {
  date: string;
  close: number;
  changePct: number;
  turnoverCr: number;
  fsVwap: number | null;
  netFlowCr: number | null;
}

export interface MultiHorizonTrendMetrics {
  windowDays: number;
  tradingStyle: TradingStyleTag;
  trendArchetype:
    | 'Dual Position + Momentum'
    | 'Momentum Ignition'
    | 'Stealth Accumulation'
    | 'Incremental Climb'
    | 'Momentum Dump'
    | 'Positional Distribution'
    | 'Trend Reversal';
  windowReturnPct: number | null;
  ret1dPct: number | null;
  ret2dPct: number | null;
  ret3dPct: number | null;
  ret5dPct: number | null;
  ret7dPct: number | null;
  priceUpStreak: number;
  priceDownStreak: number;
  higherHighsCount: number;
  higherLowsCount: number;
  turnoverIncrementalStreak: number;
  turnoverTrendPct: number | null; // % acceleration vs prior half/baseline
  avgWindowTurnoverCr: number;
  floorSheetVwap1d: number | null;
  floorSheetVwapWindow: number | null;
  effectiveVwap: number | null;
  vwapSource: 'FloorSheet_ND' | 'FloorSheet_1D' | 'Live_Session' | 'None';
  vwapSpreadPct: number | null;
  windowNetAccCr: number | null;
  windowAvgNas: number | null;
  windowAvgDrs: number | null;
  dailyBars: TrendDailyBar[];
}

export interface TopBuyerBrokerRef {
  brokerId: string;
  sharePct: number;
  avgRate: number;
  netValueCr: number;
}

export interface ProfitScaleOutPlan {
  t1Shares: number;
  t2Shares: number;
  runnerShares: number;
  t1LockedNetProfitNpr: number;
  t2NetProfitNpr: number;
  totalScaledProfitAtT2Npr: number;
  trailingStopPrice: number;
  breakevenMoveNote: string;
}

export interface TradeProfitEdge {
  breakevenExitPrice: number;
  feeHurdlePct: number;
  netT1Pct: number;
  netT2Pct: number;
  profitEfficiencyScore: number; // 0..100 composite of net R:R, fee hurdle, VWAP entry, broker & MOS edge
  scaleOut: ProfitScaleOutPlan;
  topBuyerBrokers: TopBuyerBrokerRef[];
}

export interface ProfitLockAdvisory {
  symbol: string;
  sourceType: 'paper' | 'holding';
  paperPositionId: string | null;
  shares: number;
  entryPrice: number;
  breakevenPrice: number;
  ltp: number;
  currentStopLoss: number | null;
  suggestedTrailingStop: number;
  lockedProfitAtTrailNpr: number;
  lockedGainPct: number;
  unrealizedNetPnlNpr: number;
  unrealizedNetPnlPct: number;
  stance: 'RIDE & TRAIL' | 'BOOK 50% + TRAIL' | 'TIGHTEN STOP';
  nas: number | null;
  cai: number | null;
  cdi: number | null;
  windowNetAccCr: number | null;
  rationale: string;
}

export interface TradeDeskRecommendation {
  symbol: string;
  companyName: string;
  sector: string;
  methodId: TradeDeskMethodId;
  methodLabel: string;
  setupLabel: string;
  confluenceScore: number; // 0..100
  confidencePct: number; // Strict market-gated calibrated confidence 0..100 (>=90 requires true alignment)
  expectedHoldingPeriod: string;
  pillars: TradeDeskPillarBreakdown;
  live: {
    ltp: number;
    prevClose: number;
    changePct: number;
    open: number;
    high: number;
    low: number;
    volume: number;
    turnoverCr: number;
    transactions: number;
    vwap: number | null;
    vwapSpreadPct: number | null;
    closePosPct: number;
    rvolN: number;
    rtoN: number;
    rvol1d: number;
    compositeOpportunityScore: number;
    directionalPressureScore: number;
    breakoutStage: string;
    nearCircuitLock: boolean;
    distToUpperCircuitPct: number;
    divergenceType: string;
  };
  historyN: {
    lookbackDays: number;
    samples: number;
    nDayRefPrice: number | null;
    nDayMovePct: number | null;
    prevNDayHigh: number | null;
    prevNDayLow: number | null;
    avgNDayTurnoverCr: number;
    returnNDaysPct: number | null;
    upDaysCount: number;
    winDayPct: number | null;
    breakoutCleared: boolean;
    distToNHighPct: number | null;
    vcpTightnessNote: string | null;
    consolidationAvgPrice?: number | null;
    consolidationAvgDaysUsed?: number;
    nDaySupportAvgPrice?: number | null;
    week52Low?: number | null;
    week52High?: number | null;
    week52PositionPct?: number | null;
  };
  technical: {
    rsi14: number | null;
    macdHist: number | null;
    ema20: number | null;
    ema50: number | null;
    atr14: number | null;
    atrPct: number | null;
    aboveEma20: boolean;
    emaAligned: boolean;
    nearestSupport: number | null;
    nearestResistance: number | null;
    trendState: string;
  };
  fundamental: {
    hasData: boolean;
    masterScore: number;
    overallScore: number;
    verdict: string;
    marginOfSafetyPct: number | null;
    compositeFairValue: number | null;
    pe: number | null;
    roePct: number | null;
    epsYoyPct: number | null;
    epsVsQ4Avg3yPct: number | null;
    fdSpreadPct: number | null;
    comingQuarterDirection: string;
    comingQuarterScore: number | null;
    creditRatingLabel: string | null;
    lockInOverhangFlag: boolean;
    regulatoryStanding: string;
    fundamentalStrong?: boolean;
    fundamentalStrongReason?: string;
  };
  floorSheetEdge: {
    nas: number | null;
    bsi: number | null;
    netTop5FlowCr: number | null;
    tradingDate: string | null;
    topAccumPctOfPaidUp?: number | null;
    topAccumPctOfFloat?: number | null;
    leadAccumBrokerId?: string | null;
    leadAccumBrokerPctOfFloat?: number | null;
    brokerAccumTotalShares?: number | null;
  };
  classicalVolumeBreakout?: ClassicalVolumeBreakoutRead;
  priceAction?: PriceActionSetupRead;
  bullishPatterns?: BullishPatternScanSummary;
  freshBreakoutEdge?: {
    winProbabilityScore: number;
    nDayRefPrice: number | null;
    nDayMovePct: number | null;
    brokerAccumPrice: number | null;
    brokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | 'Consolidation VWAP' | null;
    distFromAccumPct: number | null;
    topAccumBrokersNote: string | null;
    consolidationDaysUsed: number;
    consolidationRangePct: number | null;
    isConsolidated: boolean;
    isVolumeBreakout: boolean;
    isFresh2To3PctMove: boolean;
    isAccum2To3PctZone: boolean;
    isLargeBrokerAccum: boolean;
    isLeadingSector: boolean;
    rsVsNepse20dPct?: number | null;
    upDownVol20Ratio?: number | null;
    upsideCaptureRatio?: number | null;
    consol35RangePct?: number | null;
    distFromConsol35AvgPct?: number | null;
    isSupportLineBreakout?: boolean;
    supportLinePrice?: number | null;
    supportLineSource?: 'S/R Support' | 'Demand Zone' | 'S/R Flip' | 'EMA20/Base Support' | null;
    distFromSupportPct?: number | null;
    setupArchetype?:
      | 'Bottom Base + Support Breakout'
      | 'Bottom Base Trend Start'
      | 'Consolidation + Support Breakout'
      | 'Support Line Volume Breakout'
      | 'Consolidation Volume Breakout'
      | null;
    isBottomBaseBreakout?: boolean;
    isTrendStart?: boolean;
    bottomBreakoutScore?: number;
    macroPositionPct?: number | null;
    baseFloorPrice?: number | null;
    baseCeilingPrice?: number | null;
    baseBoxRangePct?: number | null;
    volClusterSurgeRatio?: number | null;
    volumeClusterDays?: number;
    bottomPhaseLabel?:
      | 'Bottom Base Trend Start'
      | 'Support Re-Accumulation Breakout'
      | 'Higher-Low Stage-2 Ignition'
      | null;
    sweetSpotBand: 'EXACT_2_3_PCT' | 'NEAR_1_5_4_PCT' | 'OUTSIDE_RANGE';
    top3BrokersAvgBuyPrice?: number | null;
    top3SupportBuyAvgPrice?: number | null;
    top3BrokerSpreadPct?: number | null;
    top3AccumBrokers?: Array<{
      brokerId: string;
      avgBuyRate: number;
      netValueCr: number;
      sharePct: number;
      pctOfFloat: number | null;
    }>;
    edgeReasons: string[];
  };
  tripleLockEdge?: {
    qualified: boolean;
    passedGates: number;
    score: number;
    stage2UptrendOk: boolean;
    leadingSectorOk: boolean;
    rsAndVolumeOk: boolean;
    quietCoilOk: boolean;
    cleanRiskOk: boolean;
    avgTurn20Cr: number;
    avgAbsMove20Pct: number;
    rs20Pct: number | null;
    rs5Pct: number | null;
    sectorRs20Pct: number | null;
    upDownVol20Ratio: number | null;
    upsideCaptureRatio: number | null;
    scaleOutT1Price: number;
    scaleOutT1NetPct: number;
    breakevenRatchetStop: number;
    breakevenProtectedGainPct: number;
    t2RunnerPrice: number;
    gateDetails: string[];
  };
  sectorAlignmentTag?: 'Leading Sector' | 'Neutral Sector' | 'Lagging Sector';
  positionalAlgoScore?: number;
  positionalPlaybookTag?: PositionalTrendPlaybookTag;
  matchedAlgoCriteria?: string[];
  strategyMatches?: StrategyScannerId[];
  trendSignals?: MultiHorizonTrendMetrics;
  profitEdge?: TradeProfitEdge;
  phase2?: {
    cai: number;
    cdi: number;
    breakoutReadiness: number;
    dumpProbability: number;
    supplyAbsorption: number;
    accumStreak: number;
    distStreak: number;
    earlyBreakoutStage: string;
    dumpAlertSeverity: string | null;
  };
  phase5Intel?: {
    bullFactsCount: number;
    bearFactsCount: number;
    positiveNewsCount: number;
    negativeNewsCount: number;
    headlineNote: string | null;
    corporateActionNote: string | null;
  };
  decisionDashboard?: StockDecisionDashboard;
  plan: {
    entryZoneLow: number;
    entryZoneHigh: number;
    idealEntry: number;
    stopLoss: number;
    target1: number;
    target2: number;
    netRr: number | null;
    suggestedShares: number;
    allocatedCapitalNpr: number;
    buyFeeNpr: number;
    weightPct: number;
    expectedProfitAtT1Npr: number;
    maxRiskAtSlNpr: number;
  };
  reasons: string[];
  riskNotes: string[];
}

export interface DecisionDashboardBrokerRow {
  brokerId: string;
  totalVolumeShares: number;
  totalValueCr: number;
  buyQty: number;
  sellQty: number;
  netQty: number;
  buyValueCr: number;
  sellValueCr: number;
  netValueCr: number;
  avgBuyRate: number;
  avgSellRate: number;
  buyDays: number;
  sellDays: number;
  netBuyDays: number;
  shareOfTotalVolPct: number;
  pctOfFloatedShares: number | null;
  stance: 'Accumulating' | 'Distributing' | 'Two-Way';
}

export interface DecisionDashboardHistoricalEpsRow {
  fiscalYear: string;
  periodLabel: string;
  basis: 'Audited Annual' | 'Q4 Full-Year' | 'Latest FY Quarter';
  publicationDate: string | null;
  eps: number | null;
  netProfitCr: number | null;
  bvps: number | null;
  roePct: number | null;
}

export interface DecisionDashboardDividendRow {
  fiscalYear: string;
  bonusPct: number;
  cashPct: number;
  totalPct: number;
  bookClosureDate: string | null;
  dividendYieldAtLtpPct: number | null;
  headline: string;
  source: string;
}

export interface IndustryBenchmarkPeerMetrics {
  symbol: string;
  companyName: string;
  ltp: number | null;
  compositeScore: number;
  eps: number | null;
  pe: number | null;
  pb: number | null;
  peg: number | null;
  roePct: number | null;
  netMarginPct: number | null;
  latestDividendYieldPct: number | null;
  expectedDividendPct: number | null;
  fairValue: number | null;
  upsideToFairValuePct: number | null;
  asOfPeriod: string | null;
}

export interface StockDecisionDashboard {
  asOfMarketDate: string;
  volumeBrokerAnalysis: {
    lookbackDays: number;
    sessionsUsed: number;
    dateRangeLabel: string | null;
    dataSourceMode: 'Full Contract Ledger' | 'Daily Top-5 Summary Fallback' | 'Market EOD Only';
    totalVolumeShares: number;
    totalTurnoverCr: number;
    avgDailyVolumeShares: number;
    avgDailyTurnoverCr: number;
    netAccumulatedShares: number;
    netAccumulatedCr: number;
    top3BuyerSharePct: number | null;
    top3SellerSharePct: number | null;
    avgNas: number | null;
    avgDrs: number | null;
    netFlowTrend:
      | 'Strong Net Accumulation'
      | 'Moderate Accumulation'
      | 'Balanced Two-Way'
      | 'Moderate Distribution'
      | 'Heavy Distribution'
      | 'Insufficient Floorsheet Data';
    trendSummary: string;
    activeBrokersCount: number;
    brokers: DecisionDashboardBrokerRow[];
  };
  fundamentalPerformance: {
    hasFinancialData: boolean;
    asOfPeriod: string | null;
    publicationDate: string | null;
    dataSource: string | null;
    isTrailingAnnualized: boolean;
    epsTtm: number | null;
    epsLatestQuarter: number | null;
    epsLatestQuarterLabel: string | null;
    peRatio: number | null;
    peLatestQuarter: number | null;
    pbRatio: number | null;
    bvps: number | null;
    pegRatio: number | null;
    pegGrowthBasisPct: number | null;
    pegBasisNote: string;
    roePct: number | null;
    roaPct: number | null;
    netMarginPct: number | null;
    latestQuarterYoY: {
      currentPeriod: string | null;
      priorPeriod: string | null;
      publicationDate: string | null;
      epsCurrent: number | null;
      epsPrior: number | null;
      epsGrowthPct: number | null;
      netProfitCurrentCr: number | null;
      netProfitPriorCr: number | null;
      netProfitGrowthPct: number | null;
      revenueCurrentCr: number | null;
      revenuePriorCr: number | null;
      revenueGrowthPct: number | null;
      roeCurrentPct: number | null;
      roePriorPct: number | null;
      roeDeltaPp: number | null;
    } | null;
    historicalEps3Y: DecisionDashboardHistoricalEpsRow[];
    dividendHistory3Y: DecisionDashboardDividendRow[];
    latestDividendYieldPct: number | null;
    industryAverage: {
      sector: string;
      companyCount: number;
      companiesWithFundamentals: number;
      avgEps: number | null;
      avgPe: number | null;
      avgPb: number | null;
      avgPeg: number | null;
      avgRoePct: number | null;
      avgNetMarginPct: number | null;
      avgDividendYieldPct: number | null;
    };
  };
  industryBenchmark: {
    sector: string;
    scopeLabel: string;
    rank: number | null;
    totalCompanies: number;
    rankedCompaniesCount: number;
    percentileRank: number | null;
    selected: IndustryBenchmarkPeerMetrics;
    topCompany: IndustryBenchmarkPeerMetrics | null;
    bottomCompany: IndustryBenchmarkPeerMetrics | null;
  };
  valuationInsights: {
    asOfDate: string;
    ltp: number;
    deepValue: number | null;
    deepValueBasis: string | null;
    fairValue: number | null;
    fairValueBasis: string | null;
    upsideToFairValuePct: number | null;
    upsideToDeepValuePct: number | null;
    valuationStatus: 'Undervalued' | 'Fairly Valued' | 'Overvalued' | 'Insufficient Data';
    insufficiencyReason: string | null;
    expectedDividend: {
      expectedTotalPct: number | null;
      expectedCashPct: number | null;
      expectedBonusPct: number | null;
      estimatedYieldAtLtpPct: number | null;
      payoutRatioBasisPct: number | null;
      earningsCoverageRatio: number | null;
      confidence: 'High' | 'Moderate' | 'Low' | 'Insufficient Data';
      basisNote: string;
      insufficientReason: string | null;
    };
    peerValuationComparison: {
      vsTopExpectedDividendDiffPct: number | null;
      vsBottomExpectedDividendDiffPct: number | null;
      vsTopFairUpsideDiffPpp: number | null;
      vsBottomFairUpsideDiffPpp: number | null;
      vsIndustryPePctDiff: number | null;
      vsIndustryPbPctDiff: number | null;
      summaryNote: string;
    };
  };
  decisionIntelligence: {
    keyInsight: string;
    valuationVerdict: 'Undervalued' | 'Fairly Valued' | 'Overvalued' | 'Insufficient Data';
    positiveSignals: string[];
    negativeSignals: string[];
    riskFlags: Array<{
      code: string;
      severity: 'high' | 'medium';
      label: string;
      detail: string;
    }>;
    dataCompletenessPct: number;
    dataCaveats: string[];
  };
  backtestCheck?: CardBacktestCheck;
}

export interface BacktestTradeLogItem {
  symbol: string;
  entryDate: string;
  exitDate: string;
  holdingDays: number;
  entryPrice: number;
  exitPrice: number;
  netReturnPct: number;
  nepseReturnPct: number;
  alphaVsNepsePct: number;
  beatNepse: boolean;
  hugeMarginBeat: boolean;
  netPnlNpr: number;
  outcome: 'Win' | 'Loss';
  exitReason: string;
}

export interface StrategyBacktestSummary {
  strategyId: string;
  strategyName: string;
  mappedFromLabel: string;
  evaluatedFrom: string;
  evaluatedTo: string;
  sessionsEvaluated: number;
  totalTrades: number;
  winsCount: number;
  lossesCount: number;
  winRatePct: number;
  beatNepseWinRatePct: number;
  hugeMarginBeatRatePct: number;
  avgWinPct: number;
  avgLossPct: number;
  avgNetReturnPct: number;
  avgAlphaVsNepsePct: number;
  benchmarkAvgReturnPct: number;
  profitFactor: number | null;
  totalNetReturnPct: number;
  maxDrawdownPct: number;
  falseBreakoutRatePct: number;
  stopLossHitRatePct: number;
  targetHitRatePct: number;
  outOfSampleWinRatePct: number;
  outOfSampleAvgReturnPct: number;
  outOfSampleBeatNepseWinRatePct: number;
  outOfSampleAvgAlphaVsNepsePct: number;
  uptrendWindowStats: {
    trades: number;
    rawWinRatePct: number;
    beatNepseWinRatePct: number;
    hugeMarginBeatRatePct: number;
    avgNetReturnPct: number;
    avgBenchmarkReturnPct: number;
    avgAlphaVsNepsePct: number;
  };
  regimeBreakdown: Array<{
    regime: 'Bullish' | 'Sideways' | 'Bearish';
    trades: number;
    winsCount: number;
    lossesCount: number;
    winRatePct: number;
    beatNepseWinRatePct: number;
    avgNetReturnPct: number;
    avgAlphaVsNepsePct: number;
  }>;
  caveats: string[];
}

export interface SymbolBacktestSummary {
  symbol: string;
  strategyId: string;
  strategyName: string;
  evaluatedFrom: string;
  evaluatedTo: string;
  sessionsEvaluated: number;
  stopLossPctUsed: number;
  takeProfitPctUsed: number;
  holdingDaysUsed: number;
  totalTrades: number;
  winsCount: number;
  lossesCount: number;
  winRatePct: number;
  beatNepseWinRatePct: number;
  hugeMarginBeatRatePct: number;
  avgWinPct: number;
  avgLossPct: number;
  avgNetReturnPct: number;
  avgAlphaVsNepsePct: number;
  benchmarkAvgReturnPct: number;
  totalNetReturnPct: number;
  profitFactor: number | null;
  bestTradePct: number | null;
  worstTradePct: number | null;
  avgHoldingDays: number;
  uptrendWindowStats?: StrategyBacktestSummary['uptrendWindowStats'];
  recentTrades: BacktestTradeLogItem[];
  note: string;
}

export interface CardBacktestCheck {
  verdict: 'Strong Historical Edge' | 'Moderate Historical Edge' | 'Weak Historical Edge' | 'Insufficient Sample';
  verdictNote: string;
  strategyBacktest: StrategyBacktestSummary;
  symbolBacktest: SymbolBacktestSummary;
}

export interface TradeDeskSellItem {
  symbol: string;
  companyName: string;
  sector: string;
  sellScore: number; // 0..100 urgency
  actionLabel: 'STRONG SELL / EXIT' | 'PROFIT BOOK / TRIM' | 'DISTRIBUTION WARNING';
  isUserHolding: boolean;
  isPaperOpen: boolean;
  heldShares: number | null;
  heldAvgPrice: number | null;
  paperPositionId: string | null;
  live: {
    ltp: number;
    changePct: number;
    turnoverCr: number;
    rvolN: number;
    closePosPct: number;
    vwapSpreadPct: number | null;
    divergenceType: string;
    directionalPressureScore: number;
  };
  technical: {
    rsi14: number | null;
    ema20: number | null;
    aboveEma20: boolean;
    returnNDaysPct: number | null;
  };
  floorSheetPhase2: {
    nas: number | null;
    drs: number | null;
    bsi: number | null;
    cai: number | null;
    cdi: number | null;
    dumpProbability: number | null;
    distStreak: number;
    dumpAlertSeverity: string | null;
  };
  trendSignals?: MultiHorizonTrendMetrics;
  fundamentalRisk: {
    verdict: string;
    marginOfSafetyPct: number | null;
    comingQuarterDirection: string;
    lockInOverhangFlag: boolean;
    regulatoryStanding: string;
  };
  phase5BearishNote: string | null;
  exitPlan: {
    idealExitZoneLow: number;
    idealExitZoneHigh: number;
    hardExitTrigger: number;
    estimatedNetPnlPct: number | null;
  };
  sellReasons: string[];
}

export interface MethodPerformanceRow {
  methodId: TradeDeskMethodId;
  methodLabel: string;
  totalTrades: number;
  openCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  realizedPnlNpr: number;
  unrealizedPnlNpr: number;
  netTotalPnlNpr: number;
  avgNetReturnPct: number | null;
  profitFactor: number | null;
  avgRMultiple: number | null;
  expectancyNpr: number | null;
  bestSymbol: string | null;
  bestPnlNpr: number | null;
  worstSymbol: string | null;
  worstPnlNpr: number | null;
}

export interface TradeDeskResponse {
  generatedAt: string;
  tradingDate: string;
  dataMode: string;
  lookbackDays: number;
  deployBudgetNpr: number;
  deployGoal: DeployGoalMode;
  marketRegime: {
    label: 'Risk-On / Breakout Favorable' | 'Selective Rotation' | 'Defensive / Capital Preservation';
    nepseIndexValue: number | null;
    nepseChangePct: number | null;
    advancers: number;
    decliners: number;
    unchanged: number;
    totalTurnoverCr: number;
    topSectors: Array<{
      sector: string;
      avgChangePct: number;
      turnoverSharePct: number;
      rotationPhase: string;
    }>;
  };
  marketGate?: MarketGateSummary;
  trendOverview: {
    lookbackDays: number;
    floorSheetSessionsUsed: number;
    floorSheetDatesUsed: string[];
    momentumBuyCount: number;
    positionBuyCount: number;
    bothBuyCount: number;
    stealthAccumCount: number;
    momentumSellCount: number;
    positionSellCount: number;
    bothSellCount: number;
  };
  highConviction90Plus?: TradeDeskRecommendation[];
  noHighConvictionReason?: string | null;
  todaysTradingScripts: TradeDeskRecommendation[];
  concentratedVolumeBuys: TradeDeskRecommendation[];
  concentratedSummary: {
    totalAllocatedNpr: number;
    cashReserveNpr: number;
    stockCount: number;
    avgConfluenceScore: number;
    avgRvolN: number;
    avgNas: number | null;
    avgCai: number | null;
    expectedProfitT1Npr: number;
    maxRiskSlNpr: number;
  };
  strategyScanners?: Record<StrategyScannerId, TradeDeskRecommendation[]>;
  accumToExplosiveBreakouts?: TradeDeskRecommendation[];
  downtrendReversalBreakouts?: TradeDeskRecommendation[];
  focusedPositionBreakouts?: TradeDeskRecommendation[];
  fresh2To3Breakouts?: TradeDeskRecommendation[];
  precisionTop5Breakouts?: TradeDeskRecommendation[];
  supportLineTop5Breakouts?: TradeDeskRecommendation[];
  bottomBaseTop5Breakouts?: TradeDeskRecommendation[];
  tripleLockTop5Breakouts?: TradeDeskRecommendation[];
  winRateBoostSummary?: {
    tripleLockQualifiedCount: number;
    sessionsAnalyzed: number;
    baselineStrategyName: string;
    baselineWinRatePct: number;
    baselineBeatNepsePct: number;
    tripleLockWinRatePct: number;
    tripleLockBeatNepsePct: number;
    tripleLockOosWinRatePct: number;
    tripleLockOosBeatNepsePct: number;
    tripleLockAvgNetReturnPct: number;
    tripleLockProfitFactor: number | null;
    tripleLockTrades: number;
    winRateLiftPp: number;
    ruleSummary: string;
  };
  positionalTrendPicks?: TradeDeskRecommendation[];
  positionalAlgoSummary?: {
    activePresetId: PositionalAlgoPresetId;
    presetLabel: string;
    appliedConfig: CustomPositionalAlgoConfig;
    marketTrendAdaptation: string;
    qualifiedCount: number;
    avgAlgoScore: number;
    playbookMix: Record<string, number>;
  };
  focusedPositionSummary?: {
    mode: 'ACTIVE_BREAKOUT' | 'DEFENSIVE_WATCHLIST';
    qualifiedCount: number;
    strict2To3Count?: number;
    leadingSectorsUsed: string[];
    note: string;
  };
  todaysSellScripts: TradeDeskSellItem[];
  heldSellAlertsCount: number;
  profitLockAdvisories?: ProfitLockAdvisory[];
  portfolioEvaluations?: PortfolioHoldingEvaluation[];
  alphaHighlights?: {
    vcpCoilCount: number;
    vwapPullbackCount: number;
    catalystBlowUpCount: number;
    topProfitEdgeSymbol: string | null;
    topProfitEfficiencyScore: number | null;
    avgNetT1Pct: number | null;
  };
  smartDeployerBasket: TradeDeskRecommendation[];
  deployerSummary: {
    totalAllocatedNpr: number;
    cashReserveNpr: number;
    avgConfluenceScore: number;
    avgNetRr: number | null;
    avgMosPct: number | null;
    expectedBasketProfitT1Npr: number;
    maxBasketRiskSlNpr: number;
    sectorsCount: number;
  };
  methodBreakdowns: Record<Exclude<TradeDeskMethodId, 'manual'>, TradeDeskRecommendation[]>;
  limitations: string[];
}
