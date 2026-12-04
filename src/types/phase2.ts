import type {
  FloorSheetSessionValidation,
  StockFloorSheetSummaryRow,
  TradingDataBasis,
} from './floorSheet';

export type Phase2WindowSize = 2 | 3 | 5 | 7 | 10 | 15 | 20;
export const PHASE2_WINDOW_SIZES: Phase2WindowSize[] = [2, 3, 5, 7, 10, 15, 20];

export interface Phase2DetectionConfig {
  accumMinNas: number;
  accumMinBsi: number;
  distMinDrs: number;
  distMaxBsi: number;
  sidewaysMaxAbsReturnPct: number;
  risingMinReturnPct: number;
  minTurnoverNpr: number;
  unusualBuyConcPct: number;
  unusualSellConcPct: number;
  alertMinConsecAccum: number;
  alertMinConsecDist: number;
  alertMinBreakoutReadiness: number;
  alertMinAbsorptionIndex: number;
  alertMinExhaustionIndex: number;
  alertMinBrokerRotationIndex: number;
}

export const DEFAULT_PHASE2_CONFIG: Phase2DetectionConfig = {
  accumMinNas: 58,
  accumMinBsi: 10,
  distMinDrs: 60,
  distMaxBsi: -10,
  sidewaysMaxAbsReturnPct: 2.5,
  risingMinReturnPct: 2.5,
  minTurnoverNpr: 300_000,
  unusualBuyConcPct: 68,
  unusualSellConcPct: 68,
  alertMinConsecAccum: 3,
  alertMinConsecDist: 5,
  alertMinBreakoutReadiness: 68,
  alertMinAbsorptionIndex: 66,
  alertMinExhaustionIndex: 64,
  alertMinBrokerRotationIndex: 62,
};

export interface WindowFlowSummary {
  windowSessions: Phase2WindowSize;
  sessionsAvailable: number;
  cumNetTop5Flow: number;
  avgNas: number;
  avgDrs: number;
  avgBsi: number;
  avgTurnover: number;
  priceReturnPct: number | null;
  accumStreakSessions: number;
  distStreakSessions: number;
  accumAcceleration: number;
  distAcceleration: number;
  repeatedBrokerCount: number;
  buyerParticipationDelta: number | null;
  sellerParticipationDelta: number | null;
  accumDespiteSideways: boolean;
  distDespiteRisingPrice: boolean;
}

export interface Phase2StockMetrics12 {
  continuousAccumIndex: number; // 0..100
  continuousDistIndex: number; // 0..100
  brokerRotationIndex: number; // 0..100
  accumAcceleration: number; // -100..+100
  sellerExhaustionIndex: number; // 0..100
  supplyAbsorptionIndex: number; // 0..100
  brokerConsistencyScore: number; // 0..100
  accumDivergence: number; // 0..100
  distDivergence: number; // 0..100
  breakoutReadinessScore: number; // 0..100
  dumpProbabilityScore: number; // 0..100
  opportunityQualityScore: number; // 0..100
}

export interface Phase2MetricFormulaDoc {
  key: keyof Phase2StockMetrics12;
  code: string;
  name: string;
  range: string;
  formula: string;
  interpretation: string;
  caveats: string;
}

export type EarlyBreakoutStage =
  | 'Breakout Ready'
  | 'Confirmed Accumulation'
  | 'Early Accumulation'
  | 'None';

export interface DumpAlertInfo {
  active: boolean;
  severity: 'Critical' | 'High' | 'Moderate' | 'None';
  reasons: string[];
  evidence: string[];
}

export interface AbsorptionAssessment {
  active: boolean;
  genuineAbsorption: boolean;
  manipulationOrIlliquidityRisk: boolean;
  sellingIntensity: number;
  buyingParticipation: number;
  priceResilience: number;
  sellerConcentrationPct: number;
  decliningSellingParticipation: boolean;
  subsequentPriceConfirmed: boolean;
  notes: string[];
}

export type RadarCategoryTag =
  | 'Top Accumulation'
  | 'Top Distribution Risk'
  | 'Continuous Buying'
  | 'Continuous Selling'
  | 'Broker Rotation'
  | 'Early Breakout'
  | 'Supply Absorption'
  | 'Seller Exhaustion'
  | 'Unusual Activity'
  | 'Pattern Match';

export interface Phase2StockAnalysisRow {
  symbol: string;
  companyName: string;
  sector: string;
  tradingDate: string;
  ltp: number | null;
  changePct: number | null;
  totalValue: number;
  totalQty: number;
  txCount: number;
  sessionSummary: StockFloorSheetSummaryRow;
  metrics12: Phase2StockMetrics12;
  windows: Record<Phase2WindowSize, WindowFlowSummary>;
  accumStreakSessions: number;
  distStreakSessions: number;
  earlyBreakoutStage: EarlyBreakoutStage;
  earlyEntryRiskNote: string | null;
  resistanceLevel: number | null;
  supportLevel: number | null;
  distToResistancePct: number | null;
  dumpAlert: DumpAlertInfo;
  absorption: AbsorptionAssessment;
  matchedCategories: RadarCategoryTag[];
  patternMatchCount: number;
  patternMedian5dPct: number | null;
}

export interface BrokerStockPreference {
  symbol: string;
  sessionsPresent: number;
  totalBuyValue: number;
  totalSellValue: number;
  netValue: number;
  bias: 'Accumulating' | 'Distributing' | 'Two-Way';
}

export interface BrokerRotationTimelinePoint {
  date: string;
  netValue: number;
  totalTurnover: number;
  netRatioPct: number;
  role: 'Net Buyer' | 'Net Seller' | 'Neutral';
}

export interface BrokerFingerprintProfile {
  brokerId: string;
  sessionsObserved: number;
  accumFreqPct: number;
  distFreqPct: number;
  participationConsistencyPct: number;
  avgTurnover: number;
  netFlowRecent: number;
  netFlowPrior: number;
  netFlowDelta: number;
  brokerRotationIndex: number;
  transitionType:
    | 'Seller -> Buyer'
    | 'Buyer -> Seller'
    | 'Steady Accumulator'
    | 'Steady Distributor'
    | 'Balanced';
  stockPreferences: BrokerStockPreference[];
  repeatBuyingSymbols: string[];
  repeatSellingSymbols: string[];
  historicalOutcomes: {
    buyBiasSampleCount: number;
    buyBiasAvg5dReturnPct: number | null;
    sellBiasSampleCount: number;
    sellBiasAvg5dReturnPct: number | null;
  };
  timeline: BrokerRotationTimelinePoint[];
  clientDisclaimer: string;
}

export interface PatternDnaHorizonStat {
  horizonDays: 1 | 3 | 5 | 10 | 20;
  sampleCount: number;
  medianReturnPct: number | null;
  positiveOutcomeFreqPct: number | null;
  mfePct: number | null;
  maePct: number | null;
  historicalDrawdownPct: number | null;
}

export interface PatternDnaAnalogue {
  date: string;
  symbol: string;
  similarityPct: number;
  regime: 'Bullish' | 'Neutral' | 'Bearish';
  nas: number;
  bsi: number;
  fwd5dReturnPct: number | null;
  fwd10dReturnPct: number | null;
}

export interface PatternDnaMatchResult {
  symbol: string;
  tradingDate: string;
  comparableObservationsCount: number;
  patternSimilarityPct: number;
  confidenceLabel: 'High Sample' | 'Moderate Sample' | 'Low Sample / Limited History';
  outOfSampleValidation: {
    trainSamples: number;
    validationSamples: number;
    validationHitRate5dPct: number | null;
    validationMedian5dPct: number | null;
  };
  horizons: PatternDnaHorizonStat[];
  topAnalogues: PatternDnaAnalogue[];
  limitations: string[];
  disclaimer: string;
}

export type Phase2SignalCategory =
  | 'Intraday'
  | 'Early Accumulation'
  | 'Confirmed Breakout'
  | 'Swing'
  | 'Positional'
  | 'Distribution / Exit Warning';

export interface Phase2Recommendation {
  id: string;
  symbol: string;
  companyName: string;
  sector: string;
  category: Phase2SignalCategory;
  signal: 'BUY' | 'SELL' | 'HOLD' | 'WATCH';
  signalTimestamp: string;
  dataFreshness: string;
  dataBasis: TradingDataBasis;
  ltp: number;
  changePct: number | null;
  entryZone: { low: number; high: number } | null;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  confidenceCalibration: number;
  brokerFlowEvidence: string[];
  priceVolumeEvidence: string[];
  concentrationRisk: string;
  contradictoryEvidence: string[];
  invalidationConditions: string[];
}

export interface MarketWideSectorRotationRow {
  sector: string;
  stocksTraded: number;
  accumulatingStocks: number;
  distributingStocks: number;
  totalTurnover: number;
  netTop5Flow: number;
  avgContinuousAccum: number;
  avgContinuousDist: number;
  avgBrokerRotation: number;
  rotatingBrokersCount: number;
  leaderSymbol: string;
}

export interface MarketWidePhase2Intelligence {
  tradingDate: string | null;
  availableDates: string[];
  sessionsEvaluated: number;
  marketBreadth: {
    accumulatingCount: number;
    distributingCount: number;
    neutralCount: number;
    advancers: number;
    decliners: number;
    marketBuyerConcentrationAvgPct: number;
    marketSellerConcentrationAvgPct: number;
  };
  stocksAccumulating: Phase2StockAnalysisRow[];
  stocksDistributing: Phase2StockAnalysisRow[];
  sectorFlow: MarketWideSectorRotationRow[];
  emergingLeadership: Phase2StockAnalysisRow[];
  weakeningLeadership: Phase2StockAnalysisRow[];
  rotationNarrative: string;
  observableEvidenceNotice: string;
}

export type Phase2AlertType =
  | '3_CONSEC_ACCUM'
  | '5_CONSEC_DIST'
  | 'SUDDEN_BROKER_ROTATION'
  | 'UNUSUAL_BUY_CONC'
  | 'SUDDEN_SELL_CONC'
  | 'EARLY_BREAKOUT_READY'
  | 'SUPPLY_ABSORPTION'
  | 'SELLER_EXHAUSTION'
  | 'PRICE_BROKER_DIVERGENCE'
  | 'FAILED_BREAKOUT'
  | 'DIST_AFTER_ACCUM';

export interface Phase2AlertEvent {
  id: string;
  dedupKey: string;
  tradingDate: string;
  createdAt: string;
  symbol: string;
  companyName: string;
  alertType: Phase2AlertType;
  label: string;
  severity: 'Critical' | 'High' | 'Moderate';
  message: string;
  evidence: string[];
}

export interface MarketMemoryArchetypeStat {
  archetype: string;
  totalObservations: number;
  evaluated5dCount: number;
  hitRate5dPct: number | null;
  avg5dReturnPct: number | null;
  median5dReturnPct: number | null;
  falsePositiveRatePct: number | null;
  reliabilityTrend: 'Improving' | 'Stable' | 'Weakening' | 'Insufficient Data';
  recentStrongestMatches: Array<{
    date: string;
    symbol: string;
    score: number;
    fwd5dReturnPct: number | null;
    outcome: 'Hit' | 'Failed / False Positive' | 'Pending Horizon';
  }>;
}

export interface MarketMemoryResponse {
  updatedAt: string;
  tradingDatesRecorded: number;
  totalFeatureSnapshots: number;
  archetypeRankings: MarketMemoryArchetypeStat[];
  strongestCurrentMatches: Array<{
    symbol: string;
    archetype: string;
    date: string;
    score: number;
    historicalHitRatePct: number | null;
    historicalMedian5dPct: number | null;
    historicalSamples: number;
    note: string;
  }>;
  failedAndFalsePositives: Array<{
    date: string;
    symbol: string;
    archetype: string;
    score: number;
    fwd5dReturnPct: number;
    reason: string;
  }>;
  disclaimer: string;
}

export interface Phase2RadarResponse {
  generatedAt: string;
  tradingDate: string | null;
  availableDates: string[];
  validation: FloorSheetSessionValidation | null;
  config: Phase2DetectionConfig;
  sessionsAnalyzed: number;
  categoryCounts: Record<RadarCategoryTag, number>;
  stocks: Phase2StockAnalysisRow[];
  dataAvailabilityNote: string | null;
}
