export type DataProvenance = 'Reported' | 'Calculated' | 'Estimate' | 'Unavailable';

export type QuarterCode = 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Annual';

export type SectorGroup =
  | 'Banking'
  | 'Microfinance'
  | 'Insurance'
  | 'Hydropower'
  | 'Manufacturing'
  | 'Other';

export type ValidationStatus =
  | 'Verified'
  | 'CrossChecked'
  | 'Discrepancy'
  | 'Unverified'
  | 'Incomplete';

export type ReportMonitorStatus =
  | 'Published'
  | 'Pending'
  | 'Retrying'
  | 'Failed'
  | 'NotDue';

export type DataQualityFlag =
  | 'incomplete'
  | 'outdated'
  | 'inconsistent'
  | 'unverified';

export interface TrackedMetric {
  value: number | null;
  unit: string;
  provenance: DataProvenance;
  note?: string;
  period?: string;
  source?: string;
}

export interface NormalizedFinancialMetrics {
  // Per-share & profitability
  eps: TrackedMetric;
  netProfit: TrackedMetric; // NPR
  revenue: TrackedMetric; // NPR (Net Interest Income / Total Operating Income for BFIs, Net Premium for Insurance, Revenue for others)
  operatingProfit: TrackedMetric; // NPR
  ebit: TrackedMetric; // NPR
  netProfitMarginPct: TrackedMetric;
  roePct: TrackedMetric;
  roaPct: TrackedMetric;
  roicPct: TrackedMetric;

  // Balance sheet & capital structure
  bvps: TrackedMetric; // Net worth per share (NPR)
  netWorth: TrackedMetric; // Total Equity (NPR)
  totalAssets: TrackedMetric; // NPR
  totalLiabilities: TrackedMetric; // NPR
  reserves: TrackedMetric; // NPR
  retainedEarnings: TrackedMetric; // NPR
  shareCapital: TrackedMetric; // NPR
  outstandingShares: TrackedMetric; // Share count
  totalDebt: TrackedMetric; // NPR (borrowings / debt securities where applicable)
  cashAndEquivalents: TrackedMetric; // NPR
  currentAssets: TrackedMetric; // NPR
  currentLiabilities: TrackedMetric; // NPR
  debtToEquity: TrackedMetric; // Ratio (x) — N/A for deposit-taking BFIs/Insurance

  // Cash flows & owner earnings
  operatingCashFlow: TrackedMetric; // NPR
  capex: TrackedMetric; // NPR
  freeCashFlow: TrackedMetric; // NPR
  ownerEarnings: TrackedMetric; // NPR
  depreciation: TrackedMetric; // NPR
  interestExpense: TrackedMetric; // NPR

  // Valuation (reported or price-derived)
  reportedPe: TrackedMetric;
  reportedPb: TrackedMetric;
  dividendYieldPct: TrackedMetric;
  payoutRatioPct: TrackedMetric;

  // Sector-specific (Banking, Microfinance, Insurance, Hydropower)
  deposits: TrackedMetric; // NPR
  loans: TrackedMetric; // NPR
  nplPct: TrackedMetric; // %
  carPct: TrackedMetric; // Capital Adequacy Ratio %
  cdRatioPct: TrackedMetric; // Credit-to-Deposit %
  costOfFundsPct: TrackedMetric; // %
  netPremium: TrackedMetric; // NPR
  claimRatioPct: TrackedMetric; // %
  solvencyRatio: TrackedMetric; // x
  installedCapacityMw: TrackedMetric; // MW for hydropower
}

export interface StatementLineItem {
  tab: string;
  section: string;
  particulars: string;
  rawValue: string;
  numericValue: number | null;
}

export interface QuarterlyStatementRecord {
  id: string; // `${symbol}:${fiscalYear}:${quarter}`
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  fiscalYear: string; // e.g. "2083/84"
  quarter: QuarterCode;
  periodLabel: string;
  sortKey: number; // e.g. 2083 * 10 + 1
  publicationDate: string | null;
  collectionDate: string;
  dataSource: 'ShareSansar' | 'ShareSansar + Official Search' | 'Cached Audit' | 'NEPSE/Official';
  sourceUrl: string | null;
  validationStatus: ValidationStatus;
  validationNotes: string[];
  dataQualityFlags: DataQualityFlag[];
  metrics: NormalizedFinancialMetrics;
  lineItemsCount: number;
  rawLineItems?: StatementLineItem[];
}

export interface Q4FiscalYearPoint {
  fiscalYear: string;
  quarter: QuarterCode;
  periodLabel: string;
  eps: number | null;
  netProfitCr: number | null;
  operatingProfitCr: number | null;
  revenueCr: number | null;
  roePct: number | null;
  netMarginPct: number | null;
  bvps: number | null;
  ocfCr: number | null;
  nplPct: number | null;
}

export interface Q4ThreeYearBenchmark {
  basisLabel: string;
  yearsCount: number;
  yearsUsed: string[];
  annualizedFactorApplied: number;
  currentAnnualizedEps: number | null;
  currentAnnualizedNetProfitCr: number | null;
  currentAnnualizedOperatingProfitCr: number | null;
  currentAnnualizedRevenueCr: number | null;
  currentRoePct: number | null;
  currentNetMarginPct: number | null;
  currentBvps: number | null;
  currentOcfCr: number | null;
  currentNplPct: number | null;
  avgEps: number | null;
  avgNetProfitCr: number | null;
  avgOperatingProfitCr: number | null;
  avgRevenueCr: number | null;
  avgRoePct: number | null;
  avgNetMarginPct: number | null;
  avgBvps: number | null;
  avgOcfCr: number | null;
  avgNplPct: number | null;
  epsVsAvgPct: number | null;
  netProfitVsAvgPct: number | null;
  operatingProfitVsAvgPct: number | null;
  revenueVsAvgPct: number | null;
  roeVsAvgDeltaPp: number | null;
  marginVsAvgDeltaPp: number | null;
  bvpsVsAvgPct: number | null;
  nplVsAvgDeltaPp: number | null;
  historyPoints: Q4FiscalYearPoint[];
}

export interface EarningsQualityAssessment {
  status: 'Core-Driven' | 'Watch' | 'One-Off Caution' | 'Unavailable';
  hasNonOperatingCaution: boolean;
  cautionTitle: string | null;
  cautionMessage: string | null;
  focusMetric: 'Operating Profit' | 'EPS / Net Profit';
  operatingProfitCr: number | null;
  operatingMarginPct: number | null;
  netToOperatingProfitRatioPct: number | null;
  nonOperatingGapPp: number | null;
  nonOperatingIncomeCr: number | null;
  operatingGrowthBestPct: number | null;
  reasons: string[];
}

export interface GrowthComparisons {
  epsQoqPct: number | null;
  epsYoyPct: number | null;
  epsCagr3yPct: number | null;
  epsCagr5yPct: number | null;
  netProfitQoqPct: number | null;
  netProfitYoyPct: number | null;
  netProfitCagr3yPct: number | null;
  netProfitCagr5yPct: number | null;
  operatingProfitQoqPct: number | null;
  operatingProfitYoyPct: number | null;
  operatingProfitCagr3yPct: number | null;
  operatingProfitCagr5yPct: number | null;
  operatingMarginPct: number | null;
  revenueQoqPct: number | null;
  revenueYoyPct: number | null;
  revenueCagr3yPct: number | null;
  revenueCagr5yPct: number | null;
  bvpsYoyPct: number | null;
  bvpsCagr3yPct: number | null;
  bvpsCagr5yPct: number | null;
  periodsAvailable: number;
  fiscalYearsAvailable: number;
  q4Benchmark: Q4ThreeYearBenchmark;
  earningsQuality: EarningsQualityAssessment;
}

export interface ValuationBreakdown {
  method: string;
  sectorMethodologyNote: string;
  currentPrice: number | null;
  livePe: number | null;
  livePb: number | null;
  livePeg: number | null;
  marketCap: number | null;
  enterpriseValue: number | null;
  earningsYieldPct: number | null;
  earningsYieldBasis: string;
  ncavPerShare: number | null;
  intrinsicValue: number | null;
  intrinsicValueLow: number | null;
  intrinsicValueHigh: number | null;
  marginOfSafetyPct: number | null;
  provenance: DataProvenance;
  formulaInputs: Array<{
    label: string;
    value: string;
    provenance: DataProvenance;
  }>;
  assumptions: string[];
  limitations: string[];
}

export type InvestorId =
  | 'buffett'
  | 'munger'
  | 'graham'
  | 'lynch'
  | 'marks'
  | 'fisher'
  | 'greenblatt'
  | 'templeton'
  | 'pabrai';

export interface InvestorCriterionResult {
  key: string;
  label: string;
  weight: number;
  earnedPoints: number;
  status: 'passed' | 'failed' | 'unavailable';
  actualDisplay: string;
  thresholdDisplay: string;
  provenance: DataProvenance;
  explanation: string;
}

export interface InvestorScoreResult {
  investorId: InvestorId;
  investorName: string;
  philosophy: string;
  score: number; // 0-100 normalized
  rawWeightedScore: number;
  dataCoveragePct: number; // 0-100
  qualified: boolean;
  summary: string;
  criteria: InvestorCriterionResult[];
}

export type ConsensusTag =
  | 'buffett_munger'
  | 'graham_marks'
  | 'lynch_fisher'
  | 'greenblatt_graham'
  | 'buffett_pabrai'
  | 'marks_templeton';

export interface ConsensusMatch {
  id: ConsensusTag;
  label: string;
  theme: string;
  investors: [string, string];
  combinedScore: number;
  qualified: boolean;
  reason: string;
}

export type RankingCategory =
  | 'overall_top'
  | 'fundamentally_strong'
  | 'high_growth'
  | 'undervalued'
  | 'defensive_value'
  | 'high_turnover_fundamental'
  | 'positive_momentum_fundamental'
  | 'quality_compounders';

export interface CompositeScores {
  fundamentalQualityScore: number;
  valueScore: number;
  growthScore: number;
  riskManagementScore: number;
  valuationAttractivenessScore: number;
  longTermCompoundingScore: number;
  overallScore: number;
}

export interface MarketOverlay {
  date: string | null;
  ltp: number | null;
  changePct: number | null;
  turnover: number | null;
  volume: number | null;
  avgTurnoverN: number | null;
  turnoverMultN: number | null;
  periodReturnNPct: number | null;
  vsD120Pct: number | null;
  vsD180Pct: number | null;
  w52High: number | null;
  w52Low: number | null;
  gap52hPct: number | null;
  momentumScore: number | null;
  liquidityTier: 'High' | 'Moderate' | 'Low' | 'Unavailable';
}

export interface GreenblattRankInfo {
  earningsYieldPct: number | null;
  roicOrRoePct: number | null;
  roicMetricLabel: string;
  earningsYieldRank: number | null;
  roicRank: number | null;
  combinedRank: number | null;
  totalRanked: number;
}

export type RecommendationVerdict =
  | 'STRONG BUY'
  | 'BUY'
  | 'ACCUMULATE'
  | 'WATCHLIST'
  | 'HOLD'
  | 'AVOID'
  | 'INSUFFICIENT DATA';

export interface StockRecommendationExplanation {
  verdict: RecommendationVerdict;
  whyQualifies: string;
  passedPhilosophies: string[];
  supportingMetrics: string[];
  strengths: string[];
  weaknesses: string[];
  downsideRisks: string[];
  missingOrUnverified: string[];
}

export type ComingQuarterDirection =
  | 'Blow Up'
  | 'Moderate Upside'
  | 'Balanced'
  | 'Downside Risk'
  | 'Blow Down'
  | 'Insufficient Data';

export interface ComingQuarterReference {
  label: string;
  source: string;
  period: string | null;
  url: string | null;
}

export interface ComingQuarterOutlook {
  direction: ComingQuarterDirection;
  score: number; // -100 to +100
  signalStrength: number; // 0 to 100
  confidence: 'High' | 'Moderate' | 'Low';
  isCurrentFyQuarter: boolean;
  currentFy: string | null;
  currentQuarter: QuarterCode | null;
  currentPeriodLabel: string;
  comingQuarter: QuarterCode | null;
  comingFiscalYear: string | null;
  comingQuarterLabel: string;
  headline: string;
  reasons: string[];
  catalysts: string[];
  risks: string[];
  references: ComingQuarterReference[];
}

export interface ScreenedCompanyRow {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  reportingStatus: ReportMonitorStatus;
  hasFundamentalData: boolean;
  latestPeriod: {
    fiscalYear: string | null;
    quarter: QuarterCode | null;
    periodLabel: string;
    publicationDate: string | null;
    collectionDate: string | null;
    dataSource: string;
    validationStatus: ValidationStatus;
    freshnessDays: number | null;
    dataQualityFlags: DataQualityFlag[];
  };
  keyMetrics: {
    eps: number | null;
    netProfitCr: number | null;
    operatingProfitCr: number | null;
    revenueCr: number | null;
    netMarginPct: number | null;
    operatingMarginPct: number | null;
    roePct: number | null;
    roaPct: number | null;
    roicPct: number | null;
    pe: number | null;
    pb: number | null;
    peg: number | null;
    bvps: number | null;
    debtToEquity: number | null;
    nplPct: number | null;
    carPct: number | null;
    ocfCr: number | null;
    fcfCr: number | null;
    intrinsicValue: number | null;
    intrinsicValueLow: number | null;
    intrinsicValueHigh: number | null;
    marginOfSafetyPct: number | null;
    earningsYieldPct: number | null;
    epsQoqPct: number | null;
    epsYoyPct: number | null;
    epsCagr3yPct: number | null;
    epsCagr5yPct: number | null;
    netProfitQoqPct: number | null;
    netProfitYoyPct: number | null;
    netProfitCagr3yPct: number | null;
    operatingProfitQoqPct: number | null;
    operatingProfitYoyPct: number | null;
    operatingProfitCagr3yPct: number | null;
    revenueQoqPct: number | null;
    revenueYoyPct: number | null;
    revenueCagr3yPct: number | null;
    bvpsYoyPct: number | null;
    prevPeriodLabel: string | null;
    prevEps: number | null;
    prevNetProfitCr: number | null;
    prevOperatingProfitCr: number | null;
    prevRevenueCr: number | null;
    prevRoePct: number | null;
    roeQoqDeltaPct: number | null;
    prevNplPct: number | null;
    nplQoqDeltaPct: number | null;
    yoyPeriodLabel: string | null;
    yoyEps: number | null;
    yoyNetProfitCr: number | null;
    yoyOperatingProfitCr: number | null;
    yoyRevenueCr: number | null;
    epsVsQ4Avg3yPct: number | null;
    netProfitVsQ4Avg3yPct: number | null;
    operatingProfitVsQ4Avg3yPct: number | null;
    revenueVsQ4Avg3yPct: number | null;
    roeVsQ4Avg3yDelta: number | null;
    q4AvgEps3y: number | null;
    q4AvgNetProfitCr3y: number | null;
    q4AvgOperatingProfitCr3y: number | null;
    q4AvgRevenueCr3y: number | null;
    q4AvgRoePct3y: number | null;
    q4AnnualizedOpProfitCr: number | null;
    q4AnnualizedNetProfitCr: number | null;
    q4AnnualizedRevenueCr: number | null;
    q4AvgYearsCount: number;
    periodsAvailable: number;
    earningsQuality: EarningsQualityAssessment;
    trends: {
      periods: string[];
      eps: Array<number | null>;
      revenueCr: Array<number | null>;
      netProfitCr: Array<number | null>;
      operatingProfitCr: Array<number | null>;
    };
  };
  market: MarketOverlay;
  scores: CompositeScores;
  investorScores: Record<InvestorId, number>;
  passedInvestorCount: number;
  passedInvestors: InvestorId[];
  consensusMatches: ConsensusMatch[];
  rankingQualifiers: RankingCategory[];
  greenblatt: GreenblattRankInfo;
  reportWeighting: ReportWeightingInfo;
  recommendation: StockRecommendationExplanation;
  comingQuarterOutlook: ComingQuarterOutlook;
}

export type ReportWeightingBasis =
  | 'blended'
  | 'annual_only'
  | 'quarterly_only'
  | 'custom_period'
  | 'pending';

export interface ReportWeightingInfo {
  annualWeightPct: number;
  interimWeightPct: number;
  basis: ReportWeightingBasis;
  annualPeriodLabel: string | null;
  interimPeriodLabel: string | null;
  annualOverallScore: number | null;
  interimOverallScore: number | null;
  hasAnnualReport: boolean;
}

export interface ScreenerOverviewResponse {
  generatedAt: string;
  marketDate: string | null;
  annualWeightPct: number;
  activeFiscalQuarter: {
    fiscalYear: string;
    quarter: QuarterCode;
    quarterEndApprox: string;
    checkStartDate: string;
    isDueNow: boolean;
    daysSinceQuarterEnd: number;
  };
  universeStats: {
    totalSymbols: number;
    withFundamentals: number;
    withAnnualReports: number;
    publishedActiveQuarter: number;
    pendingActiveQuarter: number;
    retryingCount: number;
    failedCount: number;
    incompleteCount: number;
    outdatedCount: number;
  };
  sectors: string[];
  fiscalYears: string[];
  rankingCounts: Record<RankingCategory, number>;
  consensusCounts: Record<ConsensusTag, number>;
  rows: ScreenedCompanyRow[];
}

export interface CompanyFundamentalDetailResponse {
  summary: ScreenedCompanyRow;
  valuation: ValuationBreakdown;
  growth: GrowthComparisons;
  investorDetails: Record<InvestorId, InvestorScoreResult>;
  statements: QuarterlyStatementRecord[];
  officialSources: Array<{ title: string; uri: string; category: string }>;
}

export interface SectorPeerMetricsAvg {
  sector: string;
  sectorGroup: SectorGroup;
  peerCountWithFundamentals: number;
  totalSectorPeers: number;
  avgOverallScore: number | null;
  avgEps: number | null;
  avgRoePct: number | null;
  avgPe: number | null;
  avgPb: number | null;
  avgNetMarginPct: number | null;
  avgMosPct: number | null;
  avgNplPct: number | null;
}

export interface SectorPeerSnapshot {
  symbol: string;
  companyName: string;
  ltp: number | null;
  changePct: number | null;
  overallScore: number;
  verdict: RecommendationVerdict;
  eps: number | null;
  roePct: number | null;
  pe: number | null;
  pb: number | null;
  marginOfSafetyPct: number | null;
  epsVsQ4Avg3yPct: number | null;
  passedInvestorCount: number;
}

export interface SectorPeerBenchmark {
  rankInSector: number | null;
  rankedTotal: number;
  averages: SectorPeerMetricsAvg;
  topPeers: SectorPeerSnapshot[];
}

export interface ExplorerDecisionPillar {
  key: 'quality' | 'valuation' | 'growth' | 'technical';
  label: string;
  score: number;
  status: 'Strong' | 'Constructive' | 'Neutral' | 'Caution';
  headline: string;
}

export interface ExplorerDecisionPlaybook {
  actionPosture:
    | 'High-Conviction Buy'
    | 'Accumulate on Pullback'
    | 'Value Watchlist (Wait for Structure)'
    | 'Momentum Trade Only (Price > Fair Value)'
    | 'Avoid / Capital Preservation'
    | 'Technical Only (Pending Fundamentals)';
  confluenceScore: number;
  summaryHeadline: string;
  pillars: ExplorerDecisionPillar[];
  bullPoints: string[];
  riskPoints: string[];
  executionGuidance: string;
  fdSpreadPct: number | null;
  benchmarkFdRatePct: number;
}

export interface ExplorerTechnicalSummary {
  asOfDate: string;
  tf: '1D';
  trendState: 'Bullish' | 'Bearish' | 'Ranging';
  htfAlignmentLabel: string;
  monthlyTrend: 'Bullish' | 'Bearish' | 'Ranging';
  weeklyTrend: 'Bullish' | 'Bearish' | 'Ranging';
  dailyTrend: 'Bullish' | 'Bearish' | 'Ranging';
  pctInRange: number;
  zoneLabel: string;
  rangeLow: number;
  rangeHigh: number;
  passesLiquidityFilter: boolean;
  avgTurnover20Npr: number;
  topSetup: {
    name: string;
    strategy: string;
    grade: 'A' | 'B' | 'C' | 'D';
    score: number;
    entryLow: number;
    entryHigh: number;
    entryMid: number;
    stopLoss: number;
    target1: number;
    target2: number;
    rrT1: number;
    rrT2: number;
    explanation: string;
  } | null;
  bearishWarningsCount: number;
  narrative: string[];
  warnings: string[];
}

export interface ExplorerOverviewResponse {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  hasFundamentalData: boolean;
  pendingSummary: ScreenedCompanyRow | null;
  fundamental: CompanyFundamentalDetailResponse | null;
  sectorBenchmark: SectorPeerBenchmark | null;
  technical: ExplorerTechnicalSummary | null;
  decisionPlaybook: ExplorerDecisionPlaybook;
  benchmarkFdRatePct: number;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  corporateActions: CorporateActionRecord[];
  lockInEvents: LockInEventRecord[];
  companyIntel?: CompanyIntelDetailResponse | null;
}

export interface MonitorSymbolEntry {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  status: ReportMonitorStatus;
  latestFiscalYear: string | null;
  latestQuarter: QuarterCode | null;
  latestPublicationDate: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  nextRetryAt: string | null;
  retryCount: number;
  lastError: string | null;
  validationStatus: ValidationStatus;
  dataQualityFlags: DataQualityFlag[];
}

export interface MonitorCollectionLog {
  id: string;
  timestamp: string;
  trigger: 'scheduled' | 'manual-single' | 'manual-batch' | 'retry' | 'cli';
  symbol: string | null;
  status: 'success' | 'skipped' | 'error';
  message: string;
  durationMs: number;
}

export interface MonitorConfig {
  enabled: boolean;
  cronTime: string;
  timezone: string;
  delayDaysAfterQuarterEnd: number; // default 15
  maxRetries: number;
  retryDelayMinutes: number;
  crossValidateWithSearch: boolean;
}

export interface MonitorBatchStatus {
  active: boolean;
  mode: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped?: number;
  currentSymbol: string | null;
  message: string;
  startedAt: string | null;
}

export interface FundamentalMonitorResponse {
  config: MonitorConfig;
  activeQuarter: {
    fiscalYear: string;
    quarter: QuarterCode;
    quarterEndApprox: string;
    checkStartDate: string;
    isDueNow: boolean;
    daysSinceQuarterEnd: number;
  };
  upcomingQuarter?: {
    fiscalYear: string;
    quarter: QuarterCode;
    quarterEndApprox: string;
    checkStartDate: string;
    isDueNow: boolean;
    daysSinceQuarterEnd: number;
  };
  batch: MonitorBatchStatus;
  counts: {
    total: number;
    published: number;
    pending: number;
    retrying: number;
    failed: number;
    notDue: number;
  };
  symbols: MonitorSymbolEntry[];
  logs: MonitorCollectionLog[];
}

export type RegulatoryAgency =
  | 'ICRA'
  | 'CARE'
  | 'INFOMERICS'
  | 'NRB'
  | 'NIA'
  | 'SEBON'
  | 'NEPSE'
  | 'CDSC'
  | 'GOVT';

export type RegulatoryStanding = 'Clean' | 'Positive' | 'Watch' | 'Alert' | 'Unknown';

export type RatingOutlook = 'Positive' | 'Stable' | 'Negative' | 'Watch' | 'Not Rated';

export interface RegulatoryKbCitation {
  title: string;
  uri: string;
  agency: RegulatoryAgency;
}

export interface RegulatoryKbNotice {
  id: string;
  agency: RegulatoryAgency;
  title: string;
  publishedDate: string;
  summary: string;
  url: string | null;
  symbols: string[];
  sectorGroups: SectorGroup[];
  impact: 'Positive' | 'Neutral' | 'Negative' | 'Mixed';
  ratingGrade: string | null;
  ratingOutlook: RatingOutlook;
  retrievedAt: string;
  method: 'Direct Scrape' | 'Search Grounded' | 'Cached Macro';
}

export interface CompanyCreditRatingInfo {
  agency: 'ICRA' | 'CARE' | 'INFOMERICS' | null;
  ratingGrade: string | null;
  outlook: RatingOutlook;
  ratingAction: string | null;
  rationale: string | null;
  lastRatedDate: string | null;
}

export interface CreditRatingImpact {
  rated: boolean;
  agency: CompanyCreditRatingInfo['agency'];
  ratingGrade: string | null;
  outlook: RatingOutlook;
  ratingTier:
    | 'Prime Investment Grade'
    | 'Upper Investment Grade'
    | 'Investment Grade'
    | 'Sub-Investment / Speculative'
    | 'High Credit Distress Risk'
    | 'Not Rated';
  baseKePct: number;
  keDeltaPct: number;
  adjustedKePct: number;
  convictionDelta: number;
  healthScoreDelta: number;
  explanation: string;
}

export interface CompanyKnowledgeBaseEntry {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  updatedAt: string;
  dataStatus: 'Live' | 'Cached' | 'Unavailable';
  creditRating: CompanyCreditRatingInfo;
  regulatoryStanding: RegulatoryStanding;
  nrbAssessment: string | null;
  niaAssessment: string | null;
  sebonStatus: string | null;
  nepseDisclosures: string | null;
  cdscStatus: string | null;
  lockInOverhangFlag: boolean;
  tailwinds: string[];
  riskFlags: string[];
  citations: RegulatoryKbCitation[];
}

export type CorporateActionType = 'Dividend' | 'Right Share' | 'AGM' | 'Book Closure' | 'Other';

export interface CorporateActionRecord {
  id: string;
  symbol: string;
  companyName: string;
  fiscalYear: string | null;
  actionType: CorporateActionType;
  bonusPct: number | null;
  cashPct: number | null;
  rightRatioPct: number | null;
  bookClosureDate: string | null;
  exDate: string | null;
  agmDate: string | null;
  status: 'Proposed' | 'Approved' | 'Book Closed' | 'Completed';
  headline: string;
  sourceLabel: string;
  sourceUrl: string | null;
  retrievedAt: string;
  method: 'Portal Feed' | 'Search Grounded' | 'Annual Report';
}

export interface LockInEventRecord {
  id: string;
  symbol: string;
  companyName: string;
  shareholderCategory: 'Promoter' | 'Local Affected' | 'Employee' | 'Foreign' | 'Mixed';
  unlockDate: string;
  lockedShares: number | null;
  pctOfTotalShares: number | null;
  daysRemaining?: number;
  overhangTier?: 'Critical (<30d)' | 'Near-Term (<90d)' | 'Upcoming' | 'Unlocked';
  headline: string;
  sourceLabel: string;
  sourceUrl: string | null;
  retrievedAt: string;
  method: 'Portal Feed' | 'Search Grounded';
}

export interface KnowledgeBaseSummary {
  totalCompaniesIndexed: number;
  totalNotices: number;
  byAgency: Record<RegulatoryAgency, number>;
  lastHarvestAt: string | null;
  agencyLastFetch: Partial<Record<RegulatoryAgency, string>>;
  totalCorporateActions: number;
  totalLockInEvents: number;
  upcomingBookClosuresCount: number;
  upcomingLockInsCount: number;
}

export interface KnowledgeBaseResponse {
  summary: KnowledgeBaseSummary;
  notices: RegulatoryKbNotice[];
  companies: CompanyKnowledgeBaseEntry[];
  corporateActions: CorporateActionRecord[];
  lockInEvents: LockInEventRecord[];
}

export type HiddenGemArchetype =
  | 'undiscovered_quality'
  | 'deep_value_mos'
  | 'earnings_inflection'
  | 'clean_bfi_yield'
  | 'insurance_float'
  | 'kb_tailwind';

export interface HiddenGemSubScores {
  valuationMispricing: number; // max 30
  qualityMoat: number; // max 25
  earningsInflection: number; // max 20
  crowdNeglectAlpha: number; // max 15
  knowledgeBaseConviction: number; // max 10
}

export interface HiddenGemCandidate {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  hiddenGemScore: number;
  subScores: HiddenGemSubScores;
  archetypes: HiddenGemArchetype[];
  primaryArchetype: HiddenGemArchetype;
  convictionTier: 'Tier 1 Gem' | 'Tier 2 Gem' | 'Emerging Watch';
  whyHiddenGem: string[];
  riskWatchouts: string[];
  turnoverRank: number | null;
  totalRankedByTurnover: number;
  earningsYieldSpreadPct: number | null;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  screenerRow: ScreenedCompanyRow;
}

export interface HiddenGemsResponse {
  generatedAt: string;
  marketDate: string | null;
  benchmarkFdRatePct: number;
  annualWeightPct: number;
  totalEvaluated: number;
  totalGems: number;
  annualBackedCount: number;
  kbCoveredCount: number;
  archetypeCounts: Record<HiddenGemArchetype, number>;
  kbSummary: KnowledgeBaseSummary;
  gems: HiddenGemCandidate[];
}

export interface ValuationModelEstimate {
  id: string;
  name: string;
  category: 'Intrinsic' | 'Relative' | 'Earnings Power' | 'Dividend & Capital';
  price: number | null;
  upsidePct: number | null;
  weightPct: number;
  formula: string;
  inputsSummary: string;
  note: string;
  available: boolean;
}

export interface FutureWorthScenario {
  horizon: '1Y' | '3Y' | '5Y';
  bearPrice: number | null;
  basePrice: number | null;
  bullPrice: number | null;
  bearCagrPct: number | null;
  baseCagrPct: number | null;
  bullCagrPct: number | null;
  assumptions: string;
}

export interface ValuationSensitivityCell {
  kePct: number;
  growthPct: number;
  fairValue: number | null;
  mosPct: number | null;
}

export interface AnnualReportForensics {
  annualWeightPct: number;
  interimWeightPct: number;
  hasAnnualReport: boolean;
  annualPeriodLabel: string | null;
  interimPeriodLabel: string | null;
  annualEps: number | null;
  interimEps: number | null;
  annualRoePct: number | null;
  interimRoePct: number | null;
  annualBvps: number | null;
  interimBvps: number | null;
  annualNetProfitCr: number | null;
  interimNetProfitCr: number | null;
  annualVsInterimDivergence: {
    epsRunRateDiffPct: number | null;
    roeDiffPp: number | null;
    flag: 'Normal' | 'Interim Elevated' | 'Interim Soft' | 'Annual Only' | 'Interim Only';
    explanation: string;
  };
  capitalStructure: {
    shareCapitalCr: number | null;
    reservesCr: number | null;
    retainedEarningsCr: number | null;
    netWorthCr: number | null;
    totalAssetsCr: number | null;
    totalDebtCr: number | null;
    cashCr: number | null;
    reserveToCapitalRatio: number | null;
    dividendBonusCapacityRating:
      | 'High Bonus/Dividend Cushion'
      | 'Moderate Cushion'
      | 'Tight Reserves'
      | 'Unavailable';
    operatingCashFlowCr: number | null;
    netProfitToOcfPct: number | null;
    creditRatingLabel: string | null;
    regulatoryStanding: RegulatoryStanding;
    creditRatingImpact?: CreditRatingImpact;
  };
  historicalPeriods: Array<{
    periodLabel: string;
    fiscalYear: string;
    quarter: QuarterCode;
    isAnnual: boolean;
    eps: number | null;
    roePct: number | null;
    bvps: number | null;
    netProfitCr: number | null;
    revenueCr: number | null;
    nplPct: number | null;
    debtToEquity: number | null;
  }>;
}

export interface SwotAndFutureWorth {
  strengths: string[];
  weaknesses: string[];
  opportunities: string[];
  risks: string[];
  futureWorthVerdict: {
    convictionTier:
      | 'Core Long-Term Allocation'
      | 'Opportunistic Value Allocation'
      | 'Hold / Wait for Entry Zone'
      | 'Avoid / Capital Preservation';
    considerableInvestmentScore: number;
    headline: string;
    rationale: string;
    fairValueRangeLabel: string;
    idealEntryZoneLabel: string;
    opportunityCostVsFdSpreadPct: number | null;
  };
}

export interface AnnualReportAiDeepDive {
  symbol: string;
  generatedAt: string;
  model: string;
  cached: boolean;
  annualReportYear: string | null;
  executiveSummary: string;
  managementGuidanceAndCatalysts: string[];
  auditorAndGovernanceFindings: string[];
  dividendAndBonusHistory: string[];
  annualReportStrengths: string[];
  annualReportWeaknesses: string[];
  annualReportOpportunities: string[];
  annualReportRisks: string[];
  futureWorthOutlook: string;
  considerableInvestmentVerdict: string;
  citations: Array<{ title: string; uri: string }>;
}

export type HealthSignalStatus = 'Strong' | 'Solid' | 'Watch' | 'Fragile' | 'Unavailable';

export interface ValuationHealthMetricContribution {
  key: string;
  label: string;
  pillar: 'safety' | 'quality' | 'growth' | 'valuation';
  unit: string;
  companyValue: number | null;
  annualReportValue: number | null;
  industryAverage: number | null;
  weightPct: number;
  score: number | null;
  status: HealthSignalStatus;
  higherIsBetter: boolean;
  sourceBasis: string;
  note: string;
}

export interface ValuationHealthPillar {
  id: 'safety' | 'quality' | 'growth' | 'valuation';
  label: string;
  weightPct: number;
  score: number;
  status: Exclude<HealthSignalStatus, 'Unavailable'>;
  summary: string;
}

export interface ValuationHealthScore {
  overallScore: number;
  safetyScore: number;
  growthScore: number;
  valuationCushionScore: number;
  band: 'Fortress Value' | 'Healthy Compounder' | 'Balanced / Watch' | 'Elevated Risk';
  annualWeightPct: number;
  hasAnnualReport: boolean;
  annualPeriodLabel: string | null;
  interimPeriodLabel: string | null;
  dataCoveragePct: number;
  dataBasisNote: string;
  headline: string;
  pillars: ValuationHealthPillar[];
  metricsBreakdown: ValuationHealthMetricContribution[];
}

export interface AnnualDissectorMetricRow {
  key: string;
  label: string;
  unit: string;
  higherIsBetter: boolean;
  companyValue: number | null;
  annualReportValue: number | null;
  interimValue: number | null;
  industryAverage: number | null;
  industryMedian: number | null;
  topQuartileValue: number | null;
  deltaVsIndustry: number | null;
  isBetterVsIndustry: boolean | null;
  percentileInIndustry: number | null;
  verdict: 'Outperforming' | 'In Line' | 'Lagging' | 'Unavailable';
}

export interface AnnualDissectorSection {
  id: 'profitability' | 'growth' | 'capital_solvency' | 'valuation';
  title: string;
  subtitle: string;
  metrics: AnnualDissectorMetricRow[];
}

export interface IndustryAverageMetrics {
  sector: string;
  sectorGroup: SectorGroup;
  peerCount: number;
  annualVerifiedPeerCount: number;
  healthScore: number | null;
  safetyScore: number | null;
  growthScore: number | null;
  eps: number | null;
  roePct: number | null;
  roaPct: number | null;
  netMarginPct: number | null;
  bvps: number | null;
  pe: number | null;
  pb: number | null;
  earningsYieldPct: number | null;
  marginOfSafetyPct: number | null;
  epsGrowthPct: number | null;
  revenueGrowthPct: number | null;
  reserveToCapitalRatio: number | null;
  nplPct: number | null;
  debtToEquity: number | null;
  carPct: number | null;
  ocfToProfitPct: number | null;
}

export interface AnnualDissectorPeerRow {
  symbol: string;
  companyName: string;
  isTarget: boolean;
  hasAnnualReport: boolean;
  annualPeriodLabel: string | null;
  ltp: number | null;
  healthScore: number;
  healthBand: ValuationHealthScore['band'];
  safetyScore: number;
  growthScore: number;
  eps: number | null;
  roePct: number | null;
  netMarginPct: number | null;
  pe: number | null;
  pb: number | null;
  reserveToCapitalRatio: number | null;
  epsGrowthPct: number | null;
  marginOfSafetyPct: number | null;
  nplPct: number | null;
  debtToEquity: number | null;
}

export interface AnnualReportDissector {
  sector: string;
  sectorGroup: SectorGroup;
  scopeLabel: string;
  peerCount: number;
  annualVerifiedPeerCount: number;
  companyRankByHealth: number | null;
  annualWeightPct: number;
  industryAverages: IndustryAverageMetrics;
  sections: AnnualDissectorSection[];
  peerMatrix: AnnualDissectorPeerRow[];
}

export interface CompanyValuationDossierResponse {
  generatedAt: string;
  marketDate: string | null;
  annualWeightPct: number;
  benchmarkFdRatePct: number;
  summary: ScreenedCompanyRow;
  valuation: ValuationBreakdown;
  compositeFairValue: number | null;
  fairValueLow: number | null;
  fairValueHigh: number | null;
  marginOfSafetyPct: number | null;
  pricingVerdict:
    | 'Deeply Undervalued'
    | 'Undervalued / Attractive'
    | 'Fairly Valued'
    | 'Richly Priced'
    | 'Insufficient Data';
  entryZones: {
    deepValuePrice: number | null;
    buyZonePrice: number | null;
    fairValuePrice: number | null;
    trimZonePrice: number | null;
  };
  valuationHealthScore: ValuationHealthScore;
  annualReportDissector: AnnualReportDissector;
  models: ValuationModelEstimate[];
  scenarios: FutureWorthScenario[];
  sensitivityGrid: {
    keValues: number[];
    growthValues: number[];
    cells: ValuationSensitivityCell[][];
  };
  forensics: AnnualReportForensics;
  swot: SwotAndFutureWorth;
  creditRatingImpact: CreditRatingImpact;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  peerBenchmark: SectorPeerBenchmark | null;
  aiDeepDive: AnnualReportAiDeepDive | null;
}

export interface ValuationUniverseCandidate {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  compositeFairValue: number | null;
  marginOfSafetyPct: number | null;
  pricingVerdict: CompanyValuationDossierResponse['pricingVerdict'];
  considerableInvestmentScore: number;
  convictionTier: SwotAndFutureWorth['futureWorthVerdict']['convictionTier'];
  valuationHealthScore: number;
  healthBand: ValuationHealthScore['band'];
  safetyScore: number;
  growthScore: number;
  hasAnnualReport: boolean;
  reportBasis: ReportWeightingBasis;
  reserveToCapitalRatio: number | null;
  overallScore: number;
  roePct: number | null;
  pe: number | null;
  pb: number | null;
  creditRatingLabel: string | null;
  hasAiDeepDive: boolean;
}

export interface ValuationUniverseResponse {
  generatedAt: string;
  marketDate: string | null;
  annualWeightPct: number;
  benchmarkFdRatePct: number;
  totalEvaluated: number;
  withAnnualReports: number;
  undervaluedCount: number;
  coreAllocationCount: number;
  candidates: ValuationUniverseCandidate[];
}

export type MasterScreenerPreset =
  | 'master_all'
  | 'player_liquidity'
  | 'best_valuation'
  | 'annual_gems'
  | 'fundamental_titans'
  | 'earnings_accelerators'
  | 'technical_breakouts'
  | 'future_10x'
  | 'coming_qtr_blowup'
  | 'coming_qtr_blowdown';

export type MasterTechnicalTrend =
  | 'Strong Uptrend'
  | 'Uptrend'
  | 'Pullback in Uptrend'
  | 'Base / Accumulation'
  | 'Downtrend';

export interface MasterTechnicalSnapshot {
  technicalScore: number;
  trendState: MasterTechnicalTrend;
  rsi14: number | null;
  ema20: number | null;
  aboveEma20: boolean;
  vsD120Pct: number | null;
  vsD180Pct: number | null;
  goldenCross: boolean;
  vwapPct: number | null;
  gap52hPct: number | null;
  pos52wPct: number | null;
  breakout20d: boolean;
  return5dPct: number | null;
  return20dPct: number | null;
  signals: string[];
}

export interface MasterLiquiditySnapshot {
  playerInterestScore: number;
  latestTurnoverCr: number;
  avgTurnover20Cr: number;
  turnoverSpikeMult: number | null;
  latestVolume: number;
  avgVolume20: number;
  volumeSpikeMult: number | null;
  avgTicketNpr: number | null;
  playerTier: 'Institutional / HNI Flow' | 'Active High Liquidity' | 'Moderate Retail' | 'Thin Liquidity';
  upDownVolRatio: number | null;
  accumulationFlag: boolean;
  turnoverRank: number | null;
}

export interface MasterTenXSnapshot {
  tenXScore: number;
  tier: 'High 10x Runway' | 'Emerging Multi-Bagger' | 'Steady Compounder' | 'Mature / Low Runway';
  marketCapCr: number | null;
  bull5yPrice: number | null;
  bull5yMultiple: number | null;
  bull5yCagrPct: number | null;
  catalysts: string[];
}

export interface MasterScreenerRow {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  changePct: number | null;
  hasFundamentalData: boolean;
  hasAnnualReport: boolean;
  annualPeriodLabel: string | null;
  masterScore: number;
  technical: MasterTechnicalSnapshot;
  liquidity: MasterLiquiditySnapshot;
  tenX: MasterTenXSnapshot;
  valuation: {
    compositeFairValue: number | null;
    marginOfSafetyPct: number | null;
    pricingVerdict: CompanyValuationDossierResponse['pricingVerdict'];
    inBuyZone: boolean;
    buyZonePrice: number | null;
    pe: number | null;
    pb: number | null;
    peg: number | null;
    earningsYieldPct: number | null;
    fdSpreadPct: number | null;
    valuationHealthScore: number | null;
    healthBand: ValuationHealthScore['band'] | null;
    safetyScore: number | null;
    growthScore: number | null;
  };
  fundamentals: {
    overallScore: number;
    qualityScore: number;
    passedInvestorCount: number;
    verdict: RecommendationVerdict;
    roePct: number | null;
    netMarginPct: number | null;
    reserveToCapitalRatio: number | null;
    nplPct: number | null;
    debtToEquity: number | null;
    carPct: number | null;
    creditRatingLabel: string | null;
    regulatoryStanding: RegulatoryStanding;
    lockInOverhangFlag: boolean;
  };
  earnings: {
    eps: number | null;
    bvps: number | null;
    epsYoyPct: number | null;
    epsCagr3yPct: number | null;
    revenueGrowthPct: number | null;
    netProfitYoyPct: number | null;
    epsVsQ4Avg3yPct: number | null;
    operatingProfitVsQ4Avg3yPct: number | null;
    netProfitVsQ4Avg3yPct: number | null;
    revenueVsQ4Avg3yPct: number | null;
    q4AvgEps3y: number | null;
    q4AvgOperatingProfitCr3y: number | null;
    q4AvgNetProfitCr3y: number | null;
    q4AvgRevenueCr3y: number | null;
    q4AvgYearsCount: number;
    earningsMomentumScore: number;
  };
  gems: {
    hiddenGemScore: number | null;
    convictionTier: HiddenGemCandidate['convictionTier'] | null;
    archetypes: HiddenGemArchetype[];
    whyGem: string[];
  };
  comingQuarterOutlook: ComingQuarterOutlook;
  actionTags: string[];
}

export interface MasterScreenerResponse {
  generatedAt: string;
  marketDate: string | null;
  annualWeightPct: number;
  benchmarkFdRatePct: number;
  totalSymbols: number;
  presetCounts: Record<MasterScreenerPreset, number>;
  sectors: string[];
  sectorGroups: SectorGroup[];
  rows: MasterScreenerRow[];
}

export type AnnualReportPillarId =
  | 'managementQuality'
  | 'growth'
  | 'businessOpportunities'
  | 'risks'
  | 'weaknesses'
  | 'uncertainties'
  | 'upcomingBusinessPlans'
  | 'businessDirection';

export type AnnualReportPillarStatus = 'Strong' | 'Solid' | 'Watch' | 'Fragile';

export interface AnnualReportPillarAssessment {
  id: AnnualReportPillarId;
  title: string;
  subtitle: string;
  status: AnnualReportPillarStatus;
  summary: string;
  findings: string[];
  keyMetrics: Array<{ label: string; value: string; note?: string }>;
}

export interface AnnualReportAiFyDistillation {
  symbol: string;
  fiscalYear: string;
  generatedAt: string;
  model: string;
  cached: boolean;
  reportBasisLabel: string;
  executiveSummary: string;
  managementQualityNotes: string[];
  growthHighlights: string[];
  businessOpportunities: string[];
  keyRisks: string[];
  weaknesses: string[];
  uncertainties: string[];
  upcomingBusinessPlans: string[];
  businessDirection: string;
  strategicComparisonVsPriorFy: string[];
  auditorAndGovernanceNotes: string[];
  dividendAndBonusDeclared: string[];
  citations: Array<{ title: string; uri: string }>;
  archiveStatus?: string;
  archiveLocked?: boolean;
  archivedFilePath?: string | null;
  discoveredWebsiteUrl?: string | null;
  kbUpdated?: boolean;
}

export interface FiscalYearMetricSnapshot {
  revenueCr: number | null;
  netProfitCr: number | null;
  operatingProfitCr: number | null;
  eps: number | null;
  bvps: number | null;
  netWorthCr: number | null;
  reservesCr: number | null;
  retainedEarningsCr: number | null;
  shareCapitalCr: number | null;
  totalAssetsCr: number | null;
  totalLiabilitiesCr: number | null;
  totalDebtCr: number | null;
  cashCr: number | null;
  debtToEquity: number | null;
  operatingCashFlowCr: number | null;
  freeCashFlowCr: number | null;
  roePct: number | null;
  roaPct: number | null;
  roicPct: number | null;
  netMarginPct: number | null;
  reportedPe: number | null;
  reportedPb: number | null;
  dividendYieldPct: number | null;
  payoutRatioPct: number | null;
  depositsCr: number | null;
  loansCr: number | null;
  nplPct: number | null;
  carPct: number | null;
  cdRatioPct: number | null;
  costOfFundsPct: number | null;
  netPremiumCr: number | null;
  claimRatioPct: number | null;
  solvencyRatio: number | null;
  installedCapacityMw: number | null;
}

export interface FiscalYearYoYDeltas {
  priorFiscalYear: string | null;
  revenueYoYPct: number | null;
  netProfitYoYPct: number | null;
  epsYoYPct: number | null;
  bvpsYoYPct: number | null;
  netWorthYoYPct: number | null;
  assetsYoYPct: number | null;
  roeDeltaPp: number | null;
  roaDeltaPp: number | null;
  netMarginDeltaPp: number | null;
  nplDeltaPp: number | null;
  carDeltaPp: number | null;
  debtToEquityDelta: number | null;
}

export interface FiscalYearReportAnalysis {
  fiscalYear: string;
  sortYear: number;
  isLatest: boolean;
  basis: 'Audited Annual' | 'Q4 Full-Year Unaudited' | 'Interim Quarterly';
  quarter: QuarterCode;
  periodLabel: string;
  publicationDate: string | null;
  collectionDate: string;
  dataSource: string;
  sourceUrl: string | null;
  validationStatus: ValidationStatus;
  validationNotes: string[];
  dataQualityFlags: DataQualityFlag[];
  metrics: FiscalYearMetricSnapshot;
  yoyDeltas: FiscalYearYoYDeltas;
  executiveSummary: string;
  pillars: Record<AnnualReportPillarId, AnnualReportPillarAssessment>;
  lineItemHighlights: Array<{ section: string; particulars: string; rawValue: string }>;
  quarterHistoryInFy: Array<{
    periodLabel: string;
    quarter: QuarterCode;
    eps: number | null;
    netProfitCr: number | null;
    revenueCr: number | null;
    roePct: number | null;
    bvps: number | null;
  }>;
  aiDistillation: AnnualReportAiFyDistillation | null;
}

export interface ComparisonMetricDeltaRow {
  key: string;
  label: string;
  unit: string;
  latestVal: number | null;
  priorVal: number | null;
  absDelta: number | null;
  pctDelta: number | null;
  direction: 'improved' | 'deteriorated' | 'neutral' | 'unavailable';
  interpretation: string;
}

export interface FiscalYearComparisonMatrix {
  latestFy: string;
  priorFy: string | null;
  hasMultiYearComparison: boolean;
  headlineSummary: string;
  metricDeltas: ComparisonMetricDeltaRow[];
  managementPerformanceShift: {
    status: 'Improving' | 'Stable' | 'Deteriorating' | 'Single-FY Only';
    summary: string;
    points: string[];
  };
  strategyAndDirectionShifts: string[];
  progressAgainstPriorPlans: string[];
  emergingOpportunities: string[];
  emergingRisksAndWeaknesses: string[];
  efficiencyAndCapitalTrend: string[];
}

export interface AnnualTrendPoint {
  fiscalYear: string;
  sortYear: number;
  basis: FiscalYearReportAnalysis['basis'];
  periodLabel: string;
  revenueCr: number | null;
  netProfitCr: number | null;
  revenueYoYPct: number | null;
  netProfitYoYPct: number | null;
  eps: number | null;
  bvps: number | null;
  netWorthCr: number | null;
  reservesCr: number | null;
  totalAssetsCr: number | null;
  totalDebtCr: number | null;
  debtToEquity: number | null;
  roePct: number | null;
  roaPct: number | null;
  netMarginPct: number | null;
  roicPct: number | null;
  depositsCr: number | null;
  loansCr: number | null;
  carPct: number | null;
  nplPct: number | null;
  netPremiumCr: number | null;
  claimRatioPct: number | null;
  solvencyRatio: number | null;
}

export interface NepalFiscalYearContext {
  asOfDate: string;
  currentFy: string;
  currentStartBs: number;
  latestCompletedFy: string;
  previousCompletedFy: string;
  poushEndApproxDate: string;
  poushEndPassed: boolean;
  daysUntilPoushEnd: number;
  ruleSummary: string;
}

export interface AnnualReportIntelligenceResponse {
  generatedAt: string;
  marketDate: string | null;
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  changePct: number | null;
  compositeFairValue: number | null;
  marginOfSafetyPct: number | null;
  pricingVerdict: CompanyValuationDossierResponse['pricingVerdict'];
  valuationHealthScore: ValuationHealthScore | null;
  kbEntry: CompanyKnowledgeBaseEntry | null;
  fiscalContext: NepalFiscalYearContext;
  recommendedAnnualFy: string | null;
  aiDistillTargetFy: string;
  currentInterimFy: string | null;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  hasAuditedAnnual: boolean;
  auditedFyCount: number;
  totalFyCount: number;
  latestFy: string | null;
  fiscalYears: FiscalYearReportAnalysis[];
  comparison: FiscalYearComparisonMatrix | null;
  trendSeries: AnnualTrendPoint[];
  legacyDeepDive: AnnualReportAiDeepDive | null;
  companyFeedSnapshot?: ShareSansarCompanyFeedArchiveSnapshot | null;
}

export interface AnnualReportUniverseCandidate {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  latestFy: string | null;
  aiDistillTargetFy: string;
  currentInterimFy: string | null;
  fallbackUsed: boolean;
  latestBasis: FiscalYearReportAnalysis['basis'] | null;
  totalFyCount: number;
  auditedFyCount: number;
  aiDistilledFyCount: number;
  eps: number | null;
  roePct: number | null;
  netProfitCr: number | null;
  revenueCr: number | null;
  creditRatingLabel: string | null;
  regulatoryStanding: RegulatoryStanding;
  healthScore: number | null;
}

export interface AnnualReportUniverseResponse {
  generatedAt: string;
  fiscalContext: NepalFiscalYearContext;
  totalCompanies: number;
  multiFyCount: number;
  auditedAnnualCount: number;
  aiDistilledCount: number;
  sectors: string[];
  candidates: AnnualReportUniverseCandidate[];
}

export interface AnnualReportIngestResponse {
  symbol: string;
  fiscalYear: string;
  sourceType: 'url' | 'upload';
  sourceUrl: string | null;
  savedFilePath: string;
  kbUpdated: boolean;
  aiDistilled: boolean;
  message: string;
  distillation: AnnualReportAiFyDistillation;
}

export type StrategicOutlookQuadrant =
  | 'Compounders'
  | 'Scaling & Turnaround'
  | 'Resilient Stewards'
  | 'Restructuring Watch';

export type OutperformanceStatus = 'Outperforming' | 'In-Line' | 'Lagging';

export type StrategicOutlookBaselineMode = 'self-multi-fy' | 'sector-baseline';

export interface StrategicOutlookMetricComparison {
  key: string;
  label: string;
  unit: '%' | 'Rs' | 'Cr' | 'x';
  currentVal: number | null;
  historicalAvgVal: number | null;
  deltaVal: number | null;
  deltaDisplay: string;
  outperforming: boolean | null;
}

export interface StrategicOutlookCompanyRow {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ltp: number | null;
  changePct: number | null;
  latestFy: string;
  recommendedAnnualFy: string | null;
  latestBasis: FiscalYearReportAnalysis['basis'];
  totalFyCount: number;
  auditedFyCount: number;
  aiDistilledFyCount: number;
  hasAiDistillation: boolean;
  managementQualityScore: number;
  managementStatus: AnnualReportPillarStatus;
  managementHeadline: string;
  managementEvidence: string[];
  growthPotentialScore: number;
  growthStatus: AnnualReportPillarStatus;
  growthHeadline: string;
  growthEvidence: string[];
  strategicCompositeScore: number;
  quadrant: StrategicOutlookQuadrant;
  baselineMode: StrategicOutlookBaselineMode;
  baselineLabel: string;
  historicalPeriodCount: number;
  outperformanceScore: number;
  outperformanceStatus: OutperformanceStatus;
  primaryDeltaLabel: string;
  historicalComparisons: StrategicOutlookMetricComparison[];
  roePct: number | null;
  histRoePct: number | null;
  netMarginPct: number | null;
  histNetMarginPct: number | null;
  roaPct: number | null;
  eps: number | null;
  netProfitCr: number | null;
  revenueCr: number | null;
  reserveRatio: number | null;
  nplPct: number | null;
  carPct: number | null;
  debtToEquity: number | null;
  creditRatingLabel: string | null;
  regulatoryStanding: RegulatoryStanding;
  marginOfSafetyPct: number | null;
  businessDirectionSummary: string;
  upcomingPlans: string[];
}

export interface StrategicOutlookSectorBenchmark {
  sector: string;
  sectorGroup: SectorGroup;
  count: number;
  avgManagementScore: number;
  avgGrowthScore: number;
  avgOutperformanceScore: number;
  outperformingCount: number;
  laggingCount: number;
  avgRoePct: number | null;
  avgNetMarginPct: number | null;
}

export interface StrategicOutlookHeatmapResponse {
  generatedAt: string;
  marketDate: string | null;
  fiscalContext: NepalFiscalYearContext;
  managementThreshold: number;
  growthThreshold: number;
  totalCompanies: number;
  multiFyCompanies: number;
  aiDistilledCompanies: number;
  quadrantCounts: Record<StrategicOutlookQuadrant, number>;
  outperformanceCounts: Record<OutperformanceStatus, number>;
  sectors: string[];
  sectorBenchmarks: StrategicOutlookSectorBenchmark[];
  rows: StrategicOutlookCompanyRow[];
}

export interface CatalystDeadlineItem {
  id: string;
  title: string;
  date: string;
  daysRemaining: number;
  category: 'Fiscal Deadline' | 'Reporting Window' | 'Book Closure' | 'AGM' | 'Lock-In';
  description: string;
}

export interface CatalystValuationTrigger {
  symbol: string;
  companyName: string;
  sector: string;
  ltp: number | null;
  compositeFairValue: number | null;
  marginOfSafetyPct: number | null;
  epsVsQ4Avg3yPct: number | null;
  operatingProfitVsQ4Avg3yPct: number | null;
  comingQuarterDirection: ComingQuarterDirection;
  triggerType: 'Deep Buy Zone' | '3Y Q4 Beat Leader' | 'Earnings Inflection';
  headline: string;
}

export interface CatalystCalendarResponse {
  generatedAt: string;
  asOfDate: string;
  fiscalContext: NepalFiscalYearContext;
  kbSummary: KnowledgeBaseSummary;
  geminiConfigured: boolean;
  hasGitHubToken: boolean;
  lockInEvents: LockInEventRecord[];
  corporateActions: CorporateActionRecord[];
  fiscalDeadlines: CatalystDeadlineItem[];
  valuationTriggers: CatalystValuationTrigger[];
  recentNotices: RegulatoryKbNotice[];
}

export type SectorRotationPhase =
  | 'Leading Inflow'
  | 'Improving Accumulation'
  | 'Weakening Distribution'
  | 'Lagging Outflow';

export interface SectorRotationRow {
  sector: string;
  sectorGroup: SectorGroup;
  stocksCount: number;
  advancers1d: number;
  decliners1d: number;
  breadthPct: number;
  turnover1dCr: number;
  turnover5dAvgCr: number;
  turnover20dAvgCr: number;
  share1dPct: number;
  share5dPct: number;
  share20dPct: number;
  share60dPct: number;
  shareShift5vs20Pp: number;
  shareShift20vs60Pp: number;
  return1dPct: number | null;
  return5dPct: number | null;
  return20dPct: number | null;
  avgRoePct: number | null;
  avgMosPct: number | null;
  rotationPhase: SectorRotationPhase;
  topMovers: Array<{
    symbol: string;
    ltp: number;
    changePct: number;
    turnoverCr: number;
  }>;
}

export interface SectorRotationResponse {
  generatedAt: string;
  asOfDate: string | null;
  datesUsed: number;
  totalTurnover1dCr: number;
  totalTurnover5dAvgCr: number;
  totalTurnover20dAvgCr: number;
  sectors: SectorRotationRow[];
}

export interface SignalScorecardHorizonStats {
  horizonDays: 5 | 10 | 20;
  samples: number;
  winRatePct: number | null;
  avgReturnPct: number | null;
  medianReturnPct: number | null;
  excessVsBaselinePct: number | null;
  bestReturnPct: number | null;
  worstReturnPct: number | null;
  profitFactor: number | null;
}

export interface SignalScorecardCohort {
  id: string;
  name: string;
  category: 'Momentum & Flow' | 'Smart Money' | 'Technical Setup' | 'Fundamental';
  description: string;
  currentCandidates: string[];
  statsByHorizon: Record<'5' | '10' | '20', SignalScorecardHorizonStats>;
}

export interface SignalScorecardResponse {
  generatedAt: string;
  asOfDate: string | null;
  totalSessionsAnalyzed: number;
  evaluationCheckpoints: number;
  baselineByHorizon: Record<'5' | '10' | '20', SignalScorecardHorizonStats>;
  cohorts: SignalScorecardCohort[];
}

export type NepseAlphaSourceMode =
  | 'direct'
  | 'jina_reader_html'
  | 'jina_reader_markdown'
  | 'gemini_grounded'
  | 'hybrid'
  | 'cloudflare_blocked'
  | 'live'
  | 'manual_html'
  | 'not_attempted';

export interface NepseAlphaGeneralInfo {
  shareRegistrar: string | null;
  website: string | null;
  email: string | null;
  contactNo: string | null;
  headOffice: string | null;
  managementHead: string | null;
  promoterHoldingPct: number | null;
  promoterShares: number | null;
  publicHoldingPct: number | null;
  publicShares: number | null;
  lockedHoldingPct: number | null;
  lockedShares: number | null;
  lockInEndDate?: string | null;
  allSharesPublicUnlocked?: boolean;
  topBrokers1Y: Array<{
    brokerId: string;
    unitsLabel: string;
    estimatedUnits: number | null;
  }>;
  mutualFundHoldingLabel: string | null;
  mutualFundUnits: number | null;
}

export interface NepseAlphaQuarterlyPoint {
  period: string;
  peRatio: number | null;
  pbRatio: number | null;
  psRatio: number | null;
  roeTtmPct: number | null;
  roaTtmPct: number | null;
  netMarginTtmPct: number | null;
  assetTurnoverTtmPct: number | null;
  epsTtm: number | null;
  epsTtmYoyPct: number | null;
  bvps: number | null;
  bvpsYoyPct: number | null;
  netProfitTillQtrCr: number | null;
  netProfitTillQtrYoyPct: number | null;
  revenueTillQtrCr: number | null;
  revenueTillQtrYoyPct: number | null;
  netProfitTtmCr: number | null;
  netProfitTtmYoyPct: number | null;
  revenueTtmCr: number | null;
  revenueTtmYoyPct: number | null;
}

export interface NepseAlphaAnnouncementItem {
  title: string;
  url: string;
  publishedDate: string | null;
  bodyText: string | null;
}

export interface NepseAlphaIntelSnapshot {
  symbol: string;
  companyName: string | null;
  searchUrl: string;
  infoUrl: string;
  fetchedAt: string;
  sourceMode: NepseAlphaSourceMode;
  sector: string | null;
  listedDate: string | null;
  sentimentToday: string | null;
  ltp: number | null;
  changePct: number | null;
  volume: number | null;
  asOfDate: string | null;
  marketCapNpr: number | null;
  paidUpCapitalNpr: number | null;
  week52HighAdj: number | null;
  week52LowAdj: number | null;
  epsTtm: number | null;
  epsReported: number | null;
  epsReportedPeriod: string | null;
  peRatioTtm: number | null;
  peAvg3to5Yr: number | null;
  pbRatio: number | null;
  pbAvg3to5Yr: number | null;
  roeTtmPct: number | null;
  bookValueAdj: number | null;
  generalInfo: NepseAlphaGeneralInfo | null;
  quarterlyPerformance: NepseAlphaQuarterlyPoint[];
  recentPriceHistory: Array<{
    date: string;
    open: number | null;
    high: number | null;
    low: number | null;
    close: number | null;
    changePct: number | null;
    volume: number | null;
    turnover: number | null;
  }>;
  announcements: NepseAlphaAnnouncementItem[];
  summary: string | null;
  quarterlySignals: string[];
  valuationAndTechnicalNotes: string[];
  dividendAndCorporateNotes: string[];
  extractedMetrics: Record<string, string | number | null> | null;
  rawTextExcerpt: string | null;
  citations: Array<{ title: string; uri: string }>;
  warning: string | null;
}

export interface ShareSansarFeedArticle {
  id: string;
  category: 'news' | 'event' | 'announcement';
  title: string;
  slug: string;
  url: string | null;
  publishedDate: string | null;
  bodyText: string | null;
  attachedFileUrls?: string[];
}

export interface ShareSansarDividendRecord {
  fiscalYear: string | null;
  bonusSharePct: number | null;
  cashDividendPct: number | null;
  totalDividendPct: number | null;
  announcementDate: string | null;
  distributionDate: string | null;
  bookCloseDate: string | null;
  bonusListingDate: string | null;
}

export interface ShareSansarAgmRecord {
  agmLabel: string;
  venueTime: string | null;
  bookCloseDate: string | null;
  meetingDate: string | null;
  agenda: string | null;
}

export interface ShareSansarRightShareRecord {
  ratio: string | null;
  totalUnits: number | null;
  issuePrice: number | null;
  openingDate: string | null;
  closingDate: string | null;
  finalDate: string | null;
  listingDate: string | null;
}

export interface ShareSansarAuctionRecord {
  shareType: string | null;
  totalAuction: number | null;
  totalAllotted: number | null;
  openingDate: string | null;
  closingDate: string | null;
  bidOpeningDate: string | null;
  cutOffPrice: string | null;
  issueManager: string | null;
}

export interface ShareSansarCompanyFeedSnapshot {
  symbol: string;
  companyId: string;
  companyName: string;
  sector: string;
  sourceUrl: string;
  lastScrapedAt: string;
  counts: {
    news: number;
    events: number;
    announcements: number;
    dividends: number;
    agms: number;
    rightShares: number;
    auctions: number;
    archivedArticleBodies: number;
  };
  news: ShareSansarFeedArticle[];
  events: ShareSansarFeedArticle[];
  announcements: ShareSansarFeedArticle[];
  dividends: ShareSansarDividendRecord[];
  agms: ShareSansarAgmRecord[];
  rightShares: ShareSansarRightShareRecord[];
  auctions: ShareSansarAuctionRecord[];
  recentPriceHistory?: Array<{
    date: string;
    open: number | null;
    high: number | null;
    low: number | null;
    close: number | null;
    changePct: number | null;
    volume: number | null;
    turnover: number | null;
  }>;
}

export interface DistilledCompanyIntelligence {
  symbol: string;
  companyName: string;
  generatedAt: string;
  model: string;
  aiDistilled: boolean;
  contentHash: string;
  executiveDigest: string;
  quarterlyTakeaways: string[];
  valuationAndHoldingsDigest: string[];
  tailwinds: string[];
  riskFlags: string[];
  upcomingCatalysts: string[];
  regulatoryStanding: RegulatoryStanding;
  ratingMention: string | null;
  keyDisclosuresSummary: string;
  sourceAttribution: Array<{ source: 'NepseAlpha' | 'ShareSansar' | 'Gemini'; url: string; mode: string }>;
}

export interface CompanyIntelIndexEntry {
  symbol: string;
  companyName: string;
  sector: string;
  lastScrapedAt: string;
  nepseAlphaMode: NepseAlphaSourceMode | 'none';
  nepseAlphaFetchedAt: string | null;
  shareSansarScrapedAt: string | null;
  aiDistilled: boolean;
  regulatoryStanding: RegulatoryStanding;
  promoterPct: number | null;
  publicPct: number | null;
  lockedPct: number | null;
  topBrokersSummary: string | null;
  mutualFundHolding: string | null;
  epsTtm: number | null;
  epsReported: number | null;
  peTtm: number | null;
  peAvg3to5Yr: number | null;
  pbRatio: number | null;
  pbAvg3to5Yr: number | null;
  roeTtmPct: number | null;
  newsCount: number;
  eventsCount: number;
  announcementsCount: number;
  dividendsCount: number;
  agmsCount: number;
  nepseAlphaAnnouncementsCount: number;
  executiveDigest: string | null;
}

export interface CompanyIntelDetailResponse {
  symbol: string;
  archived: boolean;
  shareSansar: ShareSansarCompanyFeedSnapshot | null;
  nepseAlpha: NepseAlphaIntelSnapshot | null;
  distilled: DistilledCompanyIntelligence | null;
}

export interface CompanyIntelSummaryResponse {
  generatedAt: string;
  lastRunDate: string | null;
  totalArchivedCompanies: number;
  nepseAlphaBypassedCount: number;
  aiDistilledCount: number;
  manifestCount: number;
  companies: CompanyIntelIndexEntry[];
}

export type ArchiveDocumentType =
  | 'annual_report_pdf'
  | 'uploaded_report'
  | 'sharesansar_html'
  | 'sharesansar_news'
  | 'nepsealpha_intel';

export interface KnowledgeArchiveDocument {
  docId: string;
  symbol: string;
  companyName: string;
  fiscalYear: string | null;
  docType: ArchiveDocumentType;
  title: string;
  sourceUrl: string | null;
  savedFilePath: string;
  textFilePath: string | null;
  distilledFilePath: string | null;
  sha256: string;
  byteSize: number;
  textLength: number;
  immutable: boolean;
  archivedAt: string;
  aiDistilled: boolean;
  modelUsed: string | null;
  summarySnippet: string | null;
}

export interface ShareSansarCompanyNewsItem {
  id: string;
  category: 'news' | 'event' | 'announcement';
  title: string;
  slug: string | null;
  url: string | null;
  publishedDate: string;
  bodyText: string | null;
  attachedFileUrls?: string[];
}

export interface ShareSansarCompanyDividendItem {
  fiscalYear: string | null;
  bonusPct: number | null;
  cashPct: number | null;
  totalPct: number | null;
  announcementDate: string | null;
  bookCloseDate: string | null;
  distributionDate: string | null;
  bonusListingDate: string | null;
}

export interface ShareSansarCompanyAgmItem {
  agm: string;
  meetingDate: string | null;
  bookCloseDate: string | null;
  venueTime: string | null;
  agenda: string | null;
}

export interface ShareSansarCompanyRightShareItem {
  ratioValue: string;
  ratioPct: number | null;
  totalUnits: number | null;
  issuePrice: number | null;
  openingDate: string | null;
  closingDate: string | null;
  bookCloseDate: string | null;
  listingDate: string | null;
  issueManager: string | null;
  announcementUrl: string | null;
}

export interface ShareSansarCompanyAuctionItem {
  shareType: string;
  totalAuctionUnits: number | null;
  cutOffPrice: number | null;
  openingDate: string | null;
  closingDate: string | null;
  issueManager: string | null;
  announcementUrl: string | null;
}

export interface NepseAlphaQuarterlyMetricSnapshot {
  fiscalYear: string | null;
  quarter: QuarterCode | null;
  periodLabel: string | null;
  eps: number | null;
  bvps: number | null;
  roePct: number | null;
  roaPct: number | null;
  pe: number | null;
  pb: number | null;
  netProfitCr: number | null;
  revenueCr: number | null;
  paidUpCapitalCr: number | null;
  reservesCr: number | null;
  nplPct: number | null;
  carPct: number | null;
  solvencyRatio: number | null;
}

export interface NepseAlphaFeedSnapshot {
  symbol: string;
  searchUrl: string;
  fetchedAt: string;
  sourceMode: NepseAlphaSourceMode;
  summary: string | null;
  quarterlySignals: string[];
  valuationAndTechnicalNotes: string[];
  dividendAndCorporateNotes: string[];
  extractedMetrics: NepseAlphaQuarterlyMetricSnapshot | null;
  rawTextExcerpt: string | null;
  citations: Array<{ title: string; uri: string }>;
  warning: string | null;
}

export interface ShareSansarCompanyFeedDistillation {
  symbol: string;
  generatedAt: string;
  model: string;
  aiDistilled: boolean;
  contentHash: string;
  executiveDigest: string;
  quarterlyTakeaways: string[];
  tailwinds: string[];
  riskFlags: string[];
  upcomingCatalysts: string[];
  regulatoryStanding: RegulatoryStanding;
  ratingMention: string | null;
  keyDisclosuresSummary: string;
}

export interface ShareSansarCompanyFeedArchiveSnapshot {
  symbol: string;
  companyId: string;
  companyName: string;
  sector: string;
  sourceUrl: string;
  lastScrapedAt: string;
  counts: {
    news: number;
    events: number;
    announcements: number;
    dividends: number;
    agms: number;
    rightShares: number;
    auctions: number;
    archivedArticleBodies: number;
  };
  news: ShareSansarCompanyNewsItem[];
  events: ShareSansarCompanyNewsItem[];
  announcements: ShareSansarCompanyNewsItem[];
  dividends: ShareSansarCompanyDividendItem[];
  agms: ShareSansarCompanyAgmItem[];
  rightShares: ShareSansarCompanyRightShareItem[];
  auctions: ShareSansarCompanyAuctionItem[];
  nepseAlpha: NepseAlphaFeedSnapshot | null;
  distillation: ShareSansarCompanyFeedDistillation | null;
}

export interface CompanyFeedArchiveSummary {
  symbol: string;
  companyName: string;
  lastScrapedAt: string;
  newsCount: number;
  eventsCount: number;
  announcementsCount: number;
  dividendsCount: number;
  agmsCount: number;
  rightSharesCount: number;
  auctionsCount: number;
  archivedArticleBodies: number;
  executiveDigest: string | null;
  aiDistilled: boolean;
  modelUsed: string | null;
  nepseAlphaStatus: NepseAlphaSourceMode;
  nepseAlphaUpdatedAt: string | null;
}

export interface CompanyNewsCrawlSymbolResult {
  symbol: string;
  companyName: string;
  newItemsCount: number;
  articlesFetchedCount: number;
  quarterlyPeriodsUpserted: string[];
  counts: {
    news: number;
    events: number;
    announcements: number;
    dividends: number;
    agms: number;
    rightShares: number;
    auctions: number;
  };
  nepseAlphaStatus: NepseAlphaSourceMode;
  aiDistilled: boolean;
  modelUsed: string | null;
  corporateActionsSynced: number;
  noticesAdded: number;
  executiveDigest: string | null;
  feedFilePath: string | null;
  distilledFilePath: string | null;
  errors: string[];
}

export interface CompanyNewsCrawlResponse {
  crawledAt: string;
  dateNpt: string;
  mode: 'single' | 'batch';
  geminiConfigured: boolean;
  symbolsProcessed: string[];
  totalNewItems: number;
  totalArticlesFetched: number;
  totalQuarterlyPeriodsSynced: number;
  corporateActionsSynced: number;
  noticesAdded: number;
  results: CompanyNewsCrawlSymbolResult[];
  errors: string[];
}

export interface KnowledgeArchiveStatusResponse {
  archiveRootDir: string;
  totalDocuments: number;
  immutableAnnualReports: number;
  rawHtmlSnapshots: number;
  pastNewsItems: number;
  distilledDocuments: number;
  totalBytes: number;
  symbolCount: number;
  documents: KnowledgeArchiveDocument[];
  companyNewsFeeds: CompanyFeedArchiveSummary[];
}

export interface ShareSansarArchiveScrapeResponse {
  symbol: string;
  companyName: string;
  scrapedAt: string;
  companyPageSaved: boolean;
  rawHtmlPath: string | null;
  rawTextPath: string | null;
  discoveredPdfCount: number;
  newlyDownloadedCount: number;
  skippedImmutableCount: number;
  distilledCount: number;
  backfilledPeriodsCount: number;
  quartersBackfilled: string[];
  companyNewsItemsCount: number;
  companyNewsNewItems: number;
  nepseAlphaStatus: NepseAlphaSourceMode;
  errors: string[];
  documents: KnowledgeArchiveDocument[];
}

export interface LivePolicyIntelItem {
  id: string;
  category:
    | 'Rating Agency'
    | 'Regulatory Decision'
    | 'Government Decision'
    | 'Present & Upcoming News';
  authority: string;
  publishedDate: string;
  title: string;
  impact: 'Positive' | 'Neutral' | 'Negative' | 'Mixed';
  summary: string;
  affectedSymbols: string[];
  url: string | null;
}

export interface LivePolicyIntelResponse {
  generatedAt: string;
  scope: 'present_and_future_only';
  symbol: string | null;
  cached: boolean;
  geminiGrounded: boolean;
  items: LivePolicyIntelItem[];
  citations: Array<{ title: string; uri: string }>;
  warning: string | null;
}

export interface HistoricalQuarterBackfillResponse {
  symbol: string;
  upsertedPeriods: string[];
  fiscalYearsInLedger: number;
  newsTablesParsed: number;
  announcementNoticesParsed: number;
  recordsInLedger: number;
  errors: string[];
}






