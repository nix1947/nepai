import type {
  DataProvenance,
  GrowthComparisons,
  MarketOverlay,
  QuarterCode,
  QuarterlyStatementRecord,
  SectorGroup,
  SectorPeerBenchmark,
} from './fundamental.ts';

export type ReportDocumentType =
  | 'Annual Report'
  | 'Quarterly Report'
  | 'Half-Yearly Statement'
  | 'AGM Announcement'
  | 'Corporate Announcement'
  | 'Shareholding Pattern'
  | 'Management Presentation'
  | 'Investor Presentation'
  | 'Regulatory Filing';

export type ReportSourceCategory =
  | 'Official Company Website'
  | 'Stock Exchange'
  | 'Regulatory Portal'
  | 'Investor Relations'
  | 'Financial Portal'
  | 'Google Search Discovery'
  | 'User Upload';

export interface SourceReferenceEntry {
  reportId: string;
  title: string;
  documentType: ReportDocumentType;
  fiscalYear: string;
  reportingPeriod: string;
  publicationDate: string | null;
  sourceUrl: string | null;
  sourceCategory: ReportSourceCategory;
  pageOrSection: string;
  contentHash: string;
  retrievedAt: string;
  archivePath: string | null;
  statementBasis: 'Standalone' | 'Consolidated' | 'Unspecified';
  currencyUnit: string;
}

export interface FyFinancialSummary {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  fiscalYear: string;
  latestQuarterInFy: QuarterCode;
  statementBasis: 'Standalone' | 'Consolidated' | 'Unspecified';
  currency: 'NPR';
  publicationDate: string | null;
  agmDate: string | null;
  lastUpdated: string;
  metrics: {
    revenueNpr: number | null;
    operatingProfitNpr: number | null;
    ebitdaNpr: number | null;
    netProfitNpr: number | null;
    epsNpr: number | null;
    bvpsNpr: number | null;
    dividendPct: number | null;
    dividendPayoutRatioPct: number | null;
    totalAssetsNpr: number | null;
    totalLiabilitiesNpr: number | null;
    netWorthNpr: number | null;
    totalDebtNpr: number | null;
    cashAndEquivalentsNpr: number | null;
    interestExpenseNpr: number | null;
    workingCapitalNpr: number | null;
    operatingCashFlowNpr: number | null;
    capexNpr: number | null;
    freeCashFlowNpr: number | null;
    grossMarginPct: number | null;
    operatingMarginPct: number | null;
    netMarginPct: number | null;
    roePct: number | null;
    roceOrRoicPct: number | null;
    roaPct: number | null;
    debtToEquity: number | null;
    interestCoverage: number | null;
    assetTurnover: number | null;
    inventoryTurnover: number | null;
    receivablesTurnover: number | null;
    nplPct: number | null;
    carPct: number | null;
    promoterHoldingPct: number | null;
    institutionalHoldingPct: number | null;
    contingentLiabilitiesNpr: number | null;
  };
  provenanceMap: Record<string, DataProvenance>;
  notes: string[];
}

export interface FyFinancialStatements {
  symbol: string;
  fiscalYear: string;
  statementBasis: 'Standalone' | 'Consolidated' | 'Unspecified';
  currency: 'NPR';
  unitNote: string;
  periodsIncluded: string[];
  incomeStatement: Array<{
    particulars: string;
    valueNpr: number | null;
    rawValue: string;
    provenance: DataProvenance;
    sourceRef: string;
  }>;
  balanceSheet: Array<{
    particulars: string;
    valueNpr: number | null;
    rawValue: string;
    provenance: DataProvenance;
    sourceRef: string;
  }>;
  cashFlowAndRatios: Array<{
    particulars: string;
    value: number | null;
    unit: string;
    rawValue: string;
    provenance: DataProvenance;
    sourceRef: string;
  }>;
  segments: Array<{
    segmentName: string;
    revenueNpr: number | null;
    operatingProfitNpr: number | null;
    commentary: string;
  }>;
  subsidiaries: Array<{
    name: string;
    ownershipPct: number | null;
    netProfitNpr: number | null;
    status: 'Profitable' | 'Loss-Making' | 'Break-Even' | 'Unknown';
    notes: string;
  }>;
}

export interface FyValuationInputs {
  symbol: string;
  fiscalYear: string;
  outstandingShares: number | null;
  epsNpr: number | null;
  bvpsNpr: number | null;
  fcfNpr: number | null;
  ocfNpr: number | null;
  ebitdaNpr: number | null;
  revenueNpr: number | null;
  netDebtNpr: number | null;
  dividendPerShareNpr: number | null;
  roePct: number | null;
  roicPct: number | null;
  historicalCapexRatioPct: number | null;
}

export interface FySourceReferences {
  symbol: string;
  fiscalYear: string;
  references: SourceReferenceEntry[];
}

export type FindingSentiment = 'positive' | 'negative' | 'neutral';
export type SeverityLevel = 'low' | 'medium' | 'high' | 'critical';
export type ForensicRiskLevel = 'Low' | 'Medium' | 'High' | 'Critical';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface IntelligenceFindingItem {
  id: string;
  title: string;
  category:
    | 'major_surprise'
    | 'hidden_opportunity'
    | 'critical_info'
    | 'management_insight'
    | 'competitive_advantage'
    | 'yoy_change';
  sentiment: FindingSentiment;
  severity: SeverityLevel;
  shortExplanation: string;
  whyInvestorsCare: string;
  fiscalYear: string;
  reportingPeriod: string;
  sourceReport: string;
  pageOrSection: string;
  supportingEvidence: string;
  financialImpact: string;
  valuationImpact: string;
  confidence: ConfidenceLevel;
  dateIdentified: string;
  factType: 'Reported Fact' | 'Calculated Figure' | 'Management Claim' | 'AI Interpretation';
  isNewVsPriorYear?: boolean;
}

export interface ForensicRedFlagItem {
  id: string;
  title: string;
  flagType:
    | 'Cash Conversion Divergence'
    | 'Receivables / Working Capital'
    | 'Inventory Anomaly'
    | 'Related-Party Transactions'
    | 'Auditor / Governance Churn'
    | 'Accounting Policy / Capitalization'
    | 'Exceptional Income Dependence'
    | 'Contingent Liabilities / Litigation'
    | 'Leverage & Coverage Stress'
    | 'Promoter Pledging / Encumbrance'
    | 'Loss-Making Subsidiaries'
    | 'Asset Quality / Credit Risk'
    | 'Internal Control / Disclosure Gap';
  riskLevel: ForensicRiskLevel;
  shortExplanation: string;
  supportingEvidence: string;
  financialImplications: string;
  fiscalYear: string;
  reportingPeriod: string;
  sourceReport: string;
  pageOrSection: string;
  confidence: ConfidenceLevel;
  dateIdentified: string;
  verificationDisclaimer: string;
}

export interface WhatChangedMyMindItem {
  id: string;
  topic: string;
  previousBelief: string;
  newDiscovery: string;
  whyItMatters: string;
  thesisImpact: 'Strengthens' | 'Weakens' | 'Mixed / Reassess';
  intrinsicValueImpact: string;
  fiscalYear: string;
  sourceReport: string;
  pageOrSection: string;
  confidence: ConfidenceLevel;
  dateIdentified: string;
}

export interface ValuationImpactAssessmentItem {
  findingId: string;
  findingTitle: string;
  whatWasDiscovered: string;
  whereFound: string;
  whyImportant: string;
  sentiment: FindingSentiment;
  recurrence: 'New' | 'Recurring';
  potentialFinancialImpact: string;
  affectedDrivers: Array<'Revenue' | 'Margins' | 'Cash Flow' | 'Debt' | 'Growth'>;
  changesIntrinsicValue: boolean;
  affectsMarginOfSafety: boolean;
  monitorNext: string;
  speculativeNote: string;
}

export interface WhatMarketMightBeMissing {
  mostOverlooked: string;
  biggestUpsideCatalyst: string;
  biggestHiddenRisk: string;
  multibaggerPath: string;
  permanentImpairmentRisk: string;
  pricedInAssessment: string;
  thesisInvalidationEvidence: string;
}

export type ValuationResearchVerdict =
  | 'Potential Undervalued Opportunity'
  | 'High-Quality Business at Fair Value'
  | 'Growth Opportunity – Expensive Valuation'
  | 'Potential Value Trap'
  | 'High Risk – Avoid Further Consideration'
  | 'Insufficient Information – More Research Required';

export interface InvestmentIntelligenceScores {
  businessQuality: number;
  financialStrength: number;
  managementQuality: number;
  corporateGovernance: number;
  growthPotential: number;
  competitiveAdvantage: number;
  riskExposure: number; // Higher = safer / better risk control (0-100)
  valuationAttractiveness: number;
  overallScore: number;
  dataCompletenessPct: number;
  safeguardsTriggered: string[];
  weights: {
    businessQuality: number;
    financialStrength: number;
    managementQuality: number;
    corporateGovernance: number;
    growthPotential: number;
    competitiveAdvantage: number;
    riskExposure: number;
    valuationAttractiveness: number;
  };
}

export interface AnnualReportIntelligenceRecord {
  symbol: string;
  latestFiscalYear: string;
  generatedAt: string;
  modelUsed: string | null;
  searchGrounded: boolean;
  majorSurprises: IntelligenceFindingItem[];
  hiddenOpportunities: IntelligenceFindingItem[];
  criticalInformation: IntelligenceFindingItem[];
  redFlags: ForensicRedFlagItem[];
  managementInsights: IntelligenceFindingItem[];
  competitiveAdvantages: IntelligenceFindingItem[];
  moatTrajectory: 'Improving' | 'Stable' | 'Deteriorating' | 'Insufficient Data';
  yoyChanges: IntelligenceFindingItem[];
  whatChangedMyMind: WhatChangedMyMindItem[];
  valuationImpacts: ValuationImpactAssessmentItem[];
  whatMarketMightBeMissing: WhatMarketMightBeMissing;
  verdict: ValuationResearchVerdict;
  verdictRationale: string;
  verdictAssumptions: string[];
  verdictSources: string[];
}

export interface VersionHistoryEntry {
  version: number;
  timestamp: string;
  fiscalYear: string;
  eventType:
    | 'Initial Distillation'
    | 'New Report Processed'
    | 'Gemini Research Update'
    | 'Manual Analysis'
    | 'Valuation Recalculation';
  summary: string;
  verdictAfter: ValuationResearchVerdict;
  intrinsicValueAfter: number | null;
  reportHash: string | null;
}

export interface KnowledgeBaseCompanyMetadata {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  fiscalYearEndConvention: string;
  expectedAnnualReportMonths: string;
  latestAvailableFy: string | null;
  latestQuarter: QuarterCode | null;
  latestPublicationDate: string | null;
  lastAgmDate: string | null;
  lastAnalysisUpdate: string;
  officialWebsiteUrl: string | null;
  investorRelationsUrl: string | null;
  processedReportHashes: string[];
  fyDirectories: string[];
  quarterlyFiles: string[];
  versionHistory: VersionHistoryEntry[];
}

export interface ReportRegistryEntry {
  reportId: string;
  symbol: string;
  companyName: string;
  documentType: ReportDocumentType;
  fiscalYear: string;
  reportingPeriod: string;
  publicationDate: string | null;
  collectedAt: string;
  sourceUrl: string | null;
  sourceCategory: ReportSourceCategory;
  contentHash: string;
  fileFormat: 'pdf' | 'html' | 'json' | 'csv' | 'text';
  status: 'Processed' | 'Verified' | 'Pending' | 'Error';
  archivePath: string | null;
  errorMessage?: string | null;
}

export interface CompanyRegistryEntry {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  latestAvailableFy: string | null;
  latestQuarter: QuarterCode | null;
  latestPublicationDate: string | null;
  lastAgmDate: string | null;
  lastAnalysisUpdate: string;
  fyCount: number;
  quarterlyCount: number;
  reportsTracked: number;
  hasAiIntelligence: boolean;
  verdict: ValuationResearchVerdict;
  overallIntelligenceScore: number;
}

export type RegulatoryAgencyId =
  | 'ICRA_NEPAL'
  | 'CARE_NEPAL'
  | 'NRB'
  | 'NIA'
  | 'SEBON'
  | 'NEPSE'
  | 'CDSC';

export type RegulatorySourceType =
  | 'Official Portal Scrape'
  | 'Gemini Search Grounded'
  | 'ShareSansar Exchange Feed'
  | 'Financial Statement Disclosure';

export interface RegulatoryEvidenceItem {
  id: string;
  agency: RegulatoryAgencyId;
  agencyName: string;
  title: string;
  category:
    | 'Credit Rating'
    | 'BFI Supervision'
    | 'Insurance Solvency'
    | 'Capital Market / SEBON'
    | 'Exchange Disclosure'
    | 'Depository / Lock-in';
  summary: string;
  ratingGrade?: string | null;
  ratingOutlook?: string | null;
  instrument?: string | null;
  metricLabel?: string | null;
  metricValue?: string | null;
  publishedDate: string | null;
  sourceUrl: string | null;
  sourceType: RegulatorySourceType;
  sentiment: FindingSentiment;
}

export interface CompanyRegulatoryProfile {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  applicableAgencies: RegulatoryAgencyId[];
  coveredAgencies: RegulatoryAgencyId[];
  ratingGrade: string | null;
  ratingAgency: 'ICRA_NEPAL' | 'CARE_NEPAL' | null;
  ratingOutlook: string | null;
  ratingTier: 'High Grade' | 'Investment Grade' | 'Moderate / Speculative' | 'Unrated';
  nrbMetrics?: {
    carPct: number | null;
    nplPct: number | null;
    cdRatioPct: number | null;
    costOfFundsPct: number | null;
    baseRatePct: number | null;
  };
  niaMetrics?: {
    solvencyRatio: number | null;
    netEarnedPremiumNpr: number | null;
    claimRatioPct: number | null;
    paidUpCapitalNpr: number | null;
  };
  regulatoryScore: number | null;
  complianceFlagsCount: number;
  headline: string;
  evidence: RegulatoryEvidenceItem[];
  lastFetchedAt: string;
  sourcesChecked: Array<{
    agency: RegulatoryAgencyId;
    url: string;
    status: 'ok' | 'no_match' | 'unavailable' | 'derived';
    note?: string;
  }>;
}

export interface RegulatoryIndexEntry {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  ratingGrade: string | null;
  ratingAgency: 'ICRA_NEPAL' | 'CARE_NEPAL' | null;
  ratingOutlook: string | null;
  ratingTier: 'High Grade' | 'Investment Grade' | 'Moderate / Speculative' | 'Unrated';
  applicableAgencies: RegulatoryAgencyId[];
  coveredAgencies: RegulatoryAgencyId[];
  regulatoryScore: number | null;
  complianceFlagsCount: number;
  headline: string;
  lastFetchedAt: string;
}

export interface ScreeningIndexEntry {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  latestAvailableFy: string | null;
  latestMarketPrice: number | null;
  marketCapNpr: number | null;
  marketCapTier: 'Large Cap' | 'Mid Cap' | 'Small Cap' | 'Micro / Unknown';
  intrinsicValueBase: number | null;
  intrinsicValueBear: number | null;
  intrinsicValueBull: number | null;
  marginOfSafetyPct: number | null;
  upsideDownsidePct: number | null;
  pe: number | null;
  pb: number | null;
  evEbitda: number | null;
  roePct: number | null;
  roicPct: number | null;
  revenueGrowthPct: number | null;
  earningsGrowthPct: number | null;
  debtToEquity: number | null;
  ocfToNetProfit: number | null;
  scores: InvestmentIntelligenceScores;
  riskTier: 'Low Risk' | 'Moderate Risk' | 'High Risk' | 'Critical Risk';
  redFlagCount: number;
  criticalFlagCount: number;
  verdict: ValuationResearchVerdict;
  isUndervaluedGem: boolean;
  isValueTrapCandidate: boolean;
  qualifyingReasons: string[];
  valueTrapReasons: string[];
  lastUpdated: string;
  moatTrajectory?: AnnualReportIntelligenceRecord['moatTrajectory'];
  whatChangedMyMindSummary?: {
    strengthensCount: number;
    weakensCount: number;
    mixedCount: number;
    topShiftTopic: string | null;
    topShiftImpact: WhatChangedMyMindItem['thesisImpact'] | null;
    topShiftDiscovery: string | null;
  };
  kbSignals?: {
    majorSurprisesCount: number;
    hiddenOpportunitiesCount: number;
    topSurpriseTitle: string | null;
    topOpportunityTitle: string | null;
    reserveToCapitalRatio: number | null;
    dividendYieldPct: number | null;
    nplPct: number | null;
    carPct: number | null;
    solvencyRatio: number | null;
    hasAiIntelligence: boolean;
    hasAnnualReportKb: boolean;
    latestFyAnalyzed: string | null;
  };
  regulatorySummary?: {
    ratingGrade: string | null;
    ratingAgency: 'ICRA_NEPAL' | 'CARE_NEPAL' | null;
    ratingOutlook: string | null;
    ratingTier: 'High Grade' | 'Investment Grade' | 'Moderate / Speculative' | 'Unrated';
    applicableAgencies: RegulatoryAgencyId[];
    coveredAgencies: RegulatoryAgencyId[];
    regulatoryScore: number | null;
    complianceFlagsCount: number;
    lastFetchedAt: string | null;
    headline: string | null;
  };
  gemConvictionScore?: number;
  discoveryArchetype?:
    | 'Deep Value Compounder'
    | 'Fortress BFI'
    | 'Solvency Compounder'
    | 'Thesis Inflection'
    | 'Credit-Backed Bargain'
    | 'Fair Value Quality'
    | 'Value Trap Risk'
    | 'High Risk'
    | 'Speculative / Incomplete';
}

export interface ValuationAssumptionsConfig {
  waccPct: number;
  costOfEquityPct: number;
  terminalGrowthPct: number;
  explicitGrowthRatePct: number;
  forecastYears: number;
  exitEvEbitdaMultiple: number;
  targetPeMultiple: number;
  targetPbMultiple: number;
  dividendGrowthPct: number;
  bearHaircutPct: number;
  bullPremiumPct: number;
}

export interface DcfProjectionYear {
  year: number;
  growthRatePct: number;
  projectedFcfPerShare: number;
  discountFactor: number;
  presentValuePerShare: number;
}

export interface DcfValuationResult {
  applicable: boolean;
  basisLabel: string;
  baseFcfPerShare: number | null;
  waccPct: number;
  terminalGrowthPct: number;
  pvExplicitNpr: number | null;
  pvTerminalNpr: number | null;
  enterpriseValuePerShareNpr: number | null;
  equityIntrinsicPerShareNpr: number | null;
  projections: DcfProjectionYear[];
  note: string;
}

export interface RelativeValuationResult {
  currentPe: number | null;
  currentPb: number | null;
  currentEvEbitda: number | null;
  currentEvSales: number | null;
  peerMedianPe: number | null;
  peerMedianPb: number | null;
  peerMedianEvEbitda: number | null;
  peerMedianEvSales: number | null;
  impliedValueFromPe: number | null;
  impliedValueFromPb: number | null;
  impliedValueFromEvEbitda: number | null;
  blendedRelativeValue: number | null;
  peerCountUsed: number;
  note: string;
}

export interface HistoricalMultiplePoint {
  dateOrPeriod: string;
  price: number;
  eps: number | null;
  bvps: number | null;
  pe: number | null;
  pb: number | null;
}

export interface HistoricalValuationResult {
  currentPe: number | null;
  historicalAvgPe: number | null;
  historicalMinPe: number | null;
  historicalMaxPe: number | null;
  currentPb: number | null;
  historicalAvgPb: number | null;
  historicalMinPb: number | null;
  historicalMaxPb: number | null;
  impliedValueAtHistPe: number | null;
  impliedValueAtHistPb: number | null;
  blendedHistoricalValue: number | null;
  observationsCount: number;
  series: HistoricalMultiplePoint[];
  note: string;
}

export interface AdditionalValuationMethods {
  earningsPowerValue: number | null;
  ddmValue: number | null;
  ddmApplicable: boolean;
  ddmNote: string;
  assetBasedValue: number | null;
  ncavPerShare: number | null;
  sotpValue: number | null;
  sotpSegmentsNote: string;
}

export interface ComprehensiveValuationResult {
  symbol: string;
  currentMarketPrice: number | null;
  latestMarketDataDate: string | null;
  isStaleMarketData: boolean;
  marketDataStalenessNote: string | null;
  intrinsicValueBear: number | null;
  intrinsicValueBase: number | null;
  intrinsicValueBull: number | null;
  marginOfSafetyPct: number | null;
  upsideDownsidePct: number | null;
  primaryMethod: string;
  methodsUsed: string[];
  dcf: DcfValuationResult;
  relative: RelativeValuationResult;
  historical: HistoricalValuationResult;
  additional: AdditionalValuationMethods;
  assumptions: ValuationAssumptionsConfig;
  assumptionsNarrative: string[];
  limitations: string[];
  calculatedAt: string;
}

export interface ValuationHistorySnapshot {
  date: string;
  fiscalYear: string;
  marketPrice: number | null;
  intrinsicValueBase: number | null;
  marginOfSafetyPct: number | null;
  verdict: ValuationResearchVerdict;
  overallScore: number;
}

export interface FinancialPerformanceRow {
  fiscalYear: string;
  periodLabel: string;
  quarter: QuarterCode;
  publicationDate: string | null;
  revenueCr: number | null;
  operatingProfitCr: number | null;
  ebitdaCr: number | null;
  netProfitCr: number | null;
  eps: number | null;
  bvps: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  roePct: number | null;
  roicPct: number | null;
  roaPct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  ocfCr: number | null;
  fcfCr: number | null;
  capexCr: number | null;
  workingCapitalCr: number | null;
  assetUtilization: number | null;
  dividendYieldPct: number | null;
  nplPct: number | null;
  carPct: number | null;
  revenueYoyPct: number | null;
  operatingProfitYoyPct: number | null;
  netProfitYoyPct: number | null;
  epsYoyPct: number | null;
  dataSource: string;
  validationStatus: string;
}

export interface KnowledgeBaseFileItem {
  relativePath: string;
  name: string;
  folder: string;
  kind: 'json' | 'markdown';
  sizeBytes: number;
  updatedAt: string;
}

export interface ValuationWorkspaceResponse {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  latestAvailableFy: string | null;
  latestMarketPrice: number | null;
  marketCapNpr: number | null;
  latestReportPublicationDate: string | null;
  lastAgmDate: string | null;
  lastAnalysisUpdate: string;
  metadata: KnowledgeBaseCompanyMetadata;
  marketOverlay: MarketOverlay;
  growth: GrowthComparisons;
  performanceHistory: FinancialPerformanceRow[];
  trendDirectionSummary: string[];
  valuation: ComprehensiveValuationResult;
  valuationHistory: ValuationHistorySnapshot[];
  sectorBenchmark: SectorPeerBenchmark | null;
  intelligence: AnnualReportIntelligenceRecord;
  scores: InvestmentIntelligenceScores;
  reports: ReportRegistryEntry[];
  kbFiles: KnowledgeBaseFileItem[];
  statements: QuarterlyStatementRecord[];
}

export interface GemScreeningResponse {
  generatedAt: string;
  totalIndexed: number;
  gemsCount: number;
  valueTrapsCount: number;
  sectors: string[];
  items: ScreeningIndexEntry[];
  regulatoryCoverageCount?: number;
  ratedCompaniesCount?: number;
  strengthenedThesisCount?: number;
  agencyStats?: Record<RegulatoryAgencyId, number>;
}

export interface PostFyMonitorEntry {
  symbol: string;
  companyName: string;
  sector: string;
  fiscalYearEndConvention: string;
  expectedPublicationWindow: string;
  latestAvailableFy: string | null;
  latestPublicationDate: string | null;
  lastAgmDate: string | null;
  status: 'Up to Date' | 'Annual Report Due' | 'Quarterly Due' | 'Processing' | 'Error';
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface PostFyMonitorResponse {
  activeNepalFy: string;
  activeQuarter: QuarterCode;
  lastRunAt: string | null;
  running: boolean;
  summary: {
    totalTracked: number;
    upToDate: number;
    annualDue: number;
    quarterlyDue: number;
    errors: number;
  };
  entries: PostFyMonitorEntry[];
  recentLogs: Array<{
    timestamp: string;
    symbol: string;
    action: string;
    status: 'success' | 'skipped' | 'error';
    message: string;
  }>;
}

export interface DiscoveryQueueEntry {
  discoveryId: string;
  symbol: string;
  companyName: string;
  documentType: ReportDocumentType | 'Investor Presentation' | 'Corporate Announcement';
  fiscalYear: string;
  quarter: QuarterCode | null;
  reportingPeriod: string;
  publicationDate: string | null;
  sourceUrl: string | null;
  sourceCategory: ReportSourceCategory;
  documentHash: string;
  contentFormat: 'pdf' | 'html' | 'json' | 'text';
  stagedFilePath: string | null;
  discoveryDate: string;
  lastCheckedDate: string;
  processingStatus: 'pending' | 'processing' | 'processed' | 'failed' | 'skipped_duplicate';
  retryCount: number;
  lastError: string | null;
  processedAt: string | null;
  distilledFyPath: string | null;
  changeDetected?: boolean;
}

export interface FailedDistillationJob {
  discoveryId: string;
  symbol: string;
  fiscalYear: string;
  documentType: string;
  sourceUrl: string | null;
  retryCount: number;
  lastError: string;
  failedAt: string;
}

export interface AutomationAlertItem {
  id: string;
  timestamp: string;
  symbol: string;
  severity: 'critical_risk' | 'major_discovery';
  title: string;
  summary: string;
  fiscalYear: string;
  verdict: ValuationResearchVerdict;
  acknowledged: boolean;
}

export interface WorkflowRunStats {
  runId: string | null;
  lastRunAt: string | null;
  timezone: string;
  scheduleCronUtc: string;
  scheduleDescriptionNpt: string;
  status: 'idle' | 'running' | 'success' | 'partial_failure' | 'error';
  companiesScanned: number;
  newReportsDiscovered: number;
  documentsProcessed: number;
  fyKnowledgeBasesUpdated: number;
  newInsightsDiscovered: number;
  newRisksIdentified: number;
  valuationRecordsUpdated: number;
  failedProcessingJobs: number;
  skippedDuplicates?: number;
  summaryNotes: string;
}

export interface AutomationNotificationSettings {
  notifyCriticalRisks: boolean;
  notifyMajorDiscoveries: boolean;
}

export interface PipelineExecutionStatus {
  timezone: string;
  weeklyGathering: WorkflowRunStats;
  dailyDistillation: WorkflowRunStats;
  queueSummary: {
    totalStaged: number;
    pending: number;
    processed: number;
    failed: number;
    skippedDuplicates: number;
  };
  notificationSettings: AutomationNotificationSettings;
  alerts: AutomationAlertItem[];
  recentQueueItems: DiscoveryQueueEntry[];
  failedJobs: FailedDistillationJob[];
  history: Array<{
    runId: string;
    workflow: 'weekly_gathering' | 'daily_distillation';
    timestamp: string;
    status: string;
    companiesScanned: number;
    newReportsDiscovered: number;
    documentsProcessed: number;
    fyKnowledgeBasesUpdated: number;
    newInsightsDiscovered: number;
    newRisksIdentified: number;
    valuationRecordsUpdated: number;
    failedProcessingJobs: number;
    note: string;
  }>;
}

