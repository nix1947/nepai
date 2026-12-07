export interface FloorSheetContract {
  contractId: string;
  symbol: string;
  buyerBrokerId: string;
  sellerBrokerId: string;
  quantity: number;
  rate: number;
  amount: number;
  tradingDate: string;
  tradedAt: string | null;
}

export type FloorSheetDataSource =
  | 'NEPSE Official'
  | 'MeroLagani Fallback'
  | 'ShareSansar Fallback'
  | 'Manual Import';

export interface FloorSheetSessionValidation {
  tradingDate: string;
  collectedAt: string;
  source: FloorSheetDataSource;
  sourceUrl: string | null;
  rawRowCount: number;
  validRowCount: number;
  duplicateContractCount: number;
  rejectedRowCount: number;
  missingFieldsCount: number;
  missingFieldsNotes: string[];
  status: 'Complete' | 'Partial' | 'Invalid';
  totalVolume: number;
  totalTurnover: number;
  totalTransactions: number;
  uniqueSymbols: number;
  uniqueBuyBrokers: number;
  uniqueSellBrokers: number;
}

export interface FloorSheetSessionFile {
  version: 1;
  validation: FloorSheetSessionValidation;
  contracts: FloorSheetContract[];
}

export interface FloorSheetRawArchiveMeta {
  tradingDate: string;
  savedAt: string;
  source: FloorSheetDataSource;
  sourceUrl: string | null;
  rawRecordCount: number;
  rawFilePath: string;
}

export type BrokerClassificationTier =
  | 'Strong Accumulation'
  | 'Moderate Accumulation'
  | 'Neutral / Hold'
  | 'Moderate Distribution'
  | 'Strong Distribution';

export interface BrokerClassificationConfig {
  minNetValueStrongAccum: number;
  minNetRatioStrongAccum: number;
  minNetValueModerateAccum: number;
  minNetRatioModerateAccum: number;
  minNetValueModerateDist: number;
  minNetRatioModerateDist: number;
  minNetValueStrongDist: number;
  minNetRatioStrongDist: number;
  minTotalTurnoverForClassification: number;
}

export const DEFAULT_BROKER_CLASSIFICATION_CONFIG: BrokerClassificationConfig = {
  minNetValueStrongAccum: 5_000_000,
  minNetRatioStrongAccum: 0.25,
  minNetValueModerateAccum: 500_000,
  minNetRatioModerateAccum: 0.08,
  minNetValueModerateDist: 500_000,
  minNetRatioModerateDist: 0.08,
  minNetValueStrongDist: 5_000_000,
  minNetRatioStrongDist: 0.25,
  minTotalTurnoverForClassification: 250_000,
};

export interface BrokerStockPosition {
  symbol: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  txCount: number;
  avgBuyPrice: number | null;
  avgSellPrice: number | null;
  netImbalancePct: number | null;
}

export interface BrokerIntelligenceRow {
  brokerId: string;
  tradingDate: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  totalTurnover: number;
  txCount: number;
  securitiesTradedCount: number;
  avgTxSize: number;
  buySellRatio: number | null;
  netAccumulationRatio: number;
  classification: BrokerClassificationTier;
  classificationRationale: string;
  topBoughtStocks: BrokerStockPosition[];
  topSoldStocks: BrokerStockPosition[];
  prevSessionNetValue: number | null;
  netValueDeltaVsPrev: number | null;
  activityShiftPct: number | null;
  matchingStats?: {
    selfMatchTxCount: number;
    selfMatchQty: number;
    selfMatchValue: number;
    matchedTurnoverPct: number;
    sessionsActive: number;
  };
}

export interface BrokerListResponse {
  tradingDate: string | null;
  availableDates: string[];
  validation: FloorSheetSessionValidation | null;
  classificationConfig: BrokerClassificationConfig;
  tierCounts: Record<BrokerClassificationTier, number>;
  brokers: BrokerIntelligenceRow[];
}

export interface BrokerSessionHistoryPoint {
  date: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  txCount: number;
  securitiesTradedCount: number;
  classification: BrokerClassificationTier;
}

export interface BrokerProfileResponse {
  brokerId: string;
  tradingDate: string;
  availableDates: string[];
  classificationConfig: BrokerClassificationConfig;
  current: BrokerIntelligenceRow;
  positions: BrokerStockPosition[];
  history: BrokerSessionHistoryPoint[];
}

export interface StockBrokerParticipant {
  brokerId: string;
  qty: number;
  value: number;
  sharePct: number;
  txCount: number;
  avgRate: number;
  netValue: number;
}

export interface StockConcentrationMetrics {
  top3BuyerPct: number;
  top5BuyerPct: number;
  top10BuyerPct: number;
  top3SellerPct: number;
  top5SellerPct: number;
  top10SellerPct: number;
  buyerHHI: number;
  sellerHHI: number;
  netBuyingConcentrationPct: number;
  deltaTop5BuyerPctVsPrev: number | null;
  deltaBuyerHhiVsPrev: number | null;
  concentrationFlag:
    | 'High Buyer Concentration'
    | 'High Seller Concentration'
    | 'Elevated Bilateral Concentration'
    | 'Balanced';
  contextualInterpretation: string;
}

export interface StockFloorSheetMetrics10 {
  bnf: number;
  bnfNormalized: number;
  nas: number;
  bsi: number;
  bci: number;
  smap: number;
  aps: number | null;
  vwbf: number;
  uas: number;
  drs: number;
  pvbc: number;
}

export interface MetricFormulaDoc {
  key: string;
  code: string;
  name: string;
  range: string;
  formula: string;
  interpretation: string;
  caveats: string;
}

export interface StockFloorSheetTradeSizeProxy {
  largeBlockThresholdNpr: number;
  largeBlockValuePct: number;
  smallTicketValuePct: number;
  avgTradeSizeNpr: number;
  largeBuyerConcentrationPct: number;
  proxyLabel:
    | 'Large-Ticket / Block Dominant'
    | 'Mixed Size Flow'
    | 'Small-Ticket / Retail Dominant';
  disclaimer: string;
}

export interface StockFloorSheetSummaryRow {
  symbol: string;
  companyName: string;
  sector: string;
  tradingDate: string;
  ltp: number | null;
  changePct: number | null;
  totalQty: number;
  totalValue: number;
  txCount: number;
  activeBuyBrokers: number;
  activeSellBrokers: number;
  netTop5FlowValue: number;
  grossAccumulatingBrokersValue: number;
  grossDistributingBrokersValue: number;
  topBuyBrokers: StockBrokerParticipant[];
  topSellBrokers: StockBrokerParticipant[];
  tradeSizeProxy: StockFloorSheetTradeSizeProxy;
  concentration: StockConcentrationMetrics;
  metrics: StockFloorSheetMetrics10;
  unusualFlags: string[];
  matchingStats?: {
    selfMatchTxCount: number;
    selfMatchQty: number;
    selfMatchValue: number;
    selfMatchPct: number;
    twoWayChurnValue: number;
    twoWayChurnPct: number;
    topMatchingBrokers: Array<{
      brokerId: string;
      txCount: number;
      qty: number;
      value: number;
    }>;
    sessionsActive: number;
    netAccumDays: number;
    netDistDays: number;
  };
}

export interface StockFloorSheetHistoryPoint {
  date: string;
  totalQty: number;
  totalValue: number;
  txCount: number;
  close: number | null;
  changePct: number | null;
  nas: number;
  bsi: number;
  bci: number;
  drs: number;
  top5BuyerPct: number;
  top5SellerPct: number;
  netTop5FlowValue: number;
}

export interface StockRepeatedBrokerParticipation {
  brokerId: string;
  side: 'Buy' | 'Sell' | 'Both';
  txCount: number;
  shareOfStockPct: number;
  netValue: number;
  buyValue: number;
  sellValue: number;
}

export interface StockFloorSheetDetailResponse {
  tradingDate: string;
  availableDates: string[];
  validation: FloorSheetSessionValidation;
  stock: StockFloorSheetSummaryRow;
  historicalTrends: StockFloorSheetHistoryPoint[];
  largeContracts: FloorSheetContract[];
  repeatedParticipationBrokers: StockRepeatedBrokerParticipation[];
}

export interface FloorSheetUnusualAlert {
  id: string;
  symbol: string;
  companyName: string;
  kind:
    | 'Concentration Spike'
    | 'Repeated Broker Block'
    | 'High Unusual Activity'
    | 'Distribution Risk'
    | 'Self-Cross Activity';
  severity: 'High' | 'Moderate';
  headline: string;
  detail: string;
}

export interface SectorBrokerFlowRow {
  sector: string;
  stocksTraded: number;
  totalValue: number;
  totalQty: number;
  txCount: number;
  netTop5FlowValue: number;
  avgNas: number;
  avgBsi: number;
  avgDrs: number;
  leaderSymbol: string;
}

export interface FloorSheetDashboardResponse {
  tradingDate: string | null;
  availableDates: string[];
  validation: FloorSheetSessionValidation | null;
  classificationConfig: BrokerClassificationConfig;
  marketSummary: {
    totalTurnover: number;
    totalQty: number;
    totalTransactions: number;
    activeStocks: number;
    activeBrokers: number;
    strongAccumBrokers: number;
    strongDistBrokers: number;
    netTop5FlowValue: number;
    medianNas: number;
    medianDrs: number;
  };
  topAccumulatedStocks: StockFloorSheetSummaryRow[];
  topDistributedStocks: StockFloorSheetSummaryRow[];
  topBrokersAccumulating: BrokerIntelligenceRow[];
  topBrokersDistributing: BrokerIntelligenceRow[];
  topBrokersMatching?: BrokerIntelligenceRow[];
  unusualActivityAlerts: FloorSheetUnusualAlert[];
  sectorBrokerFlow: SectorBrokerFlowRow[];
  allStocks: StockFloorSheetSummaryRow[];
  historicalWindow?: {
    enabled: boolean;
    requestedDays: number;
    actualDays: number;
    startDate: string;
    endDate: string;
    dates: string[];
    totalMatchingValue: number;
    totalMatchingQty: number;
    totalMatchingTransactions: number;
    matchingSharePct: number;
  };
  dataAvailabilityNote: string | null;
}

export type TradingSignalVerdict = 'BUY' | 'SELL' | 'HOLD' | 'WATCHLIST';

export type TradingDataBasis =
  | 'EOD-Derived'
  | 'Live Intraday + EOD Floor Sheet';

export interface TradingIntelligenceSignal {
  symbol: string;
  companyName: string;
  sector: string;
  tradingDate: string;
  dataBasis: TradingDataBasis;
  dataBasisNote: string;
  signal: TradingSignalVerdict;
  confidenceScore: number;
  ltp: number;
  changePct: number | null;
  entryZone: { low: number; high: number } | null;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  riskRewardRatio: number | null;
  supportingMetrics: {
    nas: number;
    bsi: number;
    bci: number;
    aps: number | null;
    drs: number;
    pvbc: number;
    rsi14: number | null;
    vsSma20Pct: number | null;
    vwapPct: number | null;
    vwapBasis: 'Live Intraday' | 'EOD Typical/Reported' | 'Unavailable';
    supportLevel: number | null;
    resistanceLevel: number | null;
    volumeRatio20d: number | null;
  };
  brokerActivityExplanation: string;
  reasonsAgainst: string[];
  invalidationConditions: string[];
  regulatoryContext?: {
    riskScore: number;
    opportunityScore: number;
    activeAlertsCount: number;
    summary: string;
    linkedDocIds: string[];
    topAlertTitle: string | null;
    upcomingDeadline: string | null;
  } | null;
}

export interface TradingIntelligenceResponse {
  generatedAt: string;
  tradingDate: string | null;
  availableDates: string[];
  dataBasis: TradingDataBasis;
  counts: Record<TradingSignalVerdict, number>;
  signals: TradingIntelligenceSignal[];
  dataAvailabilityNote: string | null;
}

export type EarlyRadarPatternType =
  | 'Early Accumulation Alert'
  | 'Sudden Broker Rotation'
  | 'Hidden Distribution Pattern'
  | 'Unusual Concentration'
  | 'Strong Buying / Weak Price'
  | 'Unconfirmed Price Rally';

export interface EarlyRadarSignalItem {
  id: string;
  symbol: string;
  companyName: string;
  sector: string;
  tradingDate: string;
  patternType: EarlyRadarPatternType;
  strengthScore: number;
  severity: 'High' | 'Moderate' | 'Watch';
  ltp: number;
  changePct: number | null;
  totalValue: number;
  evidenceMetrics: Array<{ label: string; value: string }>;
  explanation: string;
  invalidationConditions: string[];
  probabilisticNotice: string;
}

export interface EarlyAccumulationRadarResponse {
  generatedAt: string;
  tradingDate: string | null;
  availableDates: string[];
  sessionsAnalyzed: number;
  byPattern: Record<EarlyRadarPatternType, number>;
  alerts: EarlyRadarSignalItem[];
  dataAvailabilityNote: string | null;
}

export type FloorSheetBacktestHorizon = 1 | 3 | 5 | 10;

export interface FloorSheetBacktestConditionStat {
  regime: 'Bullish' | 'Neutral' | 'Bearish';
  trades: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
}

export interface FloorSheetBacktestTrade {
  entryDate: string;
  exitDate: string;
  symbol: string;
  signal: 'BUY' | 'SELL';
  confidenceScore: number;
  entryPrice: number;
  exitPrice: number;
  returnPct: number;
  win: boolean;
  nas: number;
  bsi: number;
  drs: number;
  regime: 'Bullish' | 'Neutral' | 'Bearish';
}

export interface FloorSheetBacktestResponse {
  generatedAt: string;
  horizonDays: FloorSheetBacktestHorizon;
  datesEvaluated: number;
  strictlyCausal: true;
  totalSignalsEvaluated: number;
  buySignalsCount: number;
  sellSignalsCount: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  medianReturnPct: number | null;
  maxDrawdownPct: number | null;
  profitFactor: number | null;
  avgRiskRewardAchieved: number | null;
  bySignal: Record<
    'BUY' | 'SELL',
    { count: number; winRatePct: number | null; avgReturnPct: number | null }
  >;
  byMarketCondition: FloorSheetBacktestConditionStat[];
  recentTrades: FloorSheetBacktestTrade[];
  methodologyNote: string;
}
