import type { QuarterCode, SectorGroup } from './fundamental';

export type Phase5SourcePortal = 'nepsealpha' | 'sharesansar' | 'merolagani';

export type Phase5DocumentCategory =
  | 'news'
  | 'financial_statement'
  | 'annual_report'
  | 'quarterly_report'
  | 'agm'
  | 'dividend'
  | 'corporate_action'
  | 'ipo_fpo'
  | 'debenture_bond'
  | 'announcement'
  | 'company_profile';

export type Phase5DocumentStatus = 'active' | 'superseded' | 'withdrawn' | 'inaccessible';

export type Phase5ProvenanceLevel =
  | 'Confirmed Fact'
  | 'Company Statement'
  | 'Third-Party Reporting'
  | 'Analyst Interpretation'
  | 'AI Inference';

export interface Phase5CompanyRecord {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  listedStatus: string;
  earliestRecordDate: string | null;
  latestRecordDate: string | null;
  documentCount: number;
  newsCount: number;
  financialPeriodsCount: number;
  corporateActionsCount: number;
  knowledgeFactsCount: number;
  sourceCoverage: Record<Phase5SourcePortal, number>;
  updatedAt: string;
}

export interface Phase5AliasRecord {
  aliasNormalized: string;
  aliasRaw: string;
  symbol: string;
  confidence: number;
  source: string;
  verifiedByHuman: boolean;
  createdAt: string;
}

export interface Phase5SourceDocument {
  docId: string;
  sourcePortal: Phase5SourcePortal;
  category: Phase5DocumentCategory;
  symbol: string | null;
  companyName: string | null;
  matchConfidence: number;
  matchStatus: 'matched' | 'unmatched_review' | 'multi_company';
  sourceUrl: string;
  title: string;
  publishedDateAd: string | null;
  fiscalYear: string | null;
  quarter: QuarterCode | null;
  contentHash: string;
  status: Phase5DocumentStatus;
  rawFilePath: string | null;
  extractedTextPath: string | null;
  extractedTablePath: string | null;
  attachmentUrls: string[];
  versionNumber: number;
  firstSeenAt: string;
  lastCheckedAt: string;
  lastChangedAt: string;
}

export interface Phase5DocumentVersion {
  versionId: string;
  docId: string;
  versionNumber: number;
  contentHash: string;
  status: Phase5DocumentStatus;
  snapshotPath: string | null;
  changeSummary: string;
  recordedAt: string;
}

export interface Phase5NewsItem {
  newsId: string;
  docId: string;
  symbol: string;
  sourcePortal: Phase5SourcePortal;
  category: Phase5DocumentCategory;
  title: string;
  publishedDateAd: string | null;
  sourceUrl: string;
  summary: string;
  provenance: Phase5ProvenanceLevel;
  importanceScore: number;
  sentimentBias: 'Positive' | 'Negative' | 'Neutral' | 'Mixed';
  tags: string[];
  attachmentUrls: string[];
  contentHash: string;
  recordedAt: string;
}

export interface Phase5FinancialStatement {
  statementId: string;
  symbol: string;
  sourcePortal: Phase5SourcePortal | 'vault';
  fiscalYear: string;
  quarter: QuarterCode;
  periodLabel: string;
  statementScope: 'Standalone' | 'Consolidated' | 'Unknown';
  periodBasis: 'Standalone Quarter' | 'Cumulative YTD' | 'Annual' | 'Unknown';
  extractionMethod: 'Reported' | 'Calculated';
  restated: boolean;
  versionNumber: number;
  publicationDate: string | null;
  sourceUrl: string | null;
  contentHash: string;
  metricsJson: Record<string, number | null>;
  notes: string[];
  recordedAt: string;
}

export interface Phase5CorporateActionRecord {
  actionId: string;
  symbol: string;
  sourcePortal: Phase5SourcePortal | 'kb';
  actionType:
    | 'Dividend'
    | 'Bonus Share'
    | 'Right Share'
    | 'AGM'
    | 'SGM'
    | 'Book Closure'
    | 'IPO/FPO'
    | 'Debenture/Bond'
    | 'Merger/Acquisition'
    | 'Management/Auditor Change'
    | 'Auction';
  fiscalYear: string | null;
  announcedDateAd: string | null;
  bookClosureDateAd: string | null;
  meetingDateAd: string | null;
  bonusPct: number | null;
  cashPct: number | null;
  rightRatioPct: number | null;
  issueUnits: number | null;
  headline: string;
  sourceUrl: string | null;
  provenance: Phase5ProvenanceLevel;
  contentHash: string;
  recordedAt: string;
}

export interface Phase5KnowledgeFact {
  factId: string;
  symbol: string;
  topic:
    | 'Business Model'
    | 'Earnings Driver'
    | 'Balance Sheet & Capital'
    | 'Corporate Governance'
    | 'Expansion & Pipeline'
    | 'Regulatory & Rating'
    | 'Risk Factor'
    | 'Dividend Policy';
  statement: string;
  provenance: Phase5ProvenanceLevel;
  confidence: number; // 0..100
  sourcePortal: Phase5SourcePortal | 'vault' | 'gemini';
  sourceUrl: string | null;
  docId: string | null;
  asOfDate: string | null;
  recordedAt: string;
}

export interface Phase5UnmatchedQueueItem {
  queueId: string;
  sourcePortal: Phase5SourcePortal;
  category: Phase5DocumentCategory;
  sourceUrl: string;
  title: string;
  detectedCompanyName: string | null;
  candidateSymbols: Array<{ symbol: string; companyName: string; score: number }>;
  reason: string;
  publishedDateAd: string | null;
  excerpt: string;
  status: 'pending' | 'resolved' | 'ignored';
  resolvedSymbol: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface Phase5CollectionRun {
  runId: string;
  mode: 'backfill' | 'incremental' | 'targeted' | 'retry_failed';
  trigger: 'scheduled_0800' | 'scheduled_1500' | 'manual' | 'cli' | 'workflow';
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'completed' | 'partial' | 'failed';
  sourcesAttempted: Phase5SourcePortal[];
  documentsDiscovered: number;
  documentsArchived: number;
  documentsUpdated: number;
  documentsSkippedUnchanged: number;
  unmatchedQueued: number;
  failuresCount: number;
  sourceStats: Partial<
    Record<
      Phase5SourcePortal,
      {
        status: 'ok' | 'blocked' | 'error' | 'partial';
        discovered: number;
        archived: number;
        updated: number;
        failures: number;
        errorMessage?: string | null;
      }
    >
  >;
  notes: string[];
}

export interface Phase5SourceHealth {
  sourcePortal: Phase5SourcePortal;
  baseUrl: string;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  status: 'Healthy' | 'Degraded' | 'Blocked' | 'Idle';
  totalDocuments: number;
  totalFailures: number;
  consecutiveFailures: number;
  backoffUntil: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  cursorPage: number;
  cursorCompleted: boolean;
}

export type Phase5MetricApplicability = 'Applicable' | 'Partially Applicable' | 'Not Applicable';

export interface Phase5MetricItem {
  id: string;
  number: number;
  name: string;
  pillar: 'Earnings & Quality' | 'Balance Sheet & Risk' | 'Governance & Operations' | 'Market & Valuation';
  score: number | null; // 0..100 when available
  displayValue: string;
  unit: string;
  methodology: string;
  inputsUsed: Array<{ label: string; value: string; source: string }>;
  sources: string[];
  freshnessDate: string | null;
  freshnessDays: number | null;
  confidence: number; // 0..100
  missingDataTreatment: string;
  applicability: Phase5MetricApplicability;
  weightInCompositePct: number;
}

export interface Phase5HorizonAssessment {
  horizon: 'Long-Term Fundamental (1-3Y+)' | 'Medium-Term Swing (2-12W)' | 'Short-Term Trading (1-10D)';
  score: number;
  stance: 'Constructive' | 'Balanced' | 'Cautious' | 'Insufficient Data';
  confidence: number;
  primaryDrivers: string[];
  risks: string[];
  dataDatesNote: string;
}

export interface Phase5FundamentalDossier {
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  generatedAt: string;
  marketPriceDate: string | null;
  latestFinancialPeriod: string | null;
  latestFinancialPublicationDate: string | null;
  archiveCoverageNote: string;
  overallConfidence: number;
  overallIntelligenceScore: number;
  metrics: Phase5MetricItem[]; // 20 explainable metrics
  horizonAssessments: Phase5HorizonAssessment[];
  operatingProfitFocusNote: string | null;
  researchOnlyDisclaimer: string;
}

export type Phase5RadarCategory =
  | 'Accelerating Earnings'
  | 'Earnings-Cashflow Divergence'
  | 'Profitability Inflection'
  | 'Debt Paydown / Deleveraging'
  | 'Capital Dilution Risk'
  | 'Audit / Governance Flag'
  | 'Hydropower COD / Capacity Milestone'
  | 'BFI Asset Quality / Margin Shift'
  | 'News-Fundamental Contradiction'
  | 'Event Impact Pattern';

export interface Phase5ChangeRadarItem {
  id: string;
  symbol: string;
  companyName: string;
  sectorGroup: SectorGroup;
  category: Phase5RadarCategory;
  headline: string;
  summary: string;
  importanceScore: number; // 0..100
  financialImpactScore: number; // 0..100
  noveltyScore: number; // 0..100
  confidenceScore: number; // 0..100
  urgency: 'Immediate' | 'Near-Term' | 'Monitor';
  historicalSignificance: string;
  evidenceSources: string[];
  detectedAt: string;
}

export type Phase5EventCategory =
  | 'Quarterly Earnings'
  | 'Annual Report'
  | 'Dividend / Bonus Announcement'
  | 'Right Share / Dilution'
  | 'AGM / SGM Notice'
  | 'IPO / FPO / Debenture'
  | 'Merger / Acquisition'
  | 'Management / Auditor Change'
  | 'Regulatory / Rating'
  | 'Corporate News';

export interface Phase5EventHorizonWindow {
  sessions: 1 | 3 | 5 | 10 | 20 | 60;
  status: 'Completed' | 'Pending';
  endDate: string | null;
  stockReturnPct: number | null;
  marketReturnPct: number | null;
  sectorReturnPct: number | null;
  marketAdjustedReturnPct: number | null;
  sectorAdjustedReturnPct: number | null;
  maxFavorableExcursionPct: number | null;
  maxAdverseExcursionPct: number | null;
  volumeMultiplier: number | null;
}

export interface Phase5EventStudyRecord {
  studyId: string;
  symbol: string;
  eventCategory: Phase5EventCategory;
  title: string;
  eventDateAd: string;
  baselineAnchorDate: string | null;
  firstReactionSession: string | null;
  sourcePortal: Phase5SourcePortal | 'kb' | 'vault';
  sourceUrl: string | null;
  horizons: Phase5EventHorizonWindow[];
  strictlyCausalVerified: boolean;
}

export interface Phase5EventTypeAggregate {
  eventCategory: Phase5EventCategory;
  sampleCount: number;
  byHorizon: Record<
    '1' | '3' | '5' | '10' | '20' | '60',
    {
      completedSamples: number;
      meanExcessPct: number | null;
      medianExcessPct: number | null;
      positiveFreqPct: number | null;
      avgMaePct: number | null;
      avgMfePct: number | null;
      avgVolumeMult: number | null;
    }
  >;
}

export interface Phase5CompanyIntelligenceBundle {
  symbol: string;
  dossier: Phase5FundamentalDossier;
  changeRadar: Phase5ChangeRadarItem[];
  news: Phase5NewsItem[];
  corporateActions: Phase5CorporateActionRecord[];
  statements: Phase5FinancialStatement[];
  knowledgeFacts: Phase5KnowledgeFact[];
  sourceDocuments: Phase5SourceDocument[];
  eventStudies: Phase5EventStudyRecord[];
  eventTypeSummaries: Phase5EventTypeAggregate[];
  coverage: Phase5CompanyRecord | null;
}

export interface Phase5ArchiveDashboardResponse {
  generatedAt: string;
  archiveRootDir: string;
  sqliteDbPath: string;
  totals: {
    companiesTracked: number;
    companiesWithDocuments: number;
    companiesWithFinancials: number;
    totalSourceDocuments: number;
    totalDocumentVersions: number;
    totalNewsItems: number;
    totalFinancialStatements: number;
    totalCorporateActions: number;
    totalKnowledgeFacts: number;
    totalEventStudies: number;
    pendingUnmatchedCount: number;
  };
  sourceHealth: Phase5SourceHealth[];
  recentRuns: Phase5CollectionRun[];
  unmatchedQueue: Phase5UnmatchedQueueItem[];
  companiesCoverage: Phase5CompanyRecord[];
  radarHighlights: Phase5ChangeRadarItem[];
  monitoringSchedule: {
    morningTimeNpt: string;
    afternoonTimeNpt: string;
    timezone: string;
    nextRunsDescription: string;
  };
}

export type KnowledgeFusionSetupArchetype =
  | 'Multi-Day Institutional Campaign'
  | 'Stealth Whale Absorption'
  | 'Broker Flip & Volatility Squeeze'
  | 'BFI Credit Turnaround'
  | 'Causal Event Drift'
  | 'Core Inflection & Discount Re-Rating'
  | 'One-Off & Dilution Trap Guard';

export interface KnowledgeFusionProofRail {
  domain: 'Knowledge Archive' | 'Operating Fundamentals' | 'Price Structure' | 'Smart Money & Events';
  status: 'Confirmed' | 'Supportive' | 'Warning';
  summary: string;
  metricDisplay: string;
}

export interface KnowledgeFusionTradePlan {
  direction: 'long' | 'avoid_warning';
  entryLow: number;
  entryHigh: number;
  entryMid: number;
  stopLoss: number;
  riskPct: number;
  target1: number;
  target2: number;
  netTarget1Pct: number;
  netTarget2Pct: number;
  afterCostRrT1: number;
  afterCostRrT2: number;
  atr14: number;
  holdingHorizon: string;
  executionTrigger: string;
  stagedPlan?: {
    tranche1Pct: number;
    tranche1Zone: string;
    tranche2Pct: number;
    tranche2Trigger: string;
    scaleOutT1Pct: number;
    trailingStopAfterT1: number;
  };
}

export interface KnowledgeFusionArchiveSnippet {
  sourcePortal: string;
  date: string | null;
  title: string;
  kind: 'News' | 'Corporate Action' | 'Financial Statement' | 'Knowledge Fact';
}

export interface KnowledgeFusionSetupCard {
  setupId: string;
  symbol: string;
  companyName: string;
  sector: string;
  sectorGroup: SectorGroup;
  archetype: KnowledgeFusionSetupArchetype;
  actionBias: 'High-Conviction Setup' | 'Tactical Setup' | 'Watch Breakout' | 'Trap Guard (Avoid Chase)';
  fusionScore: number;
  confidencePct: number;
  profitEdge: {
    estWinProbPct: number;
    expectedValuePct: number;
    cgtLongTermAlphaPct: number;
  };
  ltp: number;
  changePct: number | null;
  date: string | null;
  headlineThesis: string;
  operatingProfitSafetyNote: string | null;
  proofRails: KnowledgeFusionProofRail[];
  tradePlan: KnowledgeFusionTradePlan;
  priceStructureContext: {
    support60: number;
    swingLow20: number;
    swingHigh20: number;
    resistance60: number;
    rangePos60Pct: number;
    atrCompressionRatio: number | null;
    ret5dPct: number | null;
    avgTurnover20Cr: number;
    upperCircuit: number;
    lowerCircuit: number;
  };
  invalidationRules: string[];
  historicalEventEdge: {
    eventTitle: string;
    eventDateAd: string;
    meanExcess5dPct: number | null;
    winRate5dPct: number | null;
    completedSamples: number;
  } | null;
  floorSheetSupport: {
    tradingDate: string;
    nas: number;
    bsi: number;
    smap: number;
    drs: number;
    aps: number | null;
    top5BuyerPct: number;
    top5SellerPct: number;
    deltaTop5BuyerPctVsPrev: number | null;
    netTop5Cr: number;
    topBuyBrokers: Array<{ brokerId: string; sharePct: number; netValueCr: number }>;
    regimeLabel: string;
  } | null;
  valuationAnchor: {
    peCurrent: number | null;
    peAvg3to5Yr: number | null;
    pbCurrent: number | null;
    pbAvg3to5Yr: number | null;
    marginOfSafetyPct: number | null;
    lockedPct: number | null;
  } | null;
  archiveSnippets: KnowledgeFusionArchiveSnippet[];
  archivedEvidenceCount: number;
  researchOnlyDisclaimer: string;
}

export interface KnowledgeFusionRadarResponse {
  generatedAt: string;
  marketDate: string | null;
  floorSheetDate: string | null;
  archiveTotals: Phase5ArchiveDashboardResponse['totals'];
  universeScanned: number;
  setups: KnowledgeFusionSetupCard[];
  trapGuards: KnowledgeFusionSetupCard[];
  topExpectancySymbols: string[];
  archetypeCounts: Record<KnowledgeFusionSetupArchetype, number>;
  disclaimer: string;
}

