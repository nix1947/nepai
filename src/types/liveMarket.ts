import type { AnalyzerResponse } from './analyzer';
import type { ExplorerOverviewResponse } from './fundamental';
import type { MethodPerformanceRow, TradeDeskMethodId } from './tradeDesk';

export type LiveDataMode =
  | 'LIVE'
  | 'DELAYED'
  | 'CACHED'
  | 'MARKET_CLOSED'
  | 'HISTORICAL_EOD';

export type BaselineHorizon = '1d' | '5d' | '20d';

export type OpportunityCategoryId =
  | 'all'
  | 'early_momentum'
  | 'volume_breakouts'
  | 'turnover_explosion'
  | 'price_breakout'
  | 'accumulation_like'
  | 'selling_pressure'
  | 'high_rvol'
  | 'high_rto'
  | 'momentum_reversal'
  | 'unusual_activity'
  | 'potential_breakout'
  | 'weakening_momentum';

export type DirectionalPressureLabel =
  | 'Buying Pressure'
  | 'Selling Pressure'
  | 'Absorption / Flat Volume'
  | 'Weakening Participation'
  | 'Neutral';

export interface LiveIndexQuote {
  id: number;
  name: string;
  currentValue: number;
  change: number;
  perChange: number;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
  generatedTime?: string | null;
}

export interface LiveSectorActivity {
  sector: string;
  indexValue: number | null;
  indexChange: number | null;
  indexChangePct: number | null;
  turnover: number;
  volume: number;
  transactions: number;
  turnoverSharePct: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  avgChangePct: number;
}

export interface LiveStockRaw {
  symbol: string;
  securityId?: string | null;
  companyName: string;
  sector: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  absChange: number;
  changePct: number;
  volume: number;
  turnover: number;
  transactions: number;
  lastTradedVolume: number | null;
  vwap: number | null;
  lastUpdatedTime: string | null;
}

export interface StockOpportunitySignal {
  category: Exclude<OpportunityCategoryId, 'all'>;
  label: string;
  score: number;
  triggeredMetric: string;
  reason: string;
  strength: 'Strong' | 'Moderate' | 'Emerging';
  trend: 'Strengthening' | 'Steady' | 'Weakening';
  priceConfirmed: boolean;
  firstDetectedAt: string;
}

export interface OpportunityScoreBreakdown {
  rvolPts: number; // 0..25
  turnoverAccelPts: number; // 0..25
  momentumPts: number; // 0..20
  volatilityPts: number; // 0..15
  historicalActivityPts: number; // 0..15
}

export interface BreakoutWarningInfo {
  stage: 'Breaking Out' | 'Approaching High' | 'Coiling Near High' | 'None';
  high20d: number | null;
  high60d: number | null;
  distTo20dHighPct: number | null;
  distToIntradayHighPct: number;
  volumeConfirmed: boolean;
  note: string;
}

export type VolumeDivergenceType =
  | 'Bearish Distribution Divergence'
  | 'Unconfirmed Low-Vol Rally'
  | 'Stealth Accumulation / Churn'
  | 'None';

export interface IntradayPatternMatch {
  id:
    | 'orb'
    | 'vwap_reclaim'
    | 'range_coil'
    | 'high_close_accum'
    | 'morning_fade'
    | 'gap_reversal';
  name: string;
  bias: 'Bullish' | 'Bearish' | 'Neutral';
  confidenceLabel: 'High Match' | 'Moderate Match';
  evidence: string;
  histOccurrenceNote: string;
}

export interface StockRankInfo {
  opportunityRank: number;
  opportunityDelta: number; // + = climbed ranks
  turnoverRank: number;
  turnoverDelta: number;
  volumeRank: number;
  volumeDelta: number;
  momentumRank: number;
  momentumDelta: number;
}

export interface LiveStockQuantum extends LiveStockRaw {
  avgTradeSize: number;
  closePosPct: number;
  vwapSpreadPct: number | null;

  // Baseline comparisons (time-normalized when mid-session)
  prevDayVolume: number | null;
  prevDayTurnover: number | null;
  prevDayClose: number | null;
  avg5dVolume: number | null;
  avg5dTurnover: number | null;
  avg20dVolume: number | null;
  avg20dTurnover: number | null;
  historicalSamples: number;

  // Normalized ratios against active baseline (20D default, or 1D/5D/20D)
  rvol: number;
  rto: number;
  volumeSpikeRatio1d: number;
  turnoverSpikeRatio1d: number;
  rvol5d: number;
  rto5d: number;

  // Multi-minute intraday momentum (when intraday observations exist)
  delta1mPricePct: number | null;
  delta5mPricePct: number | null;
  delta5mVolume: number | null;
  delta5mTurnover: number | null;

  // Quantitative 0-100 scores
  priceMomentumScore: number;
  volumeAccelerationScore: number;
  turnoverAccelerationScore: number;
  anomalyScore: number;
  compositeOpportunityScore: number;
  opportunityBreakdown: OpportunityScoreBreakdown;
  relativeTradingActivityScore: number;

  // Breakout, Divergence, Intraday Patterns
  breakoutWatch: BreakoutWarningInfo;
  divergenceType: VolumeDivergenceType;
  divergenceDetail: string | null;
  intradayPatterns: IntradayPatternMatch[];

  // Volatility, Risk & Liquidity Intelligence
  intradayRangePct: number;
  hist20dVolatilityPct: number | null;
  volatilityRatio: number;
  volatilityScore: number; // 0..100
  riskLevel: 'Elevated Risk' | 'Moderate' | 'Low';
  riskFlags: string[];
  amihudIlliquidity: number; // |% chg| per NPR 1 Cr
  liquidityTier: 'Institutional Deep' | 'Liquid' | 'Moderate' | 'Thin / Impact Risk';
  liquidityFlags: string[];

  // Real-time rank changes
  ranks: StockRankInfo;

  // Capital flow & directional pressure (strictly inferred from price + trade data)
  directionalPressure: DirectionalPressureLabel;
  directionalPressureScore: number; // -100 to +100
  activityState: 'Highly Unusual' | 'Elevated' | 'Normal' | 'Quiet';

  // Triggered explainable signals
  signals: StockOpportunitySignal[];
  primarySignal: string | null;
}

export interface LiveSectorRotation {
  sector: string;
  currentSharePct: number;
  avg5dSharePct: number | null;
  avg20dSharePct: number | null;
  shareDelta5dPct: number;
  shareDelta20dPct: number;
  indexChangePct: number | null;
  avgChangePct: number;
  breadthRatio: number;
  turnover: number;
  rotationPhase:
    | 'Rotating In (Leading)'
    | 'Emerging Accumulation'
    | 'Rotating Out (Weakening)'
    | 'Lagging';
  topLeaders: Array<{ symbol: string; changePct: number; rvol: number; turnover: number }>;
}

export interface LiveDataQualityLogItem {
  timestamp: string;
  sourceName: string;
  latencyMs: number;
  ok: boolean;
  stocksCount: number;
  error: string | null;
}

export interface LiveDataQualityMetrics {
  activeSource: string;
  fallbackActive: boolean;
  fallbackReason: string | null;
  lastSuccessAt: string | null;
  pollLatencyMs: number;
  avgLatencyMs: number;
  totalPolls: number;
  failedPolls: number;
  consecutiveFailures: number;
  uptimePct: number;
  stocksTotal: number;
  stocksWithVolume: number;
  missingVwapCount: number;
  missingTxCount: number;
  staleQuoteCount: number;
  inconsistentCount: number;
  recentPolls: LiveDataQualityLogItem[];
}

export interface LiveMarketCommandSummary {
  tradingDate: string;
  observedAt: string;
  nepseAsOf: string | null;
  marketStatus: 'OPEN' | 'CLOSE' | 'PRE_OPEN' | 'UNKNOWN';
  dataMode: LiveDataMode;
  sourceName: string;
  sourceLatencyMs: number;
  pollIntervalMs: number;
  sessionProgressPct: number; // 4%..100% of 240m NEPSE session
  timeNormalized: boolean;
  baselineHorizon: BaselineHorizon;
  baselineWindowLabel: string;

  nepseIndex: LiveIndexQuote | null;
  sensitiveIndex: LiveIndexQuote | null;
  floatIndex: LiveIndexQuote | null;
  sensitiveFloatIndex: LiveIndexQuote | null;
  sectorIndices: LiveSectorActivity[];

  totalTurnover: number;
  totalVolume: number;
  totalTransactions: number;
  totalScripsTraded: number;

  advancers: number;
  decliners: number;
  unchanged: number;
  adRatio: number;
  breadthPct: number;

  buyingPressurePct: number;
  sellingPressurePct: number;
  neutralPressurePct: number;

  sentimentScore: number; // 0..100
  sentimentLabel: 'Bullish' | 'Constructive' | 'Neutral / Mixed' | 'Bearish';
  sentimentExplanation: string;

  fiveMinuteShiftSummary: string;
  unavailableLimitations: string[];
  lastError: string | null;
}

export interface LivePulsePoint {
  timestamp: string;
  timeLabel: string;
  nepseIndex: number | null;
  totalTurnover: number;
  totalVolume: number;
  totalTransactions: number;
  turnoverDelta: number;
  volumeDelta: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  topContributorSymbol: string | null;
  topContributorDeltaTurnover: number;
}

export interface StockIntradayPoint {
  timestamp: string;
  timeLabel: string;
  ltp: number;
  high: number;
  low: number;
  volume: number;
  turnover: number;
  volumeDelta: number;
  turnoverDelta: number;
  changePct: number;
}

export type AlertMetricType =
  | 'rvol'
  | 'rto'
  | 'change_pct'
  | 'ltp_above'
  | 'ltp_below'
  | 'turnover'
  | 'volume'
  | 'anomaly_score'
  | 'opportunity_score';

export type AlertSeverity = 'Critical' | 'High' | 'Medium' | 'Info';

export interface LiveAlertRule {
  id: string;
  name: string;
  symbol: string | 'MARKET';
  metric: AlertMetricType;
  threshold: number;
  severity: AlertSeverity;
  cooldownMinutes: number;
  enabled: boolean;
  createdAt: string;
}

export interface LiveAlertEvent {
  id: string;
  ruleId: string;
  timestamp: string;
  symbol: string;
  severity: AlertSeverity;
  category:
    | 'Volume Surge'
    | 'Turnover Spike'
    | 'Price Breakout'
    | 'Confirmed Breakout'
    | 'Momentum Weakening'
    | 'Divergence'
    | 'Market Shift'
    | 'Probabilistic Confluence'
    | 'Custom Rule';
  title: string;
  message: string;
  metricValue: number;
  ltp: number;
  changePct: number;
  acknowledged: boolean;
  isProbabilistic?: boolean;
  probabilityBand?: 'High Confluence' | 'Moderate Confluence';
  confluenceFactors?: string[];
}

export interface LiveTerminalSnapshot {
  summary: LiveMarketCommandSummary;
  stocks: LiveStockQuantum[];
  categoryCounts: Record<OpportunityCategoryId, number>;
  sectorRotations: LiveSectorRotation[];
  dataQuality: LiveDataQualityMetrics;
  pulses: LivePulsePoint[];
  alerts: LiveAlertEvent[];
  rules: LiveAlertRule[];
}

export interface LiveStockDeepDive {
  symbol: string;
  observedAt: string;
  dataMode: LiveDataMode;
  stock: LiveStockQuantum | null;
  intradaySeries: StockIntradayPoint[];
  historicalComparison: {
    prevDay: {
      date: string | null;
      close: number | null;
      volume: number | null;
      turnover: number | null;
      changePct: number | null;
    };
    avg5d: {
      sessions: number;
      avgVolume: number | null;
      avgTurnover: number | null;
      avgChangePct: number | null;
    };
    avg20d: {
      sessions: number;
      avgVolume: number | null;
      avgTurnover: number | null;
      avgChangePct: number | null;
    };
    activityClassification: 'Statistically Unusual' | 'Elevated' | 'Normal' | 'Subdued';
    baselineExplanation: string;
  };
  dailyBars: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    turnover: number;
    diff_pct: number | null;
  }>;
}

export interface LiveWatchlistGroup {
  id: string;
  name: string;
  symbols: string[];
}

export interface LiveAiAnalystResponse {
  answer: string;
  question: string;
  observedAt: string;
  dataMode: LiveDataMode;
  model: string;
  referencedSymbols: string[];
  caveats: string[];
}

export interface LiveDailyMarketReport {
  generatedAt: string;
  tradingDate: string;
  observedAt: string;
  dataMode: LiveDataMode;
  model: string;
  headline: string;
  regimeSummary: string;
  sections: Array<{
    title: string;
    body: string;
  }>;
  leadingStocks: string[];
  caveats: string[];
}

export interface LiveReplayIntervalFrame {
  timestamp: string;
  timeLabel: string;
  nepseIndex: number | null;
  totalTurnover: number;
  totalVolume: number;
  turnoverDelta: number;
  volumeDelta: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  topMovers: Array<{
    symbol: string;
    ltp: number;
    changePct: number;
    volume: number;
    turnover: number;
    turnoverDelta: number;
    volumeDelta: number;
  }>;
  spikeDetections: Array<{
    symbol: string;
    reason: string;
    changePct: number;
    turnoverDelta: number;
  }>;
}

export interface LiveReplaySessionResponse {
  tradingDate: string;
  availableDates: string[];
  frames: LiveReplayIntervalFrame[];
  firstSpikeOrigins: Array<{
    symbol: string;
    firstSpikedAt: string;
    timeLabel: string;
    reason: string;
    ltpAtSpike: number;
    changePctAtSpike: number;
  }>;
}

export interface SignalAccuracyCategoryStat {
  category: string;
  sampleCount: number;
  winRatePct: number;
  avgReturnPct: number;
  falsePositiveCount: number;
  falsePositiveRatePct: number;
}

export interface SignalLedgerRecord {
  id: string;
  timestamp: string;
  tradingDate: string;
  symbol: string;
  category: string;
  entryPrice: number;
  latestPrice: number | null;
  returnSinceSignalPct: number | null;
  outcome: 'Positive Follow-Through' | 'False Positive' | 'Pending';
  score: number;
}

export interface SignalAccuracyResponse {
  horizonDays: number;
  evaluatedSessions: number;
  overallWinRatePct: number;
  overallAvgReturnPct: number;
  totalSignalsEvaluated: number;
  totalFalsePositives: number;
  missedOpportunitiesCount: number;
  byCategory: SignalAccuracyCategoryStat[];
  recentLiveLedger: SignalLedgerRecord[];
  missedOpportunities: Array<{
    date: string;
    symbol: string;
    forwardReturnPct: number;
    triggerDateClose: number;
    rvolAtDate: number;
    note: string;
  }>;
}

export interface LiveCompareSeriesResponse {
  tradingDate: string;
  symbols: string[];
  series: Array<{
    symbol: string;
    intraday: StockIntradayPoint[];
    daily20: Array<{
      date: string;
      close: number;
      volume: number;
      turnover: number;
      relPerfPct: number;
    }>;
  }>;
}

export type StrategyField =
  | 'changePct'
  | 'rvol'
  | 'rto'
  | 'turnoverCr'
  | 'volume'
  | 'compositeOpportunityScore'
  | 'anomalyScore'
  | 'priceMomentumScore'
  | 'volatilityScore'
  | 'vwapSpreadPct'
  | 'closePosPct'
  | 'distTo20dHighPct'
  | 'amihudIlliquidity';

export type StrategyOperator = '>=' | '<=' | '>' | '<';

export interface StrategyCondition {
  id: string;
  field: StrategyField;
  op: StrategyOperator;
  value: number;
}

export interface CustomLiveStrategy {
  id: string;
  name: string;
  combinator: 'AND' | 'OR';
  sector: string;
  conditions: StrategyCondition[];
  createdAt: string;
}

export interface TechnicalIndicatorPoint {
  time: string;
  value: number;
}

export interface MacdPoint {
  time: string;
  macd: number;
  signal: number;
  histogram: number;
}

export interface FloorPivotLevels {
  p: number;
  r1: number;
  r2: number;
  s1: number;
  s2: number;
  basisDate: string;
}

export interface TechnicalIndicatorBundle {
  ema20: TechnicalIndicatorPoint[];
  ema50: TechnicalIndicatorPoint[];
  ema200: TechnicalIndicatorPoint[];
  bbUpper: TechnicalIndicatorPoint[];
  bbMiddle: TechnicalIndicatorPoint[];
  bbLower: TechnicalIndicatorPoint[];
  rsi14: TechnicalIndicatorPoint[];
  macd: MacdPoint[];
  pivots: FloorPivotLevels | null;
  summary: {
    latestEma20: number | null;
    latestEma50: number | null;
    latestEma200: number | null;
    emaStackLabel:
      | 'Bullish Stack (20 > 50 > 200)'
      | 'Bearish Stack (20 < 50 < 200)'
      | 'Golden Alignment (20 > 50)'
      | 'Mixed / Transitional';
    latestRsi14: number | null;
    rsiRegime:
      | 'Overbought'
      | 'Bullish Momentum'
      | 'Neutral'
      | 'Weak / Oversold'
      | 'Unavailable';
    latestMacd: number | null;
    latestMacdSignal: number | null;
    latestMacdHist: number | null;
    macdRegime:
      | 'Bullish Cross / Expanding'
      | 'Positive Momentum'
      | 'Bearish Cross / Weakening'
      | 'Negative Momentum'
      | 'Unavailable';
    bbWidthPct: number | null;
    bbPositionLabel: string;
  };
}

export interface TechnicalIndicatorToggles {
  ema20: boolean;
  ema50: boolean;
  ema200: boolean;
  bollinger: boolean;
  pivots: boolean;
  rsi: boolean;
  macd: boolean;
}

export interface TechFundConfluenceItem {
  label: string;
  category: 'Live Flow' | 'Technical' | 'Fundamental' | 'Valuation' | 'Risk & KB';
  status: 'Pass' | 'Watch' | 'Caution';
  detail: string;
}

export interface LiveChartWorkbenchResponse {
  symbol: string;
  generatedAt: string;
  mergedLiveSession: boolean;
  liveTradingDate: string | null;
  liveQuote: LiveStockQuantum | null;
  intradaySeriesCount: number;
  analyzer: AnalyzerResponse;
  indicators: TechnicalIndicatorBundle;
  fundamentalOverview: ExplorerOverviewResponse;
  techFundConfluence: {
    score: number;
    verdict:
      | 'High-Conviction Confluence'
      | 'Constructive Dual Setup'
      | 'Technical Only / Fundamental Caution'
      | 'Value Wait / Weak Structure'
      | 'Neutral / Monitor';
    items: TechFundConfluenceItem[];
  };
}

export type SetupConfirmationTier = 'Confirmed' | 'Early Warning' | 'Speculative';

export type SetupDirection = 'Long Setup' | 'Exit / Take-Profit Warning';

export type SetupSignalType =
  | 'Early Breakout'
  | 'Pullback Opportunity'
  | 'Momentum Continuation'
  | 'Opening Range Breakout'
  | 'Volume-Price Divergence'
  | 'Reversal / Exit Warning';

export interface OrderBookLevel {
  price: number;
  quantity: number;
  orders: number;
}

export interface OrderBookDepthSnapshot {
  symbol: string;
  securityId: string | null;
  observedAt: string;
  available: boolean;
  source: string;
  reason: string | null;
  totalBuyQty: number;
  totalSellQty: number;
  bidAskRatio: number | null;
  imbalancePct: number | null;
  pressureLabel: 'Bid-Heavy' | 'Balanced' | 'Ask-Heavy' | 'Unavailable';
  bestBid: number | null;
  bestAsk: number | null;
  spreadNpr: number | null;
  spreadPct: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface LiveTradeSetupCard {
  id: string;
  symbol: string;
  securityId?: string | null;
  companyName: string;
  sector: string;
  signalType: SetupSignalType;
  direction: SetupDirection;
  confirmationTier: SetupConfirmationTier;
  detectedAt: string;
  ltp: number;
  changePct: number;
  turnover: number;
  rvol: number;
  rto: number;
  confirmationConditions: Array<{
    label: string;
    met: boolean;
    detail: string;
  }>;
  entryZone: {
    min: number;
    max: number;
    ideal: number;
  };
  invalidationLevel: number;
  stopLoss: number;
  targets: number[];
  grossRr: number | null;
  netAfterCostRr: number | null;
  confidenceScore: number;
  scoreFactors: Array<{
    label: string;
    points: number;
    maxPoints: number;
  }>;
  reasons: string[];
  riskFlags: string[];
  nepseConstraints: {
    upperCircuit: number;
    lowerCircuit: number;
    distToUpperCircuitPct: number;
    distToLowerCircuitPct: number;
    nearCircuitLock: boolean;
    tickSize: number;
    liquidityTier: string;
    amihudIlliquidity: number;
    tPlus2Note: string;
    shortSellNote: string;
  };
  indicators: {
    vwap: number | null;
    vwapSpreadPct: number | null;
    rsi14: number | null;
    rsiRegime: string;
    macdHist: number | null;
    macdRegime: string;
    ema20: number | null;
    ema50: number | null;
    atr14: number | null;
    atrPct: number | null;
    rsVsNepsePct: number | null;
    nearestSupport: number | null;
    nearestResistance: number | null;
  };
  historicalWinRateHint: number | null;
}

export interface RiskManagementConfig {
  accountCapitalNpr: number;
  riskPerTradePct: number;
  maxDailyLossPct: number;
  maxSingleStockPct: number;
  maxSectorExposurePct: number;
  maxTotalExposurePct: number;
  minNetRr: number;
  minTurnoverNpr: number;
  slippagePct: number;
  cgtRatePct: 7.5 | 5;
  autoCloseOnSlTp: boolean;
}

export interface PositionSizingResult {
  symbol: string;
  recommendedShares: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  grossCapitalNpr: number;
  buyFeesNpr: number;
  totalBuyCostNpr: number;
  breakevenExitNpr: number;
  maxLossAfterFeesNpr: number;
  netProfitAtTargetNpr: number;
  netRr: number | null;
  exposurePct: number;
  riskPctOfAccount: number;
  guardrailWarnings: string[];
  allowed: boolean;
}

export interface PaperTradePosition {
  id: string;
  symbol: string;
  companyName: string;
  sector: string;
  setupType: SetupSignalType | 'Manual';
  confirmationTier: SetupConfirmationTier | 'Manual';
  methodId?: TradeDeskMethodId;
  methodLabel?: string;
  openedAt: string;
  tradingDate: string;
  shares: number;
  entryPrice: number;
  execEntryPrice: number;
  buyFeesNpr: number;
  totalBuyCostNpr: number;
  stopLoss: number;
  invalidationLevel: number;
  targets: number[];
  notes: string;
  tags: string[];
  tPlus2SettleNote: string;
  liveLtp?: number;
  unrealizedNetPnlNpr?: number;
  unrealizedNetPnlPct?: number;
  rMultiple?: number | null;
  liveAlertFlag?: 'Stop Triggered' | 'Target 1 Reached' | 'Exit Warning Active' | null;
}

export interface PaperTradeClosedEntry {
  id: string;
  symbol: string;
  companyName: string;
  sector: string;
  setupType: SetupSignalType | 'Manual';
  confirmationTier: SetupConfirmationTier | 'Manual';
  methodId?: TradeDeskMethodId;
  methodLabel?: string;
  openedAt: string;
  closedAt: string;
  tradingDate: string;
  shares: number;
  entryPrice: number;
  execEntryPrice: number;
  buyFeesNpr: number;
  totalBuyCostNpr: number;
  exitPrice: number;
  execExitPrice: number;
  sellFeesNpr: number;
  cgtNpr: number;
  netReceivableNpr: number;
  netPnlNpr: number;
  netPnlPct: number;
  rMultiple?: number | null;
  exitReason: 'Target Hit' | 'Stop-Loss Hit' | 'Manual Exit' | 'Exit Warning';
  notes: string;
  lessonNotes: string;
  tags: string[];
}

export interface PaperTradingMetrics {
  startingCapitalNpr: number;
  cashBalanceNpr: number;
  openMarketValueNpr: number;
  totalEquityNpr: number;
  realizedPnlNpr: number;
  unrealizedPnlNpr: number;
  totalReturnPct: number;
  totalExposurePct: number;
  sectorExposurePct: Record<string, number>;
  stockExposurePct: Record<string, number>;
  dailyRealizedLossPct: number;
  dailyLossLimitBreached: boolean;
  totalClosedTrades: number;
  winRatePct: number;
  avgWinNpr: number;
  avgLossNpr: number;
  avgWinPct: number;
  avgLossPct: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  expectancyNpr: number;
  methodPerformance?: MethodPerformanceRow[];
  bestWorkingMethodId?: TradeDeskMethodId | null;
}

export interface PaperTradingState {
  riskConfig: RiskManagementConfig;
  startingCapitalNpr: number;
  cashBalanceNpr: number;
  openPositions: PaperTradePosition[];
  closedTrades: PaperTradeClosedEntry[];
  equityHistory: Array<{ timestamp: string; equityNpr: number }>;
  metrics: PaperTradingMetrics;
}

export interface SetupLedgerEntry {
  id: string;
  detectedAt: string;
  tradingDate: string;
  symbol: string;
  signalType: SetupSignalType;
  direction: SetupDirection;
  confirmationTier: SetupConfirmationTier;
  confidenceScore: number;
  entryPrice: number;
  stopLoss: number;
  target1: number;
  currentPrice: number | null;
  mfePct: number;
  maePct: number;
  netReturnPct: number | null;
  outcome: 'Target 1 Hit' | 'Stop Hit' | 'Favorable Drift' | 'Adverse Drift' | 'Pending';
}

export interface SetupAccuracySummary {
  totalTracked: number;
  resolvedCount: number;
  winRatePct: number;
  avgNetReturnPct: number;
  avgMfePct: number;
  avgMaePct: number;
  bySignalType: Array<{
    signalType: string;
    count: number;
    resolved: number;
    winRatePct: number;
    avgReturnPct: number;
  }>;
  byTier: Array<{
    tier: string;
    count: number;
    resolved: number;
    winRatePct: number;
    avgReturnPct: number;
  }>;
  recentEntries: SetupLedgerEntry[];
}

export type BacktestStrategyId =
  | 'orb_high_close'
  | 'breakout_20d_rvol'
  | 'vwap_ema_pullback'
  | 'stealth_accum'
  | 'oversold_support_bounce';

export interface StrategyBacktestRequest {
  strategyId: BacktestStrategyId;
  lookbackSessions: number;
  holdingDays: number;
  stopLossPct: number;
  takeProfitPct: number;
  minRvol: number;
  minTurnoverNpr: number;
  slippagePct: number;
  cgtRatePct: 7.5 | 5;
  initialCapitalNpr: number;
  maxPositions: number;
}

export interface BacktestTradeRecord {
  symbol: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  shares: number;
  grossReturnPct: number;
  netReturnPct: number;
  netPnlNpr: number;
  feesAndTaxNpr: number;
  exitReason: 'Take Profit' | 'Stop Loss' | 'Time Exit';
  rvolAtEntry: number;
}

export interface StrategyBacktestResult {
  strategyId: BacktestStrategyId;
  strategyName: string;
  description: string;
  evaluatedFrom: string;
  evaluatedTo: string;
  sessionsEvaluated: number;
  totalTrades: number;
  winRatePct: number;
  avgWinPct: number;
  avgLossPct: number;
  avgNetReturnPct: number;
  profitFactor: number | null;
  totalNetReturnPct: number;
  endingEquityNpr: number;
  maxDrawdownPct: number;
  sharpeLikeRatio: number | null;
  totalFeesPaidNpr: number;
  totalCgtPaidNpr: number;
  equityCurve: Array<{ date: string; equityNpr: number; drawdownPct: number }>;
  trades: BacktestTradeRecord[];
  caveats: string[];
}

export interface StrategyComparisonResponse {
  generatedAt: string;
  paramsUsed: StrategyBacktestRequest;
  strategies: StrategyBacktestResult[];
  bestByExpectancy: BacktestStrategyId | null;
}

export interface LiveSetupsResponse {
  observedAt: string;
  tradingDate: string;
  dataMode: LiveTerminalSnapshot['summary']['dataMode'];
  setups: LiveTradeSetupCard[];
  counts: {
    total: number;
    confirmed: number;
    earlyWarning: number;
    speculative: number;
    exitWarnings: number;
  };
  setupAccuracy: SetupAccuracySummary;
  riskConfig: RiskManagementConfig;
}



