export type BrokerClassification =
  | 'Strong Accumulation'
  | 'Moderate Accumulation'
  | 'Neutral / Hold'
  | 'Moderate Distribution'
  | 'Strong Distribution';

export type TradingSignalAction = 'BUY' | 'SELL' | 'HOLD' | 'WATCHLIST';

export type SignalDataMode = 'EOD_DERIVED' | 'LIVE_INTRADAY';

export type RadarAlertType =
  | 'early_accumulation'
  | 'broker_rotation'
  | 'hidden_distribution'
  | 'unusual_concentration'
  | 'stealth_absorption'
  | 'unconfirmed_rally';

export interface FloorSheetContract {
  contractId: string;
  symbol: string;
  securityName: string;
  buyerBrokerId: string;
  buyerBrokerName: string;
  sellerBrokerId: string;
  sellerBrokerName: string;
  quantity: number;
  rate: number;
  amount: number;
  businessDate: string;
  tradeTime: string | null;
}

export interface FloorSheetCollectionMetadata {
  businessDate: string;
  collectedAt: string;
  source: 'nepse_official' | 'sharesansar' | 'hybrid';
  sourceUrl: string;
  marketStatusAtFetch: string | null;
  expectedContracts: number | null;
  fetchedContracts: number;
  uniqueContracts: number;
  duplicateContractsRemoved: number;
  rejectedMalformedRows: number;
  completenessRatio: number | null;
  isComplete: boolean;
  reportedTotalQty: number | null;
  reportedTotalAmount: number | null;
  computedTotalQty: number;
  computedTotalAmount: number;
  attempts: number;
  warnings: string[];
}

export interface StoredFloorSheetDay {
  metadata: FloorSheetCollectionMetadata;
  contracts: FloorSheetContract[];
}

export interface FloorSheetCollectionLogEntry {
  id: string;
  timestamp: string;
  targetDate: string;
  businessDate: string | null;
  status: 'success' | 'holiday' | 'timeout' | 'error' | 'skipped';
  source: string;
  contractsSaved: number;
  todayPriceRowsSaved: number;
  completenessRatio: number | null;
  attempts: number;
  durationMs: number;
  message: string;
  warnings: string[];
}

export interface BrokerStockShare {
  symbol: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  txCount: number;
}

export interface BrokerSummaryRow {
  brokerId: string;
  brokerName: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  totalTurnover: number;
  txCount: number;
  buyTxCount: number;
  sellTxCount: number;
  securitiesTraded: number;
  avgTxSize: number;
  buySellRatio: number | null;
  netAccumulationPct: number;
  classification: BrokerClassification;
  classificationReason: string;
  topBoughtStocks: BrokerStockShare[];
  topSoldStocks: BrokerStockShare[];
  turnoverDeltaPct: number | null;
  netValueDelta: number | null;
  prevClassification: BrokerClassification | null;
}

export interface BrokerClassificationThresholds {
  minTurnoverForStrongNpr: number;
  minNetValueForStrongNpr: number;
  minSecuritiesForStrong: number;
  strongAccumNetPct: number;
  strongAccumBuySellRatio: number;
  modAccumNetPct: number;
  modAccumBuySellRatio: number;
  modDistNetPct: number;
  modDistBuySellRatio: number;
  strongDistNetPct: number;
  strongDistBuySellRatio: number;
}

export interface StockBrokerParticipant {
  brokerId: string;
  brokerName: string;
  buyQty: number;
  buyValue: number;
  sellQty: number;
  sellValue: number;
  netQty: number;
  netValue: number;
  txCount: number;
  buySharePct: number;
  sellSharePct: number;
}

export interface StockSizeTierBreakdown {
  blockMinNpr: number;
  midMinNpr: number;
  blockTxCount: number;
  blockBuyValue: number;
  blockSellValue: number;
  blockNetValue: number;
  midTxCount: number;
  midValue: number;
  retailTxCount: number;
  retailBuyValue: number;
  retailSellValue: number;
  retailNetValue: number;
  proxyDisclaimer: string;
}

export interface AdvancedFloorSheetMetrics {
  bnf: number; // Broker Net Flow [-100, +100]
  nas: number; // Net Accumulation Score [0, 100]
  bsi: number; // Buyer-Seller Imbalance [-100, +100]
  bci: number; // Broker Concentration Index [0, 100]
  smap: number; // Smart Money Activity Proxy [0, 100]
  aps: number | null; // Accumulation Persistence Score [0, 100]
  vwbf: number; // Volume-Weighted Broker Flow [-100, +100]
  uas: number; // Unusual Activity Score [0, 100]
  drs: number; // Distribution Risk Score [0, 100]
  pvbc: number; // Price-Volume-Broker Confirmation [0, 100]
}

export interface StockConcentrationMetrics {
  buyerTop3Pct: number;
  buyerTop5Pct: number;
  buyerTop10Pct: number;
  sellerTop3Pct: number;
  sellerTop5Pct: number;
  sellerTop10Pct: number;
  buyerHHI: number;
  sellerHHI: number;
  netBuyingConcentrationPct: number;
  buyerTop5DeltaPct: number | null;
  sellerTop5DeltaPct: number | null;
  buyerHhiDelta: number | null;
  dominanceFlag: string | null;
  dominanceContext: string;
}

export interface UnusualActivityFlag {
  symbol: string;
  kind: 'large_block' | 'cross_trade' | 'repeated_sweep' | 'concentration_spike' | 'turnover_shock';
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  brokerId?: string;
  amountNpr?: number;
}

export interface StockFloorSheetSummary {
  date: string;
  symbol: string;
  securityName: string;
  sector: string;
  totalQty: number;
  totalValue: number;
  txCount: number;
  avgRate: number;
  closePrice: number | null;
  diffPct: number | null;
  vwap: number | null;
  marketCapNpr?: number | null;
  marketCapCr?: number | null;
  marketCapTier?: 'Large' | 'Mid' | 'Small' | 'Micro' | null;
  turnoverPctOfMcap?: number | null;
  netAccumPctOfMcap?: number | null;
  activeBuyingBrokers: number;
  activeSellingBrokers: number;
  netBrokerAccumulationQty: number;
  netBrokerAccumulationValue: number;
  concentration: StockConcentrationMetrics;
  top5Buyers: StockBrokerParticipant[];
  top5Sellers: StockBrokerParticipant[];
  sizeTiers: StockSizeTierBreakdown;
  metrics: AdvancedFloorSheetMetrics;
  unusualFlags: UnusualActivityFlag[];
}

export interface EarlyAccumulationAlert {
  symbol: string;
  securityName: string;
  sector: string;
  alertType: RadarAlertType;
  title: string;
  score: number;
  sessionsAnalyzed: number;
  priceChangePct: number | null;
  periodPriceChangePct: number | null;
  turnoverNpr: number;
  marketCapCr?: number | null;
  netAccumPctOfMcap?: number | null;
  turnoverPctOfMcap?: number | null;
  bnf: number;
  nas: number;
  drs: number;
  bci: number;
  explanation: string;
  evidence: string[];
  invalidationConditions: string[];
}

export interface MetricFormulaDoc {
  code: keyof AdvancedFloorSheetMetrics;
  name: string;
  scale: string;
  formula: string;
  interpretation: string;
}

export interface FloorSheetDashboardResponse {
  date: string;
  availableDates: string[];
  metadata: FloorSheetCollectionMetadata;
  summary: {
    totalTurnover: number;
    totalQty: number;
    totalContracts: number;
    activeStocks: number;
    activeBrokers: number;
    marketBuyerTop5AvgPct: number;
    marketSellerTop5AvgPct: number;
    marketBuyerHhiAvg: number;
    strongAccumBrokers: number;
    strongDistBrokers: number;
    totalMarketCapCr?: number | null;
    turnoverPctOfMcap?: number | null;
  };
  topBuyingBrokers: BrokerSummaryRow[];
  topSellingBrokers: BrokerSummaryRow[];
  topAccumulatedStocks: StockFloorSheetSummary[];
  topDistributedStocks: StockFloorSheetSummary[];
  unusualAlerts: UnusualActivityFlag[];
  radarAlerts: EarlyAccumulationAlert[];
  thresholds: BrokerClassificationThresholds;
  formulas: MetricFormulaDoc[];
}

export interface BrokerLeaderboardResponse {
  date: string;
  previousDate: string | null;
  availableDates: string[];
  thresholds: BrokerClassificationThresholds;
  brokers: BrokerSummaryRow[];
  summary: {
    totalBrokers: number;
    strongAccumCount: number;
    modAccumCount: number;
    neutralCount: number;
    modDistCount: number;
    strongDistCount: number;
  };
}

export interface StockFloorSheetDetailResponse {
  date: string;
  previousDate: string | null;
  availableDates: string[];
  stock: StockFloorSheetSummary;
  allBuyers: StockBrokerParticipant[];
  allSellers: StockBrokerParticipant[];
  largestContracts: FloorSheetContract[];
  historicalTrend: Array<{
    date: string;
    totalQty: number;
    totalValue: number;
    txCount: number;
    bnf: number;
    nas: number;
    bsi: number;
    bci: number;
    drs: number;
    buyerTop5Pct: number;
    sellerTop5Pct: number;
    closePrice: number | null;
    diffPct: number | null;
  }>;
  radarMatches: EarlyAccumulationAlert[];
}

export interface FloorSheetTradingRecommendation {
  symbol: string;
  securityName: string;
  sector: string;
  date: string;
  dataMode: SignalDataMode;
  asOfTimestamp: string;
  signal: TradingSignalAction;
  confidenceScore: number;
  closePrice: number;
  changePct: number | null;
  marketCapCr?: number | null;
  marketCapTier?: 'Large' | 'Mid' | 'Small' | 'Micro' | null;
  turnoverPctOfMcap?: number | null;
  entryZone: { low: number; high: number };
  stopLoss: number;
  target1: number;
  target2: number;
  riskRewardRatio: number;
  indicators: {
    rsi14: number | null;
    sma20: number | null;
    sma50: number | null;
    ma120: number | null;
    vwap: number | null;
    vwapDiffPct: number | null;
    volumeRatio20d: number | null;
    supportLevel: number | null;
    resistanceLevel: number | null;
  };
  floorMetrics: AdvancedFloorSheetMetrics;
  supportingMetrics: string[];
  brokerActivityExplanation: string;
  reasonsAgainstTrade: string[];
  invalidationConditions: string[];
}

export interface FloorSheetBacktestResult {
  mode: 'exact_floorsheet' | 'hybrid_historical_plus_floorsheet';
  floorsheetDatesTested: number;
  holdingDays: number;
  totalSignals: number;
  buySignals: number;
  sellSignals: number;
  signalAccuracyPct: number | null;
  winRatePct: number | null;
  avgReturnPct: number | null;
  maxDrawdownPct: number | null;
  profitFactor: number | null;
  avgRiskReward: number | null;
  lookaheadPreventionNote: string;
  limitationsNote: string;
  byCondition: Array<{
    condition: string;
    trades: number;
    winRatePct: number | null;
    avgReturnPct: number | null;
  }>;
  sampleTrades: Array<{
    symbol: string;
    signalDate: string;
    entryDate: string;
    exitDate: string;
    signal: TradingSignalAction;
    entryPrice: number;
    exitPrice: number;
    returnPct: number;
    outcome: 'WIN' | 'LOSS';
    basis: 'floorsheet_exact' | 'ohlcv_proxy';
  }>;
}

export interface TradingIntelligenceResponse {
  date: string;
  availableDates: string[];
  dataMode: SignalDataMode;
  asOfTimestamp: string;
  dataFreshnessNote: string;
  summary: {
    totalAnalyzed: number;
    buyCount: number;
    sellCount: number;
    watchlistCount: number;
    holdCount: number;
  };
  recommendations: FloorSheetTradingRecommendation[];
  radarAlerts: EarlyAccumulationAlert[];
  backtest: FloorSheetBacktestResult;
}
