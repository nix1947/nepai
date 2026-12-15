import type { BullishPatternCandidateRead } from './tradeDesk';

export type DataFreshnessStatus = 'LIVE' | 'DELAYED' | 'HISTORICAL_EOD';

export type RecommendationTabId =
  | 'top_picks'
  | 'nepse_alpha_leaders'
  | 'accum_explosive'
  | 'downtrend_reversal'
  | 'early_accumulation'
  | 'breakout_candidates'
  | 'confirmed_breakouts'
  | 'volume_surge'
  | 'floorsheet_intelligence'
  | 'momentum_leaders'
  | 'consolidation_breakouts'
  | 'pullback_opportunities'
  | 'fundamentally_strong'
  | 'high_risk_avoid';

export interface RecommendationTabMeta {
  id: RecommendationTabId;
  label: string;
  shortLabel: string;
  description: string;
  isWarningTab?: boolean;
}

export const RECOMMENDATION_TABS: RecommendationTabMeta[] = [
  {
    id: 'top_picks',
    label: 'Top Picks',
    shortLabel: 'Top Picks',
    description: 'Highest consolidated multi-factor opportunities across technical, floorsheet, volume, and fundamentals.',
  },
  {
    id: 'nepse_alpha_leaders',
    label: 'NEPSE Alpha Outperformers',
    shortLabel: 'NEPSE Alpha',
    description:
      'Uptrending RS leaders (EMA20 > EMA50, RS20+ & sector tailwind) with heavy Up/Down volume accumulation and high NEPSE upside capture entered on quiet coils.',
  },
  {
    id: 'accum_explosive',
    label: 'Accumulation → Explosive Breakout',
    shortLabel: 'Accum → Explosive',
    description: 'Long-term sideways accumulation boxes with gradually rising support, repeated bullish green candles, increasing buying pressure, and volume expansion before major surges.',
  },
  {
    id: 'downtrend_reversal',
    label: 'Downtrend → Bullish Reversal',
    shortLabel: 'Downtrend Reversal',
    description: 'Prolonged downtrends forming a stable bottom, developing volume-supported accumulation clusters, creating higher lows, and reversing into a volume-backed breakout.',
  },
  {
    id: 'early_accumulation',
    label: 'Early Accumulation',
    shortLabel: 'Early Accum',
    description: 'Quiet floorsheet accumulation & broker absorption before wide price expansion.',
  },
  {
    id: 'breakout_candidates',
    label: 'Breakout Candidates',
    shortLabel: 'Breakout Watch',
    description: 'Stocks coiling near resistance with volatility contraction and rising relative volume.',
  },
  {
    id: 'confirmed_breakouts',
    label: 'Confirmed Breakouts',
    shortLabel: 'Confirmed BO',
    description: 'Price breakout above resistance backed by volume, turnover acceleration, and floorsheet confirmation.',
  },
  {
    id: 'volume_surge',
    label: 'Volume Surge',
    shortLabel: 'Vol Surge',
    description: 'Unusual RVOL and turnover acceleration relative to 20-day liquidity norms.',
  },
  {
    id: 'floorsheet_intelligence',
    label: 'Floorsheet Intelligence',
    shortLabel: 'Floorsheet Intel',
    description: 'Strong net accumulation score, repeated institutional buyers, and favorable buy/sell concentration.',
  },
  {
    id: 'momentum_leaders',
    label: 'Momentum Leaders',
    shortLabel: 'Momentum',
    description: 'Top relative strength vs NEPSE, bullish EMA alignment, ADX trend strength, and strong closes.',
  },
  {
    id: 'consolidation_breakouts',
    label: 'Consolidation Breakouts',
    shortLabel: 'Coil Breakouts',
    description: 'Tight range compression or volume dry-up followed by clean expansion.',
  },
  {
    id: 'pullback_opportunities',
    label: 'Pullback Opportunities',
    shortLabel: 'Pullbacks',
    description: 'Constructive uptrends pulling back to EMA20 / VWAP support zones with healthy RSI.',
  },
  {
    id: 'fundamentally_strong',
    label: 'Fundamentally Strong',
    shortLabel: 'Fundamental',
    description: 'Attractive valuation margin of safety, earnings quality, and next-quarter catalyst tailwinds.',
  },
  {
    id: 'high_risk_avoid',
    label: 'High-Risk / Avoid',
    shortLabel: 'High-Risk / Avoid',
    description: 'Distribution warnings, false breakouts, weak liquidity, lock-in overhangs, or weak fundamentals.',
    isWarningTab: true,
  },
];

export type BreakoutClassification =
  | 'Early Breakout Setup'
  | 'Breakout Confirmation'
  | 'Strong Breakout'
  | 'Failed Breakout'
  | 'Distribution Warning'
  | 'Range / Neutral';

export interface ConsolidatedScoreBreakdown {
  technicalTrendScore: number; // 0..100
  breakoutScore: number; // 0..100
  volumeTurnoverScore: number; // 0..100
  floorsheetScore: number; // 0..100
  relativeStrengthScore: number; // 0..100
  fundamentalScore: number; // 0..100
  riskLiquidityPenalty: number; // 0..30
  consolidatedOpportunityScore: number; // 0..100
}

export interface LiveRecommendationItem {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number;
  prevClose: number;
  changePct: number;
  volume: number;
  turnoverCr: number;
  avg20dVolume: number | null;
  avg20dTurnoverCr: number | null;
  rvol20: number;
  rto20: number;
  closePosPct: number;
  breakoutClassification: BreakoutClassification;
  breakoutReasons: string[];
  floorsheet: {
    sessionsAnalyzed: number;
    nasLatest: number | null;
    nasNDayAvg: number | null;
    netFlowWindowCr: number | null;
    repeatedBuyersCount: number;
    top3BuyerSharePct: number | null;
    top3SellerSharePct: number | null;
    brokerAccumPrice: number | null;
    brokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | null;
    distFromAccumPricePct: number | null;
    stealthAccumulation: boolean;
    distributionWarning: boolean;
    topAccumPctOfPaidUp?: number | null;
    topAccumPctOfFloat?: number | null;
    leadAccumBrokerId?: string | null;
    leadAccumBrokerPctOfFloat?: number | null;
    summaryNote: string;
  };
  technicals: {
    rsi14: number | null;
    macdHist: number | null;
    adx14: number | null;
    adxTrendLabel: string;
    atr14: number | null;
    atrPct: number | null;
    volatilityContractionRatio: number | null;
    ema20: number | null;
    ema50: number | null;
    supportLevel: number | null;
    resistanceLevel: number | null;
    rsVsNepse20dPct: number | null;
    rsVsNepse5dPct?: number | null;
    rsVsNepse10dPct?: number | null;
    upDownVol20Ratio?: number | null;
    upsideCaptureRatio?: number | null;
    alphaOutperformerScore?: number | null;
  };
  fundamentals: {
    hasData: boolean;
    fundamentalScore: number;
    verdict: string;
    marginOfSafetyPct: number | null;
    pe: number | null;
    roePct: number | null;
    nextQuarterDirection: string;
    lockInOverhangFlag: boolean;
    regulatoryStanding: string;
  };
  scores: ConsolidatedScoreBreakdown;
  tradePlan: {
    entryZoneLow: number;
    entryZoneHigh: number;
    idealEntry: number;
    stopLoss: number;
    target1: number;
    target2: number;
    netAfterCostRr: number | null;
    suggestedShares: number;
    allocatedCapitalNpr: number;
  };
  matchingTabs: RecommendationTabId[];
  primaryTab: RecommendationTabId;
  patternSetup?: BullishPatternCandidateRead | null;
  accumExplosiveSetup?: BullishPatternCandidateRead | null;
  downtrendReversalSetup?: BullishPatternCandidateRead | null;
  explanation: string;
  warnings: string[];
  signalGeneratedAt: string;
  latestDataTimestamp: string;
  dataFreshness: DataFreshnessStatus;
}

export interface SmartMoneyRadarItem {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number;
  changePct: number;
  nasWindowAvg: number;
  netFlowWindowCr: number;
  repeatedBuyersCount: number;
  top3BuyerSharePct: number;
  avgBuyPriceShiftPct: number | null;
  priceChangeWindowPct: number | null;
  convictionScore: number;
  signalLabel: 'Pre-Breakout Absorption' | 'Persistent Broker Accumulation' | 'Stealth Distribution Risk';
  topBrokers: Array<{ brokerId: string; netValueCr: number; buyDays: number; sharePct: number }>;
  explanation: string;
}

export interface ScannerHitItem {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number;
  changePct: number;
  rvol20: number;
  volatilityContractionRatio: number | null;
  dryUpRatio: number | null;
  distTo20dHighPct: number | null;
  breakoutClassification: BreakoutClassification;
  consolidatedScore: number;
  reason: string;
}

export interface RsLeaderRow {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number;
  ret5dPct: number | null;
  ret20dPct: number | null;
  rsVsNepse20dPct: number | null;
  rsVsNepse5dPct?: number | null;
  upDownVol20Ratio?: number | null;
  upsideCaptureRatio?: number | null;
  alphaOutperformerScore?: number | null;
  rvol20: number;
  consolidatedScore: number;
  rank: number;
}

export interface SectorRotationItem {
  sector: string;
  stocksCount: number;
  advancers: number;
  decliners: number;
  avgChangePct: number;
  avg20dReturnPct: number | null;
  turnoverCr: number;
  turnoverSharePct: number;
  shareDelta5dPct: number;
  rotationPhase: string;
  topSymbol: string | null;
}

export interface HistoricalPatternMatch {
  symbol: string;
  currentWindowEnd: string;
  matchedStartDate: string;
  matchedEndDate: string;
  similarityScore: number; // 0..100
  subsequent5dReturnPct: number | null;
  subsequent10dReturnPct: number | null;
  summary: string;
}

export interface SignalEffectivenessSummary {
  totalSnapshotsLogged: number;
  pendingCount: number;
  approvedOrTradedCount: number;
  rejectedOrSkippedCount: number;
  resolvedCount: number;
  minSampleForWinRate: number;
  winRatePct: number | null;
  avgNetReturnPct: number | null;
  validationStatus: 'insufficient_history' | 'early_sample' | 'validated';
  validationNote: string;
  byTab: Array<{
    tabId: RecommendationTabId;
    label: string;
    totalLogged: number;
    resolvedCount: number;
    wins: number;
    winRatePct: number | null;
    avgNetReturnPct: number | null;
  }>;
}

export interface TradeDeskIntelligenceResponse {
  generatedAt: string;
  tradingDate: string;
  latestDataTimestamp: string;
  dataFreshness: DataFreshnessStatus;
  dataFreshnessNote: string;
  marketRegime: {
    label: 'Bullish' | 'Sideways' | 'Bearish';
    nepseIndexValue: number | null;
    nepseChangePct: number | null;
    nepse20dReturnPct: number | null;
    advancers: number;
    decliners: number;
    unchanged: number;
    totalTurnoverCr: number;
    marketSummary: string;
  };
  floorsheetCoverage: {
    requestedDays: number;
    availableSessions: number;
    datesUsed: string[];
    coverageNote: string;
  };
  tabs: Record<RecommendationTabId, LiveRecommendationItem[]>;
  allRanked: LiveRecommendationItem[];
  smartMoneyRadar: SmartMoneyRadarItem[];
  preBreakoutScanner: ScannerHitItem[];
  volumeDryUpExpansionScanner: ScannerHitItem[];
  falseBreakoutTraps: ScannerHitItem[];
  rsLeaderboard: RsLeaderRow[];
  sectorRotation: SectorRotationItem[];
  patternMatches: HistoricalPatternMatch[];
  signalEffectiveness: SignalEffectivenessSummary;
}

export interface CapitalStructureMetrics {
  paidUpCapitalNpr: number | null;
  paidUpShares: number | null;
  floatedShares: number | null;
  promoterHoldingPct: number | null;
  publicHoldingPct: number | null;
  lockedHoldingPct: number | null;
  lockInEndDate: string | null;
  capitalSource: 'Verified Financial Statement' | 'Verified Company Profile' | 'Unverified';
  floatSource: 'Verified Public Float' | 'CDSC Public % Estimate' | 'Unverified';
  isEstimatedFloat: boolean;
  verifiedTopBrokers1Y: Array<{
    brokerId: string;
    units: number | null;
    unitsLabel: string;
  }>;
}

export interface SymbolBrokerAccumRow {
  brokerId: string;
  buyQty: number;
  sellQty: number;
  netQty: number;
  buyValueCr: number;
  sellValueCr: number;
  netValueCr: number;
  buyDays: number;
  sellDays: number;
  netBuyDays: number;
  avgBuyRate: number;
  avgSellRate: number;
  sharePct: number;
  pctOfPaidUpShares: number | null;
  pctOfFloatedShares: number | null;
  isEstimatedFlow: true;
  verified1YMatchLabel: string | null;
}

export interface BrokerIntelligentInsight {
  category:
    | 'Unusual Accumulation'
    | 'Distribution Pattern'
    | 'Smart-Money Activity'
    | 'Breakout Opportunity';
  severity: 'positive' | 'warning' | 'neutral';
  title: string;
  detail: string;
}

export interface NDayBrokerSummary {
  brokerId: string;
  buyQty: number;
  buyValueCr: number;
  sellQty: number;
  sellValueCr: number;
  netQty: number;
  netValueCr: number;
  activeDays: number;
  netBuyDays: number;
  symbolsTraded: number;
  avgBuyRate: number | null;
  avgSellRate: number | null;
  topAccumulatedSymbols: Array<{
    symbol: string;
    netQty: number;
    netValueCr: number;
    buyDays: number;
    pctOfPaidUpShares: number | null;
    pctOfFloatedShares: number | null;
  }>;
  topDistributedSymbols: Array<{
    symbol: string;
    netQty: number;
    netValueCr: number;
    pctOfPaidUpShares: number | null;
    pctOfFloatedShares: number | null;
  }>;
}

export interface NDayFloorsheetSymbolIntel {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number;
  priceChangeWindowPct: number | null;
  sessionsPresent: number;
  totalTurnoverCr: number;
  totalVolume: number;
  cumulativeBuyQty: number;
  cumulativeSellQty: number;
  avgDailyTurnoverCr: number;
  avgNas: number;
  latestNas: number;
  avgDrs: number;
  avgBsi: number;
  netTop5FlowCr: number;
  top3BuyerConcentrationPct: number;
  top5BuyerConcentrationPct: number;
  top3SellerConcentrationPct: number;
  repeatedBuyers: Array<{
    brokerId: string;
    buyDays: number;
    netBuyDays: number;
    buyQty: number;
    sellQty: number;
    netQty: number;
    totalBuyValueCr: number;
    netValueCr: number;
    avgBuyRate: number;
    sharePct: number;
    pctOfPaidUpShares: number | null;
    pctOfFloatedShares: number | null;
  }>;
  topSellers: Array<{
    brokerId: string;
    sellDays: number;
    buyQty: number;
    sellQty: number;
    netQty: number;
    netValueCr: number;
    avgSellRate: number;
    sharePct: number;
    pctOfPaidUpShares: number | null;
    pctOfFloatedShares: number | null;
  }>;
  brokerNetLedger: SymbolBrokerAccumRow[];
  topDistributingBrokers: SymbolBrokerAccumRow[];
  activeBrokersCount?: number;
  datesUsed?: string[];
  brokerVolumeLedger?: SymbolBrokerAccumRow[];
  topAccumTotalNetShares: number;
  topAccumTotalNetValueCr: number;
  topAccumPctOfPaidUp: number | null;
  topAccumPctOfFloat: number | null;
  leadAccumBrokerId: string | null;
  leadAccumBrokerNetShares: number;
  leadAccumBrokerPctOfPaidUp: number | null;
  leadAccumBrokerPctOfFloat: number | null;
  brokerDataMode: 'Full Contract Ledger' | 'Daily Top-5 Summary Fallback';
  hasFundamentalData: boolean;
  fundamentalSnapshot?: {
    verdict: string;
    masterScore: number;
    pe: number | null;
    roePct: number | null;
    marginOfSafetyPct: number | null;
    nextQuarterDirection: string;
    lockInOverhangFlag: boolean;
    regulatoryStanding: string;
  };
  capitalStructure: CapitalStructureMetrics;
  verifiedVsEstimatedNote: string;
  intelligentInsights: BrokerIntelligentInsight[];
  avgBuyPriceRecent: number | null;
  avgBuyPricePrior: number | null;
  avgBuyPriceShiftPct: number | null;
  brokerAccumWap: number | null;
  brokerAccumSource: 'Broker Accum Avg' | 'Floorsheet VWAP' | null;
  distFromAccumPricePct: number | null;
  unusualBrokerParticipation: boolean;
  preBreakoutAccumulation: boolean;
  stealthDistributionWarning: boolean;
  accumulationScore: number; // 0..100
  distributionScore: number; // 0..100
  patternLabel:
    | 'Consistent Institutional Accumulation'
    | 'Pre-Breakout Absorption'
    | 'Stealth Distribution Despite Rising Price'
    | 'Active Two-Way Churn'
    | 'Balanced / Low Conviction';
  explanation: string;
}

export interface NDayFloorsheetResponse {
  generatedAt: string;
  requestedWindowDays: number;
  sessionsAnalyzed: number;
  datesUsed: string[];
  dataCoverageNote: string;
  provenanceNote: string;
  summaryStats: {
    symbolsAnalyzed: number;
    withFundamentalData: number;
    withoutFundamentalData: number;
    withVerifiedFloat: number;
    unusualAccumulationCount: number;
    smartMoneyCount: number;
    distributionAlertCount: number;
    breakoutCandidateCount: number;
  };
  marketInsights: Array<{
    category: BrokerIntelligentInsight['category'];
    symbol: string;
    title: string;
    detail: string;
    metricLabel: string;
  }>;
  symbols: NDayFloorsheetSymbolIntel[];
  topAccumulation: NDayFloorsheetSymbolIntel[];
  stealthDistributionAlerts: NDayFloorsheetSymbolIntel[];
  topBrokers: NDayBrokerSummary[];
}

export interface CompanyRiskFactor {
  category:
    | 'Fundamental'
    | 'Regulatory'
    | 'Lock-In'
    | 'Distribution / Flows'
    | 'Technical / Liquidity';
  severity: 'High' | 'Medium' | 'Low';
  title: string;
  detail: string;
  source: string;
}

export interface CompanyNewsEntry {
  id: string;
  date: string;
  sourcePortal: string;
  category: string;
  title: string;
  sentimentBias: 'positive' | 'negative' | 'neutral';
  importanceScore: number;
  summary: string | null;
  url: string | null;
}

export interface CompanyRegulatoryNoticeEntry {
  id: string;
  agency: string;
  date: string;
  title: string;
  impact: string | null;
  summary: string | null;
  url: string | null;
}

export interface CompanyLockInEventEntry {
  id: string;
  unlockDate: string | null;
  category: string;
  headline: string;
  lockedShares: number | null;
  pctOfTotalShares: number | null;
  sourceUrl: string | null;
}

export interface CompanyRiskNewsResponse {
  symbol: string;
  companyName: string;
  sector: string;
  generatedAt: string;
  windowDays: number;
  ltp: number | null;
  changePct: number | null;
  hasFundamentalData: boolean;
  fundamentalSnapshot: NDayFloorsheetSymbolIntel['fundamentalSnapshot'] | null;
  capitalStructure: CapitalStructureMetrics;
  verifiedVsEstimatedNote: string;
  nDayBrokerIntel: NDayFloorsheetSymbolIntel | null;
  identifiedRisks: CompanyRiskFactor[];
  recentNews: CompanyNewsEntry[];
  regulatoryNotices: CompanyRegulatoryNoticeEntry[];
  lockInEvents: CompanyLockInEventEntry[];
}

export type PaperPortfolioProfileId =
  | 'auto_signal'
  | 'manual_approval'
  | 'breakout_strategy'
  | 'floorsheet_accum'
  | 'momentum_strategy'
  | 'fundamental_growth'
  | 'experimental'
  | 'default';

export interface PaperPortfolioProfile {
  accountId: PaperPortfolioProfileId;
  displayName: string;
  strategyFocus: string;
  description: string;
  autoExecute: boolean;
  requireApproval: boolean;
  targetTabs: RecommendationTabId[];
}

export interface StockAttributionRow {
  symbol: string;
  tradesCount: number;
  openShares: number;
  realizedPnlNpr: number;
  unrealizedPnlNpr: number;
  netTotalPnlNpr: number;
  wins: number;
  losses: number;
  avgHoldingDays: number | null;
}

export interface PaperPortfolioOverview {
  profile: PaperPortfolioProfile;
  startingCapitalNpr: number;
  cashBalanceNpr: number;
  openMarketValueNpr: number;
  totalEquityNpr: number;
  realizedPnlNpr: number;
  unrealizedPnlNpr: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  winRatePct: number;
  closedCount: number;
  openCount: number;
  profitFactor: number | null;
  expectancyNpr: number;
  avgHoldingDays: number | null;
  pendingApprovalCount: number;
  stockAttribution: StockAttributionRow[];
}

export interface ApprovalQueueItem {
  id: string;
  accountId: PaperPortfolioProfileId;
  symbol: string;
  companyName: string;
  sector: string;
  tabId: RecommendationTabId;
  signalSnapshotId: string | null;
  shares: number;
  entryPrice: number;
  stopLoss: number;
  target1: number;
  target2: number;
  consolidatedScore: number;
  rationale: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface PortfolioAuditEntry {
  id: string;
  accountId: string;
  eventType: string;
  symbol: string | null;
  summary: string;
  createdAt: string;
}

export interface MultiPortfolioDashboardResponse {
  generatedAt: string;
  activeAccountId: PaperPortfolioProfileId;
  portfolios: PaperPortfolioOverview[];
  approvalQueue: ApprovalQueueItem[];
  auditLogs: PortfolioAuditEntry[];
}

export type AdvancedBacktestStrategyId =
  | 'orb_high_close'
  | 'breakout_20d_rvol'
  | 'vwap_ema_pullback'
  | 'stealth_accum'
  | 'oversold_support_bounce'
  | 'consolidated_coil_breakout'
  | 'floorsheet_accum_breakout'
  | 'nepse_alpha_outperformer'
  | 'support_consol_2_3_breakout'
  | 'accum_explosive_breakout'
  | 'downtrend_reversal_confirmed'
  | 'triple_lock_win_max';

export interface MarketRegimeStat {
  regime: 'Bullish' | 'Sideways' | 'Bearish';
  trades: number;
  winRatePct: number;
  avgNetReturnPct: number;
  totalNetPnlNpr: number;
  beatNepseWinRatePct: number;
  avgAlphaVsNepsePct: number;
}

export interface AdvancedBacktestResult {
  strategyId: AdvancedBacktestStrategyId;
  strategyName: string;
  description: string;
  evaluatedFrom: string;
  evaluatedTo: string;
  sessionsEvaluated: number;
  totalTrades: number;
  winRatePct: number;
  beatNepseWinRatePct: number;
  hugeMarginBeatRatePct: number;
  avgWinPct: number;
  avgLossPct: number;
  avgNetReturnPct: number;
  avgAlphaVsNepsePct: number;
  medianAlphaVsNepsePct: number;
  benchmarkAvgReturnPct: number;
  benchmarkTotalReturnPct: number;
  profitFactor: number | null;
  totalNetReturnPct: number;
  endingEquityNpr: number;
  maxDrawdownPct: number;
  sharpeLikeRatio: number | null;
  falseBreakoutRatePct: number;
  stopLossHitRatePct: number;
  targetHitRatePct: number;
  scaleOutLockApplied?: boolean;
  scaleOutHitRatePct?: number;
  avgHoldingDays: number;
  uptrendWindowStats: {
    trades: number;
    rawWinRatePct: number;
    beatNepseWinRatePct: number;
    hugeMarginBeatRatePct: number;
    avgNetReturnPct: number;
    avgBenchmarkReturnPct: number;
    avgAlphaVsNepsePct: number;
  };
  inSampleStats: {
    from: string;
    to: string;
    trades: number;
    winRatePct: number;
    beatNepseWinRatePct: number;
    hugeMarginBeatRatePct: number;
    avgNetReturnPct: number;
    avgAlphaVsNepsePct: number;
    totalNetReturnPct: number;
  };
  outOfSampleStats: {
    from: string;
    to: string;
    trades: number;
    winRatePct: number;
    beatNepseWinRatePct: number;
    hugeMarginBeatRatePct: number;
    avgNetReturnPct: number;
    avgAlphaVsNepsePct: number;
    totalNetReturnPct: number;
  };
  regimePerformance: MarketRegimeStat[];
  equityCurve: Array<{ date: string; equityNpr: number; drawdownPct: number; benchmarkEquityNpr?: number }>;
  trades: Array<{
    symbol: string;
    entryDate: string;
    exitDate: string;
    holdingDays: number;
    entryPrice: number;
    exitPrice: number;
    shares: number;
    netReturnPct: number;
    nepseReturnPct: number;
    alphaVsNepsePct: number;
    beatNepse: boolean;
    hugeMarginBeat: boolean;
    netPnlNpr: number;
    exitReason: string;
    regimeAtEntry: 'Bullish' | 'Sideways' | 'Bearish';
  }>;
  caveats: string[];
}

export interface AdvancedBacktestComparisonResponse {
  generatedAt: string;
  benchmarkTotalReturnPct: number;
  strategies: AdvancedBacktestResult[];
  bestOutOfSampleStrategyId: AdvancedBacktestStrategyId | null;
  bestAlphaOutOfSampleStrategyId: AdvancedBacktestStrategyId | null;
}

export interface PortfolioWarningAlert {
  severity: 'high' | 'medium' | 'low';
  category: 'Concentration' | 'Stop-Loss' | 'Target' | 'Overlap' | 'Underperformer' | 'Regime';
  symbol: string | null;
  title: string;
  detail: string;
}

export interface RebalanceSuggestion {
  symbol: string | null;
  action: 'TRIM' | 'STOP_LOSS_REVIEW' | 'TAKE_PROFIT' | 'DIVERSIFY' | 'HOLD';
  priority: 'High' | 'Medium' | 'Low';
  rationale: string;
}

export interface PortfolioRiskBenchmarkReport {
  generatedAt: string;
  portfolioType: 'real_holdings' | 'paper_portfolio';
  accountLabel: string;
  healthScore: number; // 0..100
  healthGrade: 'Strong' | 'Balanced' | 'Needs Attention' | 'High Risk';
  totalEquityNpr: number;
  totalInvestedNpr: number;
  netReturnPct: number;
  benchmark: {
    indexName: string;
    nepse20dReturnPct: number | null;
    portfolioReturnPct: number;
    alphaPct: number | null;
    note: string;
  };
  diversificationScore: number; // 0..100
  sectorConcentration: Array<{ sector: string; weightPct: number; valueNpr: number }>;
  topPositionWeightPct: number;
  overlappingPaperSymbols: string[];
  warnings: PortfolioWarningAlert[];
  rebalanceSuggestions: RebalanceSuggestion[];
}
