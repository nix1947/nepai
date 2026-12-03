import type {
  AdvancedFloorSheetMetrics,
  FloorSheetTradingRecommendation,
  SignalDataMode,
  TradingSignalAction,
} from './floorsheet';

export type MultiSessionWindowSize = 2 | 3 | 5 | 7 | 10 | 15 | 20;

export interface Phase2Config {
  windowSizes: MultiSessionWindowSize[];
  accumBnfThreshold: number;
  distBnfThreshold: number;
  strongAccumNasThreshold: number;
  strongDistDrsThreshold: number;
  repeatBrokerMinSessions: number;
  minTurnoverNpr: number;
  breakoutProximityPct: number;
  unusualConcentrationBciThreshold: number;
  sidewaysMaxAbsMovePct: number;
  risingPriceMinPct: number;
}

export interface Phase2MetricFormulaDoc {
  code: keyof Phase2AdvancedMetrics;
  name: string;
  scale: string;
  formula: string;
  interpretation: string;
}

export interface Phase2AdvancedMetrics {
  cai: number; // Continuous Accumulation Index [0, 100]
  cdi: number; // Continuous Distribution Index [0, 100]
  bri: number; // Broker Rotation Index [0, 100]
  aa: number; // Accumulation Acceleration [0, 100] (50 = neutral)
  sei: number; // Seller Exhaustion Index [0, 100]
  sai: number; // Supply Absorption Index [0, 100]
  bcs: number; // Broker Consistency Score [0, 100]
  accumDiv: number; // Accumulation Divergence [0, 100]
  distDiv: number; // Distribution Divergence [0, 100]
  brs: number; // Breakout Readiness Score [0, 100]
  dps: number; // Dump Probability Score [0, 100]
  oqs: number; // Opportunity Quality Score [0, 100]
}

export interface SessionWindowAggregate {
  windowSessions: MultiSessionWindowSize;
  sessionsAvailable: number;
  isCompleteWindow: boolean;
  startDate: string | null;
  endDate: string | null;
  positiveFlowSessions: number;
  negativeFlowSessions: number;
  cumulativeNetBuyValue: number;
  cumulativeNetSellAbsValue: number;
  cumulativeNetFlowValue: number;
  cumulativeTurnoverValue: number;
  avgBnf: number;
  avgNas: number;
  avgDrs: number;
  accumAccelerationValue: number;
  distAccelerationValue: number;
  repeatBuyBrokersCount: number;
  repeatSellBrokersCount: number;
  topRepeatBuyers: Array<{
    brokerId: string;
    sessionsActive: number;
    sessionsNetPositive: number;
    cumulativeNetValue: number;
  }>;
  topRepeatSellers: Array<{
    brokerId: string;
    sessionsActive: number;
    sessionsNetNegative: number;
    cumulativeNetValue: number;
  }>;
  buyerCountChangePct: number | null;
  sellerCountChangePct: number | null;
  periodPriceChangePct: number | null;
  volumeConfirmRatio: number | null;
  accumDespiteSideways: boolean;
  distDespiteRisingPrice: boolean;
}

export type BreakoutStage =
  | 'Early Base'
  | 'Confirmed Accumulation'
  | 'Breakout Ready'
  | 'Extended';

export interface BreakoutCandidateAnalysis {
  symbol: string;
  securityName: string;
  sector: string;
  stage: BreakoutStage;
  breakoutReadinessScore: number;
  earlyEntryRiskFlag: boolean;
  earlyEntryRiskNote: string;
  persistenceScore: number;
  buyerParticipationChangePct: number | null;
  sellerPressureDeclinePct: number | null;
  priceCompressionPct: number | null;
  volumeContractionThenExpansion: boolean;
  rsi14: number | null;
  resistancePrice: number | null;
  resistanceDistancePct: number | null;
  confirmingMetrics: string[];
}

export type DumpSeverity = 'critical' | 'high' | 'medium';

export interface DumpDistributionAlert {
  symbol: string;
  securityName: string;
  sector: string;
  severity: DumpSeverity;
  dumpProbabilityScore: number;
  consecutiveDistSessions: number;
  flippedBuyerToSellerBrokers: string[];
  triggers: string[];
  evidence: string[];
  invalidationCondition: string;
}

export type AbsorptionClassification =
  | 'Genuine Absorption'
  | 'Mixed Two-Way'
  | 'Thin Liquidity / Churn Risk';

export interface SupplyAbsorptionAnalysis {
  symbol: string;
  classification: AbsorptionClassification;
  supplyAbsorptionIndex: number;
  sellerExhaustionIndex: number;
  sellingIntensityScore: number;
  buyingParticipationScore: number;
  priceResilienceScore: number;
  sellerConcentrationPct: number;
  sellerParticipationTrendPct: number | null;
  subsequentPriceConfirmed: boolean;
  rationale: string;
}

export interface MultiSessionStockTracking {
  symbol: string;
  securityName: string;
  sector: string;
  date: string;
  closePrice: number | null;
  diffPct: number | null;
  totalValue: number;
  marketCapCr: number | null;
  marketCapTier: 'Large' | 'Mid' | 'Small' | 'Micro' | null;
  sessionsAnalyzed: number;
  floorsheetHistoryCoverage: number;
  consecutiveAccumSessions: number;
  consecutiveDistSessions: number;
  accumDespiteSideways: boolean;
  distDespiteRisingPrice: boolean;
  dataBasis: 'floorsheet_exact' | 'hybrid_partial';
  baseMetrics: AdvancedFloorSheetMetrics;
  phase2Metrics: Phase2AdvancedMetrics;
  windows: Partial<Record<MultiSessionWindowSize, SessionWindowAggregate>>;
  breakout: BreakoutCandidateAnalysis | null;
  dumpAlert: DumpDistributionAlert | null;
  absorption: SupplyAbsorptionAnalysis;
}

export interface BrokerRotationTransition {
  brokerId: string;
  brokerName: string;
  transitionType:
    | 'buyer_to_seller'
    | 'seller_to_buyer'
    | 'silent_to_dominant_buyer'
    | 'dominant_to_quiet';
  priorNetValue: number;
  currentNetValue: number;
  deltaNetValue: number;
  topImpactedSymbols: string[];
  note: string;
}

export interface BrokerFingerprint {
  brokerId: string;
  brokerName: string;
  sessionsObserved: number;
  sessionsActive: number;
  participationConsistencyPct: number;
  accumulationFrequencyPct: number;
  distributionFrequencyPct: number;
  repeatBuyingSessions: number;
  repeatSellingSessions: number;
  cumulativeNetValue: number;
  recent3dNetValue: number;
  priorNetValue: number;
  netFlowVelocityDelta: number;
  currentRegime: string;
  previousRegime: string | null;
  brokerRotationIndex: number;
  preferredStocks: Array<{
    symbol: string;
    sessionsTraded: number;
    cumulativeNetValue: number;
  }>;
  preferredSectors: Array<{
    sector: string;
    cumulativeTurnover: number;
    cumulativeNetValue: number;
  }>;
  participationTimeline: Array<{
    date: string;
    netValue: number;
    turnover: number;
    classification: string;
  }>;
  clientIdentityDisclaimer: string;
}

export interface BrokerRotationResponse {
  date: string;
  availableFloorSheetDates: string[];
  sessionsTracked: number;
  marketRotationIndex: number;
  fingerprints: BrokerFingerprint[];
  transitions: BrokerRotationTransition[];
  clientIdentityDisclaimer: string;
}

export interface PatternForwardHorizonStats {
  horizonSessions: 1 | 3 | 5 | 10 | 20;
  sampleCount: number;
  exactFloorsheetSamples: number;
  proxySamples: number;
  medianReturnPct: number | null;
  meanReturnPct: number | null;
  positiveFreqPct: number | null;
  maxFavorableExcursionPct: number | null;
  maxAdverseExcursionPct: number | null;
  historicalDrawdownPct: number | null;
}

export interface PatternHistoricalMatch {
  symbol: string;
  date: string;
  similarityPct: number;
  featureSource: 'floorsheet_exact' | 'ohlcv_proxy';
  entryPrice: number;
  return5dPct: number | null;
  return10dPct: number | null;
  bnfOrFlowProxy: number;
  volumeRatio: number;
}

export interface PatternDnaResult {
  symbol: string;
  asOfDate: string;
  archetypeLabel: string;
  currentFeatureSource: 'floorsheet_exact' | 'ohlcv_proxy';
  avgSimilarityPct: number;
  totalComparableMatches: number;
  exactFloorsheetMatches: number;
  proxyMatches: number;
  confidenceLabel: 'High Sample' | 'Moderate Sample' | 'Low Sample / Early Stage';
  limitationsNote: string;
  nonGuaranteeDisclaimer: string;
  outOfSampleValidation: {
    trainEndDate: string | null;
    validationStartDate: string | null;
    trainSamples: number;
    validationSamples: number;
    trainPositive5dPct: number | null;
    validationPositive5dPct: number | null;
    validationMedian5dPct: number | null;
  };
  horizons: PatternForwardHorizonStats[];
  topMatches: PatternHistoricalMatch[];
}

export type RecommendationPlaybook =
  | 'Intraday'
  | 'Early Accumulation'
  | 'Confirmed Breakout'
  | 'Swing'
  | 'Positional'
  | 'Distribution / Exit Warning';

export interface AdvancedTradingRecommendation
  extends Omit<FloorSheetTradingRecommendation, 'signal'> {
  signal: 'BUY' | 'SELL' | 'HOLD' | 'WATCH';
  playbook: RecommendationPlaybook;
  dataFreshnessNote: string;
  target3: number;
  confidenceCalibrationNote: string;
  brokerFlowEvidence: string[];
  priceVolumeEvidence: string[];
  concentrationRiskNote: string;
  contradictoryEvidence: string[];
  phase2Metrics: Phase2AdvancedMetrics;
  patternDnaSummary: {
    archetypeLabel: string;
    sampleCount: number;
    median5dReturnPct: number | null;
    positive5dFreqPct: number | null;
  };
}

export interface Phase2RecommendationsResponse {
  date: string;
  availableDates: string[];
  dataMode: SignalDataMode;
  asOfTimestamp: string;
  dataFreshnessNote: string;
  summary: {
    totalEvaluated: number;
    buyCount: number;
    sellCount: number;
    watchCount: number;
    holdCount: number;
    byPlaybook: Record<RecommendationPlaybook, number>;
  };
  recommendations: AdvancedTradingRecommendation[];
}

export interface MarketWideIntelligenceResponse {
  date: string;
  availableDates: string[];
  sessionsTracked: number;
  breadth: {
    totalStocks: number;
    advancers: number;
    decliners: number;
    unchanged: number;
    accumulatingStocksCount: number;
    distributingStocksCount: number;
    aboveVwapCount: number;
    aboveSma20Count: number;
    marketBuyerTop5AvgPct: number;
    marketSellerTop5AvgPct: number;
  };
  sectorFlows: Array<{
    sector: string;
    stockCount: number;
    totalTurnoverCr: number;
    netBrokerAccumCr: number;
    avgCai: number;
    avgCdi: number;
    avgBri: number;
    leaderSymbol: string | null;
    rotationPhase: 'Net Inflow Skew' | 'Balanced Rotation' | 'Net Supply Skew';
  }>;
  accumulatingStocks: MultiSessionStockTracking[];
  distributingStocks: MultiSessionStockTracking[];
  emergingLeadership: MultiSessionStockTracking[];
  weakeningLeadership: MultiSessionStockTracking[];
  rotationSummaryNote: string;
  observableEvidenceDisclaimer: string;
}

export type Phase2AlertRuleId =
  | 'three_session_accum'
  | 'five_session_dist'
  | 'sudden_broker_rotation'
  | 'unusual_buying_concentration'
  | 'sudden_selling_concentration'
  | 'early_breakout_readiness'
  | 'supply_absorption'
  | 'seller_exhaustion'
  | 'price_flow_divergence'
  | 'failed_breakout'
  | 'distribution_after_accumulation';

export interface Phase2AlertRuleConfig {
  ruleId: Phase2AlertRuleId;
  label: string;
  enabled: boolean;
  minThreshold: number;
  description: string;
}

export interface Phase2AlertRecord {
  id: string; // deterministic deduplication key: `${date}::${symbol}::${ruleId}`
  date: string;
  createdAt: string;
  symbol: string;
  securityName: string;
  sector: string;
  ruleId: Phase2AlertRuleId;
  ruleLabel: string;
  severity: 'critical' | 'high' | 'medium';
  score: number;
  message: string;
  evidence: string[];
  acknowledged: boolean;
}

export interface Phase2AlertsResponse {
  date: string;
  rules: Phase2AlertRuleConfig[];
  todayAlerts: Phase2AlertRecord[];
  history: Phase2AlertRecord[];
  unacknowledgedCount: number;
}

export interface StoredPatternObservation {
  id: string; // `${date}::${symbol}`
  date: string;
  symbol: string;
  sector: string;
  archetype: string;
  featureSource: 'floorsheet_exact' | 'ohlcv_proxy';
  entryPrice: number;
  oqs: number;
  cai: number;
  cdi: number;
  brs: number;
  dps: number;
  bnf: number;
  signalIssued: 'BUY' | 'SELL' | 'WATCH' | 'HOLD';
  features: number[];
  outcomes: Partial<Record<1 | 3 | 5 | 10 | 20, number | null>>;
  falsePositiveFlag: boolean;
  failureReason: string | null;
  resolvedAtDate: string | null;
}

export interface PatternArchetypePerformance {
  archetype: string;
  totalObservations: number;
  resolved5dCount: number;
  winRate5dPct: number | null;
  medianReturn5dPct: number | null;
  avgReturn5dPct: number | null;
  winRate10dPct: number | null;
  medianReturn10dPct: number | null;
  falsePositiveRatePct: number | null;
  recentWinRatePct: number | null;
  priorWinRatePct: number | null;
  reliabilityTrend: 'Strengthening' | 'Stable' | 'Weakening' | 'Insufficient History';
  rank: number;
}

export interface MarketMemoryDashboardResponse {
  date: string;
  lastUpdatedAt: string;
  totalStoredObservations: number;
  resolvedObservationsCount: number;
  exactFloorsheetObservations: number;
  proxyObservations: number;
  overallWinRate5dPct: number | null;
  overallFalsePositivePct: number | null;
  archetypeRankings: PatternArchetypePerformance[];
  strongestRecentMatches: StoredPatternObservation[];
  failedSignalsReport: StoredPatternObservation[];
  nonGuaranteeDisclaimer: string;
}

export interface Phase2RadarResponse {
  date: string;
  availableDates: string[];
  floorsheetDates: string[];
  sessionsTracked: number;
  config: Phase2Config;
  formulas: Phase2MetricFormulaDoc[];
  topAccumulation: MultiSessionStockTracking[];
  topDistributionRisks: MultiSessionStockTracking[];
  continuousBuying: MultiSessionStockTracking[];
  continuousSelling: MultiSessionStockTracking[];
  brokerRotationLeaders: MultiSessionStockTracking[];
  earlyBreakoutCandidates: MultiSessionStockTracking[];
  supplyAbsorptionCandidates: MultiSessionStockTracking[];
  sellerExhaustionCandidates: MultiSessionStockTracking[];
  unusualActivityStocks: MultiSessionStockTracking[];
  allStocks: MultiSessionStockTracking[];
  alertsCount: number;
}

export interface Phase2StockDetailResponse {
  date: string;
  availableDates: string[];
  tracking: MultiSessionStockTracking;
  patternDna: PatternDnaResult;
  recommendation: AdvancedTradingRecommendation | null;
  alerts: Phase2AlertRecord[];
  formulas: Phase2MetricFormulaDoc[];
}

export type LegacyTradingSignalCompat = TradingSignalAction;
